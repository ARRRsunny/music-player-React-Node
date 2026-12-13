import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import WebSocket from 'ws';
import {
  startMusicPlayerServer,
  extractEmbeddedLyricsFromMetadata,
  db,
  INVITE_CODE,
} from '../server.js';
import { generateCalibrationChirp, detectChirpInWindow } from '../client/src/sync/dsp.js';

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

function connectSyncWs(port, cookie) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws/sync`, {
      headers: cookie ? { Cookie: cookie } : {},
    });
    const queue = [];
    const waiters = [];

    ws.on('message', (raw) => {
      const msg = JSON.parse(raw.toString());
      if (waiters.length > 0) {
        const idx = waiters.findIndex((w) => w.predicate(msg));
        if (idx !== -1) {
          const [w] = waiters.splice(idx, 1);
          w.resolve(msg);
          return;
        }
      }
      queue.push(msg);
    });

    ws.nextMsg = (predicate = () => true, timeoutMs = 5000) => {
      const qIdx = queue.findIndex(predicate);
      if (qIdx !== -1) {
        const [msg] = queue.splice(qIdx, 1);
        return Promise.resolve(msg);
      }
      return new Promise((res, rej) => {
        const timer = setTimeout(() => {
          const wIdx = waiters.findIndex((w) => w.resolve === wrappedResolve);
          if (wIdx !== -1) waiters.splice(wIdx, 1);
          rej(new Error('Timed out waiting for WebSocket message'));
        }, timeoutMs);
        const wrappedResolve = (m) => {
          clearTimeout(timer);
          res(m);
        };
        waiters.push({ predicate, resolve: wrappedResolve });
      });
    };

    ws.sendJson = (obj) => ws.send(JSON.stringify(obj));
    ws.once('open', () => resolve(ws));
    ws.once('error', reject);
  });
}

test('DSP chirp matched filter recovers sub-sample acoustic delay', () => {
  const fs = 48000;
  const chirp = generateCalibrationChirp(fs, 0.3, 250, 5500, 0.8);
  const rec = new Float32Array(fs);
  const trueMs = 128.6;
  const start = (trueMs / 1000) * fs;
  for (let i = 0; i < chirp.length - 1; i++) {
    const pos = start + i;
    const idx = Math.floor(pos);
    const frac = pos - idx;
    rec[idx] = (chirp[i] * (1 - frac) + chirp[i + 1] * frac) * 0.4;
  }
  const det = detectChirpInWindow(rec, fs, chirp);
  assert.equal(det.detected, true);
  assert.ok(Math.abs(det.offsetMs - trueMs) < 0.15, `Expected ${trueMs}, got ${det.offsetMs}`);
});

test('extractEmbeddedLyricsFromMetadata preserves synced LRC timestamps', () => {
  // Case 1: music-metadata v12 common.lyrics[].syncText + stripped .text
  const fromSyncText = extractEmbeddedLyricsFromMetadata({
    common: {
      lyrics: [
        {
          text: 'Line one\nLine two',
          syncText: [
            { timestamp: 0, text: 'Line one' },
            { timestamp: 12340, text: 'Line two' },
          ],
        },
      ],
    },
  });
  assert.equal(fromSyncText, '[00:00.00]Line one\n[00:12.34]Line two');

  // Case 2: raw Vorbis LYRICS native tag with LRC timestamps
  const fromNative = extractEmbeddedLyricsFromMetadata({
    common: { lyrics: [{ text: 'Stripped plain text' }] },
    native: {
      vorbis: [{ id: 'LYRICS', value: '[00:07.04]所以暫時將你眼睛閉了起來\n[00:13.39]黑暗之中漂浮我的期待' }],
    },
  });
  assert.ok(fromNative.includes('[00:07.04]所以暫時將你眼睛閉了起來'));
});

test('Account-scoped multi-device sync, single-port server, room isolation, and persisted calibration', async () => {
  const srv = await startMusicPlayerServer({
    host: '127.0.0.1',
    port: 0,
    useHttps: false,
  });

  const aliceUser = `alice_sync_${Date.now()}`;
  const bobUser = `bob_sync_${Date.now()}`;

  try {
    // 1. Unauthenticated WS upgrade must be rejected
    await assert.rejects(() => connectSyncWs(srv.port, ''), /401/);

    // 2. Sign up Alice (session 1 - Mac, remember_me: true) and log in Alice (session 2 - iPhone, remember_me: false)
    const aliceReg = await httpReq(
      srv.port,
      '/auth/signup',
      { method: 'POST', headers: { 'Content-Type': 'application/json' } },
      JSON.stringify({
        username: aliceUser,
        password: 'password1234',
        invite_code: INVITE_CODE,
        remember_me: true,
      })
    );
    assert.equal(aliceReg.status, 201);
    const aliceSetCookie1 = aliceReg.headers['set-cookie']?.[0] || '';
    assert.ok(/Expires=/i.test(aliceSetCookie1), 'remember_me: true should set persistent Expires cookie');
    const aliceCookie1 = extractCookie(aliceReg);

    const aliceLogin2 = await httpReq(
      srv.port,
      '/auth/login',
      { method: 'POST', headers: { 'Content-Type': 'application/json' } },
      JSON.stringify({
        username: aliceUser,
        password: 'password1234',
        remember_me: false,
      })
    );
    assert.equal(aliceLogin2.status, 200);
    const aliceSetCookie2 = aliceLogin2.headers['set-cookie']?.[0] || '';
    assert.ok(!/Expires=/i.test(aliceSetCookie2), 'remember_me: false should set browser-session cookie');
    const aliceCookie2 = extractCookie(aliceLogin2);

    // 3. Sign up Bob (separate account)
    const bobReg = await httpReq(
      srv.port,
      '/auth/signup',
      { method: 'POST', headers: { 'Content-Type': 'application/json' } },
      JSON.stringify({
        username: bobUser,
        password: 'password1234',
        invite_code: INVITE_CODE,
      })
    );
    assert.equal(bobReg.status, 201);
    const bobCookie = extractCookie(bobReg);

    // 4. Verify /sync/info returns QR & single active port
    const syncInfoRes = await httpReq(srv.port, '/sync/info', {
      headers: { Cookie: aliceCookie1 },
    });
    assert.equal(syncInfoRes.status, 200);
    const syncInfo = JSON.parse(syncInfoRes.body);
    assert.equal(syncInfo.username, aliceUser);
    assert.equal(syncInfo.protocol, 'http');
    assert.equal(syncInfo.port, srv.port);
    assert.ok(syncInfo.qrDataUrl.startsWith('data:image/png;base64,'));

    // 5. Connect Alice's Mac & iPhone + Bob's PC on the same single port
    const aliceMac = await connectSyncWs(srv.port, aliceCookie1);
    const aliceIphone = await connectSyncWs(srv.port, aliceCookie2);
    const bobPc = await connectSyncWs(srv.port, bobCookie);

    aliceMac.sendJson({
      type: 'hello',
      deviceId: 'alice-mac',
      name: 'Alice MacBook',
      platform: 'Mac',
      browser: 'Safari',
      joinedSync: true,
      audioReady: true,
    });
    await aliceMac.nextMsg((m) => m.type === 'welcome');

    aliceIphone.sendJson({
      type: 'hello',
      deviceId: 'alice-iphone',
      name: 'Alice iPhone',
      platform: 'iPhone',
      browser: 'Safari',
      joinedSync: true,
      audioReady: true,
      hasMic: true,
    });
    await aliceIphone.nextMsg((m) => m.type === 'welcome');

    bobPc.sendJson({
      type: 'hello',
      deviceId: 'bob-win',
      name: 'Bob Windows',
      platform: 'Windows',
      browser: 'Edge',
      joinedSync: true,
      audioReady: true,
    });
    await bobPc.nextMsg((m) => m.type === 'welcome');

    // Verify account isolation: Alice sees 2 devices, Bob sees only 1 device
    const aliceState = await aliceMac.nextMsg(
      (m) => m.type === 'state' && m.devices.length === 2
    );
    assert.deepEqual(
      aliceState.devices.map((d) => d.deviceId).sort(),
      ['alice-iphone', 'alice-mac']
    );

    const bobState = await bobPc.nextMsg((m) => m.type === 'state');
    assert.deepEqual(
      bobState.devices.map((d) => d.deviceId),
      ['bob-win']
    );

    // 6. Auto-calibration in Alice's account room
    aliceMac.sendJson({
      type: 'cal:start',
      micDeviceId: 'alice-iphone',
      speakerIds: ['alice-mac', 'alice-iphone'],
      passes: 1,
      levelMatch: true,
    });

    const prepMic = await aliceIphone.nextMsg((m) => m.type === 'cal:prepare_mic');
    aliceIphone.sendJson({ type: 'cal:mic_ready', calibrationId: prepMic.calibrationId });

    const macSlots = await aliceMac.nextMsg((m) => m.type === 'cal:play_slots');
    assert.equal(macSlots.slots.length, 1);

    const finishMic = await aliceIphone.nextMsg((m) => m.type === 'cal:finish_mic', 6000);
    aliceIphone.sendJson({
      type: 'cal:mic_results',
      calibrationId: finishMic.calibrationId,
      measurements: [
        { slotIndex: 0, deviceId: 'alice-mac', passIndex: 0, arrivalMs: 75, snrDb: 22, peakCorr: 0.92, rmsLevel: 0.2 },
        { slotIndex: 1, deviceId: 'alice-iphone', passIndex: 0, arrivalMs: 20, snrDb: 25, peakCorr: 0.95, rmsLevel: 0.1 },
      ],
    });

    const calDone = await aliceMac.nextMsg((m) => m.type === 'cal:complete');
    assert.equal(calDone.solution.ok, true);
    assert.equal(calDone.solution.spreadMs, 55);

    // 7. Duplicate tab with same deviceId closes old tab with code 4001 (no reconnect fighting)
    const oldCloseCodePromise = new Promise((resolve) => {
      aliceIphone.once('close', (code) => resolve(code));
    });
    const aliceIphone2 = await connectSyncWs(srv.port, aliceCookie2);
    aliceIphone2.sendJson({
      type: 'hello',
      deviceId: 'alice-iphone',
      name: 'Alice iPhone',
      platform: 'iPhone',
      browser: 'Safari',
      joinedSync: true,
      audioReady: true,
    });
    const oldCloseCode = await oldCloseCodePromise;
    assert.equal(oldCloseCode, 4001);
    const reconnectedState = await aliceIphone2.nextMsg(
      (m) =>
        m.type === 'state' &&
        m.devices.some((d) => d.deviceId === 'alice-iphone' && d.autoDelayMs === 55)
    );
    const restoredIphone = reconnectedState.devices.find((d) => d.deviceId === 'alice-iphone');
    assert.equal(restoredIphone.autoDelayMs, 55);

    // 8. Per-device song load status propagation across same-account devices
    aliceIphone2.sendJson({
      type: 'device:update',
      patch: { loadStatus: 'loaded', loadedSongId: 0 },
    });
    const loadState = await aliceMac.nextMsg(
      (m) =>
        m.type === 'state' &&
        m.devices.some(
          (d) =>
            d.deviceId === 'alice-iphone' &&
            d.loadStatus === 'loaded' &&
            d.loadedSongId === 0
        )
    );
    const loadedIphone = loadState.devices.find((d) => d.deviceId === 'alice-iphone');
    assert.equal(loadedIphone.loadStatus, 'loaded');
    assert.equal(loadedIphone.loadedSongId, 0);

    // 9. Synchronized test signal mode across Alice's account
    aliceMac.sendJson({
      type: 'sync:transport',
      action: 'setTestMode',
      testMode: 'click',
    });
    const iphoneTransport = await aliceIphone2.nextMsg(
      (m) => m.type === 'sync:transport' && m.transport.testMode === 'click'
    );
    assert.equal(iphoneTransport.transport.status, 'playing');
    assert.ok(iphoneTransport.transport.startServerTimeMs > iphoneTransport.serverTimeMs);

    aliceMac.close();
    aliceIphone2.close();
    bobPc.close();
  } finally {
    db.prepare('DELETE FROM users WHERE username IN (?, ?)').run(aliceUser, bobUser);
    await srv.close();
  }
});
