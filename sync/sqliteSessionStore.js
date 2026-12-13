import session from 'express-session';

const DEFAULT_TTL_MS = 12 * 60 * 60 * 1000;

export class SqliteSessionStore extends session.Store {
  constructor(db) {
    super();
    this.db = db;
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS sessions (
        sid TEXT PRIMARY KEY,
        user_id INTEGER,
        sess TEXT NOT NULL,
        expires_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions(expires_at);
      CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
    `);

    this.stmtGet = this.db.prepare(
      'SELECT sess, expires_at FROM sessions WHERE sid = ?'
    );
    this.stmtSet = this.db.prepare(`
      INSERT INTO sessions (sid, user_id, sess, expires_at)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(sid) DO UPDATE SET
        user_id = excluded.user_id,
        sess = excluded.sess,
        expires_at = excluded.expires_at
    `);
    this.stmtDestroy = this.db.prepare('DELETE FROM sessions WHERE sid = ?');
    this.stmtTouch = this.db.prepare(
      'UPDATE sessions SET expires_at = ? WHERE sid = ?'
    );
    this.stmtPrune = this.db.prepare('DELETE FROM sessions WHERE expires_at <= ?');
    this.stmtDestroyUser = this.db.prepare('DELETE FROM sessions WHERE user_id = ?');

    this.pruneExpired();
  }

  _computeExpiresAt(sess) {
    if (sess && sess.cookie && sess.cookie.expires) {
      const ts = new Date(sess.cookie.expires).getTime();
      if (Number.isFinite(ts)) return ts;
    }
    if (sess && sess.cookie && Number.isFinite(sess.cookie.maxAge)) {
      return Date.now() + sess.cookie.maxAge;
    }
    return Date.now() + DEFAULT_TTL_MS;
  }

  pruneExpired() {
    try {
      this.stmtPrune.run(Date.now());
    } catch {
      // ignore
    }
  }

  get(sid, callback) {
    try {
      const row = this.stmtGet.get(sid);
      if (!row) return callback(null, null);
      if (row.expires_at <= Date.now()) {
        this.stmtDestroy.run(sid);
        return callback(null, null);
      }
      return callback(null, JSON.parse(row.sess));
    } catch (err) {
      return callback(err);
    }
  }

  set(sid, sess, callback) {
    try {
      const expiresAt = this._computeExpiresAt(sess);
      const userId = Number.isInteger(sess?.user_id) ? sess.user_id : null;
      this.stmtSet.run(sid, userId, JSON.stringify(sess), expiresAt);
      if (callback) callback(null);
    } catch (err) {
      if (callback) callback(err);
    }
  }

  touch(sid, sess, callback) {
    try {
      const expiresAt = this._computeExpiresAt(sess);
      this.stmtTouch.run(expiresAt, sid);
      if (callback) callback(null);
    } catch (err) {
      if (callback) callback(err);
    }
  }

  destroy(sid, callback) {
    try {
      this.stmtDestroy.run(sid);
      if (callback) callback(null);
    } catch (err) {
      if (callback) callback(err);
    }
  }

  destroyUserSessions(userId) {
    try {
      this.stmtDestroyUser.run(userId);
    } catch {
      // ignore
    }
  }
}
