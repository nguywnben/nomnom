import assert from 'node:assert/strict';
import test from 'node:test';

import {
  createUploadGate,
  detectImageType,
  validateImageBuffer,
} from './imageUpload.js';

const JPEG_BYTES = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46]);
const PNG_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00]);
const WEBP_BYTES = Buffer.concat([
  Buffer.from('RIFF', 'ascii'),
  Buffer.from([0x10, 0x00, 0x00, 0x00]),
  Buffer.from('WEBPVP8 ', 'ascii'),
]);
const HTML_BYTES = Buffer.from('<!doctype html><html><body>x</body></html>', 'utf8');
const SVG_BYTES = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>1</script></svg>', 'utf8');

test('detectImageType identifies jpeg, png and webp magic bytes', () => {
  assert.equal(detectImageType(JPEG_BYTES), 'jpeg');
  assert.equal(detectImageType(PNG_BYTES), 'png');
  assert.equal(detectImageType(WEBP_BYTES), 'webp');
  assert.equal(detectImageType(HTML_BYTES), null);
  assert.equal(detectImageType(SVG_BYTES), null);
  assert.equal(detectImageType(Buffer.alloc(0)), null);
  assert.equal(detectImageType(null), null);
});

test('validateImageBuffer accepts matching mime and magic bytes', () => {
  assert.deepEqual(
    validateImageBuffer({ buffer: JPEG_BYTES, mimetype: 'image/jpeg' }),
    { ok: true, type: 'jpeg', mimetype: 'image/jpeg' },
  );
  assert.equal(validateImageBuffer({ buffer: PNG_BYTES, mimetype: 'image/png' }).ok, true);
  assert.equal(validateImageBuffer({ buffer: WEBP_BYTES, mimetype: 'image/webp' }).ok, true);
});

test('validateImageBuffer rejects spoofed mime types with 400-able errors', () => {
  for (const buffer of [HTML_BYTES, SVG_BYTES]) {
    const result = validateImageBuffer({ buffer, mimetype: 'image/jpeg' });
    assert.equal(result.ok, false);
    assert.equal(result.status, 400);
  }
  // Real PNG bytes mislabeled as jpeg are also a mismatch.
  assert.equal(validateImageBuffer({ buffer: PNG_BYTES, mimetype: 'image/jpeg' }).ok, false);
  assert.equal(validateImageBuffer({ buffer: JPEG_BYTES, mimetype: 'image/gif' }).ok, false);
  assert.equal(validateImageBuffer({ buffer: Buffer.alloc(0), mimetype: 'image/jpeg' }).ok, false);
});

test('upload gate caps concurrent uploads and releases after completion', async () => {
  const gate = createUploadGate(2);
  let releaseFirst;
  let releaseSecond;
  const first = gate.run(() => new Promise((resolve) => { releaseFirst = resolve; }));
  const second = gate.run(() => new Promise((resolve) => { releaseSecond = resolve; }));
  assert.equal(gate.inFlight(), 2);

  await assert.rejects(
    gate.run(async () => 'should not run'),
    (error) => error.status === 429 && error.code === 'UPLOAD_CONCURRENCY_LIMIT',
  );
  assert.equal(gate.inFlight(), 2);

  releaseFirst('one');
  assert.equal(await first, 'one');
  releaseSecond('two');
  assert.equal(await second, 'two');
  assert.equal(gate.inFlight(), 0);
  assert.equal(await gate.run(async () => 'again'), 'again');
});
