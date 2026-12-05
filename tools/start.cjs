const { spawn } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');
let executable;
try { executable = require('electron'); } catch {}
if (!executable || !fs.existsSync(executable)) throw new Error('Please run npm install before starting the app.');
const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
const child = spawn(executable, [path.resolve(__dirname, '..'), ...process.argv.slice(2)], { stdio: 'inherit', env, windowsHide: true });
child.on('error', error => { console.error(error.message); process.exitCode = 1; });
child.on('exit', code => { process.exitCode = code || 0; });
