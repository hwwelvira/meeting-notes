const { app, BrowserWindow, ipcMain, screen, session, desktopCapturer, safeStorage, dialog, protocol, shell } = require('electron');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { Readable } = require('node:stream');
const { mixPcm } = require('./audio-store.cjs');
// The portable launcher extracts app.asar into a temporary directory.
const launcher = app.isPackaged && process.env.PORTABLE_EXECUTABLE_FILE;
const ROOT = app.isPackaged
  ? path.join(path.dirname(launcher || process.execPath), 'MeetingNotesData')
  : path.resolve(__dirname, '..');
try { fs.mkdirSync(path.join(ROOT, 'runtime'), { recursive: true }); }
catch {
  dialog.showErrorBox('无法保存会议', '请将程序移到有写入权限的个人文件夹后再打开。');
  app.exit(1);
}
const logger = new (require('./logger.cjs').Logger)(path.join(ROOT, 'runtime', 'logs'));
logger.write('app.start', { electron: process.versions.electron, pid: process.pid });
process.on('uncaughtExceptionMonitor', error => logger.write('app.uncaught', { error }, 'error'));
process.on('unhandledRejection', error => logger.write('app.unhandled_rejection', { error }, 'error'));
app.on('will-quit', () => logger.write('app.quit'));
const { BASE, baseUrl: fileAsrBase } = require('./file-asr.cjs');
const { SPEAKERS_ENABLED } = require('./features.cjs');
const IS_NEXT = false;
const APP_ID = IS_NEXT ? 'MeetingRecord.Next.Desktop' : 'MeetingRecord.Desktop';
const APP_ICON = path.join(__dirname, 'assets', 'meeting-record.ico');
const profile = path.join(ROOT, 'runtime', 'profile');
fs.mkdirSync(profile, { recursive: true });
app.setName(IS_NEXT ? 'MeetingRecordNext' : 'MeetingRecord'); app.setPath('userData', profile);
if (process.platform === 'win32') app.setAppUserModelId(APP_ID);
protocol.registerSchemesAsPrivileged([{ scheme: 'meeting-audio', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } }]);
if (!app.requestSingleInstanceLock()) { app.quit(); } else { void launch(); }
let win, engine, secretConfig = { asr: { model: 'fun-asr-realtime' }, llm: {}, postAsr: { enabled: false, baseUrl: BASE } }, allowClose = false;
const configFile = path.join(ROOT, 'runtime', 'settings.json');
const publicConfig = () => ({ postAsr: secretConfig.postAsr, asr: { baseUrl: secretConfig.asr.baseUrl || '', model: 'fun-asr-realtime', keySet: !!secretConfig.asr.apiKey }, llm: { baseUrl: secretConfig.llm.baseUrl || '', model: secretConfig.llm.model || '', keySet: !!secretConfig.llm.apiKey }, diarizationReady: fs.existsSync(path.join(ROOT, 'models', 'diarization', '3dspeaker_speech_eres2net_base_sv_zh-cn_3dspeaker_16k.onnx')), importMessage: secretConfig.importMessage || '' });
function decrypt(value) { if (!value) return ''; if (value.startsWith('plain:')) return Buffer.from(value.slice(6), 'base64').toString('utf8'); return safeStorage.decryptString(Buffer.from(value, 'base64')); }
async function persistConfig() {
  if (!safeStorage.isEncryptionAvailable()) throw new Error('Windows 安全存储不可用，密钥未保存');
  const data = { postAsr: secretConfig.postAsr };
  for (const slot of ['asr', 'llm']) { const { apiKey, ...rest } = secretConfig[slot]; data[slot] = { ...rest, apiKeyEnc: apiKey ? safeStorage.encryptString(apiKey).toString('base64') : '' }; }
  await fsp.writeFile(configFile + '.tmp', JSON.stringify(data, null, 2)); await fsp.rename(configFile + '.tmp', configFile);
}
async function loadConfig() {
  try {
    const file = configFile;
    const raw = JSON.parse(await fsp.readFile(file, 'utf8')); const imported = file !== configFile;
    const asr = imported ? raw.asr.realtime : raw.asr;
    if (asr.model !== 'fun-asr-realtime') throw new Error('原设置不是指定的 Fun-ASR 模型');
    secretConfig = { postAsr: { enabled: false, baseUrl: BASE, ...raw.postAsr }, asr: { baseUrl: asr.baseUrl, model: 'fun-asr-realtime', apiKey: decrypt(asr.apiKeyEnc) }, llm: { baseUrl: raw.llm.baseUrl, model: raw.llm.model, apiKey: decrypt(raw.llm.apiKeyEnc) }, importMessage: imported ? '已安全导入原 MeetingCopilot 的转写与总结配置' : '已加载保存的配置' };
    if (imported) await persistConfig();
  } catch { secretConfig.importMessage = '请在设置中填写服务地址和 API Key'; }
}
function markdown(m) {
  const s = m.summary; const name = id => m.speakers[id] || '待识别';
  let text = `# ${m.title}\n\n${m.createdAt}\n\n`;
  if (m.gaps.length) text += `> 存在 ${m.gaps.length} 个转写异常记录，请核对原始录音。\n\n`;
  if (Object.values(m.asrProgress || {}).some(p => p.pendingMs > 0 || p.lastError)) text += '> 自动补转写尚未完成，以下转写及纪要可能不完整。\n\n';
  if (s) { text += `## 概述\n\n${s.overview}\n\n`; for (const [key, title] of [['decisions', '决策'], ['actions', '行动项'], ['questions', '未决问题']]) { text += `## ${title}\n\n`; for (const item of s[key]) text += `- ${item.text}${key === 'actions' ? `（${item.owner || '负责人未明确'}；${item.due || '截止时间未明确'}）` : ''} [证据: ${item.evidence.join(', ')}]\n`; text += '\n'; } }
  text += '## 转写\n\n' + m.segments.map(x => x.speakerSpans?.length ? x.speakerSpans.map(p => `[${(p.startMs / 1000).toFixed(1)}s] ${name(p.speakerId)}：${p.text}`).join('\n\n') : `[${(x.startMs / 1000).toFixed(1)}s] ${name(x.speakerId)}：${x.text}`).join('\n\n'); return text;
}
async function launch() {
  await app.whenReady(); await loadConfig(); logger.setSecrets([secretConfig.asr.apiKey, secretConfig.llm.apiKey]);
  const { MeetingEngine } = require('./engine.cjs');
  engine = new MeetingEngine(path.join(ROOT, 'data', 'meetings'), () => secretConfig, logger);
  protocol.handle('meeting-audio', async request => {
    try {
      const url = new URL(request.url); const id = url.hostname; const filename = url.pathname.slice(1);
      if (!['mixed.wav', 'microphone.wav', 'system.wav'].includes(filename)) return new Response('Not found', { status: 404 });
      const file = path.join(engine.dir(id), filename); const size = (await fsp.stat(file)).size;
      const match = /^bytes=(\d+)-(\d*)$/.exec(request.headers.get('range') || '');
      const start = match ? Number(match[1]) : 0; const end = match && match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
      if (start >= size || start > end) return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${size}` } });
      return new Response(Readable.toWeb(fs.createReadStream(file, { start, end })), { status: match ? 206 : 200, headers: { 'Content-Type': 'audio/wav', 'Accept-Ranges': 'bytes', 'Content-Length': String(end - start + 1), ...(match ? { 'Content-Range': `bytes ${start}-${end}/${size}` } : {}) } });
    } catch { return new Response('Not found', { status: 404 }); }
  });
  require('./media-permissions.cjs').installMediaPermissions(session.defaultSession, () => win, desktopCapturer, pathToFileURL(path.join(__dirname, 'index.html')).href);
  win = new BrowserWindow({ icon: APP_ICON, width: 1440, height: 960, minWidth: 900, minHeight: 650, backgroundColor: '#f5f7fb', show: !process.argv.includes('--hidden'), webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false } });
  if (process.platform === 'win32') win.setAppDetails({ appId: APP_ID, appIconPath: APP_ICON, relaunchCommand: app.isPackaged ? `"${launcher || process.execPath}"` : `"${process.execPath}" "${ROOT}"`, relaunchDisplayName: IS_NEXT ? '会议手记 · 下一版' : '会议手记' });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (event, url) => { if (url !== pathToFileURL(path.join(__dirname, 'index.html')).href) event.preventDefault(); });
  function handle(name, fn) { ipcMain.handle('meeting:' + name, async (event, ...args) => { if (event.sender !== win.webContents || event.senderFrame !== win.webContents.mainFrame) throw new Error('Invalid sender'); const startedAt = Date.now();
      try { const result = await fn(...args); if (!['frame', 'list', 'read', 'config', 'client-log'].includes(name)) logger.write('operation.complete', { operation: name, meetingId: engine.active?.id, elapsedMs: Date.now() - startedAt }); return result; }
      catch (error) { logger.write('operation.error', { operation: name, meetingId: engine.active?.id, error }, 'error'); throw error; } }); }
  const widget = require('./widget.cjs').installWidget({ BrowserWindow, ipcMain, screen, app, win, engine, root: ROOT, icon: APP_ICON });
  handle('widget-show', async () => { if (!['recording', 'paused'].includes(engine.active?.state)) throw new Error('请先开始录音'); await widget.show(); win.minimize(); });
  handle('delete-meeting', id => engine.deleteMeeting(id));
  handle('rename-meeting', (id, title) => engine.renameMeeting(id, title));
  handle('config', publicConfig);
  let clientLogWindow = 0, clientLogCount = 0;
  handle('client-log', detail => {
    if (Date.now() - clientLogWindow > 10000) { clientLogWindow = Date.now(); clientLogCount = 0; }
    if (++clientLogCount > 20) return;
    logger.write('renderer.error', { meetingId: engine.active?.id, message: String(detail?.message || '').slice(0, 8000), stack: String(detail?.stack || '').slice(0, 8000) }, 'error');
  });
  handle('open-logs', async () => { const error = await shell.openPath(logger.dir); if (error) throw new Error(error); return { loggingFailed: logger.failed }; });
  win.webContents.on('render-process-gone', (_event, details) => logger.write('renderer.gone', details, 'error'));
  win.webContents.on('unresponsive', () => logger.write('renderer.unresponsive', {}, 'warn'));

  handle('save-config', async patch => {
    if (engine.active && ['recording', 'paused', 'stopping'].includes(engine.active.state)) throw new Error('请先结束录音再修改服务');
    const previous = secretConfig; const next = structuredClone(secretConfig);
    for (const slot of ['asr', 'llm']) {
      const p = patch[slot]; if (!p) continue;
      const url = new URL(String(p.baseUrl)); if (url.protocol !== (slot === 'asr' ? 'wss:' : 'https:')) throw new Error('请使用安全的服务地址');
      next[slot].baseUrl = url.href.replace(/\/$/, '');
      next[slot].model = slot === 'asr' ? 'fun-asr-realtime' : String(p.model).slice(0, 200);
      if (p.apiKey) next[slot].apiKey = String(p.apiKey).trim();
    }
    if (patch.postAsr) next.postAsr = { enabled: patch.postAsr.enabled === true, baseUrl: fileAsrBase(patch.postAsr.baseUrl || BASE) };
    secretConfig = next; logger.setSecrets([secretConfig.asr.apiKey, secretConfig.llm.apiKey]); try { await persistConfig(); } catch (error) { secretConfig = previous; throw error; } return publicConfig();
  });
  const portable = require('./portable.cjs');
  const filters = [{ name: '会议手记', extensions: ['meeting'] }];
  handle('import-package', async () => {
    if (engine.active) throw Error('请先结束当前录音');
    const result = await dialog.showOpenDialog(win, { filters, properties: ['openFile'] });
    if (result.canceled) return null;
    return (await portable.unpack(result.filePaths[0], engine.root)).id;
  });
  handle('list', () => engine.list()); handle('read', id => engine.read(id));
  handle('begin', options => { if (!Array.isArray(options.sources) || !options.sources.length || options.sources.some(s => !['microphone', 'system'].includes(s))) throw new Error('请选择音频来源'); return engine.begin(options); });
  handle('frame', (id, source, buffer, sample) => engine.frame(id, source, buffer, sample).then(result => { widget.meter(source, buffer); return result; }));
  handle('pause', () => engine.pause()); handle('resume', () => engine.resume()); handle('stop', () => engine.stop());
  handle('summary', async (id, kind) => {
    if ((await engine.read(id)).imported) throw Error('导入的会议仅供离线复盘');
    return engine.summarize(id, kind === 'final' ? 'final' : 'live');
  });
  handle('diarize', async id => { if (!SPEAKERS_ENABLED) throw new Error('当前为单说话人版，未启用人物区分'); const m = await engine.read(id); if (m.imported) throw Error('导入的会议仅供离线复盘'); await engine.diarize(m, true); return m; });
  handle('rename', (...args) => { if (!SPEAKERS_ENABLED) throw new Error('当前版本未启用人物区分'); return engine.rename(...args); }); handle('correct', (...args) => { if (!SPEAKERS_ENABLED) throw new Error('当前版本未启用人物区分'); return engine.correct(...args); });
  handle('export', async (id, format) => { const m = await engine.read(id);
    if (format === 'package') {
      if (!['completed', 'interrupted'].includes(m.state)) throw Error('请在录音结束后导出');
      const defaultPath = m.title.replace(/[<>:"/\\|?*]/g, '_') + '.meeting';
      const result = await dialog.showSaveDialog(win, { defaultPath, filters });
      if (result.canceled) return false;
      if (path.extname(result.filePath).toLowerCase() !== '.meeting') throw Error('请使用 .meeting 扩展名');
      await portable.pack(m, engine.dir(id), result.filePath);
      return true;
    }
    const ext = format === 'json' ? 'json' : format === 'audio' ? 'wav' : 'md'; const result = await dialog.showSaveDialog(win, { defaultPath: m.title.replace(/[<>:"/\\|?*]/g, '_') + '.' + ext, filters: [{ name: ext.toUpperCase(), extensions: [ext] }] }); if (result.canceled) return false; if (format === 'audio') { if (!fs.existsSync(path.join(engine.dir(id), 'mixed.wav'))) await mixPcm(engine.dir(id)); await fsp.copyFile(path.join(engine.dir(id), 'mixed.wav'), result.filePath); } else await fsp.writeFile(result.filePath, format === 'json' ? JSON.stringify(m, null, 2) : markdown(m)); return true; });
  handle('close', async () => { allowClose = true; await engine.shutdown(); win.close(); });
  for (const event of ['meeting', 'partial', 'clear-partials', 'deleted']) engine.on(event, data => { if (!win.isDestroyed()) win.webContents.send('meeting:event', { type: event, data }); });
  win.on('close', event => {
    if (allowClose) return;
    if (engine.active && ['recording', 'paused', 'stopping'].includes(engine.active.state)) { event.preventDefault(); win.webContents.send('meeting:event', { type: 'request-close' }); }
    else { engine.python?.kill(); }
  });
  app.on('second-instance', () => { if (win.isMinimized()) win.restore(); win.show(); win.focus(); });
  app.on('window-all-closed', () => app.quit());
  await win.loadFile(path.join(__dirname, 'index.html'));
}
