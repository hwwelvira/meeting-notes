const test = require('node:test'); const assert = require('node:assert/strict');
const { levelOf } = require('../app/widget.cjs');
test('widget waveform measures actual audio, silence and invalid samples', () => {
 assert.equal(levelOf(new Float32Array(1600).buffer),0);
 assert.ok(levelOf(new Float32Array(1600).fill(.1).buffer)>.49);
 assert.equal(levelOf(new Float32Array([NaN,Infinity]).buffer),0);
});
