import fs from 'fs';
import path from 'path';
import crypto from 'crypto';

export function getDefaultConfig() {
  return {
    host: '0.0.0.0',
    port: 8080,
    https: false,
    musicDir: 'music',
    inviteCode: crypto.randomBytes(12).toString('hex'),
    autoOpenBrowser: false,
    corsOrigins: '',
    sessionSecret: crypto.randomBytes(32).toString('hex'),
  };
}

export function loadServerConfig(appRoot) {
  const configPath = path.join(appRoot, 'server.config.json');
  const defaults = getDefaultConfig();

  let fileCfg = {};
  let existed = false;
  if (fs.existsSync(configPath)) {
    existed = true;
    try {
      const parsed = JSON.parse(fs.readFileSync(configPath, 'utf8'));
      if (parsed && typeof parsed === 'object') fileCfg = parsed;
    } catch {
      fileCfg = {};
    }
  }

  const merged = {
    host: typeof fileCfg.host === 'string' && fileCfg.host.trim() ? fileCfg.host.trim() : defaults.host,
    port:
      Number.isInteger(Number(fileCfg.port)) && Number(fileCfg.port) >= 1 && Number(fileCfg.port) <= 65535
        ? Number(fileCfg.port)
        : defaults.port,
    https: Boolean(fileCfg.https),
    musicDir:
      typeof fileCfg.musicDir === 'string' && fileCfg.musicDir.trim()
        ? fileCfg.musicDir.trim()
        : defaults.musicDir,
    inviteCode:
      typeof fileCfg.inviteCode === 'string' && fileCfg.inviteCode.trim()
        ? fileCfg.inviteCode.trim()
        : defaults.inviteCode,
    autoOpenBrowser: Boolean(fileCfg.autoOpenBrowser),
    corsOrigins: typeof fileCfg.corsOrigins === 'string' ? fileCfg.corsOrigins.trim() : '',
    sessionSecret:
      typeof fileCfg.sessionSecret === 'string' && fileCfg.sessionSecret.length >= 16
        ? fileCfg.sessionSecret
        : defaults.sessionSecret,
  };

  if (!existed) {
    try {
      fs.writeFileSync(configPath, JSON.stringify(merged, null, 2), { mode: 0o600 });
    } catch {
      // ignore if read-only
    }
  }

  // Environment variables override config file when explicitly set
  const effective = { ...merged };
  if (process.env.MUSIC_PLAYER_HOST) effective.host = process.env.MUSIC_PLAYER_HOST.trim();
  if (process.env.MUSIC_PLAYER_PORT) {
    const p = parseInt(process.env.MUSIC_PLAYER_PORT, 10);
    if (Number.isInteger(p) && p >= 0 && p <= 65535) effective.port = p;
  }
  if (process.env.MUSIC_PLAYER_HTTPS !== undefined) {
    effective.https = process.env.MUSIC_PLAYER_HTTPS.toLowerCase() === 'true';
  }
  if (process.env.MUSIC_PLAYER_MUSIC_DIR) {
    effective.musicDir = process.env.MUSIC_PLAYER_MUSIC_DIR.trim();
  }
  if (process.env.MUSIC_PLAYER_INVITE_CODE) {
    effective.inviteCode = process.env.MUSIC_PLAYER_INVITE_CODE.trim();
  }
  if (process.env.MUSIC_PLAYER_SECRET_KEY) {
    effective.sessionSecret = process.env.MUSIC_PLAYER_SECRET_KEY;
  }
  if (process.env.MUSIC_PLAYER_CORS_ORIGINS !== undefined) {
    effective.corsOrigins = process.env.MUSIC_PLAYER_CORS_ORIGINS.trim();
  }
  if (process.env.MUSIC_PLAYER_AUTO_OPEN !== undefined) {
    effective.autoOpenBrowser = process.env.MUSIC_PLAYER_AUTO_OPEN.toLowerCase() === 'true';
  }

  return { config: effective, configPath };
}

export function saveServerConfig(appRoot, nextConfig) {
  const configPath = path.join(appRoot, 'server.config.json');
  const { config: current } = loadServerConfig(appRoot);
  const merged = {
    ...current,
    ...nextConfig,
    port: Math.max(1, Math.min(65535, parseInt(nextConfig.port ?? current.port, 10) || 8080)),
    https: Boolean(nextConfig.https ?? current.https),
    autoOpenBrowser: Boolean(nextConfig.autoOpenBrowser ?? current.autoOpenBrowser),
  };
  fs.writeFileSync(configPath, JSON.stringify(merged, null, 2), { mode: 0o600 });
  return merged;
}
