/* 云托管入口：先从 Supabase（或私有 GitHub 仓库）恢复 SQLite 数据库，再启动站点。
   本地启动仍用 `node server.js`，不会走这里。 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { cloudBackupEnabled, downloadDbTo, flushBackup, backupStatus } from './persist.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const dataDir = process.env.DATA_DIR || path.join(root, 'data');
fs.mkdirSync(dataDir, { recursive: true });
process.env.DATA_DIR = dataDir;
process.env.HOST = process.env.HOST || '0.0.0.0';
const dbPath = path.join(dataDir, 'teacher-lab.db');

if (cloudBackupEnabled()) {
  const r = await downloadDbTo(dbPath);
  console.log(r.restored ? `[cloud] 已从远端恢复数据库：${r.bytes} 字节（${r.backend}${r.id != null ? ' #' + r.id : ''}）` : `[cloud] 远端还没有数据库，按首次启动处理（${r.reason}）`);
} else {
  console.log('[cloud] 未配置云端快照环境变量，数据库只存在本实例临时磁盘上');
}

const { app, server } = await import('../server.js');
const PORT = Number(process.env.PORT || 8787);
const HOST = process.env.HOST || '0.0.0.0';

app.get('/__cloud', (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json({ ok: true, backup: backupStatus(), uptimeSec: Math.round(process.uptime()) });
});

server.listen(PORT, HOST, () => {
  console.log(`电学实验平台已启动：http://localhost:${PORT}（监听 ${HOST}）`);
  if (process.env.PUBLIC_URL) console.log(`公网地址：${process.env.PUBLIC_URL}`);
});

let stopping = false;
async function shutdown(signal) {
  if (stopping) return;
  stopping = true;
  console.log(`[cloud] ${signal}，刷写数据库后退出…`);
  try { await flushBackup(); } catch (e) { console.error('[cloud] flush failed:', e.message); }
  try { server.close(); } catch {}
  setTimeout(() => process.exit(0), 200);
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));