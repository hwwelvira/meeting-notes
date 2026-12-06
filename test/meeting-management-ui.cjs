// Offline UI acceptance: fake browser microphone, isolated data and no cloud requests.
require('./temp-root.cjs'); // Set child-process temp paths before loading browser tools.
const { chromium } = require('playwright');
const fs = require('node:fs/promises'), path = require('node:path'), testPaths = require('./temp-root.cjs'), http = require('node:http');
const { once } = require('node:events'); const assert = require('node:assert/strict');
const { MeetingEngine } = require('../app/engine.cjs');
(async () => {
 const root = await fs.mkdtemp(path.join(testPaths.tmpdir(), 'meeting-ui-'));
 const appRoot = path.resolve(__dirname, '../app'); let browser;
 const e = new MeetingEngine(root, () => ({ asr: { apiKey: 'offline-test' } }));
 e.ensureRecovery = () => {}; // No network ASR workers in this UI-only acceptance.
 const server = http.createServer(async (req, res) => { try {
  const relative = decodeURIComponent(new URL(req.url, 'http://localhost').pathname).replace(/^\//, '') || 'index.html';
  const file = path.resolve(appRoot, relative); if (!file.startsWith(appRoot + path.sep)) { res.writeHead(403).end(); return; }
  res.setHeader('Content-Type', /\.m?js$/.test(file) ? 'text/javascript' : file.endsWith('.css') ? 'text/css' : file.endsWith('.html') ? 'text/html' : 'application/octet-stream'); res.end(await fs.readFile(file));
 } catch { res.writeHead(404).end(); } });
 try {
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  browser = await chromium.launch({ headless: true, ...(process.env.PLAYWRIGHT_CHANNEL ? { channel: process.env.PLAYWRIGHT_CHANNEL } : {}), args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] });
  const page = await browser.newPage({ viewport: { width: 1440, height: 960 } }); const errors = []; page.on('pageerror', x => errors.push(x.message));
  await page.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort());
  await page.exposeFunction('offlineApi', async (name, args) => {
   if (name === 'config') return { asr: { keySet: true } };
   if (name === 'client-log') { errors.push(args[0].message); return; }
   if (name === 'frame') args[2] = Uint8Array.from(args[2]).buffer;
   const method = { 'rename-meeting': 'renameMeeting', 'delete-meeting': 'deleteMeeting' }[name] || name;
   return e[method](...args);
  });
  await page.addInitScript(() => {
   window.meeting = {}; for (const name of ['config', 'list', 'read', 'begin', 'pause', 'resume', 'stop', 'rename-meeting', 'delete-meeting', 'client-log']) window.meeting[name] = (...args) => window.offlineApi(name, args);
   window.meeting.frame = (id, source, buffer, sample) => window.offlineApi('frame', [id, source, Array.from(new Uint8Array(buffer)), sample]);
   window.meeting.onEvent = callback => { window.offlineEvent = callback; };
  });
  e.on('meeting', m => { void page.evaluate(data => window.offlineEvent?.({ type: 'meeting', data }), m).catch(() => {}); });
  await page.goto(`http://127.0.0.1:${server.address().port}/index.html`);
  await page.locator('#newMeeting').click(); await page.locator('#useSystem').uncheck();
  await page.locator('#startForm input[name="title"]').fill('Synthetic recording'); await page.locator('#startButton').click();
  await page.waitForFunction(() => document.getElementById('timer').textContent !== '00:00');
  const id = e.active.id;
  await page.locator('#renameMeeting').click(); await page.locator('#renameTitle').fill('Renamed recording'); await page.locator('#renameForm button[type=submit]').click();
  await page.waitForFunction(() => document.getElementById('meetingTitle').textContent === 'Renamed recording');
  assert.equal(e.active.state, 'recording'); assert.equal(e.active.title, 'Renamed recording');
  await page.locator('#deleteMeeting').click(); await page.locator('[data-close="deleteDialog"]').click(); assert.equal(e.active.state, 'recording');
  await page.locator('#deleteMeeting').click();
  if (process.env.MEETING_UI_SCREENSHOT) await page.screenshot({ path: process.env.MEETING_UI_SCREENSHOT });
  await page.locator('#confirmDelete').click(); await page.waitForFunction(() => document.getElementById('recordState').textContent === '就绪');
  await assert.rejects(fs.stat(e.dir(id)), { code: 'ENOENT' }); assert.equal(e.active, null); assert.equal(await page.locator('#history .meeting').count(), 0);
  await page.locator('#newMeeting').click(); await page.locator('#startDialog').waitFor({ state: 'visible' });
  assert.deepEqual(errors, []); console.log('UI passed: live rename, cancel delete, confirm delete, data removal, new meeting enabled; no cloud calls.');
 } finally {
  await browser?.close(); await e.shutdown(); server.closeAllConnections(); server.close();
  assert.ok(path.resolve(root).startsWith(path.resolve(testPaths.tmpdir()) + path.sep) && path.basename(root).startsWith('meeting-ui-'));
  await fs.rm(root, { recursive: true, force: true });
 }
})().catch(e => { console.error(e); process.exitCode = 1; });
