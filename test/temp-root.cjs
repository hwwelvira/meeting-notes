// Keep synthetic test data and child-browser temporary profiles beside the project.
// Never use the application's data/ or runtime/ directories for tests.
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '../artifacts/test-tmp');
fs.mkdirSync(root, { recursive: true });
for (const key of ['TEMP', 'TMP', 'TMPDIR']) process.env[key] = root;
module.exports = { tmpdir: () => root };
