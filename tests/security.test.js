import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import WebSocket from 'ws';
import { startMusicPlayerServer, db, INVITE_CODE } from '../server.js';

function httpReq(port, reqPath, options = {}, body = null) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        path: reqPath,
        method: options.method || 'GET',
        headers: options.headers || {},
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          resolve({
            status: res.statusCode,
            headers: res.headers,
            body: Buffer.concat(chunks).toString('utf8'),
          });
        });
      }
    );
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

function extractCookie(res) {
  const raw = res.headers['set-cookie'];
  if (!raw || !raw.length) return '';
  return raw[0].split(';')[0];
}

test('Security headers, CSP, session rotation, CSRF, CSWSH, and input limits', async () => {
  const srv = await startMusicPlayerServer({ host: '127.0.0.1', port: 0, useHttps: false });
  const uname = `sec_user_${Date.now()}`;

  try {
    // 1. Security headers & strict CSP (no unsafe-inline in script-src, no X-Powered-By)
    const meRes = await httpReq(srv.port, '/auth/me');
    assert.equal(meRes.headers['x-powered-by'], undefined);
    assert.equal(meRes.headers['x-content-type-options'], 'nosniff');
    assert.equal(meRes.headers['x-frame-options'], 'DENY');
    assert.equal(meRes.headers['cross-origin-opener-policy'], 'same-origin');
    const csp = meRes.headers['content-security-policy'] || '';
    assert.ok(csp.includes("script-src 'self';"), `Expected strict script-src in CSP: ${csp}`);
    assert.ok(csp.includes("object-src 'none';"));

    // 2. Reject invalid username characters and huge JSON payloads
    const badUserRes = await httpReq(
      srv.port,
      '/auth/signup',
      { method: 'POST', headers: { 'Content-Type': 'application/json' } },
      JSON.stringify({
        username: '<script>alert(1)</script>',
        password: 'password1234',
        invite_code: INVITE_CODE,
      })
    );
    assert.equal(badUserRes.status, 400);

    const hugeBody = JSON.stringify({ username: 'abc', password: 'x'.repeat(20000) });
    const hugeRes = await httpReq(
      srv.port,
      '/auth/login',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(hugeBody),
        },
      },
      hugeBody
    );
    assert.equal(hugeRes.status, 413);

    // 3. Signup -> cookie uses custom name mp.sid, login rotates session ID (prevents session fixation)
    const signupRes = await httpReq(
      srv.port,
      '/auth/signup',
      { method: 'POST', headers: { 'Content-Type': 'application/json' } },
      JSON.stringify({
        username: uname,
        password: 'password1234',
        invite_code: INVITE_CODE,
      })
    );
    assert.equal(signupRes.status, 201);
    const cookie1 = extractCookie(signupRes);
    assert.ok(cookie1.startsWith('mp.sid='), `Expected custom cookie mp.sid, got ${cookie1}`);

    const loginRes = await httpReq(
      srv.port,
      '/auth/login',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookie1 },
      },
      JSON.stringify({ username: uname, password: 'password1234' })
    );
    assert.equal(loginRes.status, 200);
    const cookie2 = extractCookie(loginRes);
    assert.ok(cookie2.startsWith('mp.sid='));
    assert.notEqual(cookie2, cookie1, 'Login must regenerate session ID to prevent session fixation');

    // 4. CSRF token enforced on mutating endpoints
    const noCsrfRes = await httpReq(
      srv.port,
      '/playlists',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookie2 },
      },
      JSON.stringify({ name: 'ShouldFail' })
    );
    assert.equal(noCsrfRes.status, 403);

    // 5. Cross-Site WebSocket Hijacking (foreign Origin header) blocked with 403
    await assert.rejects(
      () =>
        new Promise((resolve, reject) => {
          const ws = new WebSocket(`ws://127.0.0.1:${srv.port}/ws/sync`, {
            headers: { Cookie: cookie2, Origin: 'https://evil.example' },
          });
          ws.once('open', () => {
            ws.close();
            resolve();
          });
          ws.once('error', reject);
        }),
      /403/
    );
  } finally {
    db.prepare('DELETE FROM sessions WHERE user_id IN (SELECT id FROM users WHERE username = ?)').run(uname);
    db.prepare('DELETE FROM users WHERE username = ?').run(uname);
    await srv.close();
  }
});

test('Single-port HTTPS redirect blocks Host header injection and protocol-relative open redirects', async () => {
  const srv = await startMusicPlayerServer({ host: '127.0.0.1', port: 0, useHttps: true });
  try {
    const res = await httpReq(srv.port, '//evil.com/steal', {
      headers: { Host: 'evil.com' },
    });
    assert.equal(res.status, 302);
    const loc = res.headers.location || '';
    assert.ok(
      loc.startsWith(`https://127.0.0.1:${srv.port}/`),
      `Redirect must stay on trusted local host, got: ${loc}`
    );
    assert.ok(!loc.startsWith('https://evil.com'), `Must never redirect to untrusted Host: ${loc}`);
  } finally {
    await srv.close();
  }
});
