import express from 'express';
import session from 'express-session';
import cors from 'cors';
import { DatabaseSync } from 'node:sqlite';
import { parseFile } from 'music-metadata';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import os from 'os';
import http from 'http';
import https from 'https';
import net from 'net';
import open from 'open';
import QRCode from 'qrcode';
import { fileURLToPath } from 'url';
import { createSyncHub } from './sync/syncHub.js';
import { ensureTlsCertificate, getLanIPv4Addresses } from './sync/tls.js';
import { loadServerConfig, saveServerConfig } from './sync/config.js';
import { hashPassword, verifyPassword, safeCompare } from './sync/authUtils.js';
import { SqliteSessionStore } from './sync/sqliteSessionStore.js';

const __filename = fileURLToPath(import.meta.url);
const APP_ROOT = path.dirname(__filename);
const { config: SERVER_CONFIG } = loadServerConfig(APP_ROOT);
const DIRECTORY = path.isAbsolute(SERVER_CONFIG.musicDir)
  ? SERVER_CONFIG.musicDir
  : path.resolve(APP_ROOT, SERVER_CONFIG.musicDir);
const DATABASE_PATH = path.join(APP_ROOT, 'music_player_users.db');
const CLIENT_DIST = path.join(APP_ROOT, 'client', 'dist');
const CERTS_DIR = path.join(APP_ROOT, '.certs');

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '16kb' }));

const SECRET_KEY = SERVER_CONFIG.sessionSecret;
let currentInviteCode = SERVER_CONFIG.inviteCode;
const INVITE_CODE = currentInviteCode;
const IS_HTTPS = Boolean(SERVER_CONFIG.https);
const ADMIN_TOKEN = (process.env.MUSIC_PLAYER_ADMIN_TOKEN || '').trim();
const USERNAME_PATTERN = /^[a-zA-Z0-9._-]{3,32}$/;
const MAX_PASSWORD_LEN = 128;

// CORS configuration
const allowedOriginsList = SERVER_CONFIG.corsOrigins
  ? SERVER_CONFIG.corsOrigins
      .split(',')
      .map((o) => o.trim())
      .filter(Boolean)
  : [];
if (allowedOriginsList.length > 0) {
  app.use(
    cors({
      origin: allowedOriginsList,
      credentials: true,
    })
  );
}

// ==================== DATABASE INITIALIZATION ====================
const db = new DatabaseSync(DATABASE_PATH);
db.exec('PRAGMA foreign_keys = ON');

function initDb() {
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
  `);
}
initDb();

// Session configuration (persisted in SQLite so "Remember me" survives server restarts)
const REMEMBER_ME_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
const sessionStore = new SqliteSessionStore(db);
const sessionMiddleware = session({
  name: 'mp.sid',
  store: sessionStore,
  secret: SECRET_KEY,
  resave: false,
  saveUninitialized: false,
  cookie: {
    httpOnly: true,
    sameSite: 'lax',
    secure: 'auto',
    maxAge: 12 * 60 * 60 * 1000, // 12 hours default
  },
});
app.use(sessionMiddleware);

// Security headers
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Permitted-Cross-Domain-Policies', 'none');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  res.setHeader('Permissions-Policy', 'microphone=(self), camera=()');
  if (req.secure) {
    res.setHeader('Strict-Transport-Security', 'max-age=15552000');
  }
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; " +
      "img-src 'self' data: blob: https://raw.githubusercontent.com; " +
      "media-src 'self' blob:; " +
      "style-src 'self' 'unsafe-inline'; " +
      "script-src 'self'; " +
      "object-src 'none'; " +
      "base-uri 'self'; " +
      "form-action 'self'; " +
      "worker-src 'self' blob:; " +
      "connect-src 'self' ws: wss:; " +
      "frame-ancestors 'none';"
  );
  next();
});

// ==================== PASSWORD HASHING & TIMING SAFETY ====================
const DUMMY_PASSWORD_HASH = hashPassword(crypto.randomBytes(16).toString('hex'));

// ==================== RATE LIMITING & STATE ====================
const AUTH_ATTEMPTS = new Map();
const API_RATE_BUCKETS = new Map();
const ADMIN_AUTH_ATTEMPTS = new Map();
const MAX_AUTH_ATTEMPTS = 8;
const AUTH_WINDOW_SECONDS = 300;
const MAX_RATE_KEYS = 2000;

function pruneMapIfLarge(map) {
  if (map.size > MAX_RATE_KEYS) {
    const oldestKey = map.keys().next().value;
    if (oldestKey !== undefined) map.delete(oldestKey);
  }
}

function isKeyRateLimited(map, key, maxAttempts, windowSec) {
  const now = Date.now() / 1000;
  const attempts = (map.get(key) || []).filter((t) => now - t < windowSec);
  if (attempts.length === 0) {
    map.delete(key);
    return false;
  }
  map.set(key, attempts);
  return attempts.length >= maxAttempts;
}

function recordKeyAttempt(map, key, windowSec) {
  const now = Date.now() / 1000;
  const attempts = (map.get(key) || []).filter((t) => now - t < windowSec);
  attempts.push(now);
  pruneMapIfLarge(map);
  map.set(key, attempts);
}

function checkRateLimit(ip, username = '') {
  if (isKeyRateLimited(AUTH_ATTEMPTS, `ip:${ip}`, MAX_AUTH_ATTEMPTS, AUTH_WINDOW_SECONDS)) {
    return true;
  }
  if (username) {
    const uKey = `user:${username.toLowerCase()}`;
    if (isKeyRateLimited(AUTH_ATTEMPTS, uKey, MAX_AUTH_ATTEMPTS, AUTH_WINDOW_SECONDS)) {
      return true;
    }
  }
  return false;
}

function recordFailedAuth(ip, username = '') {
  recordKeyAttempt(AUTH_ATTEMPTS, `ip:${ip}`, AUTH_WINDOW_SECONDS);
  if (username) {
    recordKeyAttempt(AUTH_ATTEMPTS, `user:${username.toLowerCase()}`, AUTH_WINDOW_SECONDS);
  }
}

function clearFailedAuth(ip, username = '') {
  AUTH_ATTEMPTS.delete(`ip:${ip}`);
  if (username) AUTH_ATTEMPTS.delete(`user:${username.toLowerCase()}`);
}

function apiRateLimit(maxPerMinute = 240) {
  return (req, res, next) => {
    const ip = req.socket?.remoteAddress || req.ip || 'unknown';
    const key = `${ip}:${req.baseUrl || req.path.split('/')[1] || 'api'}`;
    if (isKeyRateLimited(API_RATE_BUCKETS, key, maxPerMinute, 60)) {
      return res.status(429).json({ error: 'Too many requests. Please slow down.' });
    }
    recordKeyAttempt(API_RATE_BUCKETS, key, 60);
    next();
  };
}

app.use(['/auth', '/stream', '/playlists', '/favorites', '/library', '/radio', '/sync'], apiRateLimit(240));

// Ephemeral one-time stream tokens
const STREAM_TOKENS = new Map();
const STREAM_TOKEN_TTL_SECONDS = 30;

// In-memory library cache & radio state
let LIBRARY_CACHE = null;
let currentradioID = 0;
let RADIO_DECK = [];
let RADIO_HISTORY = [];
let radioTimer = null;

// ==================== HELPERS & MIDDLEWARE ====================
function isSafeSubpath(targetPath, baseDir = DIRECTORY) {
  try {
    if (!fs.existsSync(baseDir) || !fs.existsSync(targetPath)) return false;
    const realBase = fs.realpathSync(baseDir);
    const realTarget = fs.realpathSync(targetPath);
    const rel = path.relative(realBase, realTarget);
    return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
  } catch {
    return false;
  }
}

function ensureCsrfToken(req) {
  if (!req.session.csrf_token) {
    req.session.csrf_token = crypto.randomBytes(32).toString('hex');
  }
  return req.session.csrf_token;
}

function loginRequired(req, res, next) {
  if (req.session.user_id === undefined) {
    return res.status(401).json({ error: 'Authentication required' });
  }
  const userExists = db.prepare('SELECT 1 FROM users WHERE id = ?').get(req.session.user_id);
  if (!userExists) {
    req.session.destroy(() => {});
    return res.status(401).json({ error: 'Authentication required' });
  }
  if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
    const sentCsrf = req.headers['x-csrf-token'] || '';
    const expectedCsrf = req.session.csrf_token || '';
    if (!expectedCsrf || !safeCompare(sentCsrf, expectedCsrf)) {
      return res.status(403).json({ error: 'Invalid or missing CSRF token' });
    }
  }
  next();
}

function getContentType(ext) {
  return (
    {
      '.mp3': 'audio/mpeg',
      '.flac': 'audio/flac',
      '.wav': 'audio/wav',
      '.lrc': 'text/plain',
      '.jpg': 'image/jpeg',
      '.png': 'image/png',
    }[ext] || 'application/octet-stream'
  );
}

// ==================== LIBRARY SCANNING & METADATA ====================
function walkDirSync(dirPath) {
  let results = [];
  if (!fs.existsSync(dirPath)) return results;
  const entries = fs.readdirSync(dirPath, { withFileTypes: true });
  entries.sort((a, b) => a.name.localeCompare(b.name));

  for (const entry of entries) {
    if (entry.isSymbolicLink()) continue;
    const fullPath = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      results = results.concat(walkDirSync(fullPath));
    } else if (entry.isFile()) {
      results.push(fullPath);
    }
  }
  return results;
}

function formatLrcTimestamp(ms) {
  const safeMs = Math.max(0, Number(ms) || 0);
  const totalSec = safeMs / 1000;
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec - mins * 60;
  return `[${String(mins).padStart(2, '0')}:${secs.toFixed(2).padStart(5, '0')}]`;
}

function hasLrcTimestamps(text) {
  return typeof text === 'string' && /\[\d+:\d+(?:[.:]\d+)?\]/.test(text);
}

export function extractEmbeddedLyricsFromMetadata(metadata) {
  if (!metadata) return null;

  let plainFallback = null;

  // 1. Prefer raw native tags that already contain LRC [mm:ss.xx] timestamps
  if (metadata.native) {
    for (const tags of Object.values(metadata.native)) {
      for (const tag of tags) {
        const id = String(tag.id || '').toLowerCase();
        if (id === 'uslt' || id === 'sylt' || id.includes('lyrics') || id === '©lyr') {
          const val = typeof tag.value === 'string' ? tag.value : tag.value?.text;
          if (typeof val === 'string' && val.trim()) {
            if (hasLrcTimestamps(val)) return val;
            if (!plainFallback) plainFallback = val;
          }
        }
      }
    }
  }

  // 2. Check music-metadata common.lyrics (v12 stores parsed timestamps in syncText[])
  if (metadata.common?.lyrics?.length) {
    for (const lyr of metadata.common.lyrics) {
      if (typeof lyr === 'string' && lyr.trim()) {
        if (hasLrcTimestamps(lyr)) return lyr;
        if (!plainFallback) plainFallback = lyr;
      } else if (lyr && typeof lyr === 'object') {
        if (Array.isArray(lyr.syncText) && lyr.syncText.length > 0) {
          const lrcLines = lyr.syncText
            .filter((item) => item && Number.isFinite(item.timestamp))
            .map((item) => `${formatLrcTimestamp(item.timestamp)}${String(item.text || '').trim()}`);
          if (lrcLines.length > 0) {
            return lrcLines.join('\n');
          }
        }
        if (typeof lyr.text === 'string' && lyr.text.trim()) {
          if (hasLrcTimestamps(lyr.text)) return lyr.text;
          if (!plainFallback) plainFallback = lyr.text;
        }
      }
    }
  }

  return plainFallback;
}

async function scanLibrary(dirPath = DIRECTORY) {
  if (!fs.existsSync(dirPath)) {
    LIBRARY_CACHE = [];
    return [];
  }

  const allFiles = walkDirSync(dirPath);
  const seenPrefixes = new Map();
  const validExts = new Set(['.mp3', '.flac', '.wav', '.lrc', '.jpg', '.png']);

  for (const fullPath of allFiles) {
    if (!isSafeSubpath(fullPath, dirPath)) continue;
    const ext = path.extname(fullPath).toLowerCase();
    if (validExts.has(ext)) {
      const prefix = path.basename(fullPath, path.extname(fullPath));
      if (!seenPrefixes.has(prefix)) {
        seenPrefixes.set(prefix, {});
      }
      seenPrefixes.get(prefix)[ext] = fullPath;
    }
  }

  const catalog = [];
  let songId = 0;

  for (const [prefix, filesMap] of seenPrefixes.entries()) {
    const audioExt = ['.mp3', '.flac', '.wav'].find((e) => e in filesMap);
    if (!audioExt) continue;

    const audioPath = filesMap[audioExt];
    let title = prefix;
    let artist = 'Unknown Artist';
    let album = 'Unknown Album';
    let duration = 0;
    let hasEmbeddedLyrics = false;
    let hasEmbeddedImage = false;

    if (prefix.includes(' - ')) {
      const idx = prefix.indexOf(' - ');
      artist = prefix.slice(0, idx).trim();
      title = prefix.slice(idx + 3).trim();
    }

    try {
      const metadata = await parseFile(audioPath, { duration: true });
      if (metadata.format?.duration) {
        duration = Math.floor(metadata.format.duration);
      }
      if (metadata.common?.title?.trim()) title = metadata.common.title.trim();
      if (metadata.common?.artist?.trim()) artist = metadata.common.artist.trim();
      if (metadata.common?.album?.trim()) album = metadata.common.album.trim();

      hasEmbeddedLyrics = Boolean(extractEmbeddedLyricsFromMetadata(metadata));
      hasEmbeddedImage = Boolean(metadata.common?.picture?.length > 0);
    } catch (err) {
      console.warn(`Metadata error on ${audioPath}:`, err.message);
    }

    const hasLrc = '.lrc' in filesMap || hasEmbeddedLyrics;
    const hasImg = '.jpg' in filesMap || '.png' in filesMap || hasEmbeddedImage;

    catalog.push({
      id: songId++,
      key: prefix,
      name: prefix,
      title,
      artist,
      album,
      duration,
      has_lyrics: hasLrc,
      has_cover: hasImg,
      files: filesMap,
      audio_path: audioPath,
      audio_ext: audioExt,
    });
  }

  LIBRARY_CACHE = catalog;
  return catalog;
}

async function getLibrary() {
  if (LIBRARY_CACHE !== null) return LIBRARY_CACHE;
  return await scanLibrary(DIRECTORY);
}

async function getSongById(songId) {
  const lib = await getLibrary();
  if (songId >= 0 && songId < lib.length) {
    return lib[songId];
  }
  return null;
}

// ==================== AUTHENTICATION ROUTES ====================
app.get('/auth/me', (req, res) => {
  const userId = req.session.user_id;
  if (userId === undefined) {
    return res.json({ authenticated: false });
  }
  const user = db.prepare('SELECT username FROM users WHERE id = ?').get(userId);
  if (!user) {
    req.session.destroy(() => {});
    return res.json({ authenticated: false });
  }
  return res.json({
    authenticated: true,
    username: user.username,
    csrf_token: ensureCsrfToken(req),
  });
});

function applyRememberMe(req, rememberMe) {
  if (rememberMe) {
    req.session.cookie.maxAge = REMEMBER_ME_MAX_AGE_MS;
    req.session.remember_me = true;
  } else {
    req.session.cookie.expires = false;
    req.session.cookie.maxAge = null;
    req.session.remember_me = false;
  }
}

function establishAuthenticatedSession(req, userId, username, rememberMe) {
  return new Promise((resolve, reject) => {
    req.session.regenerate((err) => {
      if (err) return reject(err);
      req.session.user_id = userId;
      req.session.username = username;
      req.session.csrf_token = crypto.randomBytes(32).toString('hex');
      applyRememberMe(req, rememberMe);
      resolve(req.session.csrf_token);
    });
  });
}

app.post('/auth/signup', async (req, res) => {
  const clientIp = req.ip || 'unknown';
  const username = String(req.body?.username || '').trim();
  const password = String(req.body?.password || '');
  const inviteCode = String(req.body?.invite_code || '');

  if (checkRateLimit(clientIp, username)) {
    return res.status(429).json({ error: 'Too many attempts. Please wait 5 minutes.' });
  }

  if (!currentInviteCode) {
    return res.status(503).json({ error: 'Sign-up is not configured on this server.' });
  }
  if (!safeCompare(inviteCode, currentInviteCode)) {
    recordFailedAuth(clientIp, username);
    return res.status(403).json({ error: 'Invalid invite code.' });
  }
  if (!USERNAME_PATTERN.test(username)) {
    return res.status(400).json({
      error: 'Username must be 3-32 characters (letters, numbers, ., _, - only).',
    });
  }
  if (password.length < 8 || password.length > MAX_PASSWORD_LEN) {
    return res.status(400).json({ error: 'Password must be 8-128 characters.' });
  }

  const existing = db.prepare('SELECT 1 FROM users WHERE username = ? COLLATE NOCASE').get(username);
  if (existing) {
    return res.status(409).json({ error: 'That username is already registered.' });
  }

  try {
    const info = db
      .prepare('INSERT INTO users (username, password_hash) VALUES (?, ?)')
      .run(username, hashPassword(password));

    clearFailedAuth(clientIp, username);
    const csrfToken = await establishAuthenticatedSession(
      req,
      Number(info.lastInsertRowid),
      username,
      Boolean(req.body?.remember_me)
    );
    return res.status(201).json({
      authenticated: true,
      username,
      csrf_token: csrfToken,
    });
  } catch {
    return res.status(409).json({ error: 'That username is already registered.' });
  }
});

app.post('/auth/login', async (req, res) => {
  const clientIp = req.ip || 'unknown';
  const username = String(req.body?.username || '').trim();
  const password = String(req.body?.password || '');

  if (checkRateLimit(clientIp, username)) {
    return res.status(429).json({ error: 'Too many failed login attempts. Try again in 5 minutes.' });
  }
  if (password.length > MAX_PASSWORD_LEN) {
    recordFailedAuth(clientIp, username);
    return res.status(401).json({ error: 'Invalid username or password.' });
  }

  const user = db
    .prepare('SELECT id, username, password_hash FROM users WHERE username = ? COLLATE NOCASE')
    .get(username);

  if (!user) {
    verifyPassword(DUMMY_PASSWORD_HASH, password);
    recordFailedAuth(clientIp, username);
    return res.status(401).json({ error: 'Invalid username or password.' });
  }

  if (!verifyPassword(user.password_hash, password)) {
    recordFailedAuth(clientIp, username);
    return res.status(401).json({ error: 'Invalid username or password.' });
  }

  clearFailedAuth(clientIp, username);
  const csrfToken = await establishAuthenticatedSession(
    req,
    user.id,
    user.username,
    Boolean(req.body?.remember_me)
  );
  return res.json({
    authenticated: true,
    username: user.username,
    csrf_token: csrfToken,
  });
});

app.post('/auth/logout', loginRequired, (req, res) => {
  const userId = req.session.user_id;
  const sessionId = req.sessionID;
  for (const [tok, val] of STREAM_TOKENS.entries()) {
    if (val.user_id === userId && val.session_id === sessionId) STREAM_TOKENS.delete(tok);
  }
  syncHub.disconnectSession(sessionId, userId);
  req.session.destroy(() => {
    res.clearCookie('mp.sid');
    res.json({ authenticated: false });
  });
});

// ==================== SECURE STREAMING & MEDIA ROUTES ====================
app.post('/stream/token/:song_id', loginRequired, async (req, res) => {
  const songId = parseInt(req.params.song_id, 10);
  const song = await getSongById(songId);
  if (!song || !song.audio_path || !isSafeSubpath(song.audio_path)) {
    return res.status(404).json({ error: 'Song not found' });
  }

  const now = Date.now() / 1000;
  const token = crypto.randomBytes(24).toString('base64url');
  const keyBytes = crypto.randomBytes(32);

  for (const [k, v] of STREAM_TOKENS.entries()) {
    if (v.expires_at < now) STREAM_TOKENS.delete(k);
  }
  while (STREAM_TOKENS.size >= 500) {
    const oldest = STREAM_TOKENS.keys().next().value;
    if (oldest !== undefined) STREAM_TOKENS.delete(oldest);
    else break;
  }

  STREAM_TOKENS.set(token, {
    user_id: req.session.user_id,
    session_id: req.sessionID,
    song_id: songId,
    key_bytes: keyBytes,
    expires_at: now + STREAM_TOKEN_TTL_SECONDS,
  });

  return res.json({
    token,
    key: keyBytes.toString('hex'),
    mime: getContentType(song.audio_ext),
  });
});

app.get('/stream/audio/:token', loginRequired, async (req, res) => {
  if (req.headers['x-stream-client'] !== 'MusicPlayerWeb') {
    return res.status(403).send('Direct downloads are disabled.');
  }
  const secFetchDest = req.headers['sec-fetch-dest'] || '';
  if (secFetchDest && secFetchDest !== 'empty') {
    return res.status(403).send('Direct navigation to audio streams is forbidden.');
  }
  const secFetchSite = req.headers['sec-fetch-site'] || '';
  if (secFetchSite && secFetchSite !== 'same-origin') {
    return res.status(403).send('Cross-origin streaming is forbidden.');
  }

  const now = Date.now() / 1000;
  const ticket = STREAM_TOKENS.get(req.params.token);
  STREAM_TOKENS.delete(req.params.token); // Single-use token consumed immediately

  if (
    !ticket ||
    ticket.expires_at < now ||
    ticket.user_id !== req.session.user_id ||
    ticket.session_id !== req.sessionID
  ) {
    return res.status(403).send('Expired or invalid stream token.');
  }

  const song = await getSongById(ticket.song_id);
  if (!song || !song.audio_path || !isSafeSubpath(song.audio_path)) {
    return res.status(404).send('Audio not found');
  }

  res.set({
    'Content-Type': 'application/octet-stream',
    'Cache-Control': 'no-store, no-cache, must-revalidate, private, max-age=0',
    Pragma: 'no-cache',
    Expires: '0',
    'Content-Disposition': 'inline',
    'X-Content-Type-Options': 'nosniff',
  });

  const keyBytes = ticket.key_bytes;
  const readStream = fs.createReadStream(song.audio_path, { highWaterMark: 65536 });
  let byteOffset = 0;

  readStream.on('data', (chunk) => {
    const out = Buffer.allocUnsafe(chunk.length);
    for (let i = 0; i < chunk.length; i++) {
      out[i] = chunk[i] ^ keyBytes[(byteOffset + i) & 31];
    }
    byteOffset += chunk.length;
    res.write(out);
  });

  readStream.on('end', () => res.end());
  readStream.on('error', () => res.destroy());
});

app.get('/:song_id(\\d+)/:file_type', loginRequired, async (req, res, next) => {
  const { file_type } = req.params;
  if (!['audio', 'image', 'lyrics'].includes(file_type)) {
    return next();
  }
  if (file_type === 'audio') {
    return res.status(403).send('Direct audio file downloads are disabled.');
  }

  const songId = parseInt(req.params.song_id, 10);
  const song = await getSongById(songId);
  if (!song) return res.status(404).send('Song not found');

  const extMap = {
    image: ['.jpg', '.png'],
    lyrics: ['.lrc'],
  };

  for (const ext of extMap[file_type] || []) {
    if (song.files[ext] && isSafeSubpath(song.files[ext])) {
      res.type(getContentType(ext));
      return res.sendFile(song.files[ext]);
    }
  }

  if (song.audio_path && isSafeSubpath(song.audio_path)) {
    try {
      const metadata = await parseFile(song.audio_path);
      if (file_type === 'lyrics') {
        const lyrics = extractEmbeddedLyricsFromMetadata(metadata);
        if (lyrics) {
          res.setHeader('Content-Type', 'text/plain; charset=utf-8');
          return res.send(lyrics);
        }
      }
      if (file_type === 'image' && metadata.common?.picture?.length > 0) {
        const pic = metadata.common.picture[0];
        res.setHeader('Content-Type', pic.format || 'image/jpeg');
        return res.send(Buffer.from(pic.data));
      }
    } catch {
      // Ignore metadata error and fall through to 404
    }
  }

  return res.status(404).send(`${file_type} not found`);
});

// ==================== LIBRARY, FAVORITES & PLAYLISTS ====================
app.get('/songs', loginRequired, async (req, res) => {
  const lib = await getLibrary();
  const map = {};
  for (const s of lib) map[s.id] = s.name;
  res.json(map);
});

app.get('/songs/metadata', loginRequired, async (req, res) => {
  const lib = await getLibrary();
  const favRows = db
    .prepare('SELECT song_key FROM favorites WHERE user_id = ?')
    .all(req.session.user_id);
  const favKeys = new Set(favRows.map((r) => r.song_key));

  const result = lib.map((s) => ({
    id: s.id,
    key: s.key,
    name: s.name,
    title: s.title,
    artist: s.artist,
    album: s.album,
    duration: s.duration,
    has_lyrics: s.has_lyrics,
    has_cover: s.has_cover,
    favorite: favKeys.has(s.key),
  }));
  res.json(result);
});

app.post('/library/rescan', loginRequired, async (req, res) => {
  const lib = await scanLibrary(DIRECTORY);
  res.json({ status: 'ok', total_songs: lib.length });
});

app.post('/favorites/:song_id', loginRequired, async (req, res) => {
  const songId = parseInt(req.params.song_id, 10);
  const song = await getSongById(songId);
  if (!song) return res.status(404).json({ error: 'Song not found' });

  const userId = req.session.user_id;
  const existing = db
    .prepare('SELECT 1 FROM favorites WHERE user_id = ? AND song_key = ?')
    .get(userId, song.key);

  if (existing) {
    db.prepare('DELETE FROM favorites WHERE user_id = ? AND song_key = ?').run(userId, song.key);
    return res.json({ favorite: false, song_id: songId });
  } else {
    db.prepare('INSERT INTO favorites (user_id, song_key) VALUES (?, ?)').run(userId, song.key);
    return res.json({ favorite: true, song_id: songId });
  }
});

app.get('/playlists', loginRequired, async (req, res) => {
  const userId = req.session.user_id;
  const lib = await getLibrary();
  const keyToId = new Map(lib.map((s) => [s.key, s.id]));

  const favRows = db
    .prepare('SELECT song_key FROM favorites WHERE user_id = ? ORDER BY created_at ASC')
    .all(userId);
  const favSongIds = favRows.map((r) => keyToId.get(r.song_key)).filter((id) => id !== undefined);

  const output = [
    {
      id: 'favorites',
      name: 'Favorites',
      is_system: true,
      song_ids: favSongIds,
    },
  ];

  const pls = db
    .prepare('SELECT id, name, created_at FROM playlists WHERE user_id = ? ORDER BY id ASC')
    .all(userId);

  for (const p of pls) {
    const songRows = db
      .prepare('SELECT song_key FROM playlist_songs WHERE playlist_id = ? ORDER BY position ASC')
      .all(p.id);
    const songIds = songRows.map((r) => keyToId.get(r.song_key)).filter((id) => id !== undefined);
    output.push({
      id: p.id,
      name: p.name,
      is_system: false,
      song_ids: songIds,
    });
  }

  res.json(output);
});

app.post('/playlists', loginRequired, (req, res) => {
  const name = String(req.body?.name || '').trim();
  if (name.length < 1 || name.length > 50) {
    return res.status(400).json({ error: 'Playlist name must be 1-50 characters.' });
  }
  if (name.toLowerCase() === 'favorites') {
    return res.status(400).json({ error: 'Favorites is a reserved playlist name.' });
  }

  const info = db
    .prepare('INSERT INTO playlists (user_id, name) VALUES (?, ?)')
    .run(req.session.user_id, name);

  res.status(201).json({
    id: Number(info.lastInsertRowid),
    name,
    is_system: false,
    song_ids: [],
  });
});

app.delete('/playlists/:playlist_id', loginRequired, (req, res) => {
  const { playlist_id } = req.params;
  if (playlist_id === 'favorites') {
    return res.status(400).json({ error: 'Cannot delete the Favorites playlist.' });
  }
  const pid = parseInt(playlist_id, 10);
  if (isNaN(pid)) return res.status(404).json({ error: 'Playlist not found' });

  db.prepare('DELETE FROM playlists WHERE id = ? AND user_id = ?').run(pid, req.session.user_id);
  res.json({ deleted: true });
});

app.all('/playlists/:playlist_id/songs', loginRequired, async (req, res) => {
  if (!['POST', 'DELETE'].includes(req.method)) return res.status(405).end();

  const userId = req.session.user_id;
  const songId = req.body?.song_id;
  const song = Number.isInteger(songId) ? await getSongById(songId) : null;
  if (!song) return res.status(400).json({ error: 'Invalid song ID' });

  const { playlist_id } = req.params;
  if (playlist_id === 'favorites') {
    if (req.method === 'POST') {
      db.prepare('INSERT OR IGNORE INTO favorites (user_id, song_key) VALUES (?, ?)').run(
        userId,
        song.key
      );
      return res.json({ added: true, favorite: true });
    } else {
      db.prepare('DELETE FROM favorites WHERE user_id = ? AND song_key = ?').run(userId, song.key);
      return res.json({ removed: true, favorite: false });
    }
  }

  const pid = parseInt(playlist_id, 10);
  if (isNaN(pid)) return res.status(404).json({ error: 'Playlist not found' });

  const pl = db
    .prepare('SELECT id FROM playlists WHERE id = ? AND user_id = ?')
    .get(pid, userId);
  if (!pl) return res.status(404).json({ error: 'Playlist not found' });

  if (req.method === 'POST') {
    const posRow = db
      .prepare('SELECT COALESCE(MAX(position), 0) + 1 AS next_pos FROM playlist_songs WHERE playlist_id = ?')
      .get(pid);
    db.prepare(
      'INSERT OR IGNORE INTO playlist_songs (playlist_id, song_key, position) VALUES (?, ?, ?)'
    ).run(pid, song.key, posRow.next_pos);
    return res.json({ added: true });
  } else {
    db.prepare('DELETE FROM playlist_songs WHERE playlist_id = ? AND song_key = ?').run(
      pid,
      song.key
    );
    return res.json({ removed: true });
  }
});

// ==================== RADIO & SERVER STATE ====================
class CountdownTimer {
  constructor(duration, callback) {
    this.duration = Math.max(1, Math.floor(duration));
    this.elapsed = 0;
    this.running = false;
    this.callback = callback;
    this._interval = null;
  }
  start() {
    this.running = true;
    this._interval = setInterval(() => {
      if (!this.running) return;
      this.elapsed += 1;
      if (this.elapsed >= this.duration) {
        const cb = this.callback;
        this.stop();
        if (cb) cb();
      }
    }, 1000);
  }
  stop() {
    this.running = false;
    if (this._interval) {
      clearInterval(this._interval);
      this._interval = null;
    }
  }
  getElapsedTime() {
    const mins = String(Math.floor(this.elapsed / 60)).padStart(2, '0');
    const secs = String(this.elapsed % 60).padStart(2, '0');
    return `${mins}:${secs}`;
  }
}

async function chooseNextRadioSong(direction = 'next') {
  const lib = await getLibrary();
  if (!lib.length) return null;
  const total = lib.length;

  if (direction === 'previous') {
    while (RADIO_HISTORY.length > 0) {
      const prevId = RADIO_HISTORY.pop();
      if (prevId >= 0 && prevId < total && prevId !== currentradioID) {
        RADIO_DECK.unshift(currentradioID);
        currentradioID = prevId;
        return currentradioID;
      }
    }
  }

  if (currentradioID !== null && currentradioID >= 0 && currentradioID < total) {
    if (!RADIO_HISTORY.length || RADIO_HISTORY[RADIO_HISTORY.length - 1] !== currentradioID) {
      RADIO_HISTORY.push(currentradioID);
      if (RADIO_HISTORY.length > 100) RADIO_HISTORY.shift();
    }
  }

  RADIO_DECK = RADIO_DECK.filter((sid) => sid >= 0 && sid < total);
  if (!RADIO_DECK.length) {
    RADIO_DECK = Array.from({ length: total }, (_, i) => i);
    for (let i = RADIO_DECK.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [RADIO_DECK[i], RADIO_DECK[j]] = [RADIO_DECK[j], RADIO_DECK[i]];
    }
    if (total > 1 && RADIO_DECK[0] === currentradioID) {
      const swapIdx = Math.floor(Math.random() * (total - 1)) + 1;
      [RADIO_DECK[0], RADIO_DECK[swapIdx]] = [RADIO_DECK[swapIdx], RADIO_DECK[0]];
    }
  }

  currentradioID = RADIO_DECK.shift();
  return currentradioID;
}

async function runTimer(songId) {
  const song = await getSongById(songId);
  const timeleng = song && song.duration > 0 ? song.duration : 180;
  if (radioTimer) radioTimer.stop();
  radioTimer = new CountdownTimer(timeleng, radioloop);
  radioTimer.start();
}

async function radioloop() {
  const lib = await getLibrary();
  if (!lib.length) return;
  const nextId = await chooseNextRadioSong('next');
  if (nextId !== null) {
    await runTimer(nextId);
    console.log(`Radio switched to ID ${nextId}: ${lib[nextId].title}`);
  }
}

app.get('/radio', loginRequired, (req, res) => {
  const currentProgress = radioTimer ? radioTimer.getElapsedTime() : '00:00';
  res.json([currentradioID, currentProgress]);
});

app.post('/radio/:direction', loginRequired, async (req, res) => {
  const lib = await getLibrary();
  if (!lib.length) return res.status(404).json({ error: 'No songs available' });
  const { direction } = req.params;
  if (!['next', 'previous'].includes(direction)) {
    return res.status(400).json({ error: 'Unknown radio direction' });
  }
  const nextId = await chooseNextRadioSong(direction);
  await runTimer(nextId);
  res.json({
    song_id: nextId,
    song_name: lib[nextId].title,
    progress: '00:00',
  });
});

app.get('/state', loginRequired, async (req, res) => {
  const lib = await getLibrary();
  const currentProgress = radioTimer ? radioTimer.getElapsedTime() : '00:00';
  const currentSong = await getSongById(currentradioID);
  res.json({
    status: radioTimer && radioTimer.running ? 'running' : 'idle',
    total_songs: lib.length,
    current_song_id: currentradioID,
    current_song_name: currentSong ? currentSong.title : null,
    current_progress: currentProgress,
    radio_running: Boolean(radioTimer && radioTimer.running),
    server_duration: radioTimer ? radioTimer.elapsed : 0,
  });
});

// ==================== SYNC HUB & CROSS-DEVICE ROUTES ====================
const syncHub = createSyncHub({
  db,
  sessionMiddleware,
  getSongById,
  allowedOrigins: allowedOriginsList,
});

const syncRuntimeInfo = {
  protocol: IS_HTTPS ? 'https' : 'http',
  port: 8080,
  certPem: null,
};

app.get('/sync/info', loginRequired, async (req, res) => {
  const proto = syncRuntimeInfo.protocol;
  const port = syncRuntimeInfo.port;
  const boundHost = syncRuntimeInfo.host || SERVER_CONFIG.host || '0.0.0.0';
  let urls;
  if (boundHost !== '0.0.0.0' && boundHost !== '::') {
    urls = [`${proto}://${boundHost}:${port}`];
  } else {
    const lanIps = getLanIPv4Addresses();
    urls = lanIps.length
      ? lanIps.map((ip) => `${proto}://${ip}:${port}`)
      : [`${proto}://localhost:${port}`];
  }

  const primaryUrl = urls[0];
  let qrDataUrl = '';
  try {
    qrDataUrl = await QRCode.toDataURL(primaryUrl, {
      margin: 1,
      width: 240,
      color: { dark: '#111827', light: '#ffffff' },
    });
  } catch {
    qrDataUrl = '';
  }

  res.json({
    username: req.session.username,
    protocol: proto,
    port,
    urls,
    primaryUrl,
    qrDataUrl,
    hasCert: Boolean(syncRuntimeInfo.certPem),
  });
});

app.get('/sync/cert', (req, res) => {
  if (!syncRuntimeInfo.certPem) {
    return res.status(404).send('HTTPS certificate not enabled.');
  }
  res.setHeader('Content-Type', 'application/x-x509-ca-cert');
  res.setHeader('Content-Disposition', 'attachment; filename="music-player-sync.crt"');
  res.send(syncRuntimeInfo.certPem);
});

// ==================== LOCAL ADMIN PANEL API (LOOPBACK + TOKEN ONLY) ====================
const serverStartedAtMs = Date.now();
let activeServerHandle = null;

function isLocalAdminAddress(addr = '') {
  const normalized = String(addr).replace(/^::ffff:/, '');
  if (
    normalized === '127.0.0.1' ||
    normalized === '::1' ||
    normalized === 'localhost'
  ) {
    return true;
  }
  const boundHost = syncRuntimeInfo.host || '';
  if (boundHost && boundHost !== '0.0.0.0' && normalized === boundHost) {
    return getLanIPv4Addresses().includes(normalized);
  }
  return false;
}

function adminRequired(req, res, next) {
  if (!ADMIN_TOKEN) {
    return res.status(403).json({ error: 'Admin API is not enabled.' });
  }
  const remote = req.socket?.remoteAddress || req.ip || '';
  if (!isLocalAdminAddress(remote)) {
    return res.status(403).json({ error: 'Admin API is restricted to this machine.' });
  }
  if (isKeyRateLimited(ADMIN_AUTH_ATTEMPTS, remote, 5, 300)) {
    return res.status(429).json({ error: 'Too many failed admin authentication attempts.' });
  }
  const sentToken = String(req.headers['x-admin-token'] || '');
  if (!sentToken || !safeCompare(sentToken, ADMIN_TOKEN)) {
    recordKeyAttempt(ADMIN_AUTH_ATTEMPTS, remote, 300);
    return res.status(401).json({ error: 'Invalid admin token.' });
  }
  ADMIN_AUTH_ATTEMPTS.delete(remote);
  next();
}

function getAdminUsersSnapshot() {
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

  return users.map((u) => {
    const onlineDevices = syncHub.getUserOnlineDevices(u.id);
    return {
      id: u.id,
      username: u.username,
      createdAt: u.created_at,
      favoritesCount: u.favorites_count,
      playlistsCount: u.playlists_count,
      onlineDevices,
      onlineCount: onlineDevices.length,
      syncedCount: onlineDevices.filter((d) => d.joinedSync).length,
      savedCalibrations: calByUser.get(u.id) || [],
    };
  });
}

app.get('/admin/api/status', adminRequired, async (req, res) => {
  const lib = await getLibrary();
  const proto = syncRuntimeInfo.protocol;
  const port = syncRuntimeInfo.port;
  const boundHost = syncRuntimeInfo.host || SERVER_CONFIG.host || '0.0.0.0';
  let urls;
  if (boundHost !== '0.0.0.0' && boundHost !== '::') {
    urls = [`${proto}://${boundHost}:${port}`];
  } else {
    const lanIps = getLanIPv4Addresses();
    urls = lanIps.length
      ? lanIps.map((ip) => `${proto}://${ip}:${port}`)
      : [`${proto}://127.0.0.1:${port}`];
  }

  let onlineUsers = 0;
  let onlineDevices = 0;
  let syncedDevices = 0;
  for (const room of syncHub.rooms.values()) {
    const connected = Array.from(room.devices.values()).filter((d) => d.connected);
    if (connected.length > 0) {
      onlineUsers++;
      onlineDevices += connected.length;
      syncedDevices += connected.filter((d) => d.joinedSync).length;
    }
  }

  const totalUsers = db.prepare('SELECT COUNT(*) AS cnt FROM users').get()?.cnt || 0;
  res.json({
    running: true,
    uptimeSec: Math.floor((Date.now() - serverStartedAtMs) / 1000),
    protocol: proto,
    host: syncRuntimeInfo.host || SERVER_CONFIG.host,
    port,
    localUrl: `${proto}://127.0.0.1:${port}/`,
    urls,
    totalSongs: lib.length,
    totalUsers,
    onlineUsers,
    onlineDevices,
    syncedDevices,
    inviteCode: currentInviteCode,
    musicDir: DIRECTORY,
  });
});

app.get('/admin/api/users', adminRequired, (req, res) => {
  res.json({ users: getAdminUsersSnapshot() });
});

app.post('/admin/api/users', adminRequired, (req, res) => {
  const username = String(req.body?.username || '').trim();
  const password = String(req.body?.password || '');
  if (!USERNAME_PATTERN.test(username)) {
    return res.status(400).json({
      error: 'Username must be 3-32 characters (letters, numbers, ., _, - only).',
    });
  }
  if (password.length < 8 || password.length > MAX_PASSWORD_LEN) {
    return res.status(400).json({ error: 'Password must be 8-128 characters.' });
  }
  const existing = db
    .prepare('SELECT 1 FROM users WHERE username = ? COLLATE NOCASE')
    .get(username);
  if (existing) {
    return res.status(409).json({ error: 'That username is already registered.' });
  }
  const info = db
    .prepare('INSERT INTO users (username, password_hash) VALUES (?, ?)')
    .run(username, hashPassword(password));
  console.log(`[Admin] Created user "${username}" (ID ${info.lastInsertRowid})`);
  res.status(201).json({ id: Number(info.lastInsertRowid), username });
});

app.post('/admin/api/users/:id/password', adminRequired, (req, res) => {
  const uid = parseInt(req.params.id, 10);
  const password = String(req.body?.password || '');
  if (!Number.isInteger(uid)) return res.status(400).json({ error: 'Invalid user ID.' });
  if (password.length < 8 || password.length > MAX_PASSWORD_LEN) {
    return res.status(400).json({ error: 'Password must be 8-128 characters.' });
  }
  const user = db.prepare('SELECT id, username FROM users WHERE id = ?').get(uid);
  if (!user) return res.status(404).json({ error: 'User not found.' });
  db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hashPassword(password), uid);
  sessionStore.destroyUserSessions(uid);
  console.log(`[Admin] Reset password for user "${user.username}"`);
  res.json({ ok: true, id: uid, username: user.username });
});

app.post('/admin/api/users/:id/kick', adminRequired, (req, res) => {
  const uid = parseInt(req.params.id, 10);
  if (!Number.isInteger(uid)) return res.status(400).json({ error: 'Invalid user ID.' });
  for (const [tok, val] of STREAM_TOKENS.entries()) {
    if (val.user_id === uid) STREAM_TOKENS.delete(tok);
  }
  const disconnected = syncHub.disconnectUser(uid, 'Disconnected by Server Panel');
  sessionStore.destroyUserSessions(uid);
  console.log(`[Admin] Disconnected ${disconnected} device(s) for user ID ${uid}`);
  res.json({ ok: true, disconnected });
});

app.delete('/admin/api/users/:id', adminRequired, (req, res) => {
  const uid = parseInt(req.params.id, 10);
  if (!Number.isInteger(uid)) return res.status(400).json({ error: 'Invalid user ID.' });
  const user = db.prepare('SELECT id, username FROM users WHERE id = ?').get(uid);
  if (!user) return res.status(404).json({ error: 'User not found.' });
  for (const [tok, val] of STREAM_TOKENS.entries()) {
    if (val.user_id === uid) STREAM_TOKENS.delete(tok);
  }
  syncHub.disconnectUser(uid, 'Account deleted by administrator');
  sessionStore.destroyUserSessions(uid);
  db.prepare('DELETE FROM users WHERE id = ?').run(uid);
  console.log(`[Admin] Deleted user "${user.username}" (ID ${uid})`);
  res.json({ deleted: true, id: uid, username: user.username });
});

app.post('/admin/api/rescan', adminRequired, async (req, res) => {
  const lib = await scanLibrary(DIRECTORY);
  console.log(`[Admin] Library rescanned: ${lib.length} song(s)`);
  res.json({ ok: true, totalSongs: lib.length });
});

app.post('/admin/api/invite-code', adminRequired, (req, res) => {
  const nextCode =
    typeof req.body?.inviteCode === 'string' && req.body.inviteCode.trim()
      ? req.body.inviteCode.trim()
      : crypto.randomBytes(12).toString('hex');
  currentInviteCode = nextCode;
  saveServerConfig(APP_ROOT, { inviteCode: nextCode });
  console.log(`[Admin] Invite code updated`);
  res.json({ ok: true, inviteCode: nextCode });
});

app.post('/admin/api/shutdown', adminRequired, (req, res) => {
  console.log('[Admin] Graceful shutdown requested from Server Panel...');
  res.json({ ok: true });
  setTimeout(async () => {
    try {
      if (activeServerHandle) await activeServerHandle.close();
    } catch {
      // ignore
    }
    process.exit(0);
  }, 150);
});

// Serve built React frontend
if (fs.existsSync(CLIENT_DIST)) {
  app.use(express.static(CLIENT_DIST, { dotfiles: 'deny', index: 'index.html' }));
  app.get('*', (req, res) => {
    res.sendFile(path.join(CLIENT_DIST, 'index.html'));
  });
}

// Never leak internal stack traces in HTTP error responses
app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  if (err && err.type === 'entity.too.large') {
    return res.status(413).json({ error: 'Request payload too large.' });
  }
  if (err && err.type === 'entity.parse.failed') {
    return res.status(400).json({ error: 'Malformed JSON body.' });
  }
  return res.status(err?.status || 500).json({ error: 'Internal server error.' });
});

// ==================== STARTUP & CLI ====================
function getLocalIpAddresses() {
  return getLanIPv4Addresses();
}

function getSafeRedirectHost(rawHostHeader, fallbackHost, port) {
  const fallback = `${fallbackHost !== '0.0.0.0' && fallbackHost !== '::' ? fallbackHost : '127.0.0.1'}:${port}`;
  if (!rawHostHeader || typeof rawHostHeader !== 'string') return fallback;
  const cleaned = rawHostHeader.trim();
  if (/[\r\n\s/@\\]/.test(cleaned)) return fallback;

  // Extract hostname without optional :port
  const m = /^(\[[^\]]+\]|[^:]+)(?::(\d{1,5}))?$/.exec(cleaned);
  if (!m) return fallback;
  const hostname = m[1].toLowerCase();
  const allowedHosts = new Set([
    'localhost',
    '127.0.0.1',
    '[::1]',
    os.hostname().toLowerCase(),
    ...getLanIPv4Addresses().map((ip) => ip.toLowerCase()),
  ]);
  if (fallbackHost && fallbackHost !== '0.0.0.0') allowedHosts.add(fallbackHost.toLowerCase());
  if (!allowedHosts.has(hostname)) return fallback;
  return m[2] ? `${m[1]}:${m[2]}` : `${m[1]}:${port}`;
}

function getSafeRedirectPath(rawUrl) {
  const cleaned = String(rawUrl || '/').replace(/[\r\n]/g, '');
  // Collapse multiple leading slashes to prevent protocol-relative open redirects (//evil.com)
  return '/' + cleaned.replace(/^\/+/, '');
}

export async function startMusicPlayerServer({
  host = SERVER_CONFIG.host || '0.0.0.0',
  port = SERVER_CONFIG.port || 8080,
  useHttps = IS_HTTPS,
} = {}) {
  let server;
  let innerHttpsServer = null;
  let innerHttpRedirect = null;

  if (useHttps) {
    const lanIps = getLanIPv4Addresses();
    const tls = await ensureTlsCertificate(CERTS_DIR, lanIps);
    syncRuntimeInfo.certPem = tls.cert;
    syncRuntimeInfo.protocol = 'https';

    innerHttpsServer = https.createServer({ key: tls.private, cert: tls.cert }, app);
    syncHub.attachServer(innerHttpsServer);

    innerHttpRedirect = http.createServer((req, res) => {
      const targetHost = getSafeRedirectHost(req.headers.host, host, syncRuntimeInfo.port);
      const safePath = getSafeRedirectPath(req.url);
      const loc = `https://${targetHost}${safePath}`;
      res.writeHead(302, { Location: loc, Connection: 'close' });
      res.end();
    });

    // Single-port TCP multiplexer: TLS ClientHello (0x16) -> HTTPS, plain HTTP -> 302 redirect to HTTPS
    server = net.createServer((socket) => {
      socket.on('error', () => {});
      const onReadable = () => {
        const b = socket.read(1);
        if (!b) return;
        socket.removeListener('readable', onReadable);
        socket.unshift(b);
        if (b[0] === 0x16) {
          innerHttpsServer.emit('connection', socket);
        } else {
          innerHttpRedirect.emit('connection', socket);
        }
      };
      socket.on('readable', onReadable);
    });
  } else {
    syncRuntimeInfo.certPem = null;
    syncRuntimeInfo.protocol = 'http';
    server = http.createServer(app);
    syncHub.attachServer(server);
  }

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, resolve);
  });

  const actualPort = server.address().port;
  syncRuntimeInfo.port = actualPort;
  syncRuntimeInfo.host = host;

  const handle = {
    server,
    port: actualPort,
    protocol: syncRuntimeInfo.protocol,
    async close() {
      if (radioTimer) radioTimer.stop();
      await syncHub.close();
      await new Promise((resolve) => server.close(resolve));
      if (innerHttpsServer) {
        try { innerHttpsServer.close(); } catch {}
      }
      if (innerHttpRedirect) {
        try { innerHttpRedirect.close(); } catch {}
      }
    },
  };
  activeServerHandle = handle;
  return handle;
}

async function main() {
  if (!fs.existsSync(DIRECTORY)) {
    fs.mkdirSync(DIRECTORY, { recursive: true });
    console.log(`Created music directory at: ${DIRECTORY}`);
  } else {
    console.log(`Music directory found: ${DIRECTORY}`);
  }

  const lib = await scanLibrary(DIRECTORY);
  console.log(`Indexed ${lib.length} songs from ${DIRECTORY}`);
  await radioloop();

  const hostInput = SERVER_CONFIG.host || '0.0.0.0';
  const portInput = SERVER_CONFIG.port || 8080;

  const srv = await startMusicPlayerServer({
    host: hostInput,
    port: portInput,
    useHttps: IS_HTTPS,
  });

  const browserHost = hostInput !== '0.0.0.0' ? hostInput : '127.0.0.1';
  const url = `${srv.protocol}://${browserHost}:${srv.port}/`;
  console.log(`\n========================================`);
  console.log(`Music Server Listening: ${url}`);
  for (const addr of getLocalIpAddresses()) {
    console.log(`LAN URL:                ${srv.protocol}://${addr}:${srv.port}/`);
  }
  console.log(`Invite Code:            ${currentInviteCode}`);
  console.log(`========================================\n`);

  if (SERVER_CONFIG.autoOpenBrowser) {
    open(url).catch(() => {});
  }
}

const isMainModule =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename);
if (isMainModule) {
  main().catch((err) => {
    console.error('Server startup failed:', err);
    process.exit(1);
  });
}

export { app, db, syncHub, INVITE_CODE, SERVER_CONFIG };