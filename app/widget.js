const api = window.recorderWidget, $ = id => document.getElementById(id);
const wave = $('wave'), ctx = wave.getContext('2d'), levels = Array(45).fill(0);
let state = 'idle', lastLevel = 0, lastAt = 0;
function render(data) {
 state = data.state;
 const labels = { recording: '录音中', paused: '已暂停', stopping: '保存中', completed: '已保存', interrupted: '已中断', idle: '未录音' };
 $('state').textContent = labels[state] || state;
 $('dot').className = 'dot ' + (state === 'recording' ? '' : state === 'paused' ? 'paused' : 'idle');
 const seconds = Math.floor(data.durationMs / 1000);
 $('timer').textContent = String(Math.floor(seconds / 60)).padStart(2, '0') + ':' + String(seconds % 60).padStart(2, '0');
 $('pause').textContent = state === 'paused' ? '▶ 继续' : 'Ⅱ 暂停'; $('pause').disabled = !['recording', 'paused'].includes(state);
 $('status').textContent = data.status; $('status').className = data.error ? 'error' : '';
 $('captions').replaceChildren();
 for (const [rows, cls] of [[data.confirmed, ''], [data.partials, 'partial']]) for (const s of rows || []) {
  const p = document.createElement('p'); p.className = cls;
  const label = document.createElement('span'); label.className = 'source'; label.textContent = s.source === 'microphone' ? '麦克风' : '系统音';
  p.append(label, document.createTextNode(s.text)); $('captions').append(p);
 }
 if (!$('captions').childElementCount) { const p = document.createElement('p'); p.className = 'hint'; p.textContent = state === 'paused' ? '录音已暂停' : '等待语音…'; $('captions').append(p); }
 $('captions').scrollTop = $('captions').scrollHeight;
 if (state !== 'recording') { lastLevel = 0; levels.fill(0); }
}
api.onState(render); api.onLevel(level => { lastLevel = Math.max(0, Math.min(1, Number(level) || 0)); lastAt = Date.now(); });
api.state().then(render);
$('restore').onclick = () => api.action('restore'); $('pause').onclick = () => { $('pause').disabled = true; api.action('pause'); setTimeout(() => { $('pause').disabled = !['recording', 'paused'].includes(state); }, 1200); };
setInterval(() => {
 levels.shift(); levels.push(state === 'recording' && Date.now() - lastAt < 350 ? lastLevel : 0);
 ctx.clearRect(0, 0, wave.width, wave.height); ctx.fillStyle = state === 'recording' ? '#52d9b0' : '#5c6c86';
 levels.forEach((v, i) => { const h = Math.max(2, v * 34); ctx.fillRect(i * 6.6, (38 - h) / 2, 3.5, h); });
}, 90);

// Explicit pointer gestures work even when native non-client drag hit testing fails.
for (const [target, mode] of [[document.querySelector('header'), 'move'], [$('resizeGrip'), 'resize']]) {
 let pointer = null;
 const send = (phase, e) => api.geometry({ phase, mode, x: e.screenX, y: e.screenY }).catch(() => {});
 target.addEventListener('pointerdown', e => {
  if (e.button !== 0 || e.target.closest('button')) return;
  e.preventDefault(); pointer = e.pointerId;
  try { target.setPointerCapture(pointer); } catch {}
  send('start', e);
 });
 target.addEventListener('pointermove', e => { if (pointer === e.pointerId) send('move', e); });
 const end = e => { if (pointer !== e.pointerId) return; send('end', e); pointer = null; };
 target.addEventListener('pointerup', end); target.addEventListener('pointercancel', end); target.addEventListener('lostpointercapture', end);
}
