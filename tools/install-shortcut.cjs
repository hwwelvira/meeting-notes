const { app, shell } = require('electron');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
app.setPath('userData', path.join(root, 'tmp', 'shortcut-profile'));
app.whenReady().then(() => {
  const ok = shell.writeShortcutLink(path.join(app.getPath('desktop'), '会议手记.lnk'), 'create', {
    target: process.execPath, args: `"${root}"`, cwd: root,
    description: '会议录音、实时转写、说话人区分和 AI 总结',
    icon: path.join(root, 'app', 'assets', 'meeting-record.ico'), iconIndex: 0,
    appUserModelId: 'MeetingRecord.Desktop'
  });
  app.exit(ok ? 0 : 1);
}).catch(() => app.exit(1));
