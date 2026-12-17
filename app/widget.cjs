const path = require('node:path');
const fs = require('node:fs');
const { pathToFileURL } = require('node:url');
function levelOf(buffer) {
  const a = new Float32Array(buffer); let sum = 0;
  for (const value of a) if (Number.isFinite(value)) sum += value * value;
  return Math.min(1, Math.sqrt(sum / Math.max(1, a.length)) * 5);
}
function installWidget({ BrowserWindow, ipcMain, screen, app, win, engine, root, icon, testHidden = false }) {
  let widget, opening, quitting = false, partials = {}, meetingId, levels = {}, last = 0, gesture = null, saveTimer;
  const positionFile = path.join(root, 'runtime', 'widget-position.json');
  const active = () => engine.active;
  const isLive = () => ['recording', 'paused', 'stopping'].includes(active()?.state);
  function snapshot() {
    const m = active();
    if (m?.id !== meetingId) { meetingId = m?.id; partials = {}; levels = {}; }
    const confirmed = (m?.segments || []).slice(-2).map(s => ({ source: s.source, text: s.text.slice(-400) }));
    for (const s of (m?.segments || []).slice(-8)) if (partials[s.source]?.id === s.id) delete partials[s.source];
    return { title: m?.title || '会议手记', state: m?.state || 'idle', durationMs: m?.durationMs || 0,
      confirmed, partials: Object.values(partials).map(s => ({ source: s.source, text: s.text.slice(-400) })),
      status: m?.services?.asr?.message || '等待语音', error: !!m?.services?.asr?.error };
  }
  function send() { if (widget && !widget.isDestroyed()) widget.webContents.send('widget:state', snapshot()); }
  function restore() { if (quitting || win.isDestroyed()) return; if (win.isMinimized()) win.restore(); win.show(); win.focus(); widget?.hide(); }
  async function show() {
    if (quitting || !isLive()) return;
    if (opening) return opening;
    if (widget && !widget.isDestroyed()) { send(); if (!testHidden) widget.showInactive(); return; }
    opening = (async () => {
      let saved; try { saved = JSON.parse(fs.readFileSync(positionFile, 'utf8')); } catch {}
      const area = saved && Number.isFinite(saved.x) && Number.isFinite(saved.y) ? screen.getDisplayNearestPoint(saved).workArea : screen.getPrimaryDisplay().workArea;
      const width = Math.min(Math.max(320, Number(saved?.width) || 420), area.width), height = Math.min(Math.max(190, Number(saved?.height) || 260), area.height);
      const x = Math.max(area.x, Math.min(saved?.x ?? area.x + area.width - width - 24, area.x + area.width - width));
      const y = Math.max(area.y, Math.min(saved?.y ?? area.y + area.height - height - 24, area.y + area.height - height));
      widget = new BrowserWindow({ width, height, x, y, frame: false, resizable: true, movable: true, minWidth: 320, minHeight: 190, alwaysOnTop: true, skipTaskbar: true, show: false, icon, backgroundColor: '#111b31', webPreferences: { preload: path.join(__dirname, 'widget-preload.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false, offscreen: testHidden } });
      widget.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
      widget.webContents.on('will-navigate', (event, url) => { if (url !== pathToFileURL(path.join(__dirname, 'widget.html')).href) event.preventDefault(); });
      function saveBounds() { if (!widget || widget.isDestroyed()) return; const { x, y, width, height } = widget.getBounds(); try { fs.mkdirSync(path.dirname(positionFile), { recursive: true }); fs.writeFileSync(positionFile, JSON.stringify({ x, y, width, height })); } catch {} }
      const scheduleSave = () => { clearTimeout(saveTimer); saveTimer = setTimeout(saveBounds, 150); };
      widget.on('moved', scheduleSave); widget.on('resize', scheduleSave); widget.on('hide', saveBounds);
      widget.on('blur', () => { gesture = null; });
      widget.on('close', event => { if (!quitting && !win.isDestroyed()) { event.preventDefault(); restore(); } });
      await widget.loadFile(path.join(__dirname, 'widget.html')); send();
      if (!quitting && isLive() && !testHidden) widget.showInactive();
    })().finally(() => { opening = null; });
    return opening;
  }
  ipcMain.handle('widget:geometry', (event, data) => {
    if (event.sender !== widget?.webContents || event.senderFrame !== widget.webContents.mainFrame) throw new Error('Invalid widget sender');
    if (data?.phase === 'end') { gesture = null; return; }
    if (![data?.x, data?.y].every(v => Number.isFinite(v) && Math.abs(v) < 100000)) return;
    if (data.phase === 'start' && ['move', 'resize'].includes(data.mode)) { gesture = { mode: data.mode, x: data.x, y: data.y, bounds: widget.getBounds() }; return; }
    if (data.phase !== 'move' || !gesture) return;
    const dx = Math.round(data.x - gesture.x), dy = Math.round(data.y - gesture.y), b = gesture.bounds;
    if (gesture.mode === 'move') widget.setPosition(b.x + dx, b.y + dy);
    else widget.setSize(Math.max(320, Math.min(3000, b.width + dx)), Math.max(190, Math.min(2000, b.height + dy)));
  });
  ipcMain.handle('widget:state', event => { if (event.sender !== widget?.webContents || event.senderFrame !== widget.webContents.mainFrame) throw new Error('Invalid widget sender'); return snapshot(); });
  ipcMain.handle('widget:action', (event, action) => {
    if (event.sender !== widget?.webContents || event.senderFrame !== widget.webContents.mainFrame) throw new Error('Invalid widget sender');
    if (action === 'restore') restore();
    else if (action === 'pause' && ['recording', 'paused'].includes(active()?.state)) win.webContents.send('meeting:event', { type: 'widget-pause' });
  });
  win.on('minimize', () => { void show().catch(e => engine.log?.('widget.error', { error: e }, 'error')); });
  win.on('restore', () => widget?.hide());
  win.on('closed', () => { quitting = true; widget?.destroy(); });
  app.on('before-quit', () => { quitting = true; widget?.destroy(); });
  engine.on('deleted', () => { send(); if (!isLive()) widget?.hide(); });
  engine.on('meeting', m => { if (m.id !== active()?.id) return; send(); });
  engine.on('partial', s => { if (s.meetingId !== active()?.id) return; snapshot(); partials[s.source] = s; send(); });
  engine.on('clear-partials', data => { if (!data) partials = {}; else if (data.meetingId === active()?.id) delete partials[data.source]; send(); });
  function meter(source, buffer) {
    if (!widget || widget.isDestroyed() || active()?.state !== 'recording') return;
    levels[source] = { value: levelOf(buffer), at: Date.now() };
    if (Date.now() - last < 80) return; last = Date.now();
    const level = Math.max(0, ...Object.values(levels).filter(x => last - x.at < 250).map(x => x.value));
    widget.webContents.send('widget:level', level);
  }
  return { show, meter, snapshot, restore, get window() { return widget; } };
}
module.exports = { installWidget, levelOf };
