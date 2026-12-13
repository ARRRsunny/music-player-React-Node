import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { DatabaseSync } from 'node:sqlite';
import { hashPassword } from './authUtils.js';

const __filename = fileURLToPath(import.meta.url);
const APP_ROOT = path.resolve(path.dirname(__filename), '..');
const DATABASE_PATH = path.join(APP_ROOT, 'music_player_users.db');

function openDb() {
  const db = new DatabaseSync(DATABASE_PATH);
  db.exec('PRAGMA foreign_keys = ON');
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT NOT NULL UNIQUE COLLATE NOCASE,
      password_hash TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS favorites (
      user_id INTEGER NOT NULL,
      song_key TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (user_id, song_key),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );
    CREATE TABLE IF NOT EXISTS playlists (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      name TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );
    CREATE TABLE IF NOT EXISTS playlist_songs (
      playlist_id INTEGER NOT NULL,
      song_key TEXT NOT NULL,
      position INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (playlist_id, song_key),
      FOREIGN KEY (playlist_id) REFERENCES playlists(id) ON DELETE CASCADE
    );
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
  return db;
}

async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) {
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8').trim();
}

async function run() {
  let payload = {};
  const raw = await readStdin();
  if (raw) {
    payload = JSON.parse(raw);
  } else if (process.argv[2]) {
    payload = { action: process.argv[2] };
  }

  const db = openDb();
  try {
    const action = payload.action;

    if (action === 'list-users') {
      const users = db
        .prepare(
          `SELECT u.id, u.username, u.created_at,
            (SELECT COUNT(*) FROM favorites f WHERE f.user_id = u.id) AS favorites_count,
            (SELECT COUNT(*) FROM playlists p WHERE p.user_id = u.id) AS playlists_count
           FROM users u
           ORDER BY u.id ASC`
        )
        .all();

      const calRows = db
        .prepare(
          `SELECT user_id, device_id, device_name, auto_delay_ms, manual_delay_ms, auto_gain, gain, channel_mode, polarity, updated_at
           FROM sync_device_calibrations
           ORDER BY updated_at DESC`
        )
        .all();

      const calByUser = new Map();
      for (const row of calRows) {
        if (!calByUser.has(row.user_id)) calByUser.set(row.user_id, []);
        calByUser.get(row.user_id).push(row);
      }

      const result = users.map((u) => ({
        id: u.id,
        username: u.username,
        createdAt: u.created_at,
        favoritesCount: u.favorites_count,
        playlistsCount: u.playlists_count,
        onlineDevices: [],
        onlineCount: 0,
        syncedCount: 0,
        savedCalibrations: calByUser.get(u.id) || [],
      }));

      process.stdout.write(JSON.stringify({ ok: true, users: result }));
      return;
    }

    if (action === 'create-user') {
      const username = String(payload.username || '').trim();
      const password = String(payload.password || '');
      if (!/^[a-zA-Z0-9._-]{3,32}$/.test(username)) {
        throw new Error('Username must be 3-32 characters (letters, numbers, ., _, - only).');
      }
      if (password.length < 8 || password.length > 128) {
        throw new Error('Password must be 8-128 characters.');
      }
      const existing = db
        .prepare('SELECT 1 FROM users WHERE username = ? COLLATE NOCASE')
        .get(username);
      if (existing) {
        throw new Error('That username is already registered.');
      }
      const info = db
        .prepare('INSERT INTO users (username, password_hash) VALUES (?, ?)')
        .run(username, hashPassword(password));
      process.stdout.write(
        JSON.stringify({ ok: true, id: Number(info.lastInsertRowid), username })
      );
      return;
    }

    if (action === 'reset-password') {
      const uid = parseInt(payload.id, 10);
      const password = String(payload.password || '');
      if (!Number.isInteger(uid)) throw new Error('Invalid user ID.');
      if (password.length < 8 || password.length > 128) {
        throw new Error('Password must be 8-128 characters.');
      }
      const user = db.prepare('SELECT id, username FROM users WHERE id = ?').get(uid);
      if (!user) throw new Error('User not found.');
      db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(
        hashPassword(password),
        uid
      );
      try {
        db.prepare('DELETE FROM sessions WHERE user_id = ?').run(uid);
      } catch {}
      process.stdout.write(JSON.stringify({ ok: true, id: uid, username: user.username }));
      return;
    }

    if (action === 'delete-user') {
      const uid = parseInt(payload.id, 10);
      if (!Number.isInteger(uid)) throw new Error('Invalid user ID.');
      const user = db.prepare('SELECT id, username FROM users WHERE id = ?').get(uid);
      if (!user) throw new Error('User not found.');
      try {
        db.prepare('DELETE FROM sessions WHERE user_id = ?').run(uid);
      } catch {}
      db.prepare('DELETE FROM users WHERE id = ?').run(uid);
      process.stdout.write(JSON.stringify({ ok: true, id: uid, username: user.username }));
      return;
    }

    throw new Error(`Unknown action: ${action}`);
  } finally {
    db.close();
  }
}

run().catch((err) => {
  process.stdout.write(JSON.stringify({ ok: false, error: err.message || String(err) }));
  process.exit(1);
});
