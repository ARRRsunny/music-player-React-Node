import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import https from 'node:https';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const APP_ROOT = path.resolve(path.dirname(__filename), '..');

function runAdminCli(payload) {
  return new Promise((resolve, reject) => {
    const proc = spawn(process.execPath, ['sync/adminCli.js'], {
      cwd: APP_ROOT,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const out = [];
    const err = [];
    proc.stdout.on('data', (c) => out.push(c));
    proc.stderr.on('data', (c) => err.push(c));
    proc.on('error', reject);
    proc.on('close', () => {
      const text = Buffer.concat(out).toString('utf8').trim();
      try {
        resolve(JSON.parse(text));
      } catch {
        reject(new Error(`Invalid JSON from adminCli: ${text} / ${Buffer.concat(err).toString('utf8')}`));
      }
    });
    proc.stdin.end(JSON.stringify(payload));
  });
}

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

test('Server Panel source, build script, and optional compiled .exe are valid', () => {
  assert.ok(fs.existsSync(path.join(APP_ROOT, 'panel', 'ServerPanel.cs')));
  assert.ok(fs.existsSync(path.join(APP_ROOT, 'panel', 'build-panel.ps1')));

  const exePath = path.join(APP_ROOT, 'MusicPlayerServerPanel.exe');
  if (fs.existsSync(exePath)) {
    const buf = fs.readFileSync(exePath);
    assert.ok(buf.length > 10000, 'Executable should be non-trivial size');
    assert.equal(buf[0], 0x4d); // 'M'
    assert.equal(buf[1], 0x5a); // 'Z'
  }
});

test('Offline adminCli creates, lists, resets password, and deletes user cleanly', async () => {
  const uname = `panel_cli_${Date.now()}`;
  const created = await runAdminCli({
    action: 'create-user',
    username: uname,
    password: 'initialPassword1',
  });
  assert.equal(created.ok, true);
  assert.equal(created.username, uname);

  try {
    const listed = await runAdminCli({ action: 'list-users' });
    assert.equal(listed.ok, true);
    assert.ok(listed.users.some((u) => u.id === created.id && u.username === uname));

    const reset = await runAdminCli({
      action: 'reset-password',
      id: created.id,
      password: 'updatedPassword2',
    });
    assert.equal(reset.ok, true);
  } finally {
    const del = await runAdminCli({ action: 'delete-user', id: created.id });
    assert.equal(del.ok, true);
  }
});

test('Live loopback Admin API requires token and manages server & users', async () => {
  const token = 'test-admin-token-' + Date.now();
  const port = 18080 + Math.floor(Math.random() * 1000);
  const uname = `panel_live_${Date.now()}`;

  const proc = spawn(process.execPath, ['server.js'], {
    cwd: APP_ROOT,
    env: {
      ...process.env,
      MUSIC_PLAYER_HOST: '127.0.0.1',
      MUSIC_PLAYER_PORT: String(port),
      MUSIC_PLAYER_HTTPS: 'false',
      MUSIC_PLAYER_AUTO_OPEN: 'false',
      MUSIC_PLAYER_ADMIN_TOKEN: token,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  // Wait for server listening log
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Server start timed out')), 12000);
    proc.stdout.on('data', (chunk) => {
      if (chunk.toString('utf8').includes('Music Server Listening:')) {
        clearTimeout(timer);
        resolve();
      }
    });
    proc.once('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`Server exited early with code ${code}`));
    });
  });

  try {
    // Unauthorized without token
    const noAuth = await httpReq(port, '/admin/api/status');
    assert.equal(noAuth.status, 401);

    // Authorized status
    const stRes = await httpReq(port, '/admin/api/status', {
      headers: { 'X-Admin-Token': token },
    });
    assert.equal(stRes.status, 200);
    const st = JSON.parse(stRes.body);
    assert.equal(st.running, true);
    assert.equal(st.port, port);

    // Create, verify login with new user, reset password, delete
    const createRes = await httpReq(
      port,
      '/admin/api/users',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Admin-Token': token },
      },
      JSON.stringify({ username: uname, password: 'password1234' })
    );
    assert.equal(createRes.status, 201);
    const created = JSON.parse(createRes.body);

    const loginRes = await httpReq(
      port,
      '/auth/login',
      { method: 'POST', headers: { 'Content-Type': 'application/json' } },
      JSON.stringify({ username: uname, password: 'password1234' })
    );
    assert.equal(loginRes.status, 200);

    const resetRes = await httpReq(
      port,
      `/admin/api/users/${created.id}/password`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Admin-Token': token },
      },
      JSON.stringify({ password: 'newPassword5678' })
    );
    assert.equal(resetRes.status, 200);

    const delRes = await httpReq(port, `/admin/api/users/${created.id}`, {
      method: 'DELETE',
      headers: { 'X-Admin-Token': token },
    });
    assert.equal(delRes.status, 200);

    // Graceful shutdown via Admin API
    const shutRes = await httpReq(port, '/admin/api/shutdown', {
      method: 'POST',
      headers: { 'X-Admin-Token': token },
    });
    assert.equal(shutRes.status, 200);
  } finally {
    await new Promise((resolve) => {
      if (proc.exitCode !== null) return resolve();
      const t = setTimeout(() => {
        try {
          proc.kill();
        } catch {}
        resolve();
      }, 2000);
      proc.once('exit', () => {
        clearTimeout(t);
        resolve();
      });
    });
  }
});

test('Single-port HTTPS mode handles HTTPS requests and auto-redirects plain HTTP to HTTPS', async () => {
  const token = 'https-admin-token-' + Date.now();
  const port = 19080 + Math.floor(Math.random() * 1000);

  const proc = spawn(process.execPath, ['server.js'], {
    cwd: APP_ROOT,
    env: {
      ...process.env,
      MUSIC_PLAYER_HOST: '127.0.0.1',
      MUSIC_PLAYER_PORT: String(port),
      MUSIC_PLAYER_HTTPS: 'true',
      MUSIC_PLAYER_AUTO_OPEN: 'false',
      MUSIC_PLAYER_ADMIN_TOKEN: token,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('HTTPS server start timed out')), 12000);
    proc.stdout.on('data', (chunk) => {
      if (chunk.toString('utf8').includes('Music Server Listening:')) {
        clearTimeout(timer);
        resolve();
      }
    });
    proc.once('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`HTTPS server exited early with code ${code}`));
    });
  });

  try {
    // 1. Plain HTTP to the HTTPS port should 302 redirect to https:// instead of dropping connection
    const plainRes = await httpReq(port, '/');
    assert.equal(plainRes.status, 302);
    assert.ok(plainRes.headers.location.startsWith('https://'));

    // 2. HTTPS request to the same single port succeeds
    const httpsRes = await new Promise((resolve, reject) => {
      const req = https.request(
        {
          hostname: '127.0.0.1',
          port,
          path: '/admin/api/status',
          method: 'GET',
          headers: { 'X-Admin-Token': token },
          rejectUnauthorized: false,
        },
        (res) => {
          const chunks = [];
          res.on('data', (c) => chunks.push(c));
          res.on('end', () =>
            resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString('utf8') })
          );
        }
      );
      req.on('error', reject);
      req.end();
    });
    assert.equal(httpsRes.status, 200);
    const data = JSON.parse(httpsRes.body);
    assert.equal(data.protocol, 'https');
    assert.equal(data.port, port);
  } finally {
    try {
      proc.kill();
    } catch {}
    await new Promise((resolve) => {
      if (proc.exitCode !== null) return resolve();
      proc.once('exit', resolve);
      setTimeout(resolve, 1500);
    });
  }
});
