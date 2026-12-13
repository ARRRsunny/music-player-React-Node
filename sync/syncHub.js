import crypto from 'crypto';
import { performance } from 'perf_hooks';
import { WebSocketServer } from 'ws';
import { solveCalibration } from './calibration.js';

export function serverClockMs() {
  return performance.now();
}

export function createSyncHub({ db, sessionMiddleware, getSongById, allowedOrigins = [] }) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS sync_device_calibrations (
      user_id INTEGER NOT NULL,
      device_id TEXT NOT NULL,
      device_name TEXT,
      auto_delay_ms REAL NOT NULL DEFAULT 0,
      manual_delay_ms REAL NOT NULL DEFAULT 0,
      auto_gain REAL NOT NULL DEFAULT 1,
      gain REAL NOT NULL DEFAULT 1,
      channel_mode TEXT NOT NULL DEFAULT 'stereo',
      polarity INTEGER NOT NULL DEFAULT 1,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (user_id, device_id),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );
  `);

  const stmtLoadCal = db.prepare(`
    SELECT device_name, auto_delay_ms, manual_delay_ms, auto_gain, gain, channel_mode, polarity
    FROM sync_device_calibrations
    WHERE user_id = ? AND device_id = ?
  `);

  const stmtSaveCal = db.prepare(`
    INSERT INTO sync_device_calibrations
      (user_id, device_id, device_name, auto_delay_ms, manual_delay_ms, auto_gain, gain, channel_mode, polarity, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
    ON CONFLICT(user_id, device_id) DO UPDATE SET
      device_name = excluded.device_name,
      auto_delay_ms = excluded.auto_delay_ms,
      manual_delay_ms = excluded.manual_delay_ms,
      auto_gain = excluded.auto_gain,
      gain = excluded.gain,
      channel_mode = excluded.channel_mode,
      polarity = excluded.polarity,
      updated_at = CURRENT_TIMESTAMP
  `);

  // One isolated room per logged-in user account (userId -> room)
  const rooms = new Map();
  const MAX_DEVICES_PER_USER = 16;
  const MAX_WS_MSGS_PER_SEC = 80;
  const wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });

  function getOrCreateRoom(userId, username) {
    let room = rooms.get(userId);
    if (!room) {
      room = {
        userId,
        username,
        devices: new Map(), // deviceId -> device state
        transport: {
          epoch: 0,
          status: 'stopped', // 'stopped' | 'playing' | 'paused'
          songId: null,
          testMode: 'none', // 'none' | 'click' | 'pink'
          positionSec: 0,
          startServerTimeMs: 0,
          speed: 1,
          playbackMode: 'queue',
          leaderDeviceId: null,
          updatedAtServerMs: serverClockMs(),
        },
        activeCalibration: null,
        calFinishTimer: null,
        calTimeoutTimer: null,
      };
      rooms.set(userId, room);
    } else if (username) {
      room.username = username;
    }
    return room;
  }

  function persistDeviceCalibration(userId, device) {
    try {
      stmtSaveCal.run(
        userId,
        device.deviceId,
        device.name,
        device.autoDelayMs,
        device.manualDelayMs,
        device.autoGain,
        device.gain,
        device.channelMode,
        device.polarity
      );
    } catch (err) {
      console.warn('Failed to persist sync calibration:', err.message);
    }
  }

  function getPublicDeviceList(room) {
    return Array.from(room.devices.values())
      .filter((d) => d.connected)
      .map((d) => ({
        deviceId: d.deviceId,
        name: d.name,
        platform: d.platform,
        browser: d.browser,
        connected: d.connected,
        joinedSync: d.joinedSync,
        audioReady: d.audioReady,
        hasMic: d.hasMic,
        loadStatus: d.loadStatus || 'idle',
        loadedSongId: d.loadedSongId ?? null,
        rttMs: d.rttMs,
        clockOffsetMs: d.clockOffsetMs,
        autoDelayMs: d.autoDelayMs,
        manualDelayMs: d.manualDelayMs,
        totalDelayMs: Number((d.autoDelayMs + d.manualDelayMs).toFixed(2)),
        gain: d.gain,
        autoGain: d.autoGain,
        channelMode: d.channelMode,
        polarity: d.polarity,
        muted: d.muted,
        solo: d.solo,
        lastCalibration: d.lastCalibration || null,
      }));
  }

  function broadcast(room, message, excludeDeviceId = null) {
    const raw = JSON.stringify(message);
    for (const d of room.devices.values()) {
      if (d.connected && d.ws && d.ws.readyState === 1 && d.deviceId !== excludeDeviceId) {
        d.ws.send(raw);
      }
    }
  }

  function sendToDevice(room, deviceId, message) {
    const d = room.devices.get(deviceId);
    if (d && d.connected && d.ws && d.ws.readyState === 1) {
      d.ws.send(JSON.stringify(message));
      return true;
    }
    return false;
  }

  function broadcastState(room) {
    broadcast(room, {
      type: 'state',
      serverTimeMs: serverClockMs(),
      username: room.username,
      devices: getPublicDeviceList(room),
      transport: room.transport,
      calibration: room.activeCalibration
        ? {
            id: room.activeCalibration.id,
            status: room.activeCalibration.status,
            micDeviceId: room.activeCalibration.micDeviceId,
            speakerIds: room.activeCalibration.speakerIds,
            passes: room.activeCalibration.passes,
            levelMatch: room.activeCalibration.levelMatch,
            slots: room.activeCalibration.slots,
            startedAtServerMs: room.activeCalibration.startedAtServerMs,
          }
        : null,
    });
  }

  function clearRoomCalTimers(room) {
    if (room.calFinishTimer) {
      clearTimeout(room.calFinishTimer);
      room.calFinishTimer = null;
    }
    if (room.calTimeoutTimer) {
      clearTimeout(room.calTimeoutTimer);
      room.calTimeoutTimer = null;
    }
  }

  function abortCalibration(room, reason) {
    if (!room.activeCalibration) return;
    clearRoomCalTimers(room);
    const micId = room.activeCalibration.micDeviceId;
    room.activeCalibration = null;
    sendToDevice(room, micId, { type: 'cal:abort', reason });
    broadcast(room, { type: 'cal:aborted', reason });
    broadcastState(room);
  }

  function beginCalibrationSchedule(room) {
    const cal = room.activeCalibration;
    if (!cal || cal.status !== 'waiting_mic') return;
    clearTimeout(room.calTimeoutTimer);

    const chirpDurationMs = 300;
    const slotSpacingMs = 1200;
    const leadInMs = 850;
    const baseTimeMs = serverClockMs() + leadInMs;

    const slots = [];
    let index = 0;
    for (const speakerId of cal.speakerIds) {
      for (let passIndex = 0; passIndex < cal.passes; passIndex++) {
        slots.push({
          slotIndex: index,
          deviceId: speakerId,
          passIndex,
          scheduledServerTimeMs: baseTimeMs + index * slotSpacingMs,
          chirpDurationMs,
        });
        index++;
      }
    }

    cal.slots = slots;
    cal.status = 'running';

    for (const speakerId of cal.speakerIds) {
      const speakerSlots = slots.filter((s) => s.deviceId === speakerId);
      sendToDevice(room, speakerId, {
        type: 'cal:play_slots',
        calibrationId: cal.id,
        slots: speakerSlots,
      });
    }

    broadcast(room, {
      type: 'cal:scheduled',
      calibrationId: cal.id,
      micDeviceId: cal.micDeviceId,
      slots,
      chirpDurationMs,
    });
    broadcastState(room);

    const lastSlot = slots[slots.length - 1];
    const finishDelayMs = Math.max(
      500,
      lastSlot.scheduledServerTimeMs + chirpDurationMs + 750 - serverClockMs()
    );

    room.calFinishTimer = setTimeout(() => {
      if (!room.activeCalibration) return;
      room.activeCalibration.status = 'analyzing';
      broadcastState(room);
      sendToDevice(room, room.activeCalibration.micDeviceId, {
        type: 'cal:finish_mic',
        calibrationId: room.activeCalibration.id,
        slots: room.activeCalibration.slots,
      });

      room.calTimeoutTimer = setTimeout(() => {
        if (room.activeCalibration && room.activeCalibration.status === 'analyzing') {
          abortCalibration(room, 'Microphone device timed out while analyzing recordings.');
        }
      }, 12000);
    }, finishDelayMs);
  }

  function ensureLeader(room) {
    const joined = Array.from(room.devices.values()).filter((d) => d.connected && d.joinedSync);
    if (!joined.length) {
      room.transport.leaderDeviceId = null;
      return;
    }
    if (!joined.some((d) => d.deviceId === room.transport.leaderDeviceId)) {
      room.transport.leaderDeviceId = joined[0].deviceId;
    }
  }

  wss.on('connection', (ws) => {
    const userId = ws.userId;
    const username = ws.username;
    const sessionId = ws.sessionId;
    const room = getOrCreateRoom(userId, username);
    let myDeviceId = null;
    let msgWindowStart = serverClockMs();
    let msgWindowCount = 0;

    ws.on('message', async (rawData) => {
      const recvTimeMs = serverClockMs();
      if (recvTimeMs - msgWindowStart > 1000) {
        msgWindowStart = recvTimeMs;
        msgWindowCount = 0;
      }
      msgWindowCount += 1;
      if (msgWindowCount > MAX_WS_MSGS_PER_SEC) {
        try {
          ws.close(1008, 'Rate limit exceeded');
        } catch {
          // ignore
        }
        return;
      }

      let msg;
      try {
        msg = JSON.parse(rawData.toString());
      } catch {
        return;
      }
      if (!msg || typeof msg !== 'object') return;

      if (msg.type === 'ping') {
        ws.send(
          JSON.stringify({
            type: 'pong',
            seq: msg.seq,
            clientSendTime: msg.clientSendTime,
            serverRecvTime: recvTimeMs,
            serverSendTime: serverClockMs(),
          })
        );
        return;
      }

      if (msg.type === 'hello') {
        const deviceId = String(msg.deviceId || crypto.randomUUID())
          .replace(/[^a-zA-Z0-9._-]/g, '')
          .slice(0, 64) || crypto.randomUUID();
        myDeviceId = deviceId;

        const existing = room.devices.get(deviceId);
        if (!existing) {
          const activeCount = Array.from(room.devices.values()).filter((d) => d.connected).length;
          if (activeCount >= MAX_DEVICES_PER_USER) {
            try {
              ws.close(1008, 'Maximum connected devices reached for this account');
            } catch {
              // ignore
            }
            return;
          }
        }
        if (existing && existing.ws && existing.ws !== ws) {
          try {
            existing.ws.close(4001, 'Replaced by newer tab');
          } catch {
            // ignore
          }
        }

        const saved = stmtLoadCal.get(userId, deviceId);
        const initialLoadStatus = ['idle', 'loading', 'loaded', 'error'].includes(msg.loadStatus)
          ? msg.loadStatus
          : existing
          ? existing.loadStatus
          : 'idle';
        const initialLoadedSongId =
          msg.loadedSongId === null || Number.isInteger(msg.loadedSongId)
            ? msg.loadedSongId
            : existing
            ? existing.loadedSongId
            : null;
        const device = {
          deviceId,
          name: String(msg.name || saved?.device_name || 'Device').slice(0, 48),
          platform: String(msg.platform || 'Unknown'),
          browser: String(msg.browser || 'Browser'),
          connected: true,
          joinedSync: Boolean(msg.joinedSync ?? existing?.joinedSync ?? false),
          audioReady: Boolean(msg.audioReady),
          hasMic: Boolean(msg.hasMic),
          loadStatus: initialLoadStatus,
          loadedSongId: initialLoadedSongId,
          rttMs: existing ? existing.rttMs : 0,
          clockOffsetMs: existing ? existing.clockOffsetMs : 0,
          autoDelayMs: existing ? existing.autoDelayMs : Number(saved?.auto_delay_ms || 0),
          manualDelayMs: existing ? existing.manualDelayMs : Number(saved?.manual_delay_ms || 0),
          autoGain: existing ? existing.autoGain : Number(saved?.auto_gain || 1),
          gain: existing ? existing.gain : Number(saved?.gain ?? 1),
          channelMode: existing ? existing.channelMode : saved?.channel_mode || 'stereo',
          polarity: existing ? existing.polarity : Number(saved?.polarity) === -1 ? -1 : 1,
          muted: existing ? existing.muted : false,
          solo: existing ? existing.solo : false,
          lastCalibration: existing ? existing.lastCalibration : null,
          ws,
          sessionId,
        };

        room.devices.set(deviceId, device);
        ensureLeader(room);

        ws.send(
          JSON.stringify({
            type: 'welcome',
            deviceId,
            username,
            serverTimeMs: serverClockMs(),
          })
        );
        broadcastState(room);
        return;
      }

      if (!myDeviceId) return;

      if (msg.type === 'clock:report') {
        const d = room.devices.get(myDeviceId);
        if (d) {
          d.rttMs = Number((msg.rttMs || 0).toFixed(2));
          d.clockOffsetMs = Number((msg.clockOffsetMs || 0).toFixed(2));
          broadcastState(room);
        }
        return;
      }

      if (msg.type === 'device:update') {
        const targetId = msg.targetDeviceId || myDeviceId;
        const d = room.devices.get(targetId);
        if (!d) return;
        const patch = msg.patch || {};
        let shouldPersist = false;

        if (typeof patch.name === 'string' && patch.name.trim()) {
          d.name = patch.name.trim().slice(0, 48);
          shouldPersist = true;
        }
        if (typeof patch.joinedSync === 'boolean') {
          d.joinedSync = patch.joinedSync;
          ensureLeader(room);
        }
        if (typeof patch.audioReady === 'boolean') d.audioReady = patch.audioReady;
        if (typeof patch.hasMic === 'boolean') d.hasMic = patch.hasMic;
        if (['idle', 'loading', 'loaded', 'error'].includes(patch.loadStatus)) {
          d.loadStatus = patch.loadStatus;
        }
        if (patch.loadedSongId === null || Number.isInteger(patch.loadedSongId)) {
          d.loadedSongId = patch.loadedSongId;
        }
        if (Number.isFinite(patch.manualDelayMs)) {
          d.manualDelayMs = Math.max(-500, Math.min(500, Number(patch.manualDelayMs.toFixed(2))));
          shouldPersist = true;
        }
        if (Number.isFinite(patch.autoDelayMs)) {
          d.autoDelayMs = Math.max(0, Math.min(1000, Number(patch.autoDelayMs.toFixed(2))));
          shouldPersist = true;
        }
        if (Number.isFinite(patch.gain)) {
          d.gain = Math.max(0, Math.min(2.0, Number(patch.gain.toFixed(3))));
          shouldPersist = true;
        }
        if (Number.isFinite(patch.autoGain)) {
          d.autoGain = Math.max(0.25, Math.min(2.0, Number(patch.autoGain.toFixed(3))));
          shouldPersist = true;
        }
        if (['stereo', 'left', 'right', 'mono'].includes(patch.channelMode)) {
          d.channelMode = patch.channelMode;
          shouldPersist = true;
        }
        if (patch.polarity === 1 || patch.polarity === -1) {
          d.polarity = patch.polarity;
          shouldPersist = true;
        }
        if (typeof patch.muted === 'boolean') d.muted = patch.muted;
        if (typeof patch.solo === 'boolean') d.solo = patch.solo;

        if (patch.resetCalibration) {
          d.autoDelayMs = 0;
          d.manualDelayMs = 0;
          d.autoGain = 1;
          d.lastCalibration = null;
          shouldPersist = true;
        }

        if (shouldPersist) {
          persistDeviceCalibration(userId, d);
        }
        broadcastState(room);
        return;
      }

      if (msg.type === 'device:identify') {
        const targetId = msg.targetDeviceId;
        if (!targetId) return;
        sendToDevice(room, targetId, {
          type: 'device:identify_tone',
          startServerTimeMs: serverClockMs() + 200,
        });
        return;
      }

      if (msg.type === 'sync:transport') {
        const now = serverClockMs();
        const leadInMs = 950;
        const action = msg.action;
        const t = room.transport;

        if (Number.isInteger(msg.expectedEpoch) && msg.expectedEpoch !== t.epoch) {
          return; // Deduplicate concurrent auto-advance commands
        }

        if (action === 'play') {
          const songId = Number.isInteger(msg.songId) ? msg.songId : t.songId;
          if (!Number.isInteger(songId)) return;
          const song = await getSongById(songId);
          if (!song) return;

          if (room.activeCalibration) abortCalibration(room, 'Playback started.');

          t.epoch += 1;
          t.status = 'playing';
          t.songId = songId;
          t.testMode = 'none';
          t.positionSec = Number.isFinite(msg.positionSec) ? Math.max(0, msg.positionSec) : 0;
          if (Number.isFinite(msg.speed)) {
            t.speed = Math.max(0.5, Math.min(2.0, Number(msg.speed)));
          }
          if (typeof msg.playbackMode === 'string') {
            t.playbackMode = msg.playbackMode;
          }
          t.startServerTimeMs = now + leadInMs;
          t.leaderDeviceId = myDeviceId;
          t.updatedAtServerMs = now;

          // Mark joined devices as loading unless they already have this song decoded
          for (const d of room.devices.values()) {
            if (!d.connected) continue;
            if (d.joinedSync) {
              d.loadStatus = d.loadedSongId === songId ? 'loaded' : 'loading';
            } else {
              d.loadStatus = 'idle';
            }
          }

          broadcast(room, { type: 'sync:transport', transport: t, serverTimeMs: now });
          broadcastState(room);
          return;
        }

        if (action === 'pause') {
          if (t.status === 'playing') {
            const elapsed = Math.max(0, (now - t.startServerTimeMs) / 1000) * (t.speed || 1);
            t.positionSec = Math.max(0, t.positionSec + elapsed);
          }
          t.epoch += 1;
          t.status = 'paused';
          t.updatedAtServerMs = now;
          broadcast(room, { type: 'sync:transport', transport: t, serverTimeMs: now });
          broadcastState(room);
          return;
        }

        if (action === 'resume') {
          if (t.songId === null && t.testMode === 'none') return;
          if (room.activeCalibration) abortCalibration(room, 'Playback resumed.');
          t.epoch += 1;
          t.status = 'playing';
          t.startServerTimeMs = now + leadInMs;
          t.leaderDeviceId = myDeviceId;
          t.updatedAtServerMs = now;
          broadcast(room, { type: 'sync:transport', transport: t, serverTimeMs: now });
          broadcastState(room);
          return;
        }

        if (action === 'stop') {
          t.epoch += 1;
          t.status = 'stopped';
          t.positionSec = 0;
          t.testMode = 'none';
          t.updatedAtServerMs = now;
          for (const d of room.devices.values()) {
            d.loadStatus = 'idle';
          }
          broadcast(room, { type: 'sync:transport', transport: t, serverTimeMs: now });
          broadcastState(room);
          return;
        }

        if (action === 'seek') {
          const pos = Math.max(0, Number(msg.positionSec || 0));
          t.epoch += 1;
          t.positionSec = pos;
          if (t.status === 'playing') {
            t.startServerTimeMs = now + leadInMs;
          }
          t.updatedAtServerMs = now;
          broadcast(room, { type: 'sync:transport', transport: t, serverTimeMs: now });
          broadcastState(room);
          return;
        }

        if (action === 'setSpeed') {
          const nextSpeed = Math.max(0.5, Math.min(2.0, Number(msg.speed || 1)));
          if (t.status === 'playing') {
            const elapsed = Math.max(0, (now - t.startServerTimeMs) / 1000) * (t.speed || 1);
            t.positionSec = Math.max(0, t.positionSec + elapsed);
            t.startServerTimeMs = now + leadInMs;
          }
          t.epoch += 1;
          t.speed = nextSpeed;
          t.updatedAtServerMs = now;
          broadcast(room, { type: 'sync:transport', transport: t, serverTimeMs: now });
          broadcastState(room);
          return;
        }

        if (action === 'setTestMode') {
          const mode = ['none', 'click', 'pink'].includes(msg.testMode) ? msg.testMode : 'none';
          if (room.activeCalibration && mode !== 'none') {
            abortCalibration(room, 'Manual calibration signal started.');
          }
          t.epoch += 1;
          t.testMode = mode;
          if (mode !== 'none') {
            t.status = 'playing';
            t.positionSec = 0;
            t.speed = 1;
            t.startServerTimeMs = now + leadInMs;
            t.leaderDeviceId = myDeviceId;
          } else {
            t.status = 'stopped';
            t.positionSec = 0;
          }
          t.updatedAtServerMs = now;
          broadcast(room, { type: 'sync:transport', transport: t, serverTimeMs: now });
          broadcastState(room);
          return;
        }

        if (action === 'resetAllCalibration') {
          for (const d of room.devices.values()) {
            d.autoDelayMs = 0;
            d.manualDelayMs = 0;
            d.autoGain = 1;
            d.lastCalibration = null;
            persistDeviceCalibration(userId, d);
          }
          broadcastState(room);
          return;
        }
      }

      if (msg.type === 'cal:start') {
        if (room.activeCalibration) {
          sendToDevice(room, myDeviceId, {
            type: 'cal:error',
            error: 'A calibration session is already running for this account.',
          });
          return;
        }

        const micDevice = room.devices.get(msg.micDeviceId);
        if (!micDevice || !micDevice.connected) {
          sendToDevice(room, myDeviceId, {
            type: 'cal:error',
            error: 'Selected calibration microphone device is not connected.',
          });
          return;
        }

        const speakerIds = (Array.isArray(msg.speakerIds) ? msg.speakerIds : []).filter((id) => {
          const d = room.devices.get(id);
          return d && d.connected;
        });
        if (speakerIds.length < 1) {
          sendToDevice(room, myDeviceId, {
            type: 'cal:error',
            error: 'Select at least one connected speaker to calibrate.',
          });
          return;
        }

        if (room.transport.status === 'playing') {
          room.transport.epoch += 1;
          room.transport.status = 'paused';
          room.transport.testMode = 'none';
          broadcast(room, {
            type: 'sync:transport',
            transport: room.transport,
            serverTimeMs: serverClockMs(),
          });
        }

        const passes = Math.max(1, Math.min(3, Math.round(Number(msg.passes || 2))));
        const levelMatch = Boolean(msg.levelMatch);
        const calibrationId = crypto.randomUUID();

        room.activeCalibration = {
          id: calibrationId,
          status: 'waiting_mic',
          micDeviceId: micDevice.deviceId,
          speakerIds,
          passes,
          levelMatch,
          slots: [],
          startedAtServerMs: serverClockMs(),
        };

        broadcastState(room);
        sendToDevice(room, micDevice.deviceId, {
          type: 'cal:prepare_mic',
          calibrationId,
        });

        room.calTimeoutTimer = setTimeout(() => {
          if (room.activeCalibration && room.activeCalibration.status === 'waiting_mic') {
            abortCalibration(
              room,
              'Microphone did not become ready in time. Grant mic permission on that device (HTTPS required over LAN).'
            );
          }
        }, 12000);
        return;
      }

      if (msg.type === 'cal:mic_ready') {
        if (
          !room.activeCalibration ||
          room.activeCalibration.id !== msg.calibrationId ||
          myDeviceId !== room.activeCalibration.micDeviceId
        ) {
          return;
        }
        beginCalibrationSchedule(room);
        return;
      }

      if (msg.type === 'cal:mic_error') {
        if (room.activeCalibration && room.activeCalibration.id === msg.calibrationId) {
          abortCalibration(room, msg.error || 'Microphone error during calibration.');
        }
        return;
      }

      if (msg.type === 'cal:mic_results') {
        if (
          !room.activeCalibration ||
          room.activeCalibration.id !== msg.calibrationId ||
          myDeviceId !== room.activeCalibration.micDeviceId
        ) {
          return;
        }
        clearRoomCalTimers(room);

        const rawMeasurements = (Array.isArray(msg.measurements) ? msg.measurements : [])
          .slice(0, 48)
          .map((m) => ({
            slotIndex: Number(m?.slotIndex) || 0,
            deviceId: String(m?.deviceId || '').slice(0, 64),
            passIndex: Number(m?.passIndex) || 0,
            arrivalMs: Number.isFinite(m?.arrivalMs) ? m.arrivalMs : null,
            peakCorr: Number.isFinite(m?.peakCorr) ? Math.max(0, Math.min(1, m.peakCorr)) : 0,
            snrDb: Number.isFinite(m?.snrDb) ? Math.max(-100, Math.min(120, m.snrDb)) : 0,
            rmsLevel: Number.isFinite(m?.rmsLevel) ? Math.max(0, Math.min(10, m.rmsLevel)) : 0,
            envelope: Array.isArray(m?.envelope)
              ? m.envelope
                  .slice(0, 120)
                  .map((v) => (Number.isFinite(v) ? Math.max(0, Math.min(1, Number(v))) : 0))
              : [],
          }));
        const grouped = room.activeCalibration.speakerIds.map((id) => {
          const d = room.devices.get(id);
          return {
            deviceId: id,
            name: d ? d.name : id,
            passes: rawMeasurements.filter((m) => m.deviceId === id),
          };
        });

        const solution = solveCalibration(grouped, {
          levelMatch: room.activeCalibration.levelMatch,
          minSnrDb: 5,
        });

        if (solution.ok) {
          for (const sp of solution.speakers) {
            const dev = room.devices.get(sp.deviceId);
            if (!dev) continue;
            if (sp.detected) {
              dev.autoDelayMs = sp.autoDelayMs;
              dev.manualDelayMs = 0;
              if (room.activeCalibration.levelMatch) {
                dev.autoGain = sp.autoGain;
              }
              dev.lastCalibration = {
                arrivalMs: sp.arrivalMs,
                autoDelayMs: sp.autoDelayMs,
                autoGain: dev.autoGain,
                snrDb: sp.snrDb,
                peakCorr: sp.peakCorr,
                lowConfidence: sp.lowConfidence,
                envelope: sp.envelope,
                isReference: sp.deviceId === solution.referenceDeviceId,
                timestamp: Date.now(),
              };
              persistDeviceCalibration(userId, dev);
            }
          }
        }

        const completed = {
          calibrationId: room.activeCalibration.id,
          solution,
        };
        room.activeCalibration = null;
        broadcast(room, { type: 'cal:complete', ...completed });
        broadcastState(room);
        return;
      }

      if (msg.type === 'cal:cancel') {
        abortCalibration(room, 'Calibration cancelled by user.');
      }
    });

    ws.on('close', () => {
      if (!myDeviceId) return;
      const d = room.devices.get(myDeviceId);
      if (d && d.ws === ws) {
        d.connected = false;
        d.ws = null;
        ensureLeader(room);
        if (
          room.activeCalibration &&
          (room.activeCalibration.micDeviceId === myDeviceId ||
            room.activeCalibration.speakerIds.includes(myDeviceId))
        ) {
          abortCalibration(room, `Device "${d.name}" disconnected during calibration.`);
        } else {
          broadcastState(room);
        }
      }
    });
  });

  function isAllowedWsOrigin(req) {
    const origin = req.headers.origin;
    if (!origin) return true; // Non-browser clients (CLI/tests) omit Origin
    try {
      const originUrl = new URL(origin);
      const reqHost = String(req.headers.host || '').toLowerCase();
      if (reqHost && originUrl.host.toLowerCase() === reqHost) {
        return true;
      }
      if (allowedOrigins.includes(origin)) {
        return true;
      }
      return false;
    } catch {
      return false;
    }
  }

  function attachServer(httpServer) {
    httpServer.on('upgrade', (req, socket, head) => {
      let pathname = '';
      try {
        pathname = new URL(req.url, 'http://localhost').pathname;
      } catch {
        socket.destroy();
        return;
      }
      if (pathname !== '/ws/sync') {
        return;
      }

      if (!isAllowedWsOrigin(req)) {
        socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
        socket.destroy();
        return;
      }

      sessionMiddleware(req, {}, () => {
        if (!req.session || req.session.user_id === undefined) {
          socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
          socket.destroy();
          return;
        }
        const userRow = db
          .prepare('SELECT id, username FROM users WHERE id = ?')
          .get(req.session.user_id);
        if (!userRow) {
          socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
          socket.destroy();
          return;
        }
        wss.handleUpgrade(req, socket, head, (ws) => {
          ws.userId = userRow.id;
          ws.username = userRow.username;
          ws.sessionId = req.sessionID;
          wss.emit('connection', ws, req);
        });
      });
    });
  }

  function disconnectSession(sessionId, userId) {
    const room = rooms.get(userId);
    if (!room) return;
    for (const d of room.devices.values()) {
      if (d.connected && d.ws && d.sessionId === sessionId) {
        try {
          d.ws.close(1000, 'Signed out');
        } catch {
          // ignore
        }
      }
    }
  }

  function disconnectUser(userId, reason = 'Disconnected by administrator') {
    const room = rooms.get(userId);
    if (!room) return 0;
    let count = 0;
    for (const d of room.devices.values()) {
      if (d.connected && d.ws) {
        count++;
        try {
          d.ws.close(1000, reason);
        } catch {
          // ignore
        }
      }
    }
    return count;
  }

  function getUserOnlineDevices(userId) {
    const room = rooms.get(userId);
    if (!room) return [];
    return getPublicDeviceList(room);
  }

  async function close() {
    for (const room of rooms.values()) {
      clearRoomCalTimers(room);
    }
    for (const client of wss.clients) {
      try {
        client.close();
      } catch {
        // ignore
      }
    }
    await new Promise((resolve) => wss.close(resolve));
  }

  return {
    attachServer,
    disconnectSession,
    disconnectUser,
    getUserOnlineDevices,
    close,
    rooms,
  };
}
