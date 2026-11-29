'use strict';
/* ══════════════════════════════════════════════════════════════
   التخزين السحابي — Turso (قاعدة SQLite موزّعة) عبر HTTP
   بروتوكول Hrana /v2/pipeline — بلا أي اعتماديات خارجية
   الصيغة والأنواع موثقة في: docs.turso.tech/sdk/http/reference
   ══════════════════════════════════════════════════════════════ */
const https = require('https');
const http = require('http');

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS users (
    username TEXT PRIMARY KEY, display_name TEXT NOT NULL,
    avatar TEXT NOT NULL DEFAULT '🦊', salt TEXT NOT NULL, hash TEXT NOT NULL,
    xp INTEGER NOT NULL DEFAULT 0, games INTEGER NOT NULL DEFAULT 0, wins INTEGER NOT NULL DEFAULT 0,
    best INTEGER NOT NULL DEFAULT 0, correct_votes INTEGER NOT NULL DEFAULT 0, total_votes INTEGER NOT NULL DEFAULT 0,
    as_accused INTEGER NOT NULL DEFAULT 0, times_caught INTEGER NOT NULL DEFAULT 0,
    history TEXT NOT NULL DEFAULT '[]', banned INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL, last_login_at INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL DEFAULT 0
  )`,
  `CREATE TABLE IF NOT EXISTS sessions (token TEXT PRIMARY KEY, u TEXT NOT NULL, exp INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS admin_sessions (token TEXT PRIMARY KEY, exp INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS chat_messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT, d INTEGER NOT NULL,
    room TEXT NOT NULL DEFAULT '', from_name TEXT NOT NULL DEFAULT 'لاعب',
    avatar TEXT NOT NULL DEFAULT '💬', text TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_chat_d ON chat_messages(d)`
];

function decodeCell(cell) {
  if (!cell || cell.type === 'null') return null;
  if (cell.type === 'integer') return parseInt(cell.value, 10);
  if (cell.type === 'float') return parseFloat(cell.value);
  if (cell.type === 'blob') return Buffer.from(cell.value, 'base64');
  return cell.value;
}
function rowsToObjects(result) {
  const cols = ((result && result.cols) || []).map(c => c.name);
  return ((result && result.rows) || []).map(row => {
    const o = {};
    row.forEach((cell, i) => { o[cols[i]] = decodeCell(cell); });
    return o;
  });
}

class TursoStore {
  /* url: libsql://taq-org.turso.io  (أو https://…)  token: من `turso db tokens create` */
  constructor(url, token) {
    const clean = String(url).trim().replace(/\/+$/, '');
    this.base = clean.replace(/^libsql:\/\//i, 'https://').replace(/^turso:\/\//i, 'https://');
    this.token = String(token).trim();
    this.isLocalMock = /^http:\/\/(127\.0\.0\.1|localhost)(:|\/|$)/i.test(this.base); /* للاختبار المحلي فقط */
  }
  _post(body) {
    return new Promise((resolve, reject) => {
      const data = JSON.stringify(body);
      const u = new URL(this.base + '/v2/pipeline');
      const transport = u.protocol === 'http:' ? http : https;
      const req = transport.request({
        method: 'POST', hostname: u.hostname, port: u.port || (u.protocol === 'http:' ? 80 : 443), path: u.pathname,
        headers: { 'Authorization': 'Bearer ' + this.token, 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) },
        timeout: 15000
      }, res => {
        let buf = ''; res.on('data', c => { buf += c; if (buf.length > 4 * 1024 * 1024) res.destroy(); });
        res.on('end', () => { try { resolve({ status: res.statusCode, json: JSON.parse(buf) }); } catch (e) { reject(new Error('رد Turso غير صالح')); } });
      });
      req.on('timeout', () => req.destroy(new Error('انتهت مهلة الاتصال بـ Turso')));
      req.on('error', reject);
      req.write(data); req.end();
    });
  }
  async tq(sql, args = []) {
    const argVals = (args || []).map(a => {
      if (a === null || a === undefined) return { type: 'null', value: null };
      if (typeof a === 'number' && Number.isFinite(a)) return Number.isInteger(a) ? { type: 'integer', value: String(a) } : { type: 'float', value: String(a) };
      if (typeof a === 'boolean') return { type: 'integer', value: a ? '1' : '0' };
      return { type: 'text', value: String(a) };
    });
    const { status, json } = await this._post({ requests: [{ type: 'execute', stmt: { sql, args: argVals } }, { type: 'close' }] });
    if (status !== 200) {
      const hint = json && json.error ? (typeof json.error === 'string' ? json.error : (json.error.message || '')) : '';
      throw new Error('Turso رد ' + status + (hint ? ': ' + hint : ''));
    }
    const result = json.results && json.results[0];
    if (!result || result.type !== 'ok') {
      const msg = result && result.error ? (result.error.message || JSON.stringify(result.error)) : 'خطأ غير معروف';
      throw new Error('Turso: ' + msg);
    }
    return result.response.result;
  }
  async init() {
    for (const stmt of SCHEMA) await this.tq(stmt);
    await this.sweepSessions();
  }

  static rowToUser(r) {
    if (!r) return null;
    let hist = [];
    try { hist = JSON.parse(r.history || '[]'); } catch (_) {}
    return {
      key: r.username, username: r.display_name, avatar: r.avatar || '🦊', salt: r.salt, hash: r.hash,
      xp: r.xp | 0, games: r.games | 0, wins: r.wins | 0, best: r.best | 0,
      correctVotes: r.correct_votes | 0, totalVotes: r.total_votes | 0,
      asAccused: r.as_accused | 0, timesCaught: r.times_caught | 0,
      history: Array.isArray(hist) ? hist : [], banned: !!r.banned,
      createdAt: r.created_at | 0, lastLoginAt: r.last_login_at | 0, updatedAt: r.updated_at | 0
    };
  }

  async playersCount() { const r = await this.tq('SELECT COUNT(*) AS c FROM users'); return rowsToObjects(r)[0].c; }
  async getUser(key) { const r = await this.tq('SELECT * FROM users WHERE username = ?', [key]); return TursoStore.rowToUser(rowsToObjects(r)[0]); }
  async createUser(u) {
    await this.tq('INSERT INTO users (username, display_name, avatar, salt, hash, xp, games, wins, best, correct_votes, total_votes, as_accused, times_caught, history, banned, created_at, last_login_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
      [u.key, u.username, u.avatar || '🕶️', u.salt, u.hash, u.xp | 0, u.games | 0, u.wins | 0, u.best | 0, u.correctVotes | 0, u.totalVotes | 0, u.asAccused | 0, u.timesCaught | 0, JSON.stringify(u.history || []), u.banned ? 1 : 0, u.createdAt | 0, u.lastLoginAt | 0, u.updatedAt | 0]);
  }
  async saveUser(u) {
    await this.tq('UPDATE users SET display_name=?, avatar=?, salt=?, hash=?, xp=?, games=?, wins=?, best=?, correct_votes=?, total_votes=?, as_accused=?, times_caught=?, history=?, banned=?, last_login_at=?, updated_at=? WHERE username=?',
      [u.username, u.avatar || '🦊', u.salt, u.hash, u.xp | 0, u.games | 0, u.wins | 0, u.best | 0, u.correctVotes | 0, u.totalVotes | 0, u.asAccused | 0, u.timesCaught | 0, JSON.stringify(u.history || []), u.banned ? 1 : 0, u.lastLoginAt | 0, u.updatedAt | 0, u.key]);
  }
  async deleteUser(key) { await this.tq('DELETE FROM users WHERE username = ?', [key]); }
  async listUsersByXP() { const r = await this.tq('SELECT * FROM users ORDER BY xp DESC'); return rowsToObjects(r).map(TursoStore.rowToUser); }
  async leaderboard() { const r = await this.tq('SELECT * FROM users WHERE banned = 0 ORDER BY xp DESC LIMIT 30'); return rowsToObjects(r).map(TursoStore.rowToUser); }

  async createSession(token, u, exp) { await this.tq('INSERT INTO sessions (token, u, exp) VALUES (?,?,?)', [token, u, exp]); }
  async getSession(token) { const r = await this.tq('SELECT u, exp FROM sessions WHERE token = ?', [token]); const o = rowsToObjects(r)[0]; return o ? { u: o.u, exp: o.exp } : null; }
  async deleteSession(token) { await this.tq('DELETE FROM sessions WHERE token = ?', [token]); }
  async deleteUserSessions(key) { await this.tq('DELETE FROM sessions WHERE u = ?', [key]); }
  async sweepSessions() {
    const now = Date.now();
    await this.tq('DELETE FROM sessions WHERE exp < ?', [now]);
    await this.tq('DELETE FROM admin_sessions WHERE exp < ?', [now]);
  }
  async createAdminSession(token, exp) { await this.tq('INSERT INTO admin_sessions (token, exp) VALUES (?,?)', [token, exp]); }
  async getAdminSession(token) { const r = await this.tq('SELECT exp FROM admin_sessions WHERE token = ?', [token]); const o = rowsToObjects(r)[0]; return o ? { exp: o.exp } : null; }
  async deleteAdminSession(token) { await this.tq('DELETE FROM admin_sessions WHERE token = ?', [token]); }

  async addChatMessage(m) {
    await this.tq('INSERT INTO chat_messages (d, room, from_name, avatar, text) VALUES (?,?,?,?,?)',
      [m.d | 0, String(m.room || '').slice(0, 8), String(m.from || 'لاعب').slice(0, 24), String(m.avatar || '💬').slice(0, 8), String(m.text || '').slice(0, 140)]);
    await this.tq('DELETE FROM chat_messages WHERE id NOT IN (SELECT id FROM chat_messages ORDER BY id DESC LIMIT 500)');
  }
  async listChatMessages() {
    const r = await this.tq('SELECT d, room, from_name, avatar, text FROM chat_messages ORDER BY id DESC LIMIT 200');
    return rowsToObjects(r).map(o => ({ d: o.d, room: o.room, from: o.from_name, avatar: o.avatar, text: o.text }));
  }
  async clearChatMessages() { await this.tq('DELETE FROM chat_messages'); }

  async overview() {
    const r = await this.tq('SELECT COUNT(*) AS players, COALESCE(SUM(games),0) AS totalGames, COALESCE(SUM(wins),0) AS totalWins, COALESCE(SUM(xp),0) AS totalXP, COALESCE(SUM(banned),0) AS banned FROM users');
    const o = rowsToObjects(r)[0];
    const dayStart = new Date(); dayStart.setHours(0, 0, 0, 0);
    const r2 = await this.tq('SELECT COUNT(*) AS c FROM users WHERE created_at >= ?', [dayStart.getTime()]);
    const r3 = await this.tq('SELECT COUNT(*) AS c FROM chat_messages');
    return {
      players: o.players | 0, totalGames: o.totalGames | 0, totalWins: o.totalWins | 0, totalXP: o.totalXP | 0,
      banned: o.banned | 0, newToday: rowsToObjects(r2)[0].c | 0, messages: rowsToObjects(r3)[0].c | 0, dbBytes: 0
    };
  }

  async exportSnapshot() {
    const users = await this.listUsersByXP();
    const messages = (await this.listChatMessages()).reverse();
    const safeUsers = users.map(u => { const { salt, hash, key, ...rest } = u; return rest; });
    return JSON.stringify({ backend: 'turso', exportedAt: new Date().toISOString(), users: safeUsers, chatLog: messages }, null, 1);
  }
}

module.exports = { TursoStore };
