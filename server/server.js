#!/usr/bin/env node
'use strict';
/* ══════════════════════════════════════════════════════════════
   غرفة التحقيق: من المتهم؟ — الخادم + لوحة الإدارة
   يخزّن بأحد وضعين (بلا أي تغيير على اللعبة):
   • محلياً 💾  db.json ذرّي مع .bak   (الافتراضي — صفر إعداد)
   • سحابياً ☁️  Turso عبر HTTP        (TURSO_URL + TURSO_TOKEN)
   اختيار الوضع تلقائي حسب متغيرات البيئة — لا حاجة لكود مختلف.
   ══════════════════════════════════════════════════════════════ */
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { LocalStore } = require('./store-local');
const { TursoStore } = require('./turso-store');

const PORT = parseInt(process.env.PORT || '8080', 10);
const HOST = process.env.HOST || '0.0.0.0';
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const DB_PATH = path.join(DATA_DIR, 'db.json');
const GAME_FILE = process.env.GAME_FILE || path.join(__dirname, '..', 'غرفة-التحقيق.html');
const MAX_BODY = 16 * 1024;
const SESSION_MS = 30 * 24 * 3600 * 1000;
const ADMIN_SESSION_MS = 12 * 3600 * 1000;
const USER_RE = /^[\u0600-\u06FFa-zA-Z0-9_]{3,20}$/;

/* ── حساب الإدارة (غير محفوظ في القاعدة إطلاقاً) ──────────────── */
const ADMIN_USER = String(process.env.TAQ_ADMIN_USER || 'nor');
const ADMIN_PASS = String(process.env.TAQ_ADMIN_PASSWORD || '2026!');
const ADMIN_SALT = 'taq-admin-static-salt-v1';
const ADMIN_HASH = crypto.scryptSync(ADMIN_PASS, ADMIN_SALT, 32, { N: 16384, r: 8, p: 1 }).toString('hex');
const USING_DEFAULT_ADMIN = !process.env.TAQ_ADMIN_PASSWORD;

const publicUser = u => ({ username: u.username, avatar: u.avatar || '🦊', xp: u.xp || 0, games: u.games || 0, wins: u.wins || 0, best: u.best || 0, correctVotes: u.correctVotes || 0, totalVotes: u.totalVotes || 0, asAccused: u.asAccused || 0, timesCaught: u.timesCaught || 0, history: Array.isArray(u.history) ? u.history.slice(0, 14) : [], createdAt: u.createdAt || Date.now() });
const xpNeed = l => 80 + (l - 1) * 70;
function levelInfo(xp) { let lvl = 1, rem = Math.max(0, xp || 0); while (rem >= xpNeed(lvl)) { rem -= xpNeed(lvl); lvl++; } return { level: lvl, into: rem, need: xpNeed(lvl) }; }
const adminRow = u => ({ username: u.username, avatar: u.avatar || '🦊', xp: u.xp || 0, level: levelInfo(u.xp || 0).level, games: u.games || 0, wins: u.wins || 0, best: u.best || 0, correctVotes: u.correctVotes || 0, totalVotes: u.totalVotes || 0, asAccused: u.asAccused || 0, timesCaught: u.timesCaught || 0, createdAt: u.createdAt || 0, lastLoginAt: u.lastLoginAt || 0, updatedAt: u.updatedAt || 0, banned: !!u.banned });

/* ── كلمات المرور ─────────────────────────────────────────── */
function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(String(password), salt, 32, { N: 16384, r: 8, p: 1 }).toString('hex');
  return { salt, hash };
}
function verifyPassword(password, salt, expectedHex) {
  try {
    const actual = crypto.scryptSync(String(password), salt, 32, { N: 16384, r: 8, p: 1 });
    const expected = Buffer.from(expectedHex, 'hex');
    return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
  } catch (e) { return false; }
}
function verifyAdmin(password) {
  try {
    const actual = crypto.scryptSync(String(password), ADMIN_SALT, 32, { N: 16384, r: 8, p: 1 });
    const expected = Buffer.from(ADMIN_HASH, 'hex');
    return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
  } catch (e) { return false; }
}

/* ── حد المحاولات ─────────────────────────────────────────── */
const hits = new Map();
function rateLimited(ip, bucket, limit, windowMs) {
  const now = Date.now(); const key = ip + '|' + bucket;
  let h = hits.get(key);
  if (!h || h.reset < now) { h = { count: 0, reset: now + windowMs }; hits.set(key, h); }
  h.count += 1;
  if (hits.size > 5000) { for (const [k, v] of hits) if (v.reset < now) hits.delete(k); }
  return h.count > limit;
}

/* ── ردود وأدوات ────────────────────────────────────────────── */
function sendJSON(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  res.end(body);
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', c => { size += c.length; if (size > MAX_BODY) { reject(new Error('too-large')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => { try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); } catch (e) { reject(new Error('bad-json')); } });
    req.on('error', reject);
  });
}
const clientIp = req => (req.headers['x-forwarded-for'] || '').split(',')[0].trim() || (req.socket && req.socket.remoteAddress) || 'unknown';

/* ── منطق التقدّم ──────────────────────────────────────────── */
function applyRecord(u, body) {
  const xp = Math.max(-500, Math.min(500, Math.trunc(Number(body.xp) || 0)));
  if (xp) u.xp = Math.max(0, (u.xp || 0) + xp);
  if (body.vote) { u.totalVotes = (u.totalVotes || 0) + 1; if (body.correctVote) u.correctVotes = (u.correctVotes || 0) + 1; }
  if (body.wasAccused) { u.asAccused = (u.asAccused || 0) + 1; if (body.caught) u.timesCaught = (u.timesCaught || 0) + 1; }
  const g = body.game;
  if (g && typeof g === 'object') {
    const rank = Math.max(1, Math.min(64, Math.trunc(Number(g.rank) || 1)));
    const total = Math.max(0, Math.min(100000, Math.trunc(Number(g.total) || 0)));
    const players = Math.max(1, Math.min(100, Math.trunc(Number(g.players) || 1)));
    u.games = (u.games || 0) + 1;
    if (rank === 1) u.wins = (u.wins || 0) + 1;
    if (total > (u.best || 0)) u.best = total;
    u.history = Array.isArray(u.history) ? u.history : [];
    u.history.unshift({ d: Date.now(), total, rank, players, win: rank === 1 });
    u.history = u.history.slice(0, 14);
  }
  u.updatedAt = Date.now();
}

/* ══ لوحة الإدارة — صفحة HTML كاملة ══════════════════════════ */
const ADMIN_PAGE = `<!DOCTYPE html><html lang="ar" dir="rtl"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow"><title>🕵️ غرفة التحقيق — لوحة الإدارة</title>
<style>
*{box-sizing:border-box;margin:0;padding:0;font-family:'Segoe UI',Tahoma,system-ui}
body{background:#0d0f14;color:#e8e4d8;min-height:100vh;background-image:radial-gradient(circle at 15% -10%,#2a2416 0,transparent 45%),radial-gradient(circle at 110% 110%,#1a2536 0,transparent 45%)}
header{display:flex;align-items:center;justify-content:space-between;padding:14px 22px;border-bottom:1px solid #2a2d36;position:sticky;top:0;background:rgba(13,15,20,.92);backdrop-filter:blur(8px);z-index:5}
h1{font-size:1.05rem;color:#e6c15c;letter-spacing:.5px}h1 small{display:block;color:#8a8f9e;font-size:.68rem;font-weight:400}
.wrap{max-width:1100px;margin:0 auto;padding:18px}
.panel{background:#151823;border:1px solid #262a38;border-radius:14px;padding:18px;margin-bottom:16px;box-shadow:0 10px 30px rgba(0,0,0,.35)}
.panel h2{font-size:.95rem;color:#e6c15c;margin-bottom:12px}
input,select,button{font:inherit;border-radius:9px;border:1px solid #2e3345;background:#1b1f2c;color:#e8e4d8;padding:9px 12px;outline:none}
input:focus{border-color:#e6c15c}
button{cursor:pointer;background:#2a2f42;border-color:#3a4060;transition:.15s}button:hover{border-color:#e6c15c;color:#ffe9a8}
.btn-gold{background:linear-gradient(180deg,#e6c15c,#b8893a);color:#241a06;border:none;font-weight:800}
.btn-danger{background:#3a1c1c;border-color:#6b2f2f;color:#ff9d8a}.btn-ok{background:#17301f;border-color:#2c5a3a;color:#8ae6a8}
.btn-sm{padding:5px 10px;font-size:.75rem}
#adm-login{max-width:420px;margin:8vh auto}
#adm-login form{display:flex;flex-direction:column;gap:12px}
.err{color:#ff8d7a;font-size:.8rem;min-height:1.2em}
.stats{display:grid;grid-template-columns:repeat(auto-fill,minmax(140px,1fr));gap:12px}
.stat{background:#1b1f2c;border:1px solid #262a38;border-radius:12px;padding:12px;text-align:center}
.stat b{display:block;font-size:1.5rem;color:#ffd968}.stat span{font-size:.7rem;color:#8a8f9e}
table{width:100%;border-collapse:collapse;font-size:.8rem}
th,td{padding:8px 6px;border-bottom:1px solid #222633;text-align:right}
th{color:#8a8f9e;font-size:.7rem;letter-spacing:.5px}
tr.banned td{opacity:.45;text-decoration:line-through}
.chip{display:inline-block;background:#1b1f2c;border:1px solid #2e3345;border-radius:20px;padding:2px 9px;font-size:.7rem}
.chip.red{border-color:#6b2f2f;color:#ff9d8a}
.msg{display:flex;gap:10px;align-items:flex-start;padding:8px 4px;border-bottom:1px solid #1e2230;font-size:.8rem}
.msg b{color:#e6c15c}.msg time{color:#6b7080;font-size:.68rem;margin-inline-start:auto;white-space:nowrap}
.toolbar{display:flex;gap:8px;margin-bottom:10px;flex-wrap:wrap}
.toolbar input{flex:1;min-width:160px}
.hidden{display:none!important}.muted{color:#8a8f9e;font-size:.72rem}
.row-actions{display:flex;gap:6px}
code{background:#0d0f14;border:1px solid #262a38;border-radius:5px;padding:1px 6px;font-size:.75em}
</style></head><body>
<header><div><h1>🕵️ غرفة التحقيق <small>لوحة الإدارة — صلاحيات كاملة</small></h1></div>
<div id="adm-actions" class="hidden"><button class="btn-sm" id="btn-export">⬇️ تصدير النسخة الاحتياطية</button> <button class="btn-sm btn-danger" id="btn-logout">خروج</button></div></header>

<div id="adm-login" class="wrap"><div class="panel">
  <h2>🔑 دخول الإدارة</h2>
  <form id="login-form">
    <input id="adm-user" placeholder="اسم المدير" autocomplete="username" autocapitalize="off" spellcheck="false">
    <input id="adm-pass" type="password" placeholder="كلمة المرور" autocomplete="current-password">
    <button type="submit" class="btn-gold">فتح غرفة الأدلة</button>
    <div class="err" id="adm-err"></div>
  </form>
  <p class="muted">هذه الصفحة غير مدرجة ولن تجدها اللعبة. لا تشارك الرابط ولا تسجّل الدخول من جهاز غير موثوق.</p>
</div></div>

<div id="adm-dash" class="wrap hidden">
  <div class="panel"><h2>📊 نبض القضية</h2><div class="stats" id="stat-cards"></div>
    <p class="muted" style="margin-top:10px">التخزين: <code id="db-size">—</code> · آخر تحديث: <span id="updated-at">—</span></p></div>

  <div class="panel"><h2>👥 المحققون المسجلون (<span id="users-count">0</span>)</h2>
    <div class="toolbar"><input id="user-search" placeholder="🔎 بحث بالاسم…"><button class="btn-sm" id="btn-refresh">↻ تحديث</button></div>
    <div style="overflow-x:auto"><table><thead><tr><th>#</th><th>القناع</th><th>الاسم</th><th>المستوى</th><th>XP</th><th>مباريات</th><th>فوز</th><th>أفضل</th><th>انضم</th><th>آخر ظهور</th><th>حالة</th><th>إجراءات</th></tr></thead><tbody id="users-tbody"></tbody></table></div>
  </div>

  <div class="panel"><h2>💬 آخر الرسائل المرسلة (<span id="msg-count">0</span>)</h2>
    <div class="toolbar"><button class="btn-sm btn-danger" id="btn-clear-msgs">🗑️ مسح كل الرسائل</button></div>
    <div id="messages-list"></div>
  </div>
</div>

<script>
const $=s=>document.querySelector(s);
let token=sessionStorage.getItem('taq_admin_token')||'';
const H=()=>({'Authorization':'Bearer '+token,'Content-Type':'application/json'});
async function api(p,body){const r=await fetch('/api/admin'+p,{method:body?'POST':'GET',headers:H(),body:body?JSON.stringify(body):undefined});let d=null;try{d=await r.json()}catch(e){}if(r.status===401){sessionStorage.removeItem('taq_admin_token');location.reload();}return Object.assign({ok:r.ok},d);}
const fmtDate=t=>t?new Date(t).toLocaleDateString('ar-SY',{day:'2-digit',month:'2-digit',year:'2-digit'}):'—';
const fmtTime=t=>t?new Date(t).toLocaleString('ar-SY',{day:'2-digit',month:'2-digit',hour:'2-digit',minute:'2-digit'}):'—';
$('#login-form').addEventListener('submit',async e=>{e.preventDefault();const err=$('#adm-err');err.textContent='';const btn=e.target.querySelector('button[type=submit]');btn.disabled=true;
  try{const r=await fetch('/api/admin/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username:$('#adm-user').value.trim(),password:$('#adm-pass').value})});const d=await r.json().catch(()=>({}));
    if(!r.ok){err.textContent=(d&&d.error)||'فشل الدخول';return;}
    token=d.token;sessionStorage.setItem('taq_admin_token',token);showDash();}finally{btn.disabled=false;}});
$('#btn-logout').addEventListener('click',async()=>{try{await api('/logout',{});}catch(e){}sessionStorage.removeItem('taq_admin_token');location.reload();});
$('#btn-export').addEventListener('click',async()=>{const r=await fetch('/api/admin/export',{headers:H()});const blob=await r.blob();const a=document.createElement('a');a.href=URL.createObjectURL(blob);a.download='taq-backup.json';a.click();URL.revokeObjectURL(a.href);});
$('#btn-refresh').addEventListener('click',()=>{loadOverview();loadUsers();loadMessages();});
$('#user-search').addEventListener('input',renderFilteredUsers);
$('#btn-clear-msgs').addEventListener('click',async()=>{if(!confirm('مسح كل الرسائل المسجلة نهائياً؟'))return;await api('/messages/clear',{});loadMessages();loadOverview();});
let allUsers=[];
async function showDash(){$('#adm-login').classList.add('hidden');$('#adm-dash').classList.remove('hidden');$('#adm-actions').classList.remove('hidden');await Promise.all([loadOverview(),loadUsers(),loadMessages()]);}
async function loadOverview(){
  const o=await api('/overview');if(!o.ok)return;
  const cards=[['👥 اللاعبون',o.players],['🎮 إجمالي المباريات',o.totalGames],['🏆 الانتصارات',o.totalWins],['💬 الرسائل',o.messages],['⭐ XP الموزّع',o.totalXP],['🆕 اليوم',o.newToday],['🚫 المحظورون',o.banned]];
  $('#stat-cards').innerHTML=cards.map(([k,v])=>'<div class="stat"><b>'+v+'</b><span>'+k+'</span></div>').join('');
  $('#db-size').textContent=o.dbBytes?(o.dbBytes+' بايت'):'☁️ Turso (سحابية)';$('#updated-at').textContent=new Date().toLocaleTimeString('ar-SY');
}
function esc(s){return String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));}
async function loadUsers(){const r=await api('/users');if(!r.ok)return;allUsers=r.users||[];renderFilteredUsers();$('#users-count').textContent=allUsers.length;}
function renderFilteredUsers(){
  const q=($('#user-search').value||'').trim().toLowerCase();
  const rows=allUsers.filter(u=>!q||String(u.username).toLowerCase().includes(q));
  $('#users-tbody').innerHTML=rows.map(u=>'<tr class="'+(u.banned?'banned':'')+'"><td>'+u.num+'</td><td>'+esc(u.avatar)+'</td><td>'+esc(u.username)+'</td><td>'+u.level+'</td><td>'+u.xp+'</td><td>'+u.games+'</td><td>'+u.wins+'</td><td>'+u.best+'</td><td>'+fmtDate(u.createdAt)+'</td><td>'+fmtTime(u.lastLoginAt)+'</td><td>'+(u.banned?'<span class="chip red">محظور</span>':'<span class="chip">نشط</span>')+'</td>'
    +'<td><div class="row-actions"><button class="btn-sm '+(u.banned?'btn-ok':'btn-danger')+'" data-act="'+(u.banned?'unban':'ban')+'" data-u="'+esc(u.username)+'">'+(u.banned?'رفع الحظر':'حظر')+'</button><button class="btn-sm" data-act="reset-xp" data-u="'+esc(u.username)+'">تصفير XP</button><button class="btn-sm btn-danger" data-act="delete" data-u="'+esc(u.username)+'">حذف</button></div></td></tr>').join('')
    || '<tr><td colspan="12" class="muted" style="text-align:center;padding:20px">لا يوجد لاعبون مطابقون</td></tr>';
}
$('#users-tbody').addEventListener('click',async e=>{
  const b=e.target.closest('button[data-act]');if(!b)return;
  const act=b.dataset.act,u=b.dataset.u;
  if(act==='delete'&&!confirm('حذف «'+u+'» نهائياً من القاعدة؟ لا يمكن التراجع!'))return;
  if(act==='reset-xp'&&!confirm('تصفير نقاط «'+u+'»؟'))return;
  b.disabled=true;const r=await api('/users/action',{username:u,action:act});if(!r.ok)alert(r.error||'فشل');await Promise.all([loadUsers(),loadOverview()]);
});
async function loadMessages(){
  const r=await api('/messages');if(!r.ok)return;const msgs=r.messages||[];$('#msg-count').textContent=msgs.length;
  $('#messages-list').innerHTML=msgs.map(m=>'<div class="msg"><span>'+esc(m.avatar||'💬')+'</span><div><b>'+esc(m.from)+'</b> <span class="muted">· غرفة '+esc(m.room||'—')+'</span><br>'+esc(m.text)+'</div><time>'+fmtTime(m.d)+'</time></div>').join('')
    || '<p class="muted" style="padding:14px;text-align:center">لا توجد رسائل مسجلة بعد — ستظهر هنا فور إرسال أي لاعب لرسالة في أي غرفة.</p>';
}
if(token){showDash();}else{$('#adm-login').classList.remove('hidden');}
</script></body></html>`;

/* ══ التخزين ═════════════════════════════════════════════════
   STORAGE يُضبط في main() — كل المسارات تستخدم الواجهة الموحّدة */
let STORAGE = null;
async function makeStore() {
  const tursoUrl = (process.env.TURSO_URL || '').trim();
  const tursoToken = (process.env.TURSO_TOKEN || '').trim();
  if (tursoUrl && tursoToken) {
    const store = new TursoStore(tursoUrl, tursoToken);
    await store.init();
    console.log('☁️  القاعدة: Turso سحابية — ' + tursoUrl.replace(/^libsql:\/\//i, 'https://'));
    return store;
  }
  const store = new LocalStore(DB_PATH);
  await store.init();
  console.log('💾  القاعدة: db.json محلية — ' + DB_PATH + ' (مع .bak تلقائياً)');
  return store;
}

/* ── جلسات ────────────────────────────────────────────────── */
async function newSession(username) {
  const token = crypto.randomBytes(32).toString('hex');
  await STORAGE.createSession(token, username, Date.now() + SESSION_MS);
  return token;
}
async function authOf(req) {
  const h = req.headers['authorization'] || '';
  const m = /^Bearer\s+([0-9a-f]{64})$/i.exec(h);
  if (!m) return null;
  const s = await STORAGE.getSession(m[1]);
  if (!s) return null;
  if (s.exp < Date.now()) { await STORAGE.deleteSession(m[1]); return null; }
  return s.u;
}
async function adminAuthOf(req) {
  const h = req.headers['authorization'] || '';
  const m = /^Bearer\s+(adm_[0-9a-f]{48})$/.exec(h);
  if (!m) return false;
  const s = await STORAGE.getAdminSession(m[1]);
  if (!s) return false;
  if (s.exp < Date.now()) { await STORAGE.deleteAdminSession(m[1]); return false; }
  return true;
}

/* ── الراوتر ────────────────────────────────────────────────── */
async function handleApi(req, res, pathname) {
  const ip = clientIp(req);
  const method = req.method || 'GET';

  if (pathname === '/api/health' && method === 'GET') {
    return sendJSON(res, 200, { ok: true, service: 'taq-server', backend: STORAGE.constructor.name === 'TursoStore' ? 'turso' : 'local', players: await STORAGE.playersCount() });
  }

  if (pathname === '/api/chat-log' && method === 'POST') {
    if (rateLimited(ip, 'chatlog', 60, 60 * 1000)) return sendJSON(res, 429, { ok: false, error: 'slow down' });
    const body = await readBody(req);
    const text = String(body.text || '').trim().slice(0, 140);
    if (!text) return sendJSON(res, 400, { ok: false, error: 'رسالة فارغة' });
    await STORAGE.addChatMessage({ d: Date.now(), room: String(body.room || '').slice(0, 8), from: String(body.from || 'لاعب').slice(0, 24), avatar: String(body.avatar || '💬').slice(0, 8), text });
    return sendJSON(res, 200, { ok: true });
  }

  if (pathname === '/api/register' && method === 'POST') {
    if (rateLimited(ip, 'register', 10, 5 * 60 * 1000)) return sendJSON(res, 429, { ok: false, error: 'محاولات كثيرة — حاول بعد قليل' });
    const body = await readBody(req);
    const username = String(body.username || '').trim();
    const password = String(body.password || '');
    const avatar = String(body.avatar || '🕶️').slice(0, 8);
    if (!USER_RE.test(username)) return sendJSON(res, 400, { ok: false, error: 'الاسم: 3–20 خانة (أحرف عربية/إنجليزية وأرقام و_)' });
    if (password.length < 4 || password.length > 64) return sendJSON(res, 400, { ok: false, error: 'كلمة المرور: 4 خانات على الأقل' });
    const key = username.toLowerCase();
    if (await STORAGE.getUser(key)) return sendJSON(res, 409, { ok: false, error: 'اسم المستخدم محجوز — اختر غيره' });
    const { salt, hash } = hashPassword(password);
    try {
      await STORAGE.createUser({ key, username, avatar, salt, hash, xp: 0, games: 0, wins: 0, best: 0, correctVotes: 0, totalVotes: 0, asAccused: 0, timesCaught: 0, history: [], banned: false, createdAt: Date.now(), lastLoginAt: Date.now(), updatedAt: Date.now() });
    } catch (e) {
      if (/unique|constraint/i.test(String(e && e.message))) return sendJSON(res, 409, { ok: false, error: 'اسم المستخدم محجوز — اختر غيره' });
      throw e;
    }
    const token = await newSession(key);
    return sendJSON(res, 200, { ok: true, token, user: publicUser(await STORAGE.getUser(key)) });
  }

  if (pathname === '/api/login' && method === 'POST') {
    if (rateLimited(ip, 'login', 20, 5 * 60 * 1000)) return sendJSON(res, 429, { ok: false, error: 'محاولات دخول كثيرة — حاول بعد 5 دقائق' });
    const body = await readBody(req);
    const username = String(body.username || '').trim();
    const password = String(body.password || '');
    const key = username.toLowerCase();
    const u = await STORAGE.getUser(key);
    if (!u) return sendJSON(res, 404, { ok: false, error: 'لا يوجد حساب بهذا الاسم — أنشئ حساباً جديداً' });
    if (u.banned) return sendJSON(res, 403, { ok: false, error: 'هذا الحساب محظور بقرار الإدارة' });
    if (!verifyPassword(password, u.salt, u.hash)) return sendJSON(res, 401, { ok: false, error: 'كلمة المرور غير صحيحة' });
    u.lastLoginAt = Date.now(); await STORAGE.saveUser(u);
    const token = await newSession(key);
    return sendJSON(res, 200, { ok: true, token, user: publicUser(u) });
  }

  if (pathname === '/api/logout' && method === 'POST') {
    const h = req.headers['authorization'] || ''; const m = /^Bearer\s+([0-9a-f]{64})$/i.exec(h);
    if (m) await STORAGE.deleteSession(m[1]);
    return sendJSON(res, 200, { ok: true });
  }

  if (pathname === '/api/me' && method === 'GET') {
    const key = await authOf(req); if (!key) return sendJSON(res, 401, { ok: false, error: 'انتهت الجلسة — سجّل الدخول مجدداً' });
    const u = await STORAGE.getUser(key); if (!u) return sendJSON(res, 404, { ok: false, error: 'الحساب غير موجود' });
    if (u.banned) return sendJSON(res, 403, { ok: false, error: 'هذا الحساب محظور بقرار الإدارة' });
    return sendJSON(res, 200, { ok: true, user: publicUser(u) });
  }

  if (pathname === '/api/record' && method === 'POST') {
    const key = await authOf(req); if (!key) return sendJSON(res, 401, { ok: false, error: 'انتهت الجلسة — سجّل الدخول مجدداً' });
    const u = await STORAGE.getUser(key); if (!u) return sendJSON(res, 404, { ok: false, error: 'الحساب غير موجود' });
    if (u.banned) return sendJSON(res, 403, { ok: false, error: 'هذا الحساب محظور بقرار الإدارة' });
    const body = await readBody(req);
    applyRecord(u, body || {});
    await STORAGE.saveUser(u);
    return sendJSON(res, 200, { ok: true, user: publicUser(u) });
  }

  if (pathname === '/api/leaderboard' && method === 'GET') {
    const leaders = await STORAGE.leaderboard();
    return sendJSON(res, 200, { ok: true, leaders: leaders.map(u => ({ username: u.username, avatar: u.avatar || '🦊', xp: u.xp || 0, level: levelInfo(u.xp || 0).level, games: u.games || 0, wins: u.wins || 0, best: u.best || 0 })) });
  }

  /* ═══ مسارات الإدارة ═══ */

  if (pathname === '/api/admin/login' && method === 'POST') {
    if (rateLimited(ip, 'admin-login', 8, 5 * 60 * 1000)) return sendJSON(res, 429, { ok: false, error: 'محاولات إدارية كثيرة — حاول بعد 5 دقائق' });
    const body = await readBody(req);
    const username = String(body.username || '').trim();
    if (username !== ADMIN_USER || !verifyAdmin(String(body.password || ''))) return sendJSON(res, 401, { ok: false, error: 'بيانات الدخول غير صحيحة' });
    const token = 'adm_' + crypto.randomBytes(24).toString('hex');
    await STORAGE.createAdminSession(token, Date.now() + ADMIN_SESSION_MS);
    return sendJSON(res, 200, { ok: true, token });
  }

  if (pathname === '/api/admin/logout' && method === 'POST') {
    const h = req.headers['authorization'] || ''; const m = /^Bearer\s+(adm_[0-9a-f]{48})$/.exec(h);
    if (m) await STORAGE.deleteAdminSession(m[1]);
    return sendJSON(res, 200, { ok: true });
  }

  if (pathname.startsWith('/api/admin/')) {
    if (!await adminAuthOf(req)) return sendJSON(res, 401, { ok: false, error: 'غير مصرّح — سجّل دخول الإدارة من /admin' });

    if (pathname === '/api/admin/overview' && method === 'GET') {
      return sendJSON(res, 200, Object.assign({ ok: true }, await STORAGE.overview()));
    }

    if (pathname === '/api/admin/users' && method === 'GET') {
      const users = (await STORAGE.listUsersByXP()).map((u, i) => Object.assign(adminRow(u), { num: i + 1 }));
      return sendJSON(res, 200, { ok: true, users });
    }

    if (pathname === '/api/admin/users/action' && method === 'POST') {
      const body = await readBody(req);
      const username = String(body.username || '').trim();
      const key = username.toLowerCase();
      const u = await STORAGE.getUser(key);
      if (!u) return sendJSON(res, 404, { ok: false, error: 'اللاعب غير موجود' });
      const action = String(body.action || '');
      if (action === 'ban') { u.banned = true; u.updatedAt = Date.now(); await STORAGE.saveUser(u); await STORAGE.deleteUserSessions(key); }
      else if (action === 'unban') { u.banned = false; u.updatedAt = Date.now(); await STORAGE.saveUser(u); }
      else if (action === 'reset-xp') { u.xp = 0; u.history = []; u.updatedAt = Date.now(); await STORAGE.saveUser(u); }
      else if (action === 'delete') { await STORAGE.deleteUser(key); await STORAGE.deleteUserSessions(key); }
      else return sendJSON(res, 400, { ok: false, error: 'إجراء غير معروف' });
      return sendJSON(res, 200, { ok: true });
    }

    if (pathname === '/api/admin/messages' && method === 'GET') {
      return sendJSON(res, 200, { ok: true, messages: await STORAGE.listChatMessages() });
    }

    if (pathname === '/api/admin/messages/clear' && method === 'POST') {
      await STORAGE.clearChatMessages();
      return sendJSON(res, 200, { ok: true });
    }

    if (pathname === '/api/admin/export' && method === 'GET') {
      const data = await STORAGE.exportSnapshot();
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Disposition': 'attachment; filename="taq-backup.json"', 'Cache-Control': 'no-store' });
      return res.end(data);
    }

    return sendJSON(res, 404, { ok: false, error: 'endpoint إداري غير معروف' });
  }

  return sendJSON(res, 404, { ok: false, error: 'endpoint غير معروف' });
}

/* ── تقديم اللعبة ولوحة الإدارة ────────────────────────────── */
const GAME_NAME = 'غرفة-التحقيق.html';
function serveStatic(res, pathname) {
  const urlPath = decodeURIComponent(pathname);
  if (urlPath === '/admin' || urlPath === '/admin.html' || urlPath === '/admin/') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' });
    return res.end(ADMIN_PAGE);
  }
  if (urlPath === '/' || urlPath === '/index.html' || urlPath === '/' + GAME_NAME || urlPath.endsWith('/' + GAME_NAME)) {
    let html;
    try { html = fs.readFileSync(GAME_FILE); } catch (e) { res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('تعذر قراءة ملف اللعبة: ' + GAME_FILE); }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'same-origin' });
    return res.end(html);
  }
  if (urlPath === '/favicon.ico') { res.writeHead(204); return res.end(); }
  res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end('404 — غرفة التحقيق: المسار غير موجود');
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url || '/', 'http://localhost');
    const pathname = url.pathname;
    if (pathname.startsWith('/api/')) return await handleApi(req, res, pathname);
    serveStatic(res, pathname);
  } catch (e) {
    if (!res.headersSent) sendJSON(res, e && e.message === 'too-large' ? 413 : 400, { ok: false, error: e && e.message === 'too-large' ? 'الطلب كبير جداً' : 'حدث خطأ — حاول مجدداً' });
    else res.end();
  }
});

async function main() {
  try {
    STORAGE = await makeStore();
  } catch (e) {
    console.error('❌ تعذر الاتصال بقاعدة البيانات: ' + (e && e.message || e));
    console.error('   تحقق من TURSO_URL و TURSO_TOKEN ثم أعد التشغيل. التخزين المحلي يعمل تلقائياً بمسح المتغيرات.');
    process.exit(1);
  }
  server.listen(PORT, HOST, () => {
    console.log('🕵️  غرفة التحقيق — الخادم على http://' + HOST + ':' + PORT);
    console.log('   لوحة الإدارة: http://' + HOST + ':' + PORT + '/admin  (المستخدم: ' + ADMIN_USER + ')');
    if (USING_DEFAULT_ADMIN) console.log('   ⚠️  كلمة مرور الإدارة الافتراضية — غيّرها بمتغير TAQ_ADMIN_PASSWORD بعد النشر');
  });
}
process.on('SIGINT', () => process.exit(0));
process.on('SIGTERM', () => process.exit(0));
main();
