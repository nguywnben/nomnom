import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const vercelConfig = JSON.parse(
  readFileSync(new URL('../../vercel.json', import.meta.url), 'utf8'),
);

function spaHeaders() {
  const entry = (vercelConfig.headers ?? []).find((item) => item.source === '/(.*)');
  assert.ok(entry, 'vercel.json must set security headers on /(.*)');
  const byKey = new Map(
    entry.headers.map(({ key, value }) => [key.toLowerCase(), value]),
  );
  return byKey;
}

test('vercel.json sets SPA security headers on every path', () => {
  const headers = spaHeaders();
  assert.equal(headers.get('x-content-type-options'), 'nosniff');
  assert.equal(headers.get('x-frame-options'), 'DENY');
  assert.match(headers.get('referrer-policy'), /strict-origin-when-cross-origin/);
  assert.match(headers.get('permissions-policy'), /camera=\(\)/);
  assert.match(headers.get('strict-transport-security'), /max-age=31536000/);
  assert.match(headers.get('strict-transport-security'), /includeSubDomains/);
});

test('vercel.json SPA CSP defaults to self and blocks framing', () => {
  const csp = spaHeaders().get('content-security-policy');
  assert.ok(csp, 'SPA Content-Security-Policy is required');
  assert.match(csp, /default-src 'self'/);
  assert.match(csp, /frame-ancestors 'none'/);
  assert.match(csp, /object-src 'none'/);
  assert.doesNotMatch(csp, /script-src[^;]*\*[^;]*/);
});
