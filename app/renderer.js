import { ReplayFollower } from './replay.mjs';
import { Capture } from './audio/capture.js';
import { CaptureTimeline } from './audio/capture-timeline.mjs';
import { installDialogDismiss } from './dialogs.js';
installDialogDismiss();
const SPEAKERS_ENABLED = true; // Isolated next-version release.
const $ = id => document.getElementById(id); const api = window.meeting;
let playbackMeetingId = null, pendingTrackRestore = null;
let current = null, recording = null, captures = [], busy = false, follow = true, partials = {}, selectedSegment = null, closing = false;
const replay = new ReplayFollower({ audio: $('player'), container: $('transcript'), button: $('replayFollow'), track: () => $('audioTrack').value, enabled: () => ['completed', 'interrupted'].includes(current?.state), visible: () => !$('liveView').classList.contains('hidden') });
const time = ms => { const sec = Math.floor(ms / 1000); return `${String(Math.floor(sec / 60)).padStart(2, '0')}:${String(sec % 60).padStart(2, '0')}`; };
function element(tag, className, text) { const node = document.createElement(tag); if (className) node.className = className; if (text !== undefined) node.textContent = text; return node; }
let toastTimer; function toast(text) { $('toast').textContent = text; $('toast').classList.remove('hidden'); clearTimeout(toastTimer); toastTimer = setTimeout(() => $('toast').classList.add('hidden'), 6000); }
function error(e) { void api['client-log']({ message: String(e?.message || e), stack: e?.stack }).catch(() => {}); toast(String(e.message || e).replace(/^Error invoking remote method '[^']+': Error: /, '')); }
function positionPlayer() {
  const bar = $('playback');
  const split = !$('liveView').classList.contains('hidden');
  const parent = split ? $('transcript').parentElement : $('reportView').parentElement;
  if (bar.parentElement === parent) return;
  const before = split ? null : $('reportView').nextSibling;
  if (parent.moveBefore) parent.moveBefore(bar, before);
  else parent.insertBefore(bar, before);
}
function view(kind) { $('liveView').classList.toggle('hidden', kind !== 'live'); $('reportView').classList.toggle('hidden', kind !== 'report'); document.querySelectorAll('[data-view]').forEach(b => b.classList.toggle('active', b.dataset.view === kind)); positionPlayer(); if (kind === 'live') { replay.lastTarget = null; replay.sync(); } }
async function history() {
  const meetings = await api.list(); $('history').replaceChildren();
  for (const m of meetings) { const b = element('button', 'meeting' + (m.id === current?.id ? ' selected' : ''), m.title); b.append(element('small', '', `${new Date(m.createdAt).toLocaleDateString()} · ${time(m.durationMs)} · ${m.state === 'completed' ? '已结束' : m.state === 'interrupted' ? '可恢复' : '进行中'}`)); b.onclick = async () => { if (recording && recording.id !== m.id) return toast('请先结束当前录音，再查看历史会议'); current = await api.read(m.id); partials = {};
    $('search').value = ''; $('speakerFilter').value = 'all'; $('transcriptVersion').value = 'final';
    view('live'); render();
    for (const id of ['summary', 'reportContent', 'transcript']) $(id).scrollTop = 0; void history(); }; $('history').append(b); }
}
function isStudy(summary) {
  return summary?.kind === 'final' && summary.overview?.startsWith('【考试速览】');
}
function studyNotes(root, summary) {
  const segments = new Map(current.segments.map(s => [s.id, s]));
  const intro = element('section', 'study-intro');
  intro.append(element('h3', '', '考试速览'), element('p', '', summary.overview.slice('【考试速览】'.length)));
  root.append(intro);
  for (const [title, items] of [['知识点', summary.decisions], ['回听核对', summary.questions], ['待办', summary.actions]]) {
    if (!items?.length) continue;
    root.append(element('h3', 'study-title', title));
    for (const item of items) {
      const block = element('article', 'study-topic');
      const links = element('div', 'study-links');
      let text = item.text;
      for (const id of item.evidence || []) {
        const segment = segments.get(id);
        if (!segment) continue;
        const label = time(segment.startMs);
        if (text.startsWith(label + '　')) text = text.slice(label.length + 1);
        const button = element('button', 'cite', '▶ ' + label);
        button.title = '回听并定位转写 ' + label;
        button.onclick = () => navigate(id);
        links.append(button);
      }
      const body = element('p');
      for (const part of text.split(/(【[^】]+】)/g)) {
        body.append(part.startsWith('【') ? element('strong', '', part) : part);
      }
      block.append(body, links); root.append(block);
    }
  }
}
function reviewLabels(playable, summary) {
  const study = isStudy(summary);
  document.querySelector('[data-view="live"]').textContent = playable ? '录音复盘' : '实时工作台';
  $('transcriptStatus').previousElementSibling.textContent = playable ? '转写原文' : '实时转写';
  const full = playable && summary?.kind === 'final';
  $('summaryStatus').previousElementSibling.textContent = full ? '完整纪要' : '✧ AI 跟随总结';
  if (study) $('summaryStatus').textContent = summary.decisions.length + ' 个知识点 · 点击时间戳回听原文';
  $('refresh').classList.toggle('hidden', full || !!current?.imported);
  for (const id of ['finalSummary', 'redoSpeakers']) $(id).classList.toggle('hidden', !!study || !!current?.imported);
}
function summaryInto(root, summary) {
  root.classList.remove('empty'); root.replaceChildren(); if (!summary) { root.append(element('div', 'empty', '尚未生成总结。已有确认转写后将自动更新，也可点击立即更新。')); return; }
  if (isStudy(summary)) return studyNotes(root, summary);
  const overview = element('div', 'summary-block'); overview.append(element('span', 'eyebrow', summary.kind === 'final' ? '完整会议概述' : '当前议题'), element('p', '', summary.overview)); root.append(overview);
  for (const [key, label] of [['decisions', '已明确的决策'], ['actions', '行动项'], ['questions', '待确认']]) {
    const block = element('div', 'summary-block'); block.append(element('h3', '', label));
    if (!summary[key]?.length) block.append(element('p', 'muted', '暂无明确内容'));
    for (const item of summary[key] || []) {
      const line = element('div', key === 'decisions' ? 'decision' : 'todo'); const body = element('div'); body.append(element('p', '', item.text));
      if (key === 'actions') body.append(element('small', 'muted', `${item.owner || '负责人未明确'} · ${item.due || '截止时间未明确'}`));
      for (const id of item.evidence || []) { const segment = current.segments.find(s => s.id === id); if (!segment) continue; const cite = element('button', 'cite', time(segment.startMs) + ' ↗'); cite.onclick = () => navigate(id); body.append(cite); }
      line.append(body); block.append(line);
    }
    root.append(block);
  }
  root.append(element('div', 'summary-footer', `${new Date(summary.createdAt).toLocaleTimeString()} 更新${summary.stale || summary.revision !== current.revision ? ' · 转写或人物已更新，可刷新总结' : ''}`));
}
function transcript() {
  const box = $('transcript'), scroll = box.scrollTop; box.replaceChildren(); if (!current) return;
  const query = $('search').value.trim().toLowerCase(), speaker = SPEAKERS_ENABLED ? $('speakerFilter').value : 'all';
  const displayedSpeakers = $('transcriptVersion').value === 'realtime' ? (current.realtimeSpeakers || current.speakers) : current.speakers;
  const displayedSegments = $('transcriptVersion').value === 'realtime' ? (current.realtimeSegments || current.segments) : current.segments;
  for (const s of displayedSegments.filter(s => s.text.toLowerCase().includes(query) && (speaker === 'all' || (speaker === 'unknown' ? !s.speakerId : s.speakerId === speaker || s.speakerSpans?.some(p => p.speakerId === speaker))))) {
    const row = element('article', 'segment'); row.dataset.id = s.id; row.dataset.replayStart = s.startMs; row.dataset.replayEnd = s.endMs; row.dataset.replaySource = s.source;
    const meta = element('div', 'segment-meta'); if (SPEAKERS_ENABLED) meta.append(element('span', 'avatar', s.speakerId?.split('-')[1] || '?'));
    const person = element('button', 'speaker', displayedSpeakers[s.speakerId] || (s.speakerSpans?.length ? '多人发言' : '待识别')); person.title = '点击修正这段发言的人物'; person.onclick = () => { if ($('transcriptVersion').value !== 'realtime') correct(s.id); }; if (SPEAKERS_ENABLED) meta.append(person); meta.append(element('span', 'source', s.source === 'microphone' ? '麦克风' : s.source === 'mixed' ? '混合音轨' : '系统音'));
    const stamp = element('button', 'cite timestamp', time(s.startMs)); stamp.onclick = () => seek(s.startMs); meta.append(stamp); row.append(meta);
    if (SPEAKERS_ENABLED && s.speakerSpans?.length) for (const span of s.speakerSpans) { const text = element('p', 'speech-text'); text.append(element('strong', 'small', `${displayedSpeakers[span.speakerId] || '待识别'}　${time(span.startMs)}\n`), document.createTextNode(span.text)); row.append(text); }
    else row.append(element('p', 'speech-text', s.text));
    if (SPEAKERS_ENABLED && s.manualSpeaker) row.append(element('div', 'turn-label', '人工指定'));
    else if (SPEAKERS_ENABLED && !s.speakerId && !s.speakerSpans?.length && current.turns.length) row.append(element('div', 'turn-label', '人物未确定或包含多人发言，可手动修正'));
    box.append(row);
  }
  for (const s of Object.values(partials)) if (!query && speaker === 'all') { const row = element('article', 'segment partial-segment'); row.append(element('span', 'small muted', `${s.source === 'microphone' ? '麦克风' : s.source === 'mixed' ? '混合音轨' : '系统音'} · 正在识别`), element('p', 'partial', s.text)); box.append(row); }
  if (!box.childElementCount) box.append(element('div', 'empty', current.segments.length ? '没有匹配的发言' : '等待语音。请检查所选设备是否有声音。'));
  box.scrollTop = recording && follow ? box.scrollHeight : scroll; replay.refresh();
}
function render() {
  if (!current) return;
  if (playbackMeetingId !== current.id) { $('player').pause(); if (pendingTrackRestore) $('player').removeEventListener('loadedmetadata', pendingTrackRestore); pendingTrackRestore = null; playbackMeetingId = current.id; replay.reset(); $('player').removeAttribute('src'); $('player').load(); }
  $('meetingTitle').textContent = current.title; $('meetingMeta').textContent = `${new Date(current.createdAt).toLocaleString()} · ${current.imported ? '已导入 · 混合音轨' : current.sources.map(s => s === 'microphone' ? '麦克风' : '系统声音').join(' + ')}`;
  const labels = { recording: '录制中', paused: '已暂停', stopping: '正在保存音频与最后转写', completed: '录音已保存', interrupted: '上次录音中断，已恢复保存部分' };
  $('recordState').textContent = labels[current.state] || current.state;
  $('timer').textContent = time(current.durationMs); $('miniRecorder').disabled = busy || !recording || !['recording', 'paused'].includes(current.state);
  $('pause').disabled = busy || !recording || !['recording', 'paused'].includes(current.state); $('pause').textContent = current.state === 'paused' ? '▶ 继续' : 'Ⅱ 暂停';
  $('stop').disabled = busy || !recording || !['recording', 'paused'].includes(current.state);
  $('importPackage').disabled = $('newMeeting').disabled = !!recording || busy;
  $('renameMeeting').disabled = busy; $('deleteMeeting').disabled = busy;
  $('finalSummary').disabled = !!recording || busy;
  const filter = $('speakerFilter').value; $('speakerFilter').replaceChildren(new Option('全部说话人', 'all'), new Option('待识别', 'unknown'));
  for (const [id, name] of Object.entries(current.speakers)) $('speakerFilter').append(new Option(name, id)); $('speakerFilter').value = [...$('speakerFilter').options].some(o => o.value === filter) ? filter : 'all';
  $('transcriptStatus').textContent = `${current.segments.length} 段确认发言 · ${current.services.asr?.message || '等待连接'}`;
  $('summaryStatus').textContent = current.services.summary?.message || '等待确认转写';
  $('notice').textContent = current.gaps.length ? `转写出现 ${current.gaps.length} 次连接异常，部分文字可能缺失；原始音频保留。请核对录音。` : '';
  $('notice').classList.toggle('hidden', !current.gaps.length);
  $('statusbar').replaceChildren(); for (const [key, title] of [['recording', '录音'], ['asr', '转写'], ['speakers', '人物'], ['summary', '总结'], ['processing', '会后处理']]) { const status = current.services[key]; if (status && (SPEAKERS_ENABLED || key !== 'speakers')) $('statusbar').append(element('span', status.error ? 'bad' : '', `${title} · ${status.message}`)); }
  const playable = ['completed', 'interrupted'].includes(current.state);
  const summaries = [...current.summaries].reverse();
  const report = summaries.find(isStudy) || summaries.find(s => s.kind === 'final') || current.summary;
  const side = playable ? report : current.summary;
  reviewLabels(playable, side);
  summaryInto($('summary'), side); summaryInto($('reportContent'), report);
  positionPlayer();
  $('playback').classList.toggle('hidden', !playable);
  for (const option of $('audioTrack').options) option.disabled = option.value !== 'mixed' && !current.sources.includes(option.value);
  if ($('audioTrack').selectedOptions[0]?.disabled) $('audioTrack').value = 'mixed';
  if (playable) { const url = `meeting-audio://${current.id}/${$('audioTrack').value}.wav`; if ($('player').getAttribute('src') !== url) $('player').src = url; }
  $('latest').textContent = playable ? '定位当前播放' : '回到最新';
  transcript();
}
function navigate(id) { $('transcriptVersion').value = 'final'; view('live'); $('search').value = ''; $('speakerFilter').value = 'all'; follow = false; replay.setFollow(false); transcript();
  const segment = current.segments.find(s => s.id === id);
  if (segment && ['completed', 'interrupted'].includes(current.state)) seek(segment.startMs);
  const row = [...$('transcript').children].find(n => n.dataset.id === id); row?.scrollIntoView({ behavior: 'smooth', block: 'center' }); row?.classList.add('highlight'); setTimeout(() => row?.classList.remove('highlight'), 2200); }
function playAudio() {
  const audio = $('player'), source = audio.getAttribute('src');
  audio.play().catch(e => {
    // Switching tracks/meetings intentionally cancels the prior play promise.
    if (e.name === 'AbortError' || source !== audio.getAttribute('src')) return;
    error(e);
  });
}
function seek(ms) { if (!['completed', 'interrupted'].includes(current?.state)) return toast('录音结束后可以按时间回放'); $('player').currentTime = ms / 1000; replay.setFollow(true); playAudio(); }
async function captureStart(m, device) {
  const started = [];
  const timeline = new CaptureTimeline(m.durationMs);
  try {
    for (const source of m.sources) {
      const capture = new Capture(source, device, timeline, (pcm, sample) => api.frame(m.id, source, pcm, sample), message => { toast(message); if (!busy) void stop().catch(error); });
      started.push(capture); await capture.start();
    }
    captures = started;
  } catch (e) { await Promise.all(started.map(c => c.stop())); throw e; }
}
async function stopCapture() { const previous = captures; captures = []; await Promise.all(previous.map(c => c.stop())); }
async function stop() {
  if (!recording || busy) return; busy = true; render();
  try { await stopCapture(); current = await api.stop(); recording = null; partials = {}; view('live'); await history(); }
  finally { busy = false; render(); }
}
async function correct(segmentId) { if (!Object.keys(current.speakers).length) return toast('人物识别尚未完成，请先等待或运行人物校正'); selectedSegment = segmentId; $('correctSpeaker').replaceChildren(new Option('待识别', '')); for (const [id, name] of Object.entries(current.speakers)) $('correctSpeaker').append(new Option(name, id)); $('correctDialog').showModal(); }
api.onEvent(event => {
  if (event.type === 'meeting' && event.data.id === current?.id) { current = event.data; if (recording?.id === current.id) recording = current; for (const s of current.segments) if (partials[s.source]?.id === s.id) delete partials[s.source]; render(); }
  if (event.type === 'partial' && event.data.meetingId === current?.id) { partials[event.data.source] = event.data; transcript(); }
  if (event.type === 'clear-partials') { if (!event.data) partials = {}; else if (event.data.meetingId === current?.id) delete partials[event.data.source]; transcript(); }
  if (event.type === 'widget-pause') $('pause').click();
  if (event.type === 'request-close' && !closing) { closing = true; void (async () => { try { await stop(); await api.close(); } catch (e) { closing = false; error(e); } })(); }
});
$('newMeeting').onclick = async () => { try { const devices = await navigator.mediaDevices.enumerateDevices(); $('micDevice').replaceChildren(new Option('系统默认麦克风', '')); devices.filter(d => d.kind === 'audioinput').forEach((d, i) => $('micDevice').append(new Option(d.label || `麦克风 ${i + 1}`, d.deviceId))); $('startDialog').showModal(); } catch (e) { error(e); } };
$('startForm').onsubmit = async event => {
  event.preventDefault(); if (busy) return; const sources = [...($('useMic').checked ? ['microphone'] : []), ...($('useSystem').checked ? ['system'] : [])]; if (!sources.length) return toast('至少选择一个音频来源'); busy = true; $('startButton').disabled = true;
  try { current = await api.begin({ title: event.target.elements.title.value, sources, speakerCount: Number($('speakerCount').value), diarizationSource: $('diarizationSource').value }); recording = current; partials = {}; follow = true; $('startDialog').close(); render(); await captureStart(current, $('micDevice').value); view('live'); await history(); }
  catch (e) { error(e); if (recording) { await stopCapture(); current = await api.stop(); recording = null; } }
  finally { busy = false; $('startButton').disabled = false; render(); }
};
$('pause').onclick = async () => { if (busy || !recording) return; busy = true; render(); try { if (current.state === 'paused') { current = await api.resume(); recording = current; await captureStart(current, $('micDevice').value); } else { await stopCapture(); current = await api.pause(); recording = current; } } catch (e) { error(e); } finally { busy = false; render(); } };
$('miniRecorder').onclick = () => api['widget-show']().catch(error);
$('stop').onclick = () => stop().catch(error);
$('transcriptVersion').onchange = () => { $('speakerFilter').value = 'all'; transcript(); };
$('search').oninput = () => { follow = false; replay.setFollow(false); transcript(); }; $('speakerFilter').onchange = () => { follow = false; replay.setFollow(false); transcript(); }; $('latest').onclick = () => { follow = true; $('search').value = ''; $('speakerFilter').value = 'all'; transcript(); replay.setFollow(true); };
$('transcript').addEventListener('wheel', () => { follow = false; }, { passive: true });
document.querySelectorAll('[data-view]').forEach(b => b.onclick = () => view(b.dataset.view)); document.querySelectorAll('[data-close]').forEach(b => b.onclick = () => $(b.dataset.close).close());
$('refresh').onclick = async () => { if (!current) return; try { await api.summary(current.id, 'live'); } catch (e) { error(e); } };
$('finalSummary').onclick = async () => { if (!current) return; try { await api.summary(current.id, 'final'); } catch (e) { error(e); } };
$('redoSpeakers').onclick = async () => { if (!current) return; try { await api.diarize(current.id); } catch (e) { error(e); } };
$('audioTrack').onchange = () => {
  const audio = $('player'), position = audio.currentTime, playing = !audio.paused, meetingId = current?.id;
  if (pendingTrackRestore) audio.removeEventListener('loadedmetadata', pendingTrackRestore);
  pendingTrackRestore = () => {
    pendingTrackRestore = null;
    if (current?.id !== meetingId) return;
    audio.currentTime = Math.min(position, Number.isFinite(audio.duration) ? audio.duration : position);
    replay.sync(true); if (playing) playAudio();
  };
  audio.addEventListener('loadedmetadata', pendingTrackRestore, { once: true }); render();
}; $('player').onerror = () => toast('该音轨不可用，请选择实际录制的音轨');
$('speakers').onclick = () => { if (!current) return; $('speakerList').replaceChildren(); for (const [id, name] of Object.entries(current.speakers)) { const row = element('div', 'speaker-edit'); const input = element('input'); input.value = name; input.maxLength = 60; input.setAttribute('aria-label', '人物名称'); const save = element('button', '', '保存'); save.onclick = async () => { try { current = await api.rename(current.id, id, input.value); render(); toast('人物名称已更新'); } catch (e) { error(e); } }; row.append(input, save); $('speakerList').append(row); } if (!$('speakerList').childElementCount) $('speakerList').append(element('p', 'muted', '尚未识别出人物，请等待足够语音。')); $('speakerDialog').showModal(); };
$('correctForm').onsubmit = async e => { e.preventDefault(); try { current = await api.correct(current.id, selectedSegment, $('correctSpeaker').value); $('correctDialog').close(); render(); } catch (err) { error(err); } };
$('importPackage').onclick = async () => {
  if (busy || recording) return;
  busy = true;
  $('importPackage').disabled = $('newMeeting').disabled = true;
  $('importPackage').textContent = '正在导入…';
  try {
    const id = await api['import-package']();
    if (!id) return;
    current = await api.read(id); partials = {};
    $('search').value = ''; $('speakerFilter').value = 'all'; $('transcriptVersion').value = 'final';
    view('live'); render();
    for (const key of ['summary', 'reportContent', 'transcript']) $(key).scrollTop = 0;
    await history(); toast('已导入本地，可离线复盘');
  } catch (e) { error(e); }
  finally {
    busy = false; $('importPackage').textContent = '导入会议包';
    $('importPackage').disabled = $('newMeeting').disabled = !!recording;
    render();
  }
};
$('export').onclick = () => { if (current) $('exportDialog').showModal(); }; document.querySelectorAll('[data-export]').forEach(b => b.onclick = async () => { try { const ok = await api.export(current.id, b.dataset.export); if (ok) { toast('导出完成'); $('exportDialog').close(); } } catch (e) { error(e); } });
$('settings').onclick = async () => { try { const cfg = await api.config(); $('configMessage').textContent = cfg.importMessage; $('postAsrEnabled').checked = !!cfg.postAsr?.enabled; $('postAsrUrl').value = cfg.postAsr?.baseUrl || 'https://dashscope.aliyuncs.com/api/v1'; $('asrUrl').value = cfg.asr.baseUrl; $('llmUrl').value = cfg.llm.baseUrl; $('llmModel').value = cfg.llm.model; $('asrKey').value = ''; $('llmKey').value = ''; $('asrKey').placeholder = cfg.asr.keySet ? '已保存 · 留空保持不变' : '请输入 Key'; $('llmKey').placeholder = cfg.llm.keySet ? '已保存 · 留空保持不变' : '请输入 Key'; $('modelStatus').textContent = '实时转写 + 会后云端分人，无需安装本地说话人模型'; $('settingsDialog').showModal(); } catch (e) { error(e); } };
$('settingsForm').onsubmit = async e => { e.preventDefault(); try { await api['save-config']({ postAsr: { enabled: $('postAsrEnabled').checked, baseUrl: $('postAsrUrl').value }, asr: { baseUrl: $('asrUrl').value, apiKey: $('asrKey').value }, llm: { baseUrl: $('llmUrl').value, model: $('llmModel').value, apiKey: $('llmKey').value } }); $('asrKey').value = ''; $('llmKey').value = ''; $('settingsDialog').close(); toast('设置已安全保存'); } catch (err) { error(err); } };
await history(); const cfg = await api.config(); if (!cfg.asr.keySet) toast('导入会议包可离线回放。实时转写请先配置 Fun-ASR');
window.addEventListener('unhandledrejection', e => { error(e.reason); });

window.addEventListener('error', event => { void api['client-log']({ message: event.message, stack: event.error?.stack }).catch(() => {}); });
$('openLogs').onclick = async () => { try { const result = await api['open-logs'](); if (result.loggingFailed) toast('日志写入失败，请检查磁盘空间或目录权限'); } catch (e) { error(e); } };

$('renameMeeting').onclick = () => { if (!current || busy) return; $('renameTitle').value = current.title; $('renameDialog').showModal(); };
$('renameForm').onsubmit = async event => {
  event.preventDefault(); if (!current || busy) return;
  busy = true; render();
  try { current = await api['rename-meeting'](current.id, $('renameTitle').value); if (recording?.id === current.id) recording = current; $('renameDialog').close(); await history(); }
  catch (e) { error(e); } finally { busy = false; render(); }
};
$('deleteMeeting').onclick = () => { if (!current || busy) return; $('deleteTitle').textContent = `将删除「${current.title}」`; $('deleteDialog').showModal(); };
$('confirmDelete').onclick = async () => {
  if (!current || busy) return;
  const id = current.id; busy = true; render(); $('confirmDelete').disabled = true;
  try {
    if (recording?.id === id) await stopCapture();
    // Do not call ordinary stop(): that path schedules final cloud processing.
    await api['delete-meeting'](id);
    if (recording?.id === id) recording = null;
    current = null; partials = {}; playbackMeetingId = null; replay.reset();
    $('player').pause(); $('player').removeAttribute('src'); $('player').load();
    $('deleteDialog').close(); view('live');
    $('meetingTitle').textContent = '把注意力留给讨论'; $('meetingMeta').textContent = '录音已删除，可开始新的会议';
    $('recordState').textContent = '就绪'; $('timer').textContent = '00:00';
    $('transcript').replaceChildren(element('div', 'empty', '点击新建会议开始录制。'));
    $('statusbar').replaceChildren(); $('notice').classList.add('hidden'); $('playback').classList.add('hidden');
    $('transcriptStatus').textContent = '等待会议开始'; $('summaryStatus').textContent = '每 2 分钟检查新内容';
    reviewLabels(false, null);
    summaryInto($('summary'), null); summaryInto($('reportContent'), null);
    for (const key of ['pause', 'stop', 'miniRecorder', 'renameMeeting', 'deleteMeeting']) $(key).disabled = true;
    $('newMeeting').disabled = false; await history(); toast('录音已删除，已停止本机后续处理');
  } catch (e) { if (recording?.id === id && !captures.length) { recording = null; current.state = 'deleting'; } error(e); }
  finally { busy = false; $('confirmDelete').disabled = false; render(); }
};
