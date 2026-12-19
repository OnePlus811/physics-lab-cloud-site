/* 把 SQLite 数据库加密压缩后快照到 Supabase builds 表（或私有 GitHub 仓库），
   给免费云托管做持久化。本地运行完全不受影响。
   优先使用 Supabase：SUPABASE_URL + SUPABASE_PUBLISHABLE_KEY + SUPABASE_INSERT_TOKEN + SNAPSHOT_SECRET。 */
import fs from 'node:fs';
import crypto from 'node:crypto';
import zlib from 'node:zlib';

const API = (process.env.GITHUB_API_BASE || 'https://api.github.com').replace(/\/$/, '');
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const MAGIC = Buffer.from('PLD1');

function config() {
  const supaUrl = (process.env.SUPABASE_URL || '').replace(/\/$/, '');
  const supaKey = process.env.SUPABASE_PUBLISHABLE_KEY || '';
  const supaToken = process.env.SUPABASE_INSERT_TOKEN || '';
  const secret = process.env.SNAPSHOT_SECRET || '';
  if (supaUrl && supaKey && supaToken && secret) {
    return {
      backend: 'supabase',
      url: supaUrl,
      key: supaKey,
      token: supaToken,
      ver: process.env.SUPABASE_SNAPSHOT_VER || 'phys_snapshot',
      secret
    };
  }
  return {
    backend: 'github',
    token: process.env.GITHUB_DB_TOKEN || '',
    repo: process.env.GITHUB_DB_REPO || '',
    path: (process.env.GITHUB_DB_PATH || 'data/teacher-lab.db').replace(/^\/+/, ''),
    branch: process.env.GITHUB_DB_BRANCH || 'main'
  };
}

export function cloudBackupEnabled() {
  const c = config();
  if (c.backend === 'supabase') return true;
  return !!(c.token && c.repo);
}

function encKey(secret) {
  return crypto.createHash('sha256').update(String(secret), 'utf8').digest();
}

function packSnapshot(buf, secret) {
  const gz = zlib.gzipSync(buf, { level: 9 });
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', encKey(secret), iv);
  const enc = Buffer.concat([cipher.update(gz), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([MAGIC, iv, tag, enc]).toString('base64');
}

function unpackSnapshot(b64, secret) {
  const raw = Buffer.from(String(b64 || ''), 'base64');
  if (raw.length < 32 || !raw.subarray(0, 4).equals(MAGIC)) throw new Error('快照格式未知');
  const iv = raw.subarray(4, 16);
  const tag = raw.subarray(16, 32);
  const enc = raw.subarray(32);
  const decipher = crypto.createDecipheriv('aes-256-gcm', encKey(secret), iv);
  decipher.setAuthTag(tag);
  const gz = Buffer.concat([decipher.update(enc), decipher.final()]);
  return zlib.gunzipSync(gz);
}

function supabaseHeaders(c) {
  return {
    apikey: c.key,
    Authorization: `Bearer ${c.key}`,
    Accept: 'application/json'
  };
}

async function downloadSupabase(c) {
  const q = `${c.url}/rest/v1/builds?ver=eq.${encodeURIComponent(c.ver)}&select=id,body,created_at&order=id.desc&limit=1`;
  const res = await fetch(q, { headers: supabaseHeaders(c), signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw new Error(`Supabase 读取快照失败 HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const rows = await res.json();
  if (!Array.isArray(rows) || !rows.length) return null;
  const dbBuf = unpackSnapshot(rows[0].body, c.secret);
  return { buf: dbBuf, id: rows[0].id };
}

async function uploadSupabase(buf, c) {
  const body = packSnapshot(buf, c.secret);
  const res = await fetch(`${c.url}/rest/v1/builds`, {
    method: 'POST',
    headers: {
      ...supabaseHeaders(c),
      'Content-Type': 'application/json',
      Prefer: 'return=minimal'
    },
    body: JSON.stringify({ ver: c.ver, token: c.token, body }),
    signal: AbortSignal.timeout(30000)
  });
  if (!res.ok) throw new Error(`Supabase 上传快照失败 HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
}

function githubHeaders(c) {
  return {
    Authorization: `Bearer ${c.token}`,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'physics-lab-cloud'
  };
}

function contentsUrl(c) {
  return `${API}/repos/${c.repo}/contents/${c.path.split('/').map(encodeURIComponent).join('/')}`;
}

async function downloadGithub(c) {
  const res = await fetch(`${contentsUrl(c)}?ref=${encodeURIComponent(c.branch)}`, { headers: githubHeaders(c) });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`GitHub 读取数据库失败 HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const j = await res.json();
  if (!j || typeof j.content !== 'string') throw new Error('GitHub 返回内容里没有数据库文件');
  return { buf: Buffer.from(j.content, 'base64') };
}

async function uploadGithub(buf, c) {
  let sha = null;
  const cur = await fetch(`${contentsUrl(c)}?ref=${encodeURIComponent(c.branch)}`, { headers: githubHeaders(c) });
  if (cur.ok) {
    const j = await cur.json();
    sha = j.sha || null;
  } else if (cur.status !== 404) {
    throw new Error(`查询远端数据库失败 HTTP ${cur.status}`);
  }
  const put = await fetch(contentsUrl(c), {
    method: 'PUT',
    headers: { ...githubHeaders(c), 'Content-Type': 'application/json' },
    body: JSON.stringify({
      message: 'data: sync teacher-lab database',
      content: buf.toString('base64'),
      branch: c.branch,
      ...(sha ? { sha } : {})
    })
  });
  if (!put.ok) throw new Error(`上传数据库失败 HTTP ${put.status}: ${(await put.text()).slice(0, 200)}`);
}

export async function downloadDbTo(dbPath) {
  const c = config();
  if (!cloudBackupEnabled()) return { restored: false, reason: 'disabled' };
  const r = c.backend === 'supabase' ? await downloadSupabase(c) : await downloadGithub(c);
  if (!r) return { restored: false, reason: 'missing' };
  fs.writeFileSync(dbPath, r.buf);
  const out = { restored: true, bytes: r.buf.length, backend: c.backend };
  if (r.id != null) out.id = r.id;
  return out;
}

let st = null;
const BACKUP_INTERVAL = Number(process.env.SNAPSHOT_INTERVAL_MS || 15000);

function schedule(delay = BACKUP_INTERVAL) {
  if (!st || st.timer) return;
  st.timer = setTimeout(() => {
    st.timer = null;
    persistOnce().catch(() => {});
  }, delay);
}

async function persistOnce() {
  if (!st || st.saving) return;
  st.saving = true;
  st.dirty = false;
  try {
    // 先把 WAL 刷进主库文件，保证快照完整
    try { st.db.exec('PRAGMA wal_checkpoint(TRUNCATE)'); } catch {}
    const buf = fs.readFileSync(st.dbPath);
    if (st.c.backend === 'supabase') await uploadSupabase(buf, st.c);
    else await uploadGithub(buf, st.c);
    st.lastSavedAt = new Date().toISOString();
    st.lastBytes = buf.length;
    st.failCount = 0;
    st.lastError = null;
  } catch (e) {
    st.dirty = true;
    st.failCount++;
    st.lastError = e.message;
    console.error('[cloud-db] backup failed:', e.message);
    if (st.failCount <= 6) schedule(4000 * st.failCount);
  } finally {
    st.saving = false;
    if (st.dirty) schedule(3000);
  }
}

/* 供 /__cloud 健康检查查看，不暴露任何密钥 */
export function backupStatus() {
  if (!st) return { enabled: false };
  return {
    enabled: true, backend: st.c.backend, dirty: st.dirty, saving: st.saving,
    lastSavedAt: st.lastSavedAt || null, lastBytes: st.lastBytes || 0,
    lastError: st.lastError || null
  };
}

export function installBackupHook(db, dbPath) {
  if (!cloudBackupEnabled()) return false;
  if (st) return true;
  const c = config();
  st = { db, dbPath, c, timer: null, saving: false, dirty: false, lastSavedAt: null, lastBytes: 0, lastError: null, failCount: 0 };

  const origPrepare = db.prepare.bind(db);
  db.prepare = (sql) => {
    const stmt = origPrepare(sql);
    const isRead = /^\s*(SELECT|PRAGMA|EXPLAIN|WITH)\b/i.test(sql);
    const run = stmt.run.bind(stmt);
    return {
      run: (...args) => {
        const r = run(...args);
        if (!isRead) { st.dirty = true; schedule(); }
        return r;
      },
      get: stmt.get.bind(stmt),
      all: stmt.all.bind(stmt)
    };
  };
  return true;
}

export async function flushBackup() {
  if (!st) return;
  if (st.timer) { clearTimeout(st.timer); st.timer = null; }
  st.dirty = true;
  let tries = 0;
  while ((st.dirty || st.saving) && tries++ < 20) {
    if (st.saving) { await sleep(150); continue; }
    await persistOnce();
    if (st.dirty) await sleep(300);
  }
}