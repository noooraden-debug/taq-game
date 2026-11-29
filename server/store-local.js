'use strict';
/* ══════════════════════════════════════════════════════════════
   التخزين المحلي — db.json مع كتابة ذرّية ونسخة .bak تلقائية
   نفس واجهة TursoStore (async) حتى يعمل الخادم بأيهما
   ══════════════════════════════════════════════════════════════ */
const fs = require('fs');
const path = require('path');

const DEFAULT_USER = { xp: 0, games: 0, wins: 0, best: 0, correctVotes: 0, totalVotes: 0, asAccused: 0, timesCaught: 0, banned: false };

function normalize(u) {
  const user = Object.assign({}, DEFAULT_USER, u || {});
  user.history = Array.isArray(user.history) ? user.history : [];
  user.key = String(user.key || user.username || '').toLowerCase();
  user.createdAt = user.createdAt || Date.now();
  user.lastLoginAt = user.lastLoginAt || 0;
  user.updatedAt = user.updatedAt || 0;
  user.banned = !!user.banned;
  return user;
}

class LocalStore {
  constructor(dbPath) {
    this.DB_PATH = dbPath;
    this.DB = this._load();
  }
  _load() {
    try {
      const raw = fs.readFileSync(this.DB_PATH, 'utf8');
      const db = JSON.parse(raw);
      if (!db || typeof db !== 'object') throw new Error('bad shape');
      db.users = db.users || {};
      db.sessions = db.sessions || {};
      db.adminSessions = db.adminSessions || {};
      db.chatLog = Array.isArray(db.chatLog) ? db.chatLog : [];
      for (const k of Object.keys(db.users)) db.users[k] = Object.assign({ key: k }, db.users[k]);
      return db;
    } catch (e) {
      if (e.code !== 'ENOENT') {
        try { fs.renameSync(this.DB_PATH, this.DB_PATH + '.corrupt-' + Date.now()); } catch (_) {}
        console.error('⚠️  db.json تالف — تم نقله وبدء قاعدة جديدة');
      }
      return { users: {}, sessions: {}, adminSessions: {}, chatLog: [] };
    }
  }
  _save() {
    fs.mkdirSync(path.dirname(this.DB_PATH), { recursive: true });
    const tmp = this.DB_PATH + '.tmp-' + process.pid;
    fs.writeFileSync(tmp, JSON.stringify(this.DB));
    fs.renameSync(tmp, this.DB_PATH);
    try { fs.copyFileSync(this.DB_PATH, this.DB_PATH + '.bak'); } catch (_) {}
  }
  async init() { await this.sweepSessions(); }

  async playersCount() { return Object.keys(this.DB.users).length; }
  async getUser(key) { const u = this.DB.users[key]; return u ? normalize(u) : null; }
  async createUser(u) { this.DB.users[u.key] = Object.assign({}, u, { key: u.key }); this._save(); }
  async saveUser(u) { if (this.DB.users[u.key]) { this.DB.users[u.key] = Object.assign({}, u, { key: u.key }); this._save(); } }
  async deleteUser(key) { delete this.DB.users[key]; this._save(); }
  async listUsersByXP() { return Object.values(this.DB.users).map(normalize).sort((a, b) => (b.xp || 0) - (a.xp || 0)); }
  async leaderboard() { return (await this.listUsersByXP()).filter(u => !u.banned).slice(0, 30); }

  async createSession(token, u, exp) { this.DB.sessions[token] = { u, exp }; this._save(); }
  async getSession(token) { const s = this.DB.sessions[token]; if (!s) return null; return { u: s.u, exp: s.exp }; }
  async deleteSession(token) { delete this.DB.sessions[token]; this._save(); }
  async deleteUserSessions(key) { for (const tok of Object.keys(this.DB.sessions)) if (this.DB.sessions[tok].u === key) delete this.DB.sessions[tok]; this._save(); }
  async sweepSessions() {
    const now = Date.now(); let dirty = false;
    for (const tok of Object.keys(this.DB.sessions)) if (!this.DB.sessions[tok] || this.DB.sessions[tok].exp < now) { delete this.DB.sessions[tok]; dirty = true; }
    for (const tok of Object.keys(this.DB.adminSessions)) if (!this.DB.adminSessions[tok] || this.DB.adminSessions[tok].exp < now) { delete this.DB.adminSessions[tok]; dirty = true; }
    if (dirty) this._save();
  }
  async createAdminSession(token, exp) { this.DB.adminSessions[token] = { exp }; this._save(); }
  async getAdminSession(token) { const s = this.DB.adminSessions[token]; return s ? { exp: s.exp } : null; }
  async deleteAdminSession(token) { delete this.DB.adminSessions[token]; this._save(); }

  async addChatMessage(m) {
    this.DB.chatLog.push({ d: m.d | 0, room: m.room || '', from: m.from || 'لاعب', avatar: m.avatar || '💬', text: m.text });
    if (this.DB.chatLog.length > 500) this.DB.chatLog = this.DB.chatLog.slice(-500);
    this._save();
  }
  async listChatMessages() { return this.DB.chatLog.slice(-200).reverse(); }
  async clearChatMessages() { this.DB.chatLog = []; this._save(); }

  async overview() {
    const users = Object.values(this.DB.users);
    const dayStart = new Date(); dayStart.setHours(0, 0, 0, 0);
    let dbBytes = 0; try { dbBytes = fs.statSync(this.DB_PATH).size; } catch (_) {}
    return {
      players: users.length,
      totalGames: users.reduce((s, u) => s + (u.games || 0), 0),
      totalWins: users.reduce((s, u) => s + (u.wins || 0), 0),
      totalXP: users.reduce((s, u) => s + (u.xp || 0), 0),
      banned: users.filter(u => u.banned).length,
      newToday: users.filter(u => (u.createdAt || 0) >= dayStart.getTime()).length,
      messages: this.DB.chatLog.length,
      dbBytes
    };
  }

  async exportSnapshot() {
    try { return fs.readFileSync(this.DB_PATH, 'utf8'); } catch (_) { return JSON.stringify(this.DB); }
  }
}

module.exports = { LocalStore, normalizeUser: normalize };
