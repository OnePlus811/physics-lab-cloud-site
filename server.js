import express from 'express';
import http from 'node:http';
import path from 'node:path';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import QRCode from 'qrcode';
import { WebSocketServer } from 'ws';
import { db, nowIso, rowUser, rowExperiment, closeDatabase } from './db.js';
import { normalizeScene, normalizeProps, cloneScene, solveScene, COMPONENT_TYPES, getPreset } from './shared/engine.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 8787);
const HOST = process.env.HOST || '127.0.0.1';
const PUBLIC_URL = (process.env.PUBLIC_URL || '').replace(/\/$/, '');
const SESSION_DAYS = 30;
const COOKIE_NAME = 'tp_sid';
const DEV_COOKIE = 'tp_dev';
const DEV_USER_ID = 'dev_owner';
const DEV_DEFAULT_PASSWORD = 'cfzsd-2026';
const DEV_SESSION_DAYS = 30;
const STARTED_AT = Date.now();
const serverErrors = [];
const VISIT_SALT = process.env.VISIT_SALT || 'physics-lab-visit-salt-v1';

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);
app.use(express.json({ limit: '2mb' }));
// 私有站点：禁止搜索引擎收录
app.use((req, res, next) => {
  res.setHeader('X-Robots-Tag', 'noindex, nofollow, noarchive, nosnippet');
  if (req.path === '/robots.txt') {
    return res.type('text/plain').send('User-agent: *\nDisallow: /\n');
  }
  next();
});

/* ---------------- helpers ---------------- */
const id = (prefix) => prefix + '_' + crypto.randomBytes(9).toString('hex');
const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');
function logServerError(where, err) {
  serverErrors.unshift({ at: nowIso(), where: String(where || ''), message: String(err?.message || err || 'unknown') });
  if (serverErrors.length > 40) serverErrors.length = 40;
}

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(String(password), salt, 64).toString('hex');
  return `scrypt$${salt}$${hash}`;
}
function verifyPassword(password, stored) {
  if (!stored || !stored.startsWith('scrypt$')) return false;
  const [, salt, hex] = stored.split('$');
  const expected = Buffer.from(hex, 'hex');
  const actual = crypto.scryptSync(String(password), salt, expected.length);
  return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
}
function parseCookies(req) {
  const out = {};
  const raw = req.headers.cookie || '';
  for (const part of raw.split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    const k = part.slice(0, i).trim();
    const v = part.slice(i + 1).trim();
    if (k) { try { out[k] = decodeURIComponent(v); } catch { out[k] = v; } }
  }
  return out;
}
function setSessionCookie(res, req, token) {
  const parts = [
    `${COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/', 'HttpOnly', 'SameSite=Lax', `Max-Age=${SESSION_DAYS * 86400}`
  ];
  if (PUBLIC_URL.startsWith('https://') || req.secure) parts.push('Secure');
  res.setHeader('Set-Cookie', parts.join('; '));
}
function clearSessionCookie(res) {
  res.setHeader('Set-Cookie', `${COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`);
}
function setDevCookie(res, req, token) {
  const parts = [`${DEV_COOKIE}=${encodeURIComponent(token)}`, 'Path=/', 'HttpOnly', 'SameSite=Lax', `Max-Age=${DEV_SESSION_DAYS * 86400}`];
  if (PUBLIC_URL.startsWith('https://') || req.secure) parts.push('Secure');
  res.setHeader('Set-Cookie', parts.join('; '));
}
function clearDevCookie(res) {
  res.setHeader('Set-Cookie', `${DEV_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`);
}
function ensureDevDefaults() {
  db.prepare("INSERT OR IGNORE INTO dev_config (key,value) VALUES ('password_hash',?)").run(hashPassword(DEV_DEFAULT_PASSWORD));
  const now = nowIso();
  const existing = db.prepare('SELECT id FROM users WHERE id = ?').get(DEV_USER_ID);
  if (!existing) {
    db.prepare('INSERT INTO users (id,email,password_hash,name,role,school,created_at,last_login_at,login_name) VALUES (?,?,?,?,?,?,?,?,?)')
      .run(DEV_USER_ID, null, null, '长风正当时', 'teacher', '', now, now, null);
  }
}
ensureDevDefaults();
function getDevSession(req) {
  const token = parseCookies(req)[DEV_COOKIE];
  if (!token) return null;
  const row = db.prepare('SELECT * FROM dev_sessions WHERE token_hash = ?').get(sha256(token));
  if (!row) return null;
  if (new Date(row.expires_at).getTime() < Date.now()) { db.prepare('DELETE FROM dev_sessions WHERE id = ?').run(row.id); return null; }
  try { db.prepare('UPDATE dev_sessions SET last_seen_at = ? WHERE id = ?').run(nowIso(), row.id); } catch {}
  return row;
}
function requireDev(req, res, next) {
  const sess = getDevSession(req);
  if (!sess) return res.status(401).json({ error: 'DEV_UNAUTHENTICATED', message: '请先验证开发者口令' });
  req.devSession = sess;
  req.devUser = { id: DEV_USER_ID, name: '长风正当时', role: 'developer' };
  next();
}
function devPublicUser(row) {
  return { id: row.id, name: row.name, email: row.email || '', loginName: row.login_name || '', role: row.id === DEV_USER_ID ? 'developer' : row.role, school: row.school || '', createdAt: row.created_at, lastLoginAt: row.last_login_at || null, hidden: row.id === DEV_USER_ID };
}
function cleanLoginName(v) { return clampStr(v, 40).toLowerCase(); }

function getAuthFromReq(req) {
  const token = parseCookies(req)[COOKIE_NAME];
  if (!token) return null;
  const s = db.prepare('SELECT * FROM sessions WHERE token_hash = ?').get(sha256(token));
  if (!s) return null;
  if (new Date(s.expires_at).getTime() < Date.now()) {
    db.prepare('DELETE FROM sessions WHERE id = ?').run(s.id);
    return null;
  }
  const u = db.prepare('SELECT * FROM users WHERE id = ?').get(s.user_id);
  if (!u) return null;
  return { user: rowUser(u), session: s, token };
}
function touchSession(session) {
  try { db.prepare('UPDATE sessions SET last_seen_at = ? WHERE id = ?').run(nowIso(), session.id); } catch {}
}
function createSession(userId, req, res) {
  const token = crypto.randomBytes(32).toString('hex');
  const sid = id('ses');
  const now = nowIso();
  const exp = new Date(Date.now() + SESSION_DAYS * 86400 * 1000).toISOString();
  db.prepare('INSERT INTO sessions (id, token_hash, user_id, created_at, expires_at, last_seen_at, user_agent) VALUES (?,?,?,?,?,?,?)')
    .run(sid, sha256(token), userId, now, exp, now, String(req.headers['user-agent'] || '').slice(0, 300));
  setSessionCookie(res, req, token);
  return sid;
}
function requireAuth(req, res, next) {
  const auth = getAuthFromReq(req);
  if (!auth) return res.status(401).json({ error: 'UNAUTHENTICATED', message: '请先登录' });
  req.user = auth.user; req.session = auth.session;
  touchSession(auth.session);
  next();
}
function requireAccount(req, res, next) {
  const auth = getAuthFromReq(req);
  if (!auth) return res.status(401).json({ error: 'UNAUTHENTICATED', message: '请先登录' });
  req.user = auth.user; req.session = auth.session;
  touchSession(auth.session);
  next();
}
function publicUser(user) {
  return { id: user.id, email: user.email, name: user.name, role: user.role, school: user.school || '' };
}
function clampStr(v, max = 100) { return String(v ?? '').trim().slice(0, max); }
function isValidEmail(email) { return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) && email.length <= 120; }

const VALID_VIS = new Set(['private', 'class', 'public']);
function canViewExperiment(user, row) {
  if (!row) return false;
  if (!user) return row.visibility === 'public';
  if (row.owner_id === user.id) return true;
  if (row.visibility === 'public') return true;
  if (row.visibility === 'class') return true;
  return false;
}

/* 访问记录：只保存加盐哈希，不保存明文 IP */
app.use((req, res, next) => {
  if (req.method === 'GET' && ['/', '/index.html', '/m.html'].includes(req.path)) {
    try {
      const ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
      if (ip) db.prepare('INSERT INTO visit_hits (ip_hash,path,created_at) VALUES (?,?,?)').run(sha256(VISIT_SALT + '|' + ip), req.path, nowIso());
    } catch (e) { logServerError('visit_hits', e); }
  }
  next();
});

/* 全局文案：未登录的加载页/登录页也能读取；写入只走 /api/dev/texts */
app.get('/api/texts', (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const rows = db.prepare('SELECT selector,kind,value FROM dev_texts ORDER BY selector').all();
  res.json({ texts: rows });
});

/* ---------------- static ---------------- */

app.use('/shared', express.static(path.join(__dirname, 'shared'), { maxAge: '1h' }));
app.get(['/dev', '/developer'], (req, res) => res.sendFile(path.join(__dirname, 'public', 'dev.html')));
app.use(express.static(path.join(__dirname, 'public'), { extensions: ['html'] }));

/* ---------------- API: config & auth ---------------- */
app.get('/api/config', (req, res) => {
  res.json({ publicUrl: PUBLIC_URL || null, baseUrl: PUBLIC_URL || `${req.protocol}://${req.get('host')}` });
});


/* 首次初始化：库里没有任何账号时，允许创建唯一的教师（业主）账号 */
app.get('/api/auth/state', (req, res) => {
  const has = db.prepare('SELECT COUNT(*) AS n FROM users WHERE id != ?').get(DEV_USER_ID).n > 0;
  res.json({ needsSetup: !has, private: true });
});

app.post('/api/auth/setup', (req, res) => {
  const has = db.prepare('SELECT COUNT(*) AS n FROM users WHERE id != ?').get(DEV_USER_ID).n > 0;
  if (has) return res.status(403).json({ error: 'ALREADY_SETUP', message: '系统已完成初始化' });
  const name = clampStr(req.body?.name, 20) || '教师';
  const email = clampStr(req.body?.email, 120).toLowerCase();
  const password = String(req.body?.password || '');
  if (!isValidEmail(email)) return res.status(400).json({ error: 'BAD_EMAIL', message: '请输入有效的邮箱地址' });
  if (password.length < 8 || password.length > 72) return res.status(400).json({ error: 'BAD_PASSWORD', message: '密码长度需为 8–72 位' });
  const uid = id('usr');
  const now = nowIso();
  if (db.prepare('SELECT id FROM users WHERE lower(email) = lower(?) OR lower(login_name) = lower(?)').get(email, email)) return res.status(409).json({ error: 'EMAIL_EXISTS', message: '该邮箱已注册，请直接登录' });
  db.prepare('INSERT INTO users (id,email,password_hash,name,role,school,created_at,last_login_at,login_name) VALUES (?,?,?,?,?,?,?,?,?)')
    .run(uid, email, hashPassword(password), name, 'teacher', '', now, now, email);
  createSession(uid, req, res);
  res.status(201).json({ user: publicUser(rowUser(db.prepare('SELECT * FROM users WHERE id = ?').get(uid))) });
});

/* 私域邀请码注册：没有邀请码任何人都进不来 */
app.post('/api/auth/register', (req, res) => {
  const code = clampStr(req.body?.invite, 24).toUpperCase();
  const email = clampStr(req.body?.email, 120).toLowerCase();
  const password = String(req.body?.password || '');
  const name = clampStr(req.body?.name, 20);
  const school = clampStr(req.body?.school, 40);
  if (!code) return res.status(400).json({ error: 'INVITE_REQUIRED', message: '本平台为私域特供版，需要邀请码才能加入' });
  const inv = db.prepare('SELECT * FROM invites WHERE code = ?').get(code);
  if (!inv || inv.revoked || inv.used_by || (inv.expires_at && new Date(inv.expires_at).getTime() < Date.now())) {
    return res.status(403).json({ error: 'BAD_INVITE', message: '邀请码无效、已使用或已过期' });
  }
  if (!isValidEmail(email)) return res.status(400).json({ error: 'BAD_EMAIL', message: '请输入有效的邮箱地址' });
  if (password.length < 8 || password.length > 72) return res.status(400).json({ error: 'BAD_PASSWORD', message: '密码长度需为 8–72 位' });
  if (!name) return res.status(400).json({ error: 'BAD_NAME', message: '请输入姓名或昵称' });
  if (db.prepare('SELECT id FROM users WHERE lower(email) = lower(?) OR lower(login_name) = lower(?)').get(email, email)) return res.status(409).json({ error: 'EMAIL_EXISTS', message: '该邮箱已注册，请直接登录' });
  const uid = id('usr');
  const now = nowIso();
  db.prepare('INSERT INTO users (id,email,password_hash,name,role,school,created_at,last_login_at,login_name) VALUES (?,?,?,?,?,?,?,?,?)')
    .run(uid, email, hashPassword(password), name, inv.role === 'teacher' ? 'teacher' : 'student', school, now, now, email);
  db.prepare('UPDATE invites SET used_by = ?, used_at = ? WHERE code = ?').run(uid, now, code);
  createSession(uid, req, res);
  res.status(201).json({ user: publicUser(rowUser(db.prepare('SELECT * FROM users WHERE id = ?').get(uid))) });
});

/* 教师生成邀请码 */
app.post('/api/invites', requireAuth, (req, res) => {
  if (req.user.role !== 'teacher') return res.status(403).json({ error: 'FORBIDDEN', message: '只有教师可以生成邀请码' });
  const role = req.body?.role === 'teacher' ? 'teacher' : 'student';
  const days = Math.min(Math.max(Number(req.body?.days) || 7, 1), 90);
  const code = crypto.randomBytes(5).toString('hex').toUpperCase().slice(0, 8);
  const now = nowIso();
  const exp = new Date(Date.now() + days * 86400 * 1000).toISOString();
  db.prepare('INSERT INTO invites (code, role, created_by, created_at, expires_at) VALUES (?,?,?,?,?)').run(code, role, req.user.id, now, exp);
  res.status(201).json({ invite: { code, role, expiresAt: exp } });
});

app.get('/api/invites', requireAuth, (req, res) => {
  if (req.user.role !== 'teacher') return res.status(403).json({ error: 'FORBIDDEN' });
  const rows = db.prepare('SELECT * FROM invites ORDER BY created_at DESC LIMIT 50').all();
  res.json({ invites: rows.map(r => ({ code: r.code, role: r.role, createdAt: r.created_at, expiresAt: r.expires_at, used: !!r.used_by, revoked: !!r.revoked })) });
});

app.post('/api/invites/:code/revoke', requireAuth, (req, res) => {
  if (req.user.role !== 'teacher') return res.status(403).json({ error: 'FORBIDDEN' });
  db.prepare('UPDATE invites SET revoked = 1 WHERE code = ?').run(req.params.code);
  res.json({ ok: true });
});

app.post('/api/auth/login', (req, res) => {
  const email = clampStr(req.body?.email ?? req.body?.identifier ?? req.body?.login, 120).toLowerCase();
  const password = String(req.body?.password || '');
  const row = db.prepare('SELECT * FROM users WHERE id != ? AND (lower(email) = lower(?) OR lower(login_name) = lower(?)) LIMIT 1').get(DEV_USER_ID, email, email);
  if (!row || !row.password_hash || !verifyPassword(password, row.password_hash)) {
    return res.status(401).json({ error: 'BAD_CREDENTIALS', message: '账号或密码不正确' });
  }
  db.prepare('UPDATE users SET last_login_at = ? WHERE id = ?').run(nowIso(), row.id);
  const sid = createSession(row.id, req, res);
  res.json({ user: publicUser(rowUser(row)), sessionId: sid });
});

app.post('/api/auth/logout', requireAuth, (req, res) => {
  db.prepare('DELETE FROM sessions WHERE id = ?').run(req.session.id);
  clearSessionCookie(res);
  res.json({ ok: true });
});

app.get('/api/auth/me', (req, res) => {
  const auth = getAuthFromReq(req);
  if (!auth) return res.status(401).json({ error: 'UNAUTHENTICATED' });
  res.json({ user: publicUser(auth.user), sessionId: auth.session.id });
});

app.patch('/api/auth/profile', requireAuth, (req, res) => {
  const name = clampStr(req.body?.name, 20);
  const school = clampStr(req.body?.school, 40);
  if (!name) return res.status(400).json({ error: 'BAD_NAME', message: '姓名不能为空' });
  db.prepare('UPDATE users SET name = ?, school = ? WHERE id = ?').run(name, school, req.user.id);
  res.json({ user: publicUser({ ...req.user, name, school }) });
});

app.post('/api/auth/password', requireAuth, (req, res) => {
  const oldPassword = String(req.body?.oldPassword || '');
  const newPassword = String(req.body?.newPassword || '');
  if (newPassword.length < 6 || newPassword.length > 72) return res.status(400).json({ error: 'BAD_PASSWORD', message: '新密码长度需为 6–72 位' });
  const row = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);
  if (!row || !verifyPassword(oldPassword, row.password_hash)) return res.status(400).json({ error: 'BAD_OLD_PASSWORD', message: '当前密码不正确' });
  db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hashPassword(newPassword), req.user.id);
  // 使其他设备的会话失效，保留当前会话
  db.prepare('DELETE FROM sessions WHERE user_id = ? AND id <> ?').run(req.user.id, req.session.id);
  res.json({ ok: true });
});

app.get('/api/auth/sessions', requireAuth, (req, res) => {
  const rows = db.prepare('SELECT id, created_at, last_seen_at, user_agent FROM sessions WHERE user_id = ? AND expires_at > ? ORDER BY last_seen_at DESC').all(req.user.id, nowIso());
  res.json({ current: req.session.id, sessions: rows.map(r => ({ id: r.id, current: r.id === req.session.id, createdAt: r.created_at, lastSeenAt: r.last_seen_at, userAgent: r.user_agent })) });
});

app.delete('/api/auth/sessions/:sid', requireAuth, (req, res) => {
  const r = db.prepare('SELECT id FROM sessions WHERE id = ? AND user_id = ?').get(req.params.sid, req.user.id);
  if (!r) return res.status(404).json({ error: 'NOT_FOUND' });
  db.prepare('DELETE FROM sessions WHERE id = ?').run(r.id);
  if (r.id === req.session.id) clearSessionCookie(res);
  res.json({ ok: true });
});

/* ---------------- API: experiments ---------------- */
app.get('/api/experiments', requireAuth, (req, res) => {
  const rows = db.prepare(`
    SELECT e.*, u.name AS owner_name, u.role AS owner_role
    FROM experiments e JOIN users u ON u.id = e.owner_id
    ORDER BY e.updated_at DESC
  `).all();
  const list = [];
  for (const row of rows) {
    if (!canViewExperiment(req.user, row)) continue;
    list.push({
      id: row.id, title: row.title, description: row.description,
      visibility: row.visibility, ownerId: row.owner_id, ownerName: row.owner_name,
      ownerRole: row.owner_role, isOwn: row.owner_id === req.user.id,
      editable: row.owner_id === req.user.id,
      createdAt: row.created_at, updatedAt: row.updated_at,
      componentCount: JSON.parse(row.scene_json || '{}').components?.length || 0
    });
  }
  res.json({ experiments: list });
});

app.post('/api/experiments', requireAccount, (req, res) => {
  const title = clampStr(req.body?.title, 80) || '未命名实验';
  const description = clampStr(req.body?.description, 300);
  const visibility = VALID_VIS.has(req.body?.visibility) ? req.body.visibility : 'private';
  const scene = normalizeScene(req.body?.scene);
  scene.title = title;
  const eid = id('exp');
  const now = nowIso();
  db.prepare('INSERT INTO experiments (id,owner_id,title,description,scene_json,visibility,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)')
    .run(eid, req.user.id, title, description, JSON.stringify(scene), visibility, now, now);
  const row = db.prepare('SELECT e.*, u.name AS owner_name FROM experiments e JOIN users u ON u.id=e.owner_id WHERE e.id=?').get(eid);
  res.status(201).json({ experiment: { ...rowExperiment(row), isOwn: true, editable: true } });
});

app.get('/api/experiments/:eid', requireAuth, (req, res) => {
  const row = db.prepare('SELECT e.*, u.name AS owner_name, u.role AS owner_role FROM experiments e JOIN users u ON u.id=e.owner_id WHERE e.id=?').get(req.params.eid);
  if (!row) return res.status(404).json({ error: 'NOT_FOUND', message: '实验方案不存在' });
  if (!canViewExperiment(req.user, row)) return res.status(403).json({ error: 'FORBIDDEN', message: '你没有权限查看该实验方案' });
  res.json({ experiment: { ...rowExperiment(row), ownerRole: row.owner_role, isOwn: row.owner_id === req.user.id, editable: row.owner_id === req.user.id } });
});

app.put('/api/experiments/:eid', requireAccount, (req, res) => {
  const row = db.prepare('SELECT * FROM experiments WHERE id=?').get(req.params.eid);
  if (!row) return res.status(404).json({ error: 'NOT_FOUND', message: '实验方案不存在' });
  if (row.owner_id !== req.user.id) return res.status(403).json({ error: 'FORBIDDEN', message: '学生或访客不能修改教师保存的原始实验，请另存为副本' });
  const title = req.body?.title !== undefined ? (clampStr(req.body.title, 80) || row.title) : row.title;
  const description = req.body?.description !== undefined ? clampStr(req.body.description, 300) : row.description;
  const visibility = VALID_VIS.has(req.body?.visibility) ? req.body.visibility : row.visibility;
  let scene;
  try { scene = normalizeScene(req.body?.scene ?? JSON.parse(row.scene_json)); } catch { return res.status(400).json({ error: 'BAD_SCENE', message: '实验场景数据格式错误' }); }
  scene.title = title;
  const now = nowIso();
  db.prepare('UPDATE experiments SET title=?, description=?, scene_json=?, visibility=?, updated_at=? WHERE id=?')
    .run(title, description, JSON.stringify(scene), visibility, now, row.id);
  const updated = db.prepare('SELECT e.*, u.name AS owner_name FROM experiments e JOIN users u ON u.id=e.owner_id WHERE e.id=?').get(row.id);
  res.json({ experiment: { ...rowExperiment(updated), isOwn: true, editable: true } });
});

app.delete('/api/experiments/:eid', requireAccount, (req, res) => {
  const row = db.prepare('SELECT * FROM experiments WHERE id=?').get(req.params.eid);
  if (!row) return res.status(404).json({ error: 'NOT_FOUND' });
  if (row.owner_id !== req.user.id) return res.status(403).json({ error: 'FORBIDDEN', message: '只能删除自己的实验方案' });
  db.prepare('DELETE FROM experiments WHERE id=?').run(row.id);
  res.json({ ok: true });
});

app.post('/api/experiments/:eid/copy', requireAccount, (req, res) => {
  const row = db.prepare('SELECT e.*, u.name AS owner_name FROM experiments e JOIN users u ON u.id=e.owner_id WHERE e.id=?').get(req.params.eid);
  if (!row) return res.status(404).json({ error: 'NOT_FOUND' });
  if (!canViewExperiment(req.user, row)) return res.status(403).json({ error: 'FORBIDDEN', message: '没有权限复制该实验方案' });
  const scene = normalizeScene(JSON.parse(row.scene_json));
  const title = clampStr(req.body?.title, 80) || `${row.title}（副本）`;
  scene.title = title;
  const nid = id('exp');
  const now = nowIso();
  db.prepare('INSERT INTO experiments (id,owner_id,title,description,scene_json,visibility,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)')
    .run(nid, req.user.id, title, row.description || '', JSON.stringify(scene), 'private', now, now);
  const created = db.prepare('SELECT e.*, u.name AS owner_name FROM experiments e JOIN users u ON u.id=e.owner_id WHERE e.id=?').get(nid);
  res.status(201).json({ experiment: { ...rowExperiment(created), isOwn: true, editable: true } });
});

app.post('/api/experiments/:eid/runs', requireAccount, (req, res) => {
  const row = db.prepare('SELECT * FROM experiments WHERE id=?').get(req.params.eid);
  if (!row) return res.status(404).json({ error: 'NOT_FOUND' });
  if (!canViewExperiment(req.user, row)) return res.status(403).json({ error: 'FORBIDDEN' });
  const rows = Array.isArray(req.body?.rows) ? req.body.rows.slice(0, 500) : [];
  const summary = req.body?.summary && typeof req.body.summary === 'object' ? req.body.summary : {};
  const rid = id('run');
  db.prepare('INSERT INTO experiment_runs (id,experiment_id,user_id,summary_json,rows_json,created_at) VALUES (?,?,?,?,?,?)')
    .run(rid, row.id, req.user.id, JSON.stringify(summary).slice(0, 20000), JSON.stringify(rows).slice(0, 200000), nowIso());
  res.status(201).json({ run: { id: rid, experimentId: row.id, createdAt: nowIso() } });
});

app.get('/api/experiments/:eid/runs', requireAuth, (req, res) => {
  const row = db.prepare('SELECT * FROM experiments WHERE id=?').get(req.params.eid);
  if (!row) return res.status(404).json({ error: 'NOT_FOUND' });
  if (!canViewExperiment(req.user, row)) return res.status(403).json({ error: 'FORBIDDEN' });
  const owner = row.owner_id === req.user.id;
  const rows = owner
    ? db.prepare('SELECT r.*, u.name AS user_name FROM experiment_runs r JOIN users u ON u.id=r.user_id WHERE r.experiment_id=? ORDER BY r.created_at DESC LIMIT 50').all(row.id)
    : db.prepare('SELECT r.*, u.name AS user_name FROM experiment_runs r JOIN users u ON u.id=r.user_id WHERE r.experiment_id=? AND r.user_id=? ORDER BY r.created_at DESC LIMIT 50').all(row.id, req.user.id);
  res.json({ runs: rows.map(r => ({ id: r.id, experimentId: r.experiment_id, userId: r.user_id, userName: r.user_name, summary: JSON.parse(r.summary_json || '{}'), rows: JSON.parse(r.rows_json || '[]'), createdAt: r.created_at })) });
});

app.get('/api/history', requireAuth, (req, res) => {
  const rows = db.prepare(`SELECT r.*, e.title AS experiment_title FROM experiment_runs r JOIN experiments e ON e.id=r.experiment_id WHERE r.user_id=? ORDER BY r.created_at DESC LIMIT 50`).all(req.user.id);
  res.json({ runs: rows.map(r => ({ id: r.id, experimentId: r.experiment_id, experimentTitle: r.experiment_title, summary: JSON.parse(r.summary_json || '{}'), rows: JSON.parse(r.rows_json || '[]'), createdAt: r.created_at })) });
});

/* ---------------- API: classroom pairing ---------------- */
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const rooms = new Map();

function baseUrl(req) { return PUBLIC_URL || `${req.protocol}://${req.get('host')}`; }
function genPairCode() {
  for (let attempt = 0; attempt < 20; attempt++) {
    let code = '';
    for (let i = 0; i < 6; i++) code += CODE_ALPHABET[crypto.randomInt(CODE_ALPHABET.length)];
    const exists = db.prepare('SELECT code FROM classroom_sessions WHERE code=?').get(code);
    if (!exists) return code;
  }
  throw new Error('无法生成配对码');
}

app.post('/api/classroom', requireAccount, async (req, res) => {
  try {
    const scene = normalizeScene(req.body?.scene);
    const title = clampStr(req.body?.title, 80) || scene.title || '课堂实验';
    scene.title = title;
    const running = req.body?.running === true;
    const code = genPairCode();
    const now = nowIso();
    const sceneJson = JSON.stringify(scene);
    db.prepare('INSERT INTO classroom_sessions (code,host_id,title,scene_json,initial_scene_json,running,control_mode,closed,created_at,updated_at) VALUES (?,?,?,?,?,?,?,0,?,?)')
      .run(code, req.user.id, title, sceneJson, sceneJson, running ? 1 : 0, 'control', now, now);
    rooms.delete(code);
    const joinUrl = `${baseUrl(req)}/m.html?pair=${code}`;
    const qrDataUrl = await QRCode.toDataURL(joinUrl, { width: 360, margin: 1, color: { dark: '#1c2523', light: '#ffffff' } });
    res.status(201).json({ code, title, joinUrl, qrDataUrl, controlMode: 'control', running });
  } catch (e) {
    res.status(500).json({ error: 'PAIR_CREATE_FAILED', message: '创建配对会话失败：' + e.message });
  }
});

app.get('/api/classroom/active', requireAuth, async (req, res) => {
  const row = db.prepare('SELECT * FROM classroom_sessions WHERE host_id=? AND closed=0 ORDER BY created_at DESC LIMIT 1').get(req.user.id);
  if (!row) return res.json({ session: null });
  const joinUrl = `${baseUrl(req)}/m.html?pair=${row.code}`;
  const qrDataUrl = await QRCode.toDataURL(joinUrl, { width: 360, margin: 1, color: { dark: '#1c2523', light: '#ffffff' } });
  const room = rooms.get(row.code);
  res.json({ session: { code: row.code, title: row.title, joinUrl, qrDataUrl, controlMode: room?.controlMode || row.control_mode, running: !!row.running, devices: room ? deviceList(room) : [] } });
});

app.get('/api/classroom/:code', (req, res) => {
  const code = String(req.params.code || '').toUpperCase();
  const row = db.prepare('SELECT code,title,control_mode,closed,created_at FROM classroom_sessions WHERE code=?').get(code);
  if (!row || row.closed) return res.status(404).json({ error: 'PAIR_NOT_FOUND', message: '配对码不存在或课堂已结束' });
  res.json({ code: row.code, title: row.title, controlMode: row.control_mode });
});

app.post('/api/classroom/:code/close', requireAuth, (req, res) => {
  const code = String(req.params.code || '').toUpperCase();
  const row = db.prepare('SELECT * FROM classroom_sessions WHERE code=?').get(code);
  if (!row) return res.status(404).json({ error: 'NOT_FOUND' });
  if (row.host_id !== req.user.id) return res.status(403).json({ error: 'FORBIDDEN', message: '只有课堂主机可以结束配对' });
  db.prepare('UPDATE classroom_sessions SET closed=1, updated_at=? WHERE code=?').run(nowIso(), code);
  const room = rooms.get(code);
  if (room) {
    for (const d of room.devices.values()) {
      try { d.ws.send(JSON.stringify({ type: 'room:closed', message: '教师已结束本次课堂连接' })); d.ws.close(1000, 'ROOM_CLOSED'); } catch {}
    }
    rooms.delete(code);
  }
  res.json({ ok: true });
});

/* ---------------- WebSocket realtime ---------------- */
const server = http.createServer(app);
const wss = new WebSocketServer({ noServer: true, maxPayload: 1024 * 1024 });

function labelFromUA(ua = '') {
  const isMobile = /Mobile|Android|iPhone|iPad/i.test(ua);
  const os = /iPhone|iPad|iOS/i.test(ua) ? 'iOS' : /Android/i.test(ua) ? 'Android' : /Windows/i.test(ua) ? 'Windows' : /Mac OS X/i.test(ua) ? 'macOS' : /Linux/i.test(ua) ? 'Linux' : '未知系统';
  const browser = /Edg\//i.test(ua) ? 'Edge' : /Chrome\//i.test(ua) ? 'Chrome' : /Safari\//i.test(ua) ? 'Safari' : /Firefox\//i.test(ua) ? 'Firefox' : '浏览器';
  return `${isMobile ? '手机' : '电脑'} · ${os} · ${browser}`;
}
function deviceList(room) {
  return [...room.devices.values()].map(d => ({
    clientId: d.clientId,
    role: d.role === 'host' ? 'host' : (room.controlMode === 'view' && d.role === 'controller' ? 'viewer' : d.role),
    requestedRole: d.role,
    label: d.label,
    online: d.ws.readyState === 1,
    joinedAt: d.joinedAt
  }));
}
function loadRoom(code) {
  if (rooms.has(code)) return rooms.get(code);
  const row = db.prepare('SELECT * FROM classroom_sessions WHERE code=?').get(code);
  if (!row || row.closed) return null;
  const room = {
    code: row.code, hostId: row.host_id, title: row.title,
    scene: normalizeScene(JSON.parse(row.scene_json)),
    initialScene: normalizeScene(JSON.parse(row.initial_scene_json)),
    running: !!row.running, controlMode: row.control_mode || 'control',
    rev: 1, devices: new Map(), persistTimer: null
  };
  rooms.set(code, room);
  return room;
}
function persistRoom(room) {
  if (room.persistTimer) clearTimeout(room.persistTimer);
  room.persistTimer = setTimeout(() => {
    room.persistTimer = null;
    try {
      db.prepare('UPDATE classroom_sessions SET title=?, scene_json=?, running=?, control_mode=?, updated_at=? WHERE code=?')
        .run(room.title, JSON.stringify(room.scene), room.running ? 1 : 0, room.controlMode, nowIso(), room.code);
    } catch {}
  }, 150);
}
function broadcast(room, payload, except = null) {
  const msg = JSON.stringify(payload);
  for (const d of room.devices.values()) {
    if (d === except) continue;
    if (d.ws.readyState === 1) {
      try { d.ws.send(msg); } catch {}
    }
  }
}
function statePayload(room) {
  let result = null;
  try { result = solveScene(room.scene); } catch (e) { result = { ok: false, state: 'error', stateText: '求解失败：' + e.message, statuses: [], components: {}, compResults: [], batteries: [], ammeters: [], voltmeters: [], lamps: [], main: {}, stats: {} }; }
  return {
    type: 'state',
    state: {
      code: room.code, title: room.title, scene: room.scene, running: room.running,
      rev: room.rev, controlMode: room.controlMode, result,
      devices: deviceList(room),
      hostOnline: [...room.devices.values()].some(d => d.role === 'host' && d.ws.readyState === 1)
    }
  };
}
function broadcastPresence(room) {
  broadcast(room, { type: 'presence', devices: deviceList(room), hostOnline: [...room.devices.values()].some(d => d.role === 'host' && d.ws.readyState === 1) });
}

function canEditDevice(room, device) {
  if (device.role === 'host') return true;
  if (device.role === 'controller') return room.controlMode !== 'view';
  return false;
}

server.on('upgrade', (req, socket, head) => {
  let url;
  try { url = new URL(req.url, 'http://localhost'); } catch { socket.destroy(); return; }
  if (url.pathname !== '/ws') { socket.destroy(); return; }
  // 同账号多端同步：/ws?sync=1，自动进入按账号绑定的同步房间（手机改、电脑显示）
  if (url.searchParams.get('sync') === '1') {
    const auth = getAuthFromReq(req);
    if (!auth) {
      socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
      socket.destroy(); return;
    }
    const code = 'SYNC_' + auth.user.id;
    try {
      let row = db.prepare('SELECT * FROM classroom_sessions WHERE code=?').get(code);
      if (!row) {
        const last = db.prepare('SELECT scene_json, title FROM experiments WHERE owner_id=? ORDER BY updated_at DESC LIMIT 1').get(auth.user.id);
        let scene;
        try { scene = last ? normalizeScene(JSON.parse(last.scene_json)) : normalizeScene(getPreset('series').scene); }
        catch { scene = normalizeScene(getPreset('series').scene); }
        const now = nowIso(); const sj = JSON.stringify(scene);
        db.prepare('INSERT INTO classroom_sessions (code,host_id,title,scene_json,initial_scene_json,running,control_mode,closed,created_at,updated_at) VALUES (?,?,?,?,?,?,?,0,?,?)')
          .run(code, auth.user.id, scene.title || '同步实验', sj, sj, 1, 'control', now, now);
      } else if (row.closed) {
        db.prepare('UPDATE classroom_sessions SET closed=0, updated_at=? WHERE code=?').run(nowIso(), code);
        rooms.delete(code);
      }
    } catch (e) {
      socket.write('HTTP/1.1 500 Internal Server Error\r\nConnection: close\r\n\r\n');
      socket.destroy(); return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      wss.emit('connection', ws, req, { code, role: 'host', user: auth.user, sync: true });
    });
    return;
  }
  const code = String(url.searchParams.get('pair') || '').toUpperCase();
  const wantedRole = url.searchParams.get('role') || 'control';
  const row = code ? db.prepare('SELECT * FROM classroom_sessions WHERE code=?').get(code) : null;
  if (!row || row.closed) {
    socket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
    socket.destroy(); return;
  }
  const auth = getAuthFromReq(req);
  let role;
  if (wantedRole === 'host') {
    if (!auth || auth.user.id !== row.host_id) {
      socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
      socket.destroy(); return;
    }
    role = 'host';
  } else if (wantedRole === 'view') {
    role = 'viewer';
  } else {
    role = 'controller';
  }
  wss.handleUpgrade(req, socket, head, (ws) => {
    wss.emit('connection', ws, req, { code, role, user: auth?.user || null });
  });
});

wss.on('connection', (ws, req, meta) => {
  const room = loadRoom(meta.code);
  if (!room) { try { ws.close(4404, 'PAIR_NOT_FOUND'); } catch {} return; }
  ws.isAlive = true;
  ws.on('pong', () => { ws.isAlive = true; });
  const clientId = 'dev_' + crypto.randomBytes(5).toString('hex');
  const device = {
    clientId, role: meta.role, ws,
    label: meta.user ? `${meta.user.name} · ${labelFromUA(req.headers['user-agent'])}` : labelFromUA(req.headers['user-agent']),
    userId: meta.user?.id || null,
    joinedAt: nowIso()
  };
  room.devices.set(clientId, device);
  if (device.role === 'host') room.title = room.title || '课堂实验';

  ws.send(JSON.stringify({
    type: 'welcome', you: { clientId, role: device.role, label: device.label },
    state: statePayload(room).state
  }));
  broadcastPresence(room);

  ws.on('message', (raw) => {
    let msg;
    try { msg = JSON.parse(raw.toString()); } catch { return; }
    if (!msg || typeof msg.type !== 'string') return;

    if (msg.type === 'ping') { try { ws.send(JSON.stringify({ type: 'pong' })); } catch {} return; }
    if (msg.type === 'request:state') { try { ws.send(JSON.stringify(statePayload(room))); } catch {} return; }

    if (msg.type === 'scene:set') {
      if (!canEditDevice(room, device)) return sendError(ws, 'READ_ONLY', '当前设备只读，无法修改实验');
      try {
        const scene = normalizeScene(msg.scene);
        if (DeviceIsHost(device) && typeof msg.title === 'string' && msg.title.trim()) {
          const t = msg.title.trim().slice(0, 80);
          room.title = t; scene.title = t;
        }
        room.scene = scene;
        if (typeof msg.running === 'boolean') room.running = msg.running;
        room.rev++;
        persistRoom(room);
        broadcast(room, statePayload(room));
      } catch (e) { sendError(ws, 'BAD_SCENE', '场景数据无效：' + e.message); }
      return;
    }

    if (msg.type === 'component:update') {
      if (!canEditDevice(room, device)) return sendError(ws, 'READ_ONLY', '当前设备只读，无法修改实验');
      const comp = room.scene.components.find(c => c.id === msg.id);
      if (!comp) return sendError(ws, 'NOT_FOUND', '器材不存在');
      const merged = normalizeProps(comp.type, { ...comp.props, ...(msg.props || {}) });
      comp.props = merged;
      room.rev++;
      persistRoom(room);
      broadcast(room, statePayload(room));
      return;
    }

    if (msg.type === 'control') {
      if (!canEditDevice(room, device)) return sendError(ws, 'READ_ONLY', '当前设备只读，无法控制实验');
      if (msg.action === 'reset') {
        room.scene = cloneScene(room.initialScene);
        room.running = false;
      } else if (msg.action === 'start') {
        room.running = true;
      } else if (msg.action === 'pause') {
        room.running = false;
      } else if (msg.action === 'toggle') {
        room.running = !room.running;
      }
      room.rev++;
      persistRoom(room);
      broadcast(room, statePayload(room));
      return;
    }

    if (msg.type === 'room:settings') {
      if (device.role !== 'host') return sendError(ws, 'FORBIDDEN', '只有课堂主机可以修改权限');
      if (msg.controlMode === 'view' || msg.controlMode === 'control') {
        room.controlMode = msg.controlMode;
        room.rev++;
        persistRoom(room);
        broadcast(room, statePayload(room));
        broadcastPresence(room);
      }
      return;
    }

    if (msg.type === 'room:close') {
      if (device.role !== 'host') return sendError(ws, 'FORBIDDEN', '只有课堂主机可以结束课堂');
      db.prepare('UPDATE classroom_sessions SET closed=1, updated_at=? WHERE code=?').run(nowIso(), room.code);
      for (const d of room.devices.values()) {
        try { d.ws.send(JSON.stringify({ type: 'room:closed', message: '教师已结束本次课堂连接' })); d.ws.close(1000, 'ROOM_CLOSED'); } catch {}
      }
      rooms.delete(room.code);
      return;
    }
  });

  ws.on('close', () => {
    room.devices.delete(clientId);
    if (rooms.get(room.code) === room) broadcastPresence(room);
  });
  ws.on('error', () => {});
});

function DeviceIsHost(device) { return device.role === 'host'; }
function sendError(ws, code, message) {
  try { ws.send(JSON.stringify({ type: 'error', code, message })); } catch {}
}

const heartbeat = setInterval(() => {
  for (const ws of wss.clients) {
    if (ws.isAlive === false) { try { ws.terminate(); } catch {} continue; }
    ws.isAlive = false;
    try { ws.ping(); } catch {}
  }
}, 25000);
heartbeat.unref?.();

/* ================= 开发者专版（独立口令、全局文案、账号与邀请码管理） ================= */
app.post('/api/dev/login', (req, res) => {
  const password = String(req.body?.password || '');
  if (!password) return res.status(400).json({ error: 'BAD_PASSWORD', message: '请输入开发者口令' });
  const row = db.prepare("SELECT value FROM dev_config WHERE key = 'password_hash'").get();
  if (!row || !verifyPassword(password, row.value)) return res.status(401).json({ error: 'BAD_DEV_PASSWORD', message: '开发者口令不正确' });
  const token = crypto.randomBytes(32).toString('hex');
  const now = nowIso();
  const exp = new Date(Date.now() + DEV_SESSION_DAYS * 86400 * 1000).toISOString();
  db.prepare('INSERT INTO dev_sessions (id,token_hash,created_at,expires_at,last_seen_at) VALUES (?,?,?,?,?)').run(id('dev'), sha256(token), now, exp, now);
  setDevCookie(res, req, token);
  res.json({ ok: true, user: { id: DEV_USER_ID, name: '长风正当时', role: 'developer' }, mustChange: password === DEV_DEFAULT_PASSWORD });
});

app.get('/api/dev/me', (req, res) => {
  if (!getDevSession(req)) return res.status(401).json({ error: 'DEV_UNAUTHENTICATED', message: '未验证开发者口令' });
  res.json({ user: { id: DEV_USER_ID, name: '长风正当时', role: 'developer' } });
});

app.post('/api/dev/logout', requireDev, (req, res) => {
  db.prepare('DELETE FROM dev_sessions WHERE id = ?').run(req.devSession.id);
  clearDevCookie(res);
  res.json({ ok: true });
});

app.post('/api/dev/password', requireDev, (req, res) => {
  const current = String(req.body?.current || '');
  const next = String(req.body?.next || '');
  const row = db.prepare("SELECT value FROM dev_config WHERE key = 'password_hash'").get();
  if (!row || !verifyPassword(current, row.value)) return res.status(403).json({ error: 'BAD_CURRENT_PASSWORD', message: '当前口令不正确' });
  if (next.length < 6 || next.length > 72) return res.status(400).json({ error: 'BAD_NEW_PASSWORD', message: '新口令长度需为 6–72 位' });
  db.prepare("UPDATE dev_config SET value = ? WHERE key = 'password_hash'").run(hashPassword(next));
  db.prepare('DELETE FROM dev_sessions').run();
  clearDevCookie(res);
  res.json({ ok: true, message: '开发者口令已更新，请重新验证' });
});

app.get('/api/dev/overview', requireDev, (req, res) => {
  const count = (sql, ...args) => db.prepare(sql).get(...args).n;
  const since = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
  const roleRows = db.prepare('SELECT role, COUNT(*) AS n FROM users WHERE id != ? GROUP BY role').all(DEV_USER_ID);
  const roleCounts = { teacher: 0, student: 0 };
  for (const r of roleRows) roleCounts[r.role] = r.n;
  const files = [];
  const rootDir = __dirname;
  const walk = (dir, rel = '') => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      if (['node_modules', 'data', '.git'].includes(ent.name)) continue;
      const abs = path.join(dir, ent.name);
      const relPath = rel ? rel + '/' + ent.name : ent.name;
      if (ent.isDirectory()) walk(abs, relPath);
      else if (/\.(js|mjs|html|css|md|json)$/.test(ent.name) && !/^(package-lock\.json)$/.test(ent.name)) {
        try { files.push({ path: relPath, lines: fs.readFileSync(abs, 'utf8').split('\n').length, bytes: fs.statSync(abs).size }); } catch {}
      }
    }
  };
  try { walk(rootDir); } catch (e) { logServerError('overview.files', e); }
  files.sort((a, b) => a.path.localeCompare(b.path));
  res.json({
    user: req.devUser,
    server: { uptimeSec: Math.floor((Date.now() - STARTED_AT) / 1000), startedAt: new Date(STARTED_AT).toISOString(), pid: process.pid, node: process.version, memoryMB: Math.round(process.memoryUsage().rss / 1048576), publicUrl: PUBLIC_URL || null, errors: serverErrors.slice(0, 20) },
    counts: {
      users: count('SELECT COUNT(*) AS n FROM users WHERE id != ?', DEV_USER_ID), teachers: roleCounts.teacher || 0, students: roleCounts.student || 0,
      experiments: count('SELECT COUNT(*) AS n FROM experiments'), invites: count('SELECT COUNT(*) AS n FROM invites'),
      activeInvites: count('SELECT COUNT(*) AS n FROM invites WHERE revoked = 0 AND used_by IS NULL'),
      texts: count('SELECT COUNT(*) AS n FROM dev_texts'), visits: count('SELECT COUNT(*) AS n FROM visit_hits'), visits24h: count('SELECT COUNT(*) AS n FROM visit_hits WHERE created_at >= ?', since)
    },
    files, totalLines: files.reduce((a, f) => a + f.lines, 0)
  });
});

/* ---- 账户管理 ---- */
app.get('/api/dev/users', requireDev, (req, res) => {
  const rows = db.prepare("SELECT * FROM users ORDER BY CASE WHEN id = ? THEN 0 ELSE 1 END, created_at DESC").all(DEV_USER_ID);
  res.json({ users: rows.map(devPublicUser) });
});

app.post('/api/dev/users', requireDev, (req, res) => {
  const name = clampStr(req.body?.name, 20);
  const email = clampStr(req.body?.email, 120).toLowerCase();
  const username = cleanLoginName(req.body?.username);
  const password = String(req.body?.password || '');
  const role = req.body?.role === 'teacher' ? 'teacher' : 'student';
  const school = clampStr(req.body?.school, 40);
  if (!name) return res.status(400).json({ error: 'BAD_NAME', message: '请填写姓名' });
  if (email && !isValidEmail(email)) return res.status(400).json({ error: 'BAD_EMAIL', message: '邮箱格式不正确，可留空' });
  if (password.length < 6 || password.length > 72) return res.status(400).json({ error: 'BAD_PASSWORD', message: '密码长度需为 6–72 位' });
  const loginName = username || email || name.toLowerCase();
  if (email && db.prepare('SELECT id FROM users WHERE lower(email) = lower(?)').get(email)) return res.status(409).json({ error: 'EMAIL_EXISTS', message: '该邮箱已存在' });
  if (loginName && db.prepare('SELECT id FROM users WHERE lower(login_name) = lower(?)').get(loginName)) return res.status(409).json({ error: 'LOGIN_EXISTS', message: '该登录名已被占用，请换一个登录名' });
  const uid = id('usr');
  const now = nowIso();
  db.prepare('INSERT INTO users (id,email,password_hash,name,role,school,created_at,last_login_at,login_name) VALUES (?,?,?,?,?,?,?,?,?)')
    .run(uid, email || null, hashPassword(password), name, role, school, now, null, loginName || null);
  res.status(201).json({ user: devPublicUser(db.prepare('SELECT * FROM users WHERE id = ?').get(uid)) });
});

app.patch('/api/dev/users/:id/role', requireDev, (req, res) => {
  const uid = req.params.id;
  if (uid === DEV_USER_ID) return res.status(400).json({ error: 'PROTECTED', message: '开发者账号不可改为普通角色' });
  if (!db.prepare('SELECT id FROM users WHERE id = ?').get(uid)) return res.status(404).json({ error: 'NOT_FOUND', message: '账号不存在' });
  const role = req.body?.role === 'teacher' ? 'teacher' : req.body?.role === 'student' ? 'student' : null;
  if (!role) return res.status(400).json({ error: 'BAD_ROLE', message: '角色只能是 teacher 或 student' });
  db.prepare('UPDATE users SET role = ? WHERE id = ?').run(role, uid);
  res.json({ ok: true });
});

app.post('/api/dev/users/:id/password', requireDev, (req, res) => {
  const uid = req.params.id;
  if (uid === DEV_USER_ID) return res.status(400).json({ error: 'PROTECTED', message: '开发者口令请在“安全 / 口令”页修改' });
  if (!db.prepare('SELECT id FROM users WHERE id = ?').get(uid)) return res.status(404).json({ error: 'NOT_FOUND', message: '账号不存在' });
  const password = String(req.body?.password || '');
  if (password.length < 6 || password.length > 72) return res.status(400).json({ error: 'BAD_PASSWORD', message: '密码长度需为 6–72 位' });
  db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hashPassword(password), uid);
  db.prepare('DELETE FROM sessions WHERE user_id = ?').run(uid);
  res.json({ ok: true });
});

app.delete('/api/dev/users/:id', requireDev, (req, res) => {
  const uid = req.params.id;
  if (uid === DEV_USER_ID) return res.status(400).json({ error: 'PROTECTED', message: '开发者账号不可注销' });
  if (!db.prepare('SELECT id FROM users WHERE id = ?').get(uid)) return res.status(404).json({ error: 'NOT_FOUND', message: '账号不存在' });
  db.prepare('DELETE FROM users WHERE id = ?').run(uid);
  res.json({ ok: true });
});

/* ---- 自定义邀请码 ---- */
app.get('/api/dev/invites', requireDev, (req, res) => {
  const rows = db.prepare('SELECT i.*, u.name AS used_name FROM invites i LEFT JOIN users u ON u.id = i.used_by ORDER BY i.created_at DESC LIMIT 100').all();
  res.json({ invites: rows.map(r => ({ code: r.code, role: r.role, createdAt: r.created_at, expiresAt: r.expires_at, used: !!r.used_by, usedBy: r.used_by || null, usedName: r.used_name || '', revoked: !!r.revoked })) });
});

app.post('/api/dev/invites', requireDev, (req, res) => {
  const code = clampStr(req.body?.code, 24).toUpperCase();
  const role = req.body?.role === 'teacher' ? 'teacher' : 'student';
  const days = Math.max(0, Math.min(365, Number(req.body?.days) || 0));
  if (!/^[A-Z0-9_-]{3,24}$/.test(code)) return res.status(400).json({ error: 'BAD_CODE', message: '邀请码需为 3–24 位字母、数字、横线或下划线' });
  if (db.prepare('SELECT code FROM invites WHERE code = ?').get(code)) return res.status(409).json({ error: 'CODE_EXISTS', message: '这个邀请码已存在' });
  const now = nowIso();
  const exp = days > 0 ? new Date(Date.now() + days * 86400 * 1000).toISOString() : null;
  db.prepare('INSERT INTO invites (code,role,created_by,created_at,expires_at) VALUES (?,?,?,?,?)').run(code, role, DEV_USER_ID, now, exp);
  res.status(201).json({ invite: { code, role, createdAt: now, expiresAt: exp, used: false, revoked: false } });
});

app.delete('/api/dev/invites/:code', requireDev, (req, res) => {
  const code = clampStr(req.params.code, 24).toUpperCase();
  if (!db.prepare('SELECT code FROM invites WHERE code = ?').get(code)) return res.status(404).json({ error: 'NOT_FOUND', message: '邀请码不存在' });
  db.prepare('UPDATE invites SET revoked = 1 WHERE code = ?').run(code);
  res.json({ ok: true });
});

/* ---- 全局文案（所有端生效） ---- */
function validTextSelector(sel) { return typeof sel === 'string' && /^#[A-Za-z][A-Za-z0-9_-]{0,79}$/.test(sel); }
app.get('/api/dev/texts', requireDev, (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json({ texts: db.prepare('SELECT selector,kind,value,updated_at FROM dev_texts ORDER BY selector').all() });
});
app.post('/api/dev/texts', requireDev, (req, res) => {
  const selector = String(req.body?.selector || '').trim();
  const value = String(req.body?.value ?? '').replace(/\r\n/g, '\n').slice(0, 4000);
  const kind = req.body?.kind === 'html' ? 'html' : 'text';
  if (!validTextSelector(selector)) return res.status(400).json({ error: 'BAD_SELECTOR', message: '文案节点必须是 #id 形式' });
  if (!value.trim()) db.prepare('DELETE FROM dev_texts WHERE selector = ?').run(selector);
  else db.prepare('INSERT INTO dev_texts (selector,kind,value,updated_at) VALUES (?,?,?,?) ON CONFLICT(selector) DO UPDATE SET kind=excluded.kind, value=excluded.value, updated_at=excluded.updated_at').run(selector, kind, value, nowIso());
  res.json({ ok: true, texts: db.prepare('SELECT selector,kind,value,updated_at FROM dev_texts ORDER BY selector').all() });
});
app.delete('/api/dev/texts', requireDev, (req, res) => {
  const selector = String(req.query.selector || req.body?.selector || '').trim();
  if (!validTextSelector(selector)) return res.status(400).json({ error: 'BAD_SELECTOR', message: '文案节点必须是 #id 形式' });
  db.prepare('DELETE FROM dev_texts WHERE selector = ?').run(selector);
  res.json({ ok: true, texts: db.prepare('SELECT selector,kind,value,updated_at FROM dev_texts ORDER BY selector').all() });
});

/* ---------------- errors & start ---------------- */
app.use('/api', (req, res) => res.status(404).json({ error: 'API_NOT_FOUND', message: '接口不存在' }));
app.use((err, req, res, next) => {
  if (err?.type === 'entity.too.large') return res.status(413).json({ error: 'TOO_LARGE', message: '请求内容过大' });
  if (err instanceof SyntaxError && 'body' in err) return res.status(400).json({ error: 'BAD_JSON', message: 'JSON 格式错误' });
  console.error('[server error]', err);
  logServerError(req.method + ' ' + req.path, err);
  res.status(500).json({ error: 'SERVER_ERROR', message: '服务器内部错误' });
});

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  server.listen(PORT, HOST, () => {
    console.log(`电学实验平台已启动：http://localhost:${PORT}`);
    if (PUBLIC_URL) console.log(`公网地址：${PUBLIC_URL}`);
    else console.log('提示：手机扫码需要同一局域网访问；跨网络请设置 PUBLIC_URL 环境变量。');
  });
}

export { app, server, closeDatabase };
