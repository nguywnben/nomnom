import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const swSource = readFileSync(new URL('../../public/sw.js', import.meta.url), 'utf8');

test('service worker uses the v2 shell cache', () => {
  assert.match(swSource, /nomnom-shell-v2/);
});

test('service worker never caches /api/ responses', () => {
  assert.match(swSource, /pathname\.startsWith\(['"]\/api\/['"]\)/);
});
