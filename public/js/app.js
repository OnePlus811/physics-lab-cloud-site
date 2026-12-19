/* =========================================================
   电学实验台 · 前端
   台面：Canvas 绘制器材与导线（正交走线，自动绕开器材）
   计算：与后端共用的 MNA 电路求解引擎
   ========================================================= */
import { COMPONENT_TYPES, PRESETS, PROP_LIMITS, METER_RANGES, normalizeScene, normalizeProps, solveScene, fmt, defaultProps } from '/shared/engine.js';
import { drawRealComponent, drawArrow } from './realistic.js';
import { renderSchematic, schematicVariants, wireFlows } from './schematic.js';

/* ---------------- 小工具 ---------------- */
const $ = (id) => document.getElementById(id);
const el = (tag, cls, html) => { const e = document.createElement(tag); if (cls) e.className = cls; if (html != null) e.innerHTML = html; return e; };
const ID_PREFIX = { battery: 'bat', switch: 'sw', resistor: 'r', rheostat: 'rh', lamp: 'lamp', ammeter: 'amp', voltmeter: 'volt' };
let idSeq = 20;
function nextId(type) {
  const p = ID_PREFIX[type] || 'c';
  let id;
  do { id = p + (++idSeq); } while (state?.scene?.components?.some(c => c.id === id));
  return id;
}
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const raf = (fn) => requestAnimationFrame(fn);
let toastTimer = 0;
function toast(msg, bad = false) {
  const t = $('toast');
  t.textContent = msg;
  t.classList.toggle('bad', !!bad);
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 2200);
}

/* ---------------- 状态 ---------------- */
const state = {
  user: null,
  scene: { version: 1, title: '欧姆定律：伏安法测电阻', components: [], wires: [] },
  result: null,
  selected: { type: null, id: null },
  pendingTerminal: null,
  running: true,
  dirty: false,
  experimentId: null,
  sharedReadonly: false,
  view: { scale: 1, x: 0, y: 0, fitted: false },
  grid: true,
  labels: true,
  records: [],
  undo: [], redo: [],
  ws: null, wsState: 'idle', wsRole: null, room: null,
  presenting: false,
  lastSolve: 0,
  flows: null,
  lasso: null,
  editMode: 'physical'
};

const W = 1000, H = 620;          // 世界坐标尺寸
const CARD = { w: 118, h: 86 };   // 器材卡片尺寸
const TERM_R = 7;

/* ---------------- 画布 ---------------- */
const cv = $('benchCv');
const ctx = cv.getContext('2d');
let dpr = Math.min(window.devicePixelRatio || 1, 2.5);
let cw = 0, ch = 0;
function resizeCanvas() {
  const box = $('benchBox');
  cw = box.clientWidth; ch = box.clientHeight;
  dpr = Math.min(window.devicePixelRatio || 1, 2.5);
  cv.width = Math.round(cw * dpr);
  cv.height = Math.round(ch * dpr);
  if (!state.view.fitted && cw > 0) fitView(false);
  draw();
}
window.addEventListener('resize', () => resizeCanvas());

function worldToScreen(p) { return { x: p.x * state.view.scale + state.view.x, y: p.y * state.view.scale + state.view.y }; }
function screenToWorld(p) { return { x: (p.x - state.view.x) / state.view.scale, y: (p.y - state.view.y) / state.view.scale }; }

function fitView(animate = true) {
  const scene = state.scene;
  let minX = 60, minY = 60, maxX = W - 60, maxY = H - 60;
  if (scene.components.length) {
    minX = Infinity; minY = Infinity; maxX = -Infinity; maxY = -Infinity;
    for (const c of scene.components) {
      minX = Math.min(minX, c.x - CARD.w / 2); maxX = Math.max(maxX, c.x + CARD.w / 2);
      minY = Math.min(minY, c.y - CARD.h / 2); maxY = Math.max(maxY, c.y + CARD.h / 2);
    }
    minX -= 92; maxX += 92; minY -= 78; maxY += 78;
  }
  const bw = maxX - minX, bh = maxY - minY;
  const scale = clamp(Math.min(cw / bw, ch / bh), 0.35, 2.2);
  state.view.scale = scale;
  state.view.x = (cw - bw * scale) / 2 - minX * scale;
  state.view.y = (ch - bh * scale) / 2 - minY * scale;
  state.view.fitted = true;
  updateZoomLabel();
  if (animate) draw();
}

function updateZoomLabel() { $('zVal').textContent = Math.round(state.view.scale * 100) + '%'; }

function setEditMode(mode) {
  if (mode !== 'physical' && mode !== 'schematic') return;
  state.editMode = mode;
  document.body.classList.toggle('mode-schematic', mode === 'schematic');
  $('modePhysical')?.classList.toggle('on', mode === 'physical');
  $('modeSchematic')?.classList.toggle('on', mode === 'schematic');
  const hint = $('bTip');
  if (hint) hint.textContent = mode === 'schematic'
    ? '电路图编辑：点选或拖入器材，再点接线柱连线；右侧同步生成标准电路图'
    : '实物图编辑：拖动器材摆放，点接线柱连线；电表选好量程再接对应红柱';
  state.pendingTerminal = null;
  state.lasso = null;
  state.hoverTerm = null;
  state.hoverComp = null;
  state.hoverWire = null;
  state.selected = { type: null, id: null };
  rebuildRoutes();
  draw();
  renderReadout();
}

/* ---------------- 元件几何 ---------------- */
function compRect(c) { return { x: c.x - CARD.w / 2, y: c.y - CARD.h / 2, w: CARD.w, h: CARD.h }; }
function isMeterType(type) { return type === 'ammeter' || type === 'voltmeter'; }

/* 器材摆在台面上不会正得发直：每件给一个固定的小角度（-3°~3°）和一点透视斜切 */
const TILT_MAX = 3.0 * Math.PI / 180;
function hashOf(c) {
  let h = 2166136261 >>> 0;
  const s = String(c.id);
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; }
  return h >>> 0;
}
function compTilt(c) {
  const r = ((hashOf(c) % 997) / 997) - 0.5;
  return r * 2 * TILT_MAX;
}
function compSkew(c) {
  const r = (((hashOf(c) * 7919) % 991) / 991) - 0.5;
  return r * 2 * 0.055;
}
function tiltPoint(c, p) {
  if (state.editMode !== 'physical') return p;
  const a = compTilt(c), k = compSkew(c);
  const dx0 = p.x - c.x, dy0 = p.y - c.y;
  const dx = dx0 + k * dy0;                       // 先斜切，再旋转
  const cs = Math.cos(a), sn = Math.sin(a);
  return { x: c.x + dx * cs - dy0 * sn, y: c.y + dx * sn + dy0 * cs };
}
function meterPostLayout(c) {
  const r = compRect(c);
  const ranges = METER_RANGES[c.type] || [c.props.range];
  const y = r.y + 79;
  const low = ranges[0];
  const isLow = Math.abs(Number(c.props.range) - low) < 1e-6;
  const a = { x: r.x + 18, y };
  const lo = { x: r.x + 58, y };
  const hi = { x: r.x + 102, y };
  const out = {
    a: tiltPoint(c, a),
    low: tiltPoint(c, lo),
    high: tiltPoint(c, hi),
    activeRange: isLow ? low : ranges[1]
  };
  out.b = isLow ? out.low : out.high;
  return out;
}
function terminalPoint(c, t) {
  const r = compRect(c);
  if (state.editMode === 'schematic') {
    return t === 'a' ? { x: r.x - 2, y: c.y } : { x: r.x + r.w + 2, y: c.y };
  }
  if (isMeterType(c.type) && state.editMode === 'physical') {
    const m = meterPostLayout(c);
    return t === 'a' ? m.a : m.b;
  }
  if (c.type === 'battery' || c.type === 'resistor' || c.type === 'rheostat' || c.type === 'ammeter' || c.type === 'voltmeter' || c.type === 'lamp') {
    return t === 'a' ? { x: r.x - 2, y: c.y } : { x: r.x + r.w + 2, y: c.y };
  }
  return t === 'a' ? { x: r.x - 2, y: c.y - 16 } : { x: r.x + r.w + 2, y: c.y - 16 };
}
const RH_RAIL = { x0: 20, x1: 98, y: 20 };   // 与 realistic.js 中滑片位置保持一致
function rheostatHandle(c) {
  const r = compRect(c);
  const maxR = c.props.maxResistance || 20;
  const t = clamp((c.props.resistance || 0) / maxR, 0, 1);
  return tiltPoint(c, { x: r.x + RH_RAIL.x0 + t * (RH_RAIL.x1 - RH_RAIL.x0), y: r.y + RH_RAIL.y });
}
function rheostatValueFromWorld(c, wx) {
  const r = compRect(c);
  const t = clamp((wx - (r.x + RH_RAIL.x0)) / (RH_RAIL.x1 - RH_RAIL.x0), 0, 1);
  const maxR = c.props.maxResistance || 20;
  const stepRaw = 0.5;
  return clamp(Math.round((t * maxR) / stepRaw) * stepRaw, 0, maxR);
}

function terminalOutward(c, t) {
  const p = terminalPoint(c, t);
  if (isMeterType(c.type) && state.editMode === 'physical') return { x: p.x, y: p.y + 20 };
  return t === 'a' ? { x: p.x - 20, y: p.y } : { x: p.x + 20, y: p.y };
}

/* ---------------- 导线正交走线 ---------------- */
const GRID = 4;
const obstaclesCache = new Map();

function routingPath(cA, tA, cB, tB) {
  const A = { ...terminalOutward(cA, tA) }, B = { ...terminalOutward(cB, tB) };
  // 两个接线柱基本等高时并到同一水平线，避免出现细小的 S 形折角
  if (Math.abs(A.y - B.y) <= 6) {
    const y = Math.round(((A.y + B.y) / 2) / GRID) * GRID;
    A.y = y; B.y = y;
  }
  // 接线柱吸到细网格（误差 <2，肉眼不可见），保证折角干净
  A.x = Math.round(A.x / GRID) * GRID; A.y = Math.round(A.y / GRID) * GRID;
  B.x = Math.round(B.x / GRID) * GRID; B.y = Math.round(B.y / GRID) * GRID;
  const pad = 36;
  const minX = Math.floor((Math.min(A.x, B.x) - pad) / GRID) * GRID;
  const minY = Math.floor((Math.min(A.y, B.y) - pad) / GRID) * GRID;
  const maxX = Math.ceil((Math.max(A.x, B.x) + pad) / GRID) * GRID;
  const maxY = Math.ceil((Math.max(A.y, B.y) + pad) / GRID) * GRID;
  const cols = Math.max(3, Math.ceil((maxX - minX) / GRID) + 1);
  const rows = Math.max(3, Math.ceil((maxY - minY) / GRID) + 1);
  const toIx = (x) => clamp(Math.round((x - minX) / GRID), 0, cols - 1);
  const toIy = (y) => clamp(Math.round((y - minY) / GRID), 0, rows - 1);
  const blocked = new Uint8Array(cols * rows);

  const markRect = (r, skipA, skipB) => {
    const x0 = toIx(r.x - 6), x1 = toIx(r.x + r.w + 6);
    const y0 = toIy(r.y - 6), y1 = toIy(r.y + r.h + 6);
    for (let iy = y0; iy <= y1; iy++) for (let ix = x0; ix <= x1; ix++) {
      const key = iy * cols + ix;
      if (skipA && key === skipA) continue;
      if (skipB && key === skipB) continue;
      blocked[key] = 1;
    }
  };
  const startKey = toIy(A.y) * cols + toIx(A.x);
  const endKey = toIy(B.y) * cols + toIx(B.x);
  for (const c of state.scene.components) {
    if (c.id === cA.id || c.id === cB.id) continue;
    markRect(compRect(c), 0, 0);
  }
  // 同一器材的另一侧接线柱也要让开
  for (const c of [cA, cB]) {
    const r = compRect(c);
    const x0 = toIx(r.x - 4), x1 = toIx(r.x + r.w + 4);
    const y0 = toIy(r.y + 8), y1 = toIy(r.y + r.h - 8);
    for (let iy = y0; iy <= y1; iy++) for (let ix = x0; ix <= x1; ix++) {
      const key = iy * cols + ix;
      if (key === startKey || key === endKey) continue;
      blocked[key] = 1;
    }
  }
  blocked[startKey] = 0; blocked[endKey] = 0;
  const dirs = [[1, 0], [-1, 0], [0, 1], [0, -1]];
  const cost = new Float64Array(cols * rows * 4).fill(Infinity);
  const prev = new Int32Array(cols * rows * 4).fill(-1);
  const heap = [];
  const push = (s) => { heap.push(s); let i = heap.length - 1; while (i > 0) { const p = (i - 1) >> 1; if (heap[p].c <= heap[i].c) break; [heap[p], heap[i]] = [heap[i], heap[p]]; i = p; } };
  const pop = () => { const top = heap[0]; const last = heap.pop(); if (heap.length) { heap[0] = last; let i = 0; while (true) { const l = i * 2 + 1, r = l + 1; let m = i; if (l < heap.length && heap[l].c < heap[m].c) m = l; if (r < heap.length && heap[r].c < heap[m].c) m = r; if (m === i) break; [heap[m], heap[i]] = [heap[i], heap[m]]; i = m; } } return top; };

  const sx = startKey % cols, sy = Math.floor(startKey / cols);
  const ex = endKey % cols, ey = Math.floor(endKey / cols);
  for (let d = 0; d < 4; d++) { const st = (startKey * 4) + d; cost[st] = 0; push({ key: st, c: 0 }); }
  let bestState = -1, bestCost = Infinity;
  while (heap.length) {
    const cur = pop();
    if (cur.c > cost[cur.key]) continue;
    const key = Math.floor(cur.key / 4), d = cur.key % 4;
    const ix = key % cols, iy = Math.floor(key / cols);
    if (ix === ex && iy === ey) {
      if (cur.c + 2 < bestCost) { bestCost = cur.c + 2; bestState = cur.key; }
      continue;
    }
    if (cur.c > bestCost) continue;
    for (let nd = 0; nd < 4; nd++) {
      const nx = ix + dirs[nd][0], ny = iy + dirs[nd][1];
      if (nx < 0 || ny < 0 || nx >= cols || ny >= rows) continue;
      const nkey = ny * cols + nx;
      if (blocked[nkey]) continue;
      if (nd === (d ^ 1)) continue;
      const turn = nd === d ? 0 : 8;
      const step = 1 + (d === 0 || d === 1 ? 0 : 0.15);
      const nc = cur.c + step + turn;
      const nstate = nkey * 4 + nd;
      if (nc < cost[nstate] - 1e-9) { cost[nstate] = nc; prev[nstate] = cur.key; push({ key: nstate, c: nc }); }
    }
  }
  if (bestState < 0) {
    const mid = { x: (A.x + B.x) / 2, y: (A.y + B.y) / 2 };
    return [A, { x: mid.x, y: A.y }, { x: mid.x, y: B.y }, B];
  }
  const pts = [];
  let s = bestState;
  while (s >= 0) {
    const key = Math.floor(s / 4);
    pts.push({ x: minX + (key % cols) * GRID, y: minY + Math.floor(key / cols) * GRID });
    s = prev[s];
  }
  pts.reverse();
  // 端点精确对齐接线柱出口
  const path = [];
  path.push(A);
  for (const p of pts) {
    const lastP = path[path.length - 1];
    if (Math.abs(lastP.x - p.x) < 0.5 && Math.abs(lastP.y - p.y) < 0.5) continue;
    path.push(p);
  }
  path.push(B);
  const simplified = [];
  for (let i = 0; i < path.length; i++) {
    const p = path[i];
    if (simplified.length >= 1) {
      const a = simplified[simplified.length - 1];
      if (Math.abs(a.x - p.x) < 0.5 && Math.abs(a.y - p.y) < 0.5) continue;
    }
    simplified.push(p);
  }
  // 去掉共线中间点
  const clean = [simplified[0]];
  for (let i = 1; i < simplified.length - 1; i++) {
    const a = clean[clean.length - 1], b = simplified[i], c = simplified[i + 1];
    const collinear = (Math.abs(a.x - b.x) < 0.5 && Math.abs(b.x - c.x) < 0.5) || (Math.abs(a.y - b.y) < 0.5 && Math.abs(b.y - c.y) < 0.5);
    if (!collinear) clean.push(b);
  }
  clean.push(simplified[simplified.length - 1]);
  return clean;
}

function routeAllWires() {
  const map = new Map();
  const byId = new Map(state.scene.components.map(c => [c.id, c]));
  for (const w of state.scene.wires) {
    const a = byId.get(w.a.component), b = byId.get(w.b.component);
    if (!a || !b) continue;
    const core = routingPath(a, w.a.terminal, b, w.b.terminal);
    const p0 = terminalPoint(a, w.a.terminal), p1 = terminalPoint(b, w.b.terminal);
    const pts = [p0, ...core, p1].filter((p, i, arr) => i === 0 || Math.hypot(p.x - arr[i - 1].x, p.y - arr[i - 1].y) > 0.3);
    map.set(w.id, pts);
  }
  return map;
}
let routes = new Map();

/* ---- 实物模式的导线：真实导线的弧垂与手感 ----
   正交网格只负责“怎么走”，画的时候换成会下坠、会歪、长短不一的软线 */
function hashStr(s) {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < String(s).length; i++) { h ^= String(s).charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; }
  return h >>> 0;
}
function seeded(seed, salt) {
  let h = hashStr(seed + ':' + salt);
  h ^= h << 13; h >>>= 0;
  h ^= h >> 17;
  h ^= h << 5; h >>>= 0;
  return (h % 100000) / 100000;
}
function densify(pts, step) {
  const out = [{ x: pts[0].x, y: pts[0].y }];
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1], b = pts[i];
    const d = Math.hypot(b.x - a.x, b.y - a.y);
    const n = Math.max(1, Math.round(d / step));
    for (let k = 1; k <= n; k++) out.push({ x: a.x + (b.x - a.x) * k / n, y: a.y + (b.y - a.y) * k / n });
  }
  return out;
}
function chaikin(pts, iters) {
  let p = pts;
  for (let it = 0; it < iters; it++) {
    if (p.length < 3) break;
    const q = [p[0]];
    for (let i = 0; i < p.length - 1; i++) {
      const a = p[i], b = p[i + 1];
      q.push({ x: a.x * 0.75 + b.x * 0.25, y: a.y * 0.75 + b.y * 0.25 });
      q.push({ x: a.x * 0.25 + b.x * 0.75, y: a.y * 0.25 + b.y * 0.75 });
    }
    q.push(p[p.length - 1]);
    p = q;
  }
  return p;
}
function cableCurve(pts, seed) {
  if (!pts || pts.length < 2) return pts || [];
  const dense = chaikin(densify(pts, 7), 2);
  // 弧长参数
  const acc = [0];
  for (let i = 1; i < dense.length; i++) acc.push(acc[i - 1] + Math.hypot(dense[i].x - dense[i - 1].x, dense[i].y - dense[i - 1].y));
  const total = acc[acc.length - 1] || 1;
  const r1 = seeded(seed, 'sag'), r2 = seeded(seed, 'sway'), r3 = seeded(seed, 'phase'), r4 = seeded(seed, 'amp');
  // 长线垂得更明显；短线只有一点点弯
  const sag = Math.min(58, 5 + total * 0.11) * (0.55 + r1 * 0.95);
  const amp = Math.min(30, 5 + total * 0.06) * (0.5 + r4 * 0.9);
  const phase = Math.PI * (0.6 + r3);
  const sway = (4 + Math.min(14, total * 0.03)) * (r2 - 0.5) * 2;
  const out = dense.map((p, i) => {
    const u = acc[i] / total;
    const w = Math.sin(Math.PI * u);            // 两端收在接线柱上
    // 沿法线方向甩出去，像一根没绷直的软线
    const a = dense[Math.max(0, i - 1)], b = dense[Math.min(dense.length - 1, i + 1)];
    let nx = -(b.y - a.y), ny = b.x - a.x;
    const nl = Math.hypot(nx, ny) || 1;
    nx /= nl; ny /= nl;
    if (ny < 0) { nx = -nx; ny = -ny; }         // 统一往下方偏，像受重力
    const bump = amp * w * Math.sin(Math.PI * u + phase);
    const yOff = sag * Math.pow(w, 1.05);
    const xOff = sway * Math.sin(Math.PI * u + phase * 1.7) * w;
    return { x: p.x + nx * bump + xOff, y: p.y + ny * bump + yOff };
  });
  out[0] = { x: pts[0].x, y: pts[0].y };
  out[out.length - 1] = { x: pts[pts.length - 1].x, y: pts[pts.length - 1].y };
  return out;
}
function buildCables() {
  const map = new Map();
  for (const w of state.scene.wires) {
    const base = routes.get(w.id);
    if (!base) continue;
    map.set(w.id, cableCurve(base, w.id));
  }
  return map;
}
let cables = new Map();
function rebuildRoutes() {
  routes = routeAllWires();
  cables = buildCables();
}

/* ---------------- 绘制 ---------------- */
function theme() { return document.documentElement.getAttribute('data-theme') === 'light' ? 'light' : 'dark'; }

function sampleAlong(pts, spacing) {
  const seg = [];
  let total = 0;
  for (let i = 1; i < pts.length; i++) {
    const d = Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
    seg.push({ i, d });
    total += d;
  }
  if (total < spacing * 1.5) return [];
  const out = [];
  const count = Math.floor(total / spacing);
  const off = (total - (count - 1) * spacing) / 2;
  for (let k = 0; k < count; k++) {
    let target = off + k * spacing;
    let acc = 0;
    for (const s of seg) {
      if (acc + s.d >= target) {
        const t = (target - acc) / (s.d || 1);
        const p1 = pts[s.i - 1], p2 = pts[s.i];
        const tx = (p2.x - p1.x) / (s.d || 1), ty = (p2.y - p1.y) / (s.d || 1);
        out.push({ x: p1.x + (p2.x - p1.x) * t, y: p1.y + (p2.y - p1.y) * t, tx, ty });
        break;
      }
      acc += s.d;
    }
  }
  return out;
}

function drawRoundedPolyline(pts, radius) {
  if (pts.length < 2) return;
  ctx.beginPath();
  ctx.moveTo(pts[0].x, pts[0].y);
  for (let i = 1; i < pts.length - 1; i++) {
    const prev = pts[i - 1], cur = pts[i], next = pts[i + 1];
    const d1 = { x: cur.x - prev.x, y: cur.y - prev.y };
    const d2 = { x: next.x - cur.x, y: next.y - cur.y };
    const l1 = Math.hypot(d1.x, d1.y), l2 = Math.hypot(d2.x, d2.y);
    if (l1 < 1 || l2 < 1) { ctx.lineTo(cur.x, cur.y); continue; }
    const r = Math.min(radius, l1 / 2, l2 / 2);
    const p1 = { x: cur.x - (d1.x / l1) * r, y: cur.y - (d1.y / l1) * r };
    const p2 = { x: cur.x + (d2.x / l2) * r, y: cur.y + (d2.y / l2) * r };
    ctx.lineTo(p1.x, p1.y);
    ctx.quadraticCurveTo(cur.x, cur.y, p2.x, p2.y);
  }
  const last = pts[pts.length - 1];
  ctx.lineTo(last.x, last.y);
}

function draw() {
  if (state.editMode === 'schematic') { drawSchematicMode(); return; }
  const light = theme() === 'light';
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, cw, ch);
  ctx.fillStyle = light ? '#e8ede8' : '#171b1e';
  ctx.fillRect(0, 0, cw, ch);

  // 台面网格
  const s = state.view.scale;
  const ox = state.view.x, oy = state.view.y;
  if (state.grid) {
    ctx.strokeStyle = light ? 'rgba(40,70,60,.10)' : 'rgba(160,190,180,.075)';
    ctx.lineWidth = 1;
    const step = 30 * s;
    if (step > 12) {
      ctx.beginPath();
      for (let x = ox % step; x < cw; x += step) { ctx.moveTo(Math.round(x) + .5, 0); ctx.lineTo(Math.round(x) + .5, ch); }
      for (let y = oy % step; y < ch; y += step) { ctx.moveTo(0, Math.round(y) + .5); ctx.lineTo(cw, Math.round(y) + .5); }
      ctx.stroke();
    }
    // 基准十字
    ctx.strokeStyle = light ? 'rgba(40,70,60,.16)' : 'rgba(160,190,180,.14)';
    const gx = ox + 500 * s, gy = oy + 300 * s;
    ctx.beginPath();
    ctx.moveTo(gx - 6, gy); ctx.lineTo(gx + 6, gy); ctx.moveTo(gx, gy - 6); ctx.lineTo(gx, gy + 6);
    ctx.stroke();
  }

  ctx.save();
  ctx.translate(ox, oy);
  ctx.scale(s, s);
  ctx.lineWidth = 2 / s;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  const byId = new Map(state.scene.components.map(c => [c.id, c]));

  // 导线：手放上去的软线，有弧垂、有歪斜、粗细不一
  const cablePalette = light
    ? ['#20262a', '#a63226', '#20262a', '#28517f', '#9a7a1f']
    : ['#20262a', '#8f3128', '#1c2225', '#2c4f7d', '#a8871f'];
  state.scene.wires.forEach((w, wireIndex) => {
    const pts = cables.get(w.id) || routes.get(w.id);
    if (!pts || pts.length < 2) return;
    const a = byId.get(w.a.component), b = byId.get(w.b.component);
    if (!a || !b) return;
    const sel = state.selected.type === 'wire' && state.selected.id === w.id;
    const hover = state.hoverWire === w.id;
    const base = cablePalette[wireIndex % cablePalette.length];
    const width = 2.3 + seeded(w.id, 'w') * 1.5;

    const strokeP = () => {
      ctx.beginPath();
      ctx.moveTo(pts[0].x, pts[0].y);
      for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
    };

    // 落在台面上的影子
    ctx.save();
    ctx.translate(0.8, 2.4);
    strokeP();
    ctx.strokeStyle = light ? 'rgba(40,55,48,.14)' : 'rgba(0,0,0,.42)';
    ctx.lineWidth = width + 2.0;
    ctx.stroke();
    ctx.restore();

    // 绝缘外皮
    strokeP();
    ctx.strokeStyle = sel ? '#2aa998' : hover ? '#e6c678' : light ? 'rgba(20,24,26,.35)' : 'rgba(0,0,0,.75)';
    ctx.lineWidth = width + 1.2;
    ctx.stroke();

    // 线身
    strokeP();
    ctx.strokeStyle = sel ? '#37b9a6' : hover ? '#d9b877' : base;
    ctx.lineWidth = width;
    ctx.stroke();

    // 高光（偏上一点，像圆线）
    ctx.save();
    ctx.translate(-width * 0.12, -width * 0.26);
    strokeP();
    ctx.strokeStyle = light ? 'rgba(255,255,255,.30)' : 'rgba(255,255,255,.16)';
    ctx.lineWidth = Math.max(0.6, width * 0.32);
    ctx.stroke();
    ctx.restore();

    if (sel) {
      strokeP();
      ctx.strokeStyle = 'rgba(127,214,198,.22)';
      ctx.lineWidth = width + 5;
      ctx.stroke();
    }

    // 端头插片（铜的鳄鱼夹/香蕉插头）
    const p0 = terminalPoint(a, w.a.terminal), p1 = terminalPoint(b, w.b.terminal);
    for (const p of [p0, p1]) {
      ctx.beginPath();
      ctx.arc(p.x, p.y, 3.1, 0, Math.PI * 2);
      ctx.fillStyle = sel ? '#7fd6c6' : light ? '#b9b3a2' : '#b9ac86';
      ctx.fill();
      ctx.beginPath();
      ctx.arc(p.x - 0.6, p.y - 0.8, 1.1, 0, Math.PI * 2);
      ctx.fillStyle = light ? 'rgba(255,255,255,.7)' : 'rgba(255,255,255,.35)';
      ctx.fill();
    }
  });

  // 器材
  for (const c of state.scene.components) drawComponent(c, byId);

  // 待连接线预览
  if (state.pendingTerminal && state.pointerWorld) {
    const c = byId.get(state.pendingTerminal.component);
    if (c) {
      const p = terminalPoint(c, state.pendingTerminal.terminal);
      const pw = state.pointerWorld;
      ctx.strokeStyle = 'rgba(127,214,198,.7)';
      ctx.lineWidth = 1.6;
      ctx.setLineDash([6, 5]);
      ctx.beginPath(); ctx.moveTo(p.x, p.y); ctx.lineTo(pw.x, pw.y); ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = 'rgba(127,214,198,.9)';
      ctx.beginPath(); ctx.arc(pw.x, pw.y, 3, 0, Math.PI * 2); ctx.fill();
    }
  }
  // 框选矩形
  if (state.lasso) {
    const b = state.lasso;
    const x = Math.min(b.x0, b.x1), y = Math.min(b.y0, b.y1);
    const w = Math.abs(b.x1 - b.x0), h = Math.abs(b.y1 - b.y0);
    ctx.fillStyle = 'rgba(127,214,198,.10)';
    ctx.fillRect(x, y, w, h);
    ctx.strokeStyle = 'rgba(127,214,198,.75)';
    ctx.lineWidth = 1.4 / s;
    ctx.setLineDash([8 / s, 6 / s]);
    ctx.strokeRect(x, y, w, h);
    ctx.setLineDash([]);
  }

  ctx.restore();

  // 空台面提示
  if (!state.scene.components.length) {
    ctx.fillStyle = light ? 'rgba(40,70,60,.42)' : 'rgba(190,205,198,.35)';
    ctx.font = `500 ${13}px -apple-system, "Noto Sans SC", "Microsoft YaHei", sans-serif`;
    ctx.textAlign = 'center';
    ctx.fillText('从左侧器材库拖动器材到台面，先从电源开始', cw / 2, ch / 2 + 42);
  }
}

/* ---------------- 电路图编辑模式 ---------------- */
function schematicValueLabel(c) {
  switch (c.type) {
    case 'battery': return `${fmt(c.props.emf, 1)} V`;
    case 'switch': return c.props.closed ? '闭合' : '断开';
    case 'resistor': return `${fmt(c.props.resistance, 1)} Ω`;
    case 'rheostat': return `${fmt(Math.min(c.props.resistance, c.props.maxResistance), 1)} / ${fmt(c.props.maxResistance, 0)} Ω`;
    case 'lamp': return `${fmt(c.props.ratedVoltage, 1)} V`;
    case 'ammeter': return `${c.props.range} A`;
    case 'voltmeter': return `${c.props.range} V`;
    default: return '';
  }
}

function drawSchematicSymbol(c) {
  const sel = state.selected.type === 'component' && state.selected.id === c.id;
  const hover = state.hoverComp === c.id;
  const ink = sel ? '#0b7b6d' : '#1e2a2c';
  const dim = '#586661';
  const paper = '#f5f2e9';
  const r = compRect(c);
  const x0 = r.x - 2, x1 = r.x + r.w + 2;
  ctx.save();
  if (sel || hover) {
    ctx.beginPath();
    ctx.roundRect(r.x - 6, r.y - 4, r.w + 12, r.h + 4, 6);
    ctx.fillStyle = sel ? 'rgba(17,135,117,.08)' : 'rgba(30,42,44,.035)';
    ctx.fill();
    ctx.strokeStyle = sel ? 'rgba(11,123,109,.75)' : 'rgba(30,42,44,.22)';
    ctx.lineWidth = sel ? 1.8 : 1.1;
    ctx.setLineDash(sel ? [] : [6, 4]);
    ctx.stroke();
    ctx.setLineDash([]);
  }
  ctx.translate(c.x, c.y);
  ctx.strokeStyle = ink;
  ctx.fillStyle = ink;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  const halfLead = c.x - x0;
  const line = (ax, ay, bx, by, w = 2.2) => {
    ctx.beginPath(); ctx.moveTo(ax, ay); ctx.lineTo(bx, by); ctx.lineWidth = w; ctx.stroke();
  };
  switch (c.type) {
    case 'battery': {
      line(-halfLead, 0, -11, 0); line(11, 0, halfLead, 0);
      line(-9, -7, -9, 7, 2.4);
      line(9, -15, 9, 15, 2.6);
      ctx.font = '700 16px "SF Mono", monospace'; ctx.textAlign = 'center';
      ctx.fillStyle = dim; ctx.fillText('−', -23, -8); ctx.fillText('+', 24, -8);
      break;
    }
    case 'switch': {
      line(-halfLead, 0, -20, 0); line(20, 0, halfLead, 0);
      ctx.beginPath(); ctx.arc(-20, 0, 3.2, 0, Math.PI * 2); ctx.fill();
      ctx.beginPath(); ctx.arc(20, 0, 3.2, 0, Math.PI * 2); ctx.fill();
      if (c.props.closed) line(-20, 0, 20, 0, 2.4);
      else line(-20, 0, 15, -13, 2.4);
      break;
    }
    case 'resistor': {
      line(-halfLead, 0, -23, 0); line(23, 0, halfLead, 0);
      ctx.beginPath(); ctx.rect(-23, -10, 46, 20); ctx.lineWidth = 2.2; ctx.stroke();
      break;
    }
    case 'rheostat': {
      line(-halfLead, 0, -24, 0); line(24, 0, halfLead, 0);
      ctx.beginPath(); ctx.rect(-24, -8, 48, 16); ctx.lineWidth = 2.2; ctx.stroke();
      line(10, -25, 10, -12, 1.9);
      ctx.beginPath(); ctx.moveTo(6, -14); ctx.lineTo(14, -14); ctx.lineTo(10, -7); ctx.closePath(); ctx.fill();
      line(10, -25, -12, -25, 1.9);
      break;
    }
    case 'lamp': {
      line(-halfLead, 0, -14, 0); line(14, 0, halfLead, 0);
      ctx.beginPath(); ctx.arc(0, 0, 14, 0, Math.PI * 2); ctx.lineWidth = 2.2; ctx.stroke();
      const k = 14 / Math.SQRT2;
      line(-k, -k, k, k, 1.9); line(k, -k, -k, k, 1.9);
      break;
    }
    case 'ammeter':
    case 'voltmeter': {
      line(-halfLead, 0, -15, 0); line(15, 0, halfLead, 0);
      ctx.beginPath(); ctx.arc(0, 0, 15, 0, Math.PI * 2); ctx.fillStyle = paper; ctx.fill(); ctx.lineWidth = 2.2; ctx.stroke();
      ctx.fillStyle = ink;
      ctx.font = '700 16px "SF Mono", monospace'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(c.type === 'ammeter' ? 'A' : 'V', 0, 1);
      ctx.textBaseline = 'alphabetic';
      break;
    }
  }
  ctx.restore();

  ctx.save();
  ctx.textAlign = 'center';
  ctx.fillStyle = sel ? '#0b7b6d' : '#243234';
  ctx.font = '600 11px -apple-system, "Noto Sans SC", "Microsoft YaHei", sans-serif';
  ctx.fillText(`${COMPONENT_TYPES[c.type].label}  ${schematicValueLabel(c)}`, c.x, r.y + 4);
  ctx.fillStyle = '#7a8782';
  ctx.font = '9px "SF Mono", monospace';
  ctx.fillText(c.id, c.x, r.y + r.h - 1);
  ctx.restore();
}

function drawSchematicMode() {
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, cw, ch);
  ctx.fillStyle = '#f5f2e9';
  ctx.fillRect(0, 0, cw, ch);
  const s = state.view.scale, ox = state.view.x, oy = state.view.y;
  if (state.grid) {
    const step = 30 * s;
    if (step > 14) {
      ctx.strokeStyle = 'rgba(40,65,60,.06)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let x = ox % step; x < cw; x += step) { ctx.moveTo(Math.round(x) + .5, 0); ctx.lineTo(Math.round(x) + .5, ch); }
      for (let y = oy % step; y < ch; y += step) { ctx.moveTo(0, Math.round(y) + .5); ctx.lineTo(cw, Math.round(y) + .5); }
      ctx.stroke();
    }
  }
  ctx.save();
  ctx.translate(ox, oy);
  ctx.scale(s, s);
  ctx.lineCap = 'square';
  ctx.lineJoin = 'miter';

  const byId = new Map(state.scene.components.map(c => [c.id, c]));
  for (const w of state.scene.wires) {
    const pts = routes.get(w.id);
    if (!pts) continue;
    const sel = state.selected.type === 'wire' && state.selected.id === w.id;
    const hover = state.hoverWire === w.id;
    ctx.beginPath();
    ctx.moveTo(pts[0].x, pts[0].y);
    for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
    ctx.strokeStyle = sel ? '#0b8d7b' : hover ? '#b07b24' : '#1e2a2c';
    ctx.lineWidth = sel ? 3.4 : 2.3;
    ctx.stroke();
    if (sel) { ctx.strokeStyle = 'rgba(11,141,123,.20)'; ctx.lineWidth = 8; ctx.stroke(); }
  }

  if (state.flows) {
    const { nodes, degree } = state.flows;
    for (let i = 0; i < nodes.length; i++) {
      if (degree[i] < 3) continue;
      const t = nodes[i].terms[0];
      const c = byId.get(t.comp);
      if (!c) continue;
      const p = terminalPoint(c, t.term);
      ctx.beginPath(); ctx.arc(p.x, p.y, 4.2, 0, Math.PI * 2);
      ctx.fillStyle = '#1e2a2c'; ctx.fill();
    }
  }

  for (const c of state.scene.components) drawSchematicSymbol(c);

  for (const c of state.scene.components) {
    for (const t of ['a', 'b']) {
      const p = terminalPoint(c, t);
      const pend = state.pendingTerminal && state.pendingTerminal.component === c.id && state.pendingTerminal.terminal === t;
      const hover = state.hoverTerm && state.hoverTerm.component === c.id && state.hoverTerm.terminal === t;
      ctx.beginPath(); ctx.arc(p.x, p.y, pend || hover ? 6.6 : 5.2, 0, Math.PI * 2);
      ctx.fillStyle = pend ? '#0b8d7b' : hover ? '#d7ebe3' : '#f5f2e9';
      ctx.fill();
      ctx.lineWidth = 1.8;
      ctx.strokeStyle = pend ? '#0b8d7b' : '#1e2a2c';
      ctx.stroke();
      if (pend || hover) {
        ctx.beginPath(); ctx.arc(p.x, p.y, 2.4, 0, Math.PI * 2); ctx.fillStyle = pend ? '#ffffff' : '#1e2a2c'; ctx.fill();
      }
    }
  }

  if (state.pendingTerminal && state.pointerWorld) {
    const c = byId.get(state.pendingTerminal.component);
    if (c) {
      const p = terminalPoint(c, state.pendingTerminal.terminal);
      const pw = state.pointerWorld;
      ctx.strokeStyle = 'rgba(11,141,123,.8)';
      ctx.lineWidth = 1.8;
      ctx.setLineDash([7, 5]);
      ctx.beginPath(); ctx.moveTo(p.x, p.y); ctx.lineTo(pw.x, pw.y); ctx.stroke();
      ctx.setLineDash([]);
    }
  }

  if (state.lasso) {
    const b = state.lasso;
    const x = Math.min(b.x0, b.x1), y = Math.min(b.y0, b.y1);
    const w = Math.abs(b.x1 - b.x0), h = Math.abs(b.y1 - b.y0);
    ctx.fillStyle = 'rgba(11,141,123,.08)'; ctx.fillRect(x, y, w, h);
    ctx.strokeStyle = 'rgba(11,141,123,.75)'; ctx.lineWidth = 1.6 / s; ctx.setLineDash([8 / s, 6 / s]); ctx.strokeRect(x, y, w, h); ctx.setLineDash([]);
  }
  ctx.restore();

  if (!state.scene.components.length) {
    ctx.fillStyle = 'rgba(30,42,44,.45)';
    ctx.font = '500 14px -apple-system, "Noto Sans SC", "Microsoft YaHei", sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('电路图编辑模式：从左侧点选器材放到图纸上，再点接线柱连线', cw / 2, ch / 2 + 36);
  }
}
function drawComponent(c, byId) {
  const r = compRect(c);
  const sel = state.selected.type === 'component' && state.selected.id === c.id;
  const hover = state.hoverComp === c.id;
  const light = theme() === 'light';
  const res = state.result?.components?.[c.id] || null;

  ctx.save();
  // 台面投影（实物感）
  ctx.save();
  ctx.beginPath();
  ctx.ellipse(c.x, r.y + r.h - 8, r.w / 2 - 6, 9, 0, 0, Math.PI * 2);
  ctx.fillStyle = light ? 'rgba(60,80,70,.10)' : 'rgba(0,0,0,.30)';
  ctx.filter = 'blur(3px)';
  ctx.fill();
  ctx.restore();

  // 选中 / 悬停描边
  if (sel || hover) {
    ctx.beginPath();
    ctx.roundRect(r.x - 4, r.y - 4, r.w + 8, r.h + 8, 6);
    ctx.strokeStyle = sel ? 'rgba(127,214,198,.85)' : light ? 'rgba(90,120,105,.45)' : 'rgba(190,210,200,.30)';
    ctx.lineWidth = sel ? 2 : 1;
    ctx.stroke();
  }

  // 器材本体（拟真实物），带一点手摆的歪斜与透视
  ctx.save();
  ctx.translate(c.x, c.y);
  ctx.transform(1, 0, compSkew(c), 1, 0, 0);
  ctx.rotate(compTilt(c));
  ctx.translate(-c.x, -c.y);
  ctx.translate(r.x, r.y);
  drawRealComponent(ctx, c, res, {
    light, selected: sel,
    bright: res?.brightness || 0,
    readout: res?.reading || 0
  });
  ctx.restore();

  // 器材名称 + 额定值（标在卡片上方，避免压住实物）
  ctx.font = `600 9px -apple-system, "Noto Sans SC", sans-serif`;
  ctx.fillStyle = light ? '#5f6f67' : 'rgba(180,196,188,.85)';
  ctx.textAlign = 'left';
  ctx.fillText(COMPONENT_TYPES[c.type].label, r.x + 1, r.y - 7);
  const hyd = c.type === 'battery' ? c.props.emf : c.type === 'resistor' ? c.props.resistance : c.type === 'rheostat' ? Math.min(c.props.resistance, c.props.maxResistance) : c.type === 'lamp' ? c.props.ratedVoltage : c.type === 'switch' ? null : c.props.range;
  if (hyd !== null) {
    const hydUnit = c.type === 'battery' ? 'V' : c.type === 'ammeter' ? 'A' : c.type === 'voltmeter' ? 'V' : 'Ω';
    ctx.font = `500 8.5px "SF Mono", ui-monospace, monospace`;
    ctx.fillStyle = light ? '#3d5a4c' : 'rgba(200,196,178,.8)';
    ctx.textAlign = 'right';
    ctx.fillText(`${fmt(hyd, hyd >= 10 ? 1 : 2)}${hydUnit}`, r.x + r.w - 1, r.y - 7);
  }

  // 读数（测量仪表 / 灯泡 / 电源）
  const readout = componentReadout(c, res);
  if (readout && state.labels && !isMeterType(c.type)) {
    ctx.font = `600 9.5px "SF Mono", ui-monospace, monospace`;
    ctx.textAlign = 'center';
    const tw = ctx.measureText(readout.text).width;
    const bx = c.x - tw / 2 - 5, by = r.y + r.h + 2, bw = tw + 10, bh = 14;
    ctx.beginPath();
    ctx.roundRect ? ctx.roundRect(bx, by, bw, bh, 4) : null;
    ctx.fillStyle = light ? 'rgba(255,255,255,.92)' : 'rgba(16,21,23,.92)';
    ctx.fill();
    ctx.strokeStyle = light ? 'rgba(150,175,160,.35)' : 'rgba(150,175,160,.22)';
    ctx.lineWidth = 0.8;
    ctx.stroke();
    ctx.fillStyle = readout.warn ? (light ? '#a5533f' : '#e9a99b') : light ? '#2f4a40' : '#cfd9d1';
    ctx.fillText(readout.text, c.x, by + 10.5);
  }

  // 接线柱
  if (isMeterType(c.type)) {
    const m = meterPostLayout(c);
    const ranges = METER_RANGES[c.type] || [c.props.range];
    const posts = [
      { p: m.a, color: '#22282b', label: '−', term: 'a' },
      { p: m.low, color: '#b84436', label: String(ranges[0]), term: 'b', range: ranges[0] },
      { p: m.high, color: '#b84436', label: String(ranges[1]), term: 'b', range: ranges[1] }
    ];
    for (const post of posts) {
      const pending = state.pendingTerminal && state.pendingTerminal.component === c.id && state.pendingTerminal.terminal === post.term && (post.term === 'a' || Math.abs(Number(c.props.range) - post.range) < 1e-6);
      const active = post.term === 'a' || Math.abs(Number(c.props.range) - post.range) < 1e-6;
      ctx.beginPath(); ctx.arc(post.p.x, post.p.y, TERM_R - 1.2, 0, Math.PI * 2);
      ctx.fillStyle = light ? '#d9ded9' : '#9aa4a3';
      ctx.fill();
      ctx.lineWidth = 1;
      ctx.strokeStyle = pending ? '#7fd6c6' : active ? (light ? '#55625d' : '#d4d9d4') : (light ? '#a7b0ab' : '#5c6668');
      ctx.stroke();
      ctx.beginPath(); ctx.arc(post.p.x, post.p.y, TERM_R - 3.2, 0, Math.PI * 2);
      ctx.fillStyle = pending ? '#7fd6c6' : post.color;
      ctx.fill();
      ctx.font = `600 6.5px "SF Mono", monospace`;
      ctx.fillStyle = light ? '#5f6b65' : '#aab3ad';
      ctx.textAlign = 'center';
      ctx.fillText(post.label, post.p.x, post.p.y + 10.5);
    }
  } else {
    for (const t of ['a', 'b']) {
      const p = terminalPoint(c, t);
      const pend = state.pendingTerminal && state.pendingTerminal.component === c.id && state.pendingTerminal.terminal === t;
      ctx.beginPath(); ctx.arc(p.x, p.y, TERM_R, 0, Math.PI * 2);
      ctx.fillStyle = pend ? '#7fd6c6' : light ? '#f3f6f2' : '#1a1f22';
      ctx.fill();
      ctx.lineWidth = 1.4;
      ctx.strokeStyle = pend ? '#7fd6c6' : light ? '#8ea79a' : '#9fb3a8';
      ctx.stroke();
      ctx.beginPath(); ctx.arc(p.x, p.y, 2.6, 0, Math.PI * 2);
      ctx.fillStyle = pend ? '#0f2a25' : light ? '#6f8d80' : '#cfc9b8';
      ctx.fill();
      ctx.font = `600 7.5px "SF Mono", monospace`;
      ctx.fillStyle = light ? '#6d7b74' : '#9aa59f';
      ctx.textAlign = 'center';
      let mark = '−';
      if (c.type === 'battery') mark = t === 'a' ? '−' : '+';
      else if (c.type === 'ammeter' || c.type === 'voltmeter') mark = t === 'a' ? '−' : '+';
      else if (c.type === 'switch') mark = t === 'a' ? 'A' : 'B';
      else mark = t === 'a' ? 'a' : 'b';
      ctx.fillText(mark, p.x, p.y - 10);
    }
  }

  // 滑动变阻器拖拽把手（选中时）
  if (c.type === 'rheostat' && sel) {
    const hp = rheostatHandle(c);
    ctx.beginPath();
    ctx.arc(hp.x, hp.y, 9, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(127,214,198,.18)';
    ctx.fill();
    ctx.beginPath();
    ctx.arc(hp.x, hp.y, 9, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(127,214,198,.75)';
    ctx.lineWidth = 1.4;
    ctx.stroke();
    ctx.font = `500 8px -apple-system, sans-serif`;
    ctx.fillStyle = light ? '#3d5a4c' : 'rgba(200,220,210,.9)';
    ctx.textAlign = 'center';
    ctx.fillText('拖我调阻值', hp.x, hp.y - 15);
  }
  ctx.restore();
}

function componentReadout(c, res) {
  if (!res) return null;
  if (c.type === 'ammeter') {
    if (res.reversed) return { text: '反偏 · 0', warn: true };
    return { text: `${fmt(res.reading, res.range <= 0.6 ? 3 : 2)} A`, warn: res.overRange };
  }
  if (c.type === 'voltmeter') {
    if (res.reversed) return { text: '反偏 · 0 V', warn: true };
    return { text: `${fmt(res.reading, 2)} V`, warn: res.overRange };
  }
  if (c.type === 'lamp') {
    if (res.burned) return { text: '灯丝已断', warn: true };
    const pct = Math.round((res.brightness || 0) * 100);
    return { text: `${fmt(res.power, 2)} W · ${pct}%`, warn: res.overRated };
  }
  if (c.type === 'battery') {
    return { text: `${fmt(res.currentAbs, 2)} A · ${fmt(res.voltage, 2)} V`, warn: res.shorted };
  }
  return null;
}

/* 各器材的矢量符号绘制（在卡片图形区内） */
function drawSymbol(c, x, y, w, h, light, res) {
  const cx = w / 2, cy = y + h / 2 + 8;
  const stroke = light ? '#3e5b4f' : '#b9c4bd';
  const accent = light ? '#547f6c' : '#8fd0bd';
  ctx.save();
  ctx.strokeStyle = stroke;
  ctx.lineWidth = 1.4;
  ctx.lineCap = 'round';

  if (c.type === 'battery') {
    // 电源外壳
    ctx.beginPath();
    ctx.roundRect ? ctx.roundRect(cx - 34, cy - 15, 68, 30, 3) : null;
    ctx.fillStyle = light ? '#eef4f0' : '#1e2427';
    ctx.fill();
    ctx.stroke();
    // 正负极板组
    let x0 = cx - 22;
    for (let i = 0; i < 4; i++) {
      const long = i % 2 === 0;
      ctx.beginPath();
      ctx.moveTo(x0 + i * 10, cy - (long ? 8 : 5));
      ctx.lineTo(x0 + i * 10, cy + (long ? 8 : 5));
      ctx.strokeStyle = i === 0 ? accent : stroke;
      ctx.lineWidth = i === 0 ? 2 : 1.2;
      ctx.stroke();
    }
    ctx.font = `600 8px "SF Mono", monospace`;
    ctx.fillStyle = light ? '#4a6459' : '#a9b8b0';
    ctx.textAlign = 'center';
    ctx.fillText('−', cx - 34, cy - 19);
    ctx.fillText('+', cx + 34, cy - 19);
  } else if (c.type === 'switch') {
    // 底板 + 闸刀
    ctx.beginPath();
    ctx.roundRect ? ctx.roundRect(cx - 30, cy - 3, 60, 12, 2) : null;
    ctx.fillStyle = light ? '#eef4f0' : '#1e2427';
    ctx.fill();
    ctx.stroke();
    const closed = !!c.props.closed;
    ctx.beginPath();
    ctx.moveTo(cx - 18, cy - 3);
    ctx.lineTo(closed ? cx + 18 : cx + 4, closed ? cy - 3 : cy - 18);
    ctx.strokeStyle = closed ? accent : light ? '#8a6a55' : '#c8a075';
    ctx.lineWidth = 2.2;
    ctx.stroke();
    ctx.beginPath(); ctx.arc(cx - 18, cy - 3, 3.2, 0, Math.PI * 2);
    ctx.arc(cx + 18, cy - 3, 3.2, 0, Math.PI * 2);
    ctx.fillStyle = accent; ctx.fill();
    ctx.font = `600 7.5px "SF Mono", monospace`;
    ctx.fillStyle = closed ? (light ? '#3d6152' : '#9fd2b8') : (light ? '#8a6a55' : '#d8a877');
    ctx.textAlign = 'center';
    ctx.fillText(closed ? '闭合' : '断开', cx, cy + 22);
  } else if (c.type === 'resistor') {
    ctx.beginPath();
    ctx.roundRect ? ctx.roundRect(cx - 26, cy - 9, 52, 18, 3) : null;
    ctx.fillStyle = light ? '#f2eadc' : '#2b2a26';
    ctx.fill();
    ctx.stroke();
    // 色环
    const bands = ['#8b5a3c', '#2f2a26', '#8b5a3c', light ? '#b9a073' : '#c9b78a'];
    bands.forEach((col, i) => {
      ctx.beginPath();
      ctx.roundRect ? ctx.roundRect(cx - 14 + i * 8, cy - 9, 3.4, 18, 1) : null;
      ctx.fillStyle = col; ctx.fill();
    });
  } else if (c.type === 'rheostat') {
    ctx.beginPath();
    ctx.roundRect ? ctx.roundRect(cx - 32, cy - 8, 64, 16, 2) : null;
    ctx.fillStyle = light ? '#eff3ef' : '#232a2d';
    ctx.fill();
    ctx.stroke();
    // 滑片
    const maxR = c.props.maxResistance || 20;
    const t = clamp(c.props.resistance / maxR, 0, 1);
    const px = cx - 26 + t * 52;
    ctx.beginPath();
    ctx.moveTo(cx - 26, cy - 13); ctx.lineTo(cx + 26, cy - 13);
    ctx.strokeStyle = stroke; ctx.lineWidth = 1;
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(px, cy - 13); ctx.lineTo(px, cy - 3);
    ctx.strokeStyle = accent; ctx.lineWidth = 2;
    ctx.stroke();
    ctx.beginPath(); ctx.arc(px, cy - 13, 3, 0, Math.PI * 2);
    ctx.fillStyle = accent; ctx.fill();
    ctx.font = `600 7.5px "SF Mono", monospace`;
    ctx.fillStyle = light ? '#4f6a5e' : '#9fb0a8';
    ctx.textAlign = 'center';
    ctx.fillText(`接入 ${fmt(Math.min(c.props.resistance, maxR), 1)} Ω / ${fmt(maxR, 0)} Ω`, cx, cy + 22);
  } else if (c.type === 'ammeter' || c.type === 'voltmeter') {
    const letter = c.type === 'ammeter' ? 'A' : 'V';
    ctx.beginPath();
    ctx.arc(cx, cy, 16, 0, Math.PI * 2);
    ctx.fillStyle = light ? '#f7faf6' : '#20272a';
    ctx.fill();
    ctx.lineWidth = 1.4;
    ctx.strokeStyle = stroke;
    ctx.stroke();
    // 刻度弧
    ctx.beginPath();
    ctx.arc(cx, cy + 3, 10, Math.PI * 1.18, Math.PI * 1.82);
    ctx.strokeStyle = light ? '#a9b8ae' : '#5e6c67';
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.font = `600 13px -apple-system, "Noto Sans SC", serif`;
    ctx.fillStyle = accent;
    ctx.textAlign = 'center';
    ctx.fillText(letter, cx, cy + 7);
    // 指针
    const reading = res ? (res.reading || 0) : 0;
    const range = c.props.range || 1;
    const frac = clamp(reading / range, 0, 1.06);
    const ang = Math.PI * 1.18 + frac * Math.PI * 0.64;
    ctx.beginPath();
    ctx.moveTo(cx, cy - 1);
    ctx.lineTo(cx + Math.cos(ang) * 11, cy - 1 + Math.sin(ang) * 11);
    ctx.strokeStyle = res?.overRange ? '#d77d78' : res?.reversed ? '#d5a66d' : accent;
    ctx.lineWidth = 1.3;
    ctx.stroke();
    // 量程标识
  } else if (c.type === 'lamp') {
    const bright = res ? clamp(res.brightness || 0, 0, 1.4) : 0;
    // 灯座
    ctx.beginPath();
    ctx.roundRect ? ctx.roundRect(cx - 9, cy + 8, 18, 9, 2) : null;
    ctx.fillStyle = light ? '#d9e0d9' : '#2a3033';
    ctx.fill();
    ctx.stroke();
    if (bright > 0.02) {
      const g = ctx.createRadialGradient(cx, cy, 2, cx, cy, 26);
      g.addColorStop(0, `rgba(255, 226, 150, ${0.55 * Math.min(bright, 1.2)})`);
      g.addColorStop(1, 'rgba(255, 220, 120, 0)');
      ctx.fillStyle = g;
      ctx.beginPath(); ctx.arc(cx, cy, 26, 0, Math.PI * 2); ctx.fill();
    }
    // 灯泡玻璃
    ctx.beginPath();
    ctx.arc(cx, cy - 1, 12, 0, Math.PI * 2);
    ctx.fillStyle = bright > 0.02 ? `rgba(255,236,178,${0.35 + 0.45 * Math.min(bright, 1)})` : light ? 'rgba(228,236,231,.9)' : 'rgba(52,60,64,.9)';
    ctx.fill();
    ctx.strokeStyle = stroke; ctx.lineWidth = 1.2; ctx.stroke();
    // 灯丝
    ctx.beginPath();
    ctx.moveTo(cx - 5, cy - 6); ctx.lineTo(cx - 2, cy + 2); ctx.lineTo(cx, cy - 4); ctx.lineTo(cx + 2, cy + 2); ctx.lineTo(cx + 5, cy - 6);
    ctx.strokeStyle = c.props.burned ? '#7c4a45' : bright > 0.02 ? '#8a5a1e' : light ? '#7d8a83' : '#8fa39a';
    ctx.lineWidth = 1.2;
    ctx.stroke();
  }
  ctx.restore();
}

/* ---------------- 命中测试 ---------------- */
function hitTerminal(world) {
  for (const c of state.scene.components) {
    if (isMeterType(c.type) && state.editMode === 'physical') {
      const m = meterPostLayout(c);
      if (Math.hypot(world.x - m.a.x, world.y - m.a.y) <= TERM_R + 5) return { component: c.id, terminal: 'a' };
      if (Math.hypot(world.x - m.b.x, world.y - m.b.y) <= TERM_R + 5) return { component: c.id, terminal: 'b' };
      const ranges = METER_RANGES[c.type] || [c.props.range];
      const inactive = Math.abs(Number(c.props.range) - ranges[0]) < 1e-6 ? { p: m.high, range: ranges[1] } : { p: m.low, range: ranges[0] };
      if (Math.hypot(world.x - inactive.p.x, world.y - inactive.p.y) <= TERM_R + 5) return { component: c.id, terminal: 'b', switchRange: inactive.range };
      continue;
    }
    for (const t of ['a', 'b']) {
      const p = terminalPoint(c, t);
      if (Math.hypot(world.x - p.x, world.y - p.y) <= TERM_R + 6) return { component: c.id, terminal: t };
    }
  }
  return null;
}
function hitComponent(world) {
  const list = [...state.scene.components].reverse();
  for (const c of list) {
    const r = compRect(c);
    if (world.x >= r.x && world.x <= r.x + r.w && world.y >= r.y && world.y <= r.y + r.h) return c;
  }
  return null;
}
function distToPolyline(p, pts) {
  let best = Infinity;
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i], b = pts[i + 1];
    const dx = b.x - a.x, dy = b.y - a.y;
    const len2 = dx * dx + dy * dy;
    let t = len2 ? ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2 : 0;
    t = clamp(t, 0, 1);
    best = Math.min(best, Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy)));
  }
  return best;
}
function hitWire(world) {
  for (const w of state.scene.wires) {
    const pts = (state.editMode === 'physical' ? cables.get(w.id) : null) || routes.get(w.id);
    if (!pts) continue;
    if (distToPolyline(world, pts) <= 7 / state.view.scale + 3) return w.id;
  }
  return null;
}

/* ---------------- 指针交互 ---------------- */
let pointer = { down: false, mode: null, start: null, startWorld: null, comp: null, offset: null, moved: false, id: null };
const pointers = new Map();
let pinchStart = null;

cv.addEventListener('pointerdown', (e) => {
  if (e.pointerType === 'touch') pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (pointers.size === 2) {
    const [p1, p2] = [...pointers.values()];
    pinchStart = { dist: Math.hypot(p2.x - p1.x, p2.y - p1.y), scale: state.view.scale, mid: { x: (p1.x + p2.x) / 2, y: (p1.y + p2.y) / 2 } };
    pointer.mode = 'pinch';
    return;
  }
  if (e.button === 2) return;
  try { cv.setPointerCapture?.(e.pointerId); } catch {}
  const box = cv.getBoundingClientRect();
  const local = { x: e.clientX - box.left, y: e.clientY - box.top };
  const world = screenToWorld(local);
  pointer = { down: true, mode: null, start: local, startWorld: world, comp: null, moved: false, id: null };

  const term = hitTerminal(world);
  if (term) {
    if (term.switchRange) {
      const mc = state.scene.components.find(x => x.id === term.component);
      if (mc) setProp(mc, { range: term.switchRange });
    }
    pointer.mode = 'terminal';
    pointer.id = { component: term.component, terminal: term.terminal };
    return;
  }
  const c = hitComponent(world);
  if (c && c.type === 'rheostat') {
    const hp = rheostatHandle(c);
    const dist = Math.hypot(world.x - hp.x, world.y - hp.y);
    const already = state.selected.type === 'component' && state.selected.id === c.id;
    if (already && dist <= 16) {
      select({ type: 'component', id: c.id });
      pointer.mode = 'rheostat';
      pointer.comp = c;
      snapshot();
      propSnapshotted = true;
      return;
    }
  }
  if (c) {
    select({ type: 'component', id: c.id });
    pointer.mode = 'drag';
    pointer.comp = c;
    pointer.offset = { x: world.x - c.x, y: world.y - c.y };
    return;
  }
  const wid = hitWire(world);
  if (wid) {
    select({ type: 'wire', id: wid });
    pointer.mode = 'wire-select';
    return;
  }
  select({ type: null, id: null });
  pointer.mode = 'blank';
  pointer.blankAt = performance.now();
});

cv.addEventListener('pointermove', (e) => {
  const box = cv.getBoundingClientRect();
  const local = { x: e.clientX - box.left, y: e.clientY - box.top };
  const world = screenToWorld(local);
  state.pointerWorld = world;

  if (pointers.has(e.pointerId)) pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (pointer.mode === 'pinch' && pointers.size === 2 && pinchStart) {
    const [p1, p2] = [...pointers.values()];
    const dist = Math.hypot(p2.x - p1.x, p2.y - p1.y);
    const scale = clamp(pinchStart.scale * (dist / Math.max(pinchStart.dist, 1)), 0.3, 2.6);
    zoomAtPoint(scale, { x: pinchStart.mid.x - box.left, y: pinchStart.mid.y - box.top });
    draw();
    return;
  }
  if (!pointer.down) {
    // hover 反馈
    const term = hitTerminal(world);
    const c = term ? null : hitComponent(world);
    const wid = c || term ? null : hitWire(world);
    const hoverChanged = (state.hoverWire || null) !== wid || state.hoverComp !== (c?.id || null);
    state.hoverWire = wid; state.hoverComp = c?.id || null;
    cv.style.cursor = term ? 'crosshair' : c ? 'grab' : wid ? 'pointer' : 'default';
    if (hoverChanged) draw();
    if (state.pendingTerminal) draw();
    return;
  }
  if (pointer.mode === 'drag' && pointer.comp) {
    const dx = world.x - pointer.startWorld.x, dy = world.y - pointer.startWorld.y;
    if (!pointer.moved && Math.hypot(dx, dy) * state.view.scale > 4) pointer.moved = true;
    if (pointer.moved) {
      const c = pointer.comp;
      c.x = clamp(Math.round((world.x - pointer.offset.x) / 10) * 10, 60, W - 60);
      c.y = clamp(Math.round((world.y - pointer.offset.y) / 10) * 10, 50, H - 50);
      cv.style.cursor = 'grabbing';
      draw();
    }
    return;
  }
  if (pointer.mode === 'rheostat' && pointer.comp) {
    const v = rheostatValueFromWorld(pointer.comp, world.x);
    if (v !== pointer.comp.props.resistance) {
      pointer.comp.props = normalizeProps('rheostat', { ...pointer.comp.props, resistance: v });
      state.dirty = true;
      solve();
      renderReadout();
      scheduleSync();
      updateDirtyLabel();
    }
    return;
  }
  if (pointer.mode === 'blank') {
    const dx = local.x - pointer.start.x, dy = local.y - pointer.start.y;
    if (Math.hypot(dx, dy) >= 6) {
      clearTimeout(pointer.lassoTimer);
      pointer.mode = 'pan';
      pointer.start = local;
      return;
    }
    return;
  }
  if (pointer.mode === 'lasso') {
    state.lasso = {
      x0: pointer.lassoStart.x, y0: pointer.lassoStart.y,
      x1: world.x, y1: world.y
    };
    draw();
    return;
  }
  if (pointer.mode === 'pan') {
    const dx = local.x - pointer.start.x, dy = local.y - pointer.start.y;
    state.view.x += dx; state.view.y += dy;
    pointer.start = local;
    draw();
    return;
  }
  if (pointer.mode === 'terminal') draw();
});

cv.addEventListener('pointerup', (e) => {
  pointers.delete(e.pointerId);
  if (pointer.mode === 'rheostat') {
    propSnapshotted = false;
    commit({ reroute: false });
    pointer = { down: false, mode: null, start: null, startWorld: null, comp: null, offset: null, moved: false, id: null };
    cv.style.cursor = 'default';
    return;
  }
  if (pointers.size < 2) pinchStart = null;
  if (pointer.mode === 'terminal' && pointer.id) {
    const term = pointer.id;
    if (!state.pendingTerminal) {
      state.pendingTerminal = term;
      showHint(`已选择接线柱 ${termShort(term)}，再点另一个接线柱完成连线`);
      draw();
    } else {
      const first = state.pendingTerminal;
      state.pendingTerminal = null;
      if (first.component === term.component && first.terminal === term.terminal) {
        showHint('已取消连线');
        draw();
      } else if (first.component === term.component) {
        toast('同一器材的两个接线柱不能直接连线，请接其他器材', true);
        draw();
      } else {
        addWire(first, term);
      }
    }
  } else if (pointer.mode === 'drag' && pointer.comp && pointer.moved) {
    commit({ reroute: true });
  }
  pointer = { down: false, mode: null, start: null, startWorld: null, comp: null, offset: null, moved: false, id: null };
  cv.style.cursor = 'default';
});

cv.addEventListener('pointercancel', () => { pointer.down = false; pointer.mode = null; pointers.clear(); pinchStart = null; });
cv.addEventListener('contextmenu', (e) => e.preventDefault());
cv.addEventListener('wheel', (e) => {
  e.preventDefault();
  const box = cv.getBoundingClientRect();
  const local = { x: e.clientX - box.left, y: e.clientY - box.top };
  const factor = Math.exp(-e.deltaY * 0.0016);
  zoomAtPoint(clamp(state.view.scale * factor, 0.3, 2.6), local);
  draw();
}, { passive: false });

function zoomAtPoint(newScale, screenPoint) {
  const before = screenToWorld(screenPoint);
  state.view.scale = newScale;
  state.view.x = screenPoint.x - before.x * newScale;
  state.view.y = screenPoint.y - before.y * newScale;
  updateZoomLabel();
}

function termShort(t) {
  const c = state.scene.components.find(x => x.id === t.component);
  return `${c ? COMPONENT_TYPES[c.type].label : ''}·${t.terminal === 'a' ? '−' : '+'}`;
}

/* ---------------- 场景编辑 ---------------- */
function snapshot() {
  const s = JSON.parse(JSON.stringify({ components: state.scene.components, wires: state.scene.wires, title: state.scene.title }));
  state.undo.push(s);
  if (state.undo.length > 60) state.undo.shift();
  state.redo.length = 0;
  state.dirty = true;
}
function undo() {
  if (!state.undo.length) return toast('没有可撤销的步骤');
  state.redo.push(JSON.parse(JSON.stringify({ components: state.scene.components, wires: state.scene.wires, title: state.scene.title })));
  const s = state.undo.pop();
  state.scene.components = s.components;
  state.scene.wires = s.wires;
  state.scene.title = s.title;
  afterSceneChange({ reroute: true });
}
function redo() {
  if (!state.redo.length) return toast('没有可重做的步骤');
  state.undo.push(JSON.parse(JSON.stringify({ components: state.scene.components, wires: state.scene.wires, title: state.scene.title })));
  const s = state.redo.pop();
  state.scene.components = s.components;
  state.scene.wires = s.wires;
  state.scene.title = s.title;
  afterSceneChange({ reroute: true });
}

function canEdit() {
  if (state.sharedReadonly) return false;
  if (state.wsState === 'connected' && state.wsRole === 'controller' && state.room?.controlMode === 'view') return false;
  return true;
}

function addComponent(type, x, y) {
  if (!canEdit()) return toast('当前为只读模式，无法修改实验', true);
  snapshot();
  const c = { id: nextId(type), type, x: Math.round(x), y: Math.round(y), props: defaultProps(type) };
  state.scene.components.push(c);
  select({ type: 'component', id: c.id });
  afterSceneChange();
  toast(`已添加 ${COMPONENT_TYPES[type].label}`);
}

function addWire(a, b) {
  if (!canEdit()) { state.pendingTerminal = null; return toast('当前为只读模式，无法连线', true); }
  snapshot();
  state.scene.wires.push({ id: 'wire' + (++idSeq), a, b });
  state.selected = { type: 'wire', id: state.scene.wires[state.scene.wires.length - 1].id };
  afterSceneChange({ reroute: true });
  showHint('连线完成。继续点击接线柱可以接着连');
}

function deleteSelected() {
  if (!canEdit()) return toast('当前为只读模式', true);
  if (!state.selected.id) return toast('先在台面上选中一个器材或导线', true);
  snapshot();
  if (state.selected.type === 'component') {
    const id = state.selected.id;
    state.scene.components = state.scene.components.filter(c => c.id !== id);
    state.scene.wires = state.scene.wires.filter(w => w.a.component !== id && w.b.component !== id);
  } else if (state.selected.type === 'wire') {
    const id = state.selected.id;
    state.scene.wires = state.scene.wires.filter(w => w.id !== id);
  }
  const wasType = state.selected.type;
  state.selected = { type: null, id: null };
  afterSceneChange({ reroute: true });
  toast(wasType === 'component' ? '器材已删除' : '导线已删除');
}

function clearBench() {
  if (!canEdit()) return toast('当前为只读模式', true);
  if (!state.scene.components.length && !state.scene.wires.length) return;
  snapshot();
  state.scene.components = [];
  state.scene.wires = [];
  state.pendingTerminal = null;
  select({ type: null, id: null });
  afterSceneChange({ reroute: true });
  toast('台面已清空');
}

function select(sel) {
  state.selected = sel;
  const head = $('iStamp');
  if (head) {
    if (sel.type === 'component') {
      const c = state.scene.components.find(x => x.id === sel.id);
      head.textContent = c ? `${COMPONENT_TYPES[c.type].label} · ${c.id}` : '已选中';
    } else if (sel.type === 'wire') head.textContent = '导线 · ' + String(sel.id).slice(-5);
    else head.textContent = '未选中';
  }
  renderInspector();
  renderHeaderStats();
  draw();
}

function commit({ reroute = false } = {}) {
  if (reroute) rebuildRoutes();
  state.dirty = true;
  propSnapshotted = false;
  scheduleSync();
  updateDirtyLabel();
  draw();
}

function afterSceneChange({ reroute = false, fromRemote = false } = {}) {
  if (reroute) rebuildRoutes();
  solve(true);
  renderHeaderStats();
  renderInspector();
  renderShelfSelection();
  draw();
  scheduleSync(fromRemote);
  updateDirtyLabel();
}

/* ---------------- 求解 ---------------- */
function solve(force = false) {
  let result;
  try {
    result = solveScene(state.scene);
  } catch (e) {
    result = { ok: false, state: 'error', stateText: '求解失败：' + e.message, statuses: [], components: {}, batteries: [], ammeters: [], voltmeters: [], lamps: [], main: {}, stats: {} };
  }
  state.result = result;
  try {
    state.flows = wireFlows(state.scene, result);
  } catch (e) {
    state.flows = null;
  }
  renderReadout();
  if (!state.recordsPaused) autoRecord();
  draw();
}

/* ---------------- 右侧读数 ---------------- */
function renderInspector() { renderReadout(); }
function renderSideSchematic() {
  const box = $('sideSchematic');
  if (!box) return;
  if (!state.scene.components.length) {
    box.innerHTML = '<div class="sideEmpty">台面上还没有器材</div>';
    return;
  }
  try { box.innerHTML = renderSchematic(state.scene, state.result, 'loop'); }
  catch (e) { console.warn('schematic preview failed', e); box.innerHTML = '<div class="sideEmpty">电路图暂时无法生成</div>'; }
}

function renderReadout() {
  const r = state.result;
  if (!r) return;
  const stateText = { ok: '电路正常', warn: '注意', danger: '异常', open: '断路', idle: '待机', error: '求解异常' }[r.state] || '待机';
  const dotCls = { ok: '', warn: 'warn', danger: 'danger', open: 'warn', idle: 'idle', error: 'danger' }[r.state] || 'idle';
  const n = state.scene.components.length, m = state.scene.wires.length;
  const sumDot = $('sumDot');
  if (sumDot) sumDot.className = 'st ' + dotCls;
  if ($('sumTitle')) $('sumTitle').textContent = state.running ? stateText : stateText + ' · 已暂停';
  if ($('sumDetail')) {
    let detail = n ? `${n} 件器材 · ${m} 根导线` : '拖动器材开始搭建';
    if (r.batteries && r.batteries.length) detail = `总电流 ${fmt(r.main.current, 3)} A · 路端电压 ${fmt(r.main.voltage, 2)} V`;
    $('sumDetail').textContent = detail;
  }

  // 画布左上角状态条
  const dot = $('bsDot');
  if (dot) dot.className = 'st ' + dotCls;
  const brief = (r.stateText || '').replace(/^[^，。]*[，。]/, '');
  if ($('bsText')) $('bsText').textContent = state.running ? stateText : '已暂停';
  if ($('bsSub')) $('bsSub').textContent = r.state === 'ok' ? (brief || `${n} 件 · ${m} 根`) : (brief || `${n} 件 · ${m} 根`);

  const wrap = $('inspect');
  if (!wrap) { renderSideSchematic(); return; }
  wrap.innerHTML = '';

  let propNode = null;
  if (state.selected.type === 'component') propNode = buildPropPanel(state.selected.id);
  else if (state.selected.type === 'wire') propNode = buildWirePanel(state.selected.id);
  if (propNode) wrap.appendChild(propNode);

  // 仪表与电源读数
  const meters = [
    ...(r.batteries || []).map(b => ({ type: 'battery', id: b.comp?.id || '', ...b })),
    ...(r.ammeters || []), ...(r.voltmeters || []), ...(r.lamps || [])];
  if (meters.length) {
    const box = el('div', 'meterRows');
    for (const mt of meters) {
      const row = el('div', 'meterRow' + (mt.overRange || mt.shorted ? ' over' : ''));
      const comp = state.scene.components.find(c => c.id === mt.id);
      const name = comp ? COMPONENT_TYPES[comp.type].label : '仪表';
      let val = '';
      if (mt.type === 'ammeter') val = `${fmt(mt.reading, 3)} <u>A</u>`;
      else if (mt.type === 'voltmeter') val = `${fmt(mt.reading, 2)} <u>V</u>`;
      else if (mt.type === 'lamp') val = `${fmt(mt.power, 2)} <u>W</u>`;
      else if (mt.type === 'battery') val = `${fmt(mt.voltage, 2)} <u>V</u>`;
      else val = `${fmt(mt.currentAbs, 3)} <u>A</u>`;
      row.innerHTML = `<span class="mLbl">${name}<em>${mt.id.slice(-4)}</em></span><span class="mVal">${val}${mt.overRange ? ' ⚠' : ''}</span>`;
      box.appendChild(row);
    }
    wrap.appendChild(box);
  }

  // 只在有警告或异常时显示诊断，避免正常状态刷屏
  const issues = (r.statuses || []).filter(s => s.level === 'warn' || s.level === 'danger');
  if (issues.length) {
    const box = el('div', 'statusRows');
    for (const st of issues.slice(0, 6)) box.appendChild(el('div', 'statusRow ' + st.level, `<i></i><span>${st.message}</span>`));
    wrap.appendChild(box);
  }
  if (!propNode && !meters.length) wrap.appendChild(el('div', 'propEmpty', '点击台面或电路图里的器材，在这里调参数。'));
  renderSideSchematic();
}

/* ---------------- 参数面板 ---------------- */
function buildPropPanel(id) {
  const c = state.scene.components.find(x => x.id === id);
  if (!c) return el('div', 'propEmpty', '器材不存在');
  const box = el('div', 'propForm');
  const head = el('div', 'pTop', `<b>${COMPONENT_TYPES[c.type].label}</b><em>${c.id}</em>`);
  box.appendChild(head);

  if (c.type === 'switch') {
    const tg = el('div', 'propToggle');
    const onBtn = el('button', c.props.closed ? 'on' : '', '闭合');
    const offBtn = el('button', c.props.closed ? '' : 'on', '断开');
    onBtn.onclick = () => setProp(c, { closed: true });
    offBtn.onclick = () => setProp(c, { closed: false });
    tg.append(offBtn, onBtn);
    box.appendChild(tg);
  } else if (isMeterType(c.type)) {
    const ranges = METER_RANGES[c.type] || [];
    box.appendChild(el('div', 'propLabel', '量程'));
    const tg = el('div', 'propToggle propRanges');
    for (const rg of ranges) {
      const b = el('button', Math.abs(Number(c.props.range) - rg) < 1e-6 ? 'on' : '', `${rg} ${c.type === 'ammeter' ? 'A' : 'V'}`);
      b.type = 'button';
      b.onclick = () => {
        if (Math.abs(Number(c.props.range) - rg) < 1e-6) return;
        snapshot();
        c.props = normalizeProps(c.type, { ...c.props, range: rg });
        state.dirty = true;
        rebuildRoutes();
        solve();
        renderReadout();
        scheduleSync();
        updateDirtyLabel();
        draw();
        toast(`已切换到 ${rg} ${c.type === 'ammeter' ? 'A' : 'V'} 量程，请确认导线接在对应红色接线柱`);
      };
      tg.appendChild(b);
    }
    box.appendChild(tg);
    box.appendChild(el('div', 'propTip mini', '接线：黑色“−”接电流流出端，红色接线柱选择量程。两个红色接线柱中只有当前量程那个参与接线。'));
  } else if (c.type === 'lamp') {
    const lim = PROP_LIMITS.lamp;
    for (const key of ['ratedVoltage', 'ratedCurrent']) {
      box.appendChild(sliderRow(c, key, lim[key]));
    }
    const btns = el('div', 'propBtns');
    const burn = el('button', c.props.burned ? 'pri' : 'danger', c.props.burned ? '已烧断 · 点击修复' : '模拟灯丝烧断');
    burn.onclick = () => setProp(c, { burned: !c.props.burned });
    btns.appendChild(burn);
    box.appendChild(btns);
  } else {
    const lim = PROP_LIMITS[c.type] || {};
    for (const key of Object.keys(lim)) box.appendChild(sliderRow(c, key, lim[key]));
  }

  // 通用按钮
  const btns = el('div', 'propBtns');
  const dup = el('button', '', '复制一件');
  dup.onclick = () => { addComponent(c.type, c.x + 130, c.y + 20); };
  const del = el('button', 'danger', '删除器材');
  del.onclick = () => { select({ type: 'component', id: c.id }); deleteSelected(); };
  btns.append(dup, del);
  box.appendChild(btns);
  box.appendChild(el('div', 'propTip', propTip(c.type)));
  return box;
}

function propTip(type) {
  switch (type) {
    case 'battery': return '电源由理想电动势与内阻串联构成，路端电压 U = E − Ir，电流越大路端电压越低。';
    case 'resistor': return '定值电阻阻值固定，通过它的电流与两端电压满足 I = U/R。';
    case 'rheostat': return '滑动变阻器按“接入阻值”参与计算；阻值调到 0 时相当于一根导线。';
    case 'ammeter': return '电流表串联在电路中，量程 0.6 A / 3 A；正接线柱接电流流入端，反接会反偏。';
    case 'voltmeter': return '电压表并联在被测元件两端，量程 3 V / 15 V；量程不够时会超量程。';
    case 'lamp': return '灯丝电阻随电流升高而增大，功率超过额定值时有烧坏风险；可手动模拟灯丝烧断。';
    case 'switch': return '开关闭合时按导线处理，断开时切断该支路。';
    default: return '';
  }
}

function sliderRow(c, key, lim) {
  const row = el('div', 'propRow propNumRow');
  const val = Number(c.props[key]);
  const decimals = lim.step < 1 ? (lim.step < 0.05 ? 3 : 2) : 0;
  row.innerHTML = `<div class="prHead"><span>${lim.label}</span><output>${fmt(val, decimals)} ${lim.unit}</output></div>
    <div class="prNum"><input type="number" min="${lim.min}" max="${lim.max}" step="${lim.step}" value="${val}" inputmode="decimal"><u>${lim.unit}</u></div>`;
  const num = row.querySelector('input[type=number]');
  const out = row.querySelector('output');

  const apply = (v) => {
    const n = Number(v);
    if (!Number.isFinite(n)) return;
    const clamped = clamp(n, lim.min, lim.max);
    out.textContent = `${fmt(clamped, decimals)} ${lim.unit}`;
    if (clamped !== n) num.value = clamped;
    setProp(c, { [key]: clamped }, true);
  };
  num.oninput = () => {
    if (num.value === '' || num.value === '-') return;
    apply(num.value);
  };
  num.onblur = () => {
    if (num.value === '') { num.value = c.props[key]; return; }
    apply(num.value);
    commit({ reroute: false });
    propSnapshotted = false;
  };
  num.onkeydown = (e) => {
    if (e.key === 'Enter') { apply(num.value); commit({ reroute: false }); propSnapshotted = false; num.blur(); }
    if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      e.preventDefault();
      const step = (e.key === 'ArrowUp' ? 1 : -1) * (lim.step || 1);
      apply(Number(num.value || c.props[key]) + step);
      num.value = c.props[key];
    }
  };
  // 微调按钮
  const tools = el('div', 'propStep');
  for (const [label, delta] of [['−', -1], ['+', 1]]) {
    const b = el('button', '', label);
    b.type = 'button';
    b.onclick = () => {
      const step = (lim.step || 1) * (lim.step < 1 ? 10 : 1);
      const next = clamp(Number(c.props[key]) + delta * step, lim.min, lim.max);
      apply(next);
      num.value = next;
      commit({ reroute: false });
      propSnapshotted = false;
    };
    tools.appendChild(b);
  }
  row.appendChild(tools);
  return row;
}

let propSnapshotted = false;
function setProp(c, patch, dragging = false) {
  if (!canEdit()) return toast('当前为只读模式', true);
  if (!dragging && !propSnapshotted) { snapshot(); }
  if (dragging && !propSnapshotted) { snapshot(); propSnapshotted = true; }
  c.props = normalizeProps(c.type, { ...c.props, ...patch });
  state.dirty = true;
  solve();
  scheduleSync();
  updateDirtyLabel();
  if (!dragging) propSnapshotted = false;
}

function buildWirePanel(id) {
  const w = state.scene.wires.find(x => x.id === id);
  if (!w) return el('div', 'propEmpty', '导线不存在');
  const box = el('div', 'propForm');
  const a = state.scene.components.find(c => c.id === w.a.component);
  const b = state.scene.components.find(c => c.id === w.b.component);
  box.appendChild(el('div', 'pTop', `<b>导线</b><em>${w.id.slice(-5)}</em>`));
  box.appendChild(el('div', 'propTip', `${a ? COMPONENT_TYPES[a.type].label : '?'}（${w.a.terminal === 'a' ? '−' : '+'}） ↔ ${b ? COMPONENT_TYPES[b.type].label : '?'}（${w.b.terminal === 'a' ? '−' : '+'}）`));
  const btns = el('div', 'propBtns');
  const del = el('button', 'danger', '删除这根导线');
  del.onclick = () => { state.selected = { type: 'wire', id: w.id }; deleteSelected(); };
  btns.appendChild(del);
  box.appendChild(btns);
  return box;
}

/* ---------------- 器材架 ---------------- */
const CATALOG = [
  { group: 'toolsPower', items: [
    { type: 'battery', name: '电源', icon: 'battery', badge: 'E' },
    { type: 'switch', name: '开关', icon: 'switch', badge: 'S' }
  ] },
  { group: 'toolsElem', items: [
    { type: 'resistor', name: '定值电阻', icon: 'resistor', badge: 'R' },
    { type: 'rheostat', name: '滑动变阻器', icon: 'rheostat', badge: 'Rp' },
    { type: 'lamp', name: '小灯泡', icon: 'lamp', badge: 'L' }
  ] },
  { group: 'toolsMeter', items: [
    { type: 'ammeter', name: '电流表', icon: 'ammeter', badge: 'A' },
    { type: 'voltmeter', name: '电压表', icon: 'voltmeter', badge: 'V' }
  ] },
  { group: 'toolsWire', items: [
    { type: '__wire', name: '导线', icon: 'wire', badge: '线' }
  ] }
];

function iconSvg(kind) {
  const s = 'fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"';
  switch (kind) {
    case 'battery': return `<svg viewBox="0 0 40 40"><g ${s}><rect x="5" y="13" width="30" height="14" rx="2"/><path d="M13 10v20M18 13v14M23 10v20M28 13v14"/></g><text x="20" y="34" text-anchor="middle" font-size="6" fill="currentColor" stroke="none">E</text></svg>`;
    case 'switch': return `<svg viewBox="0 0 40 40"><g ${s}><path d="M6 24h28"/><circle cx="10" cy="24" r="2"/><circle cx="30" cy="24" r="2"/><path d="M10 24l14-11"/></g></svg>`;
    case 'resistor': return `<svg viewBox="0 0 40 40"><g ${s}><path d="M4 20h7M29 20h7"/><rect x="11" y="13" width="18" height="14" rx="2"/><path d="M15 13v14M19 13v14M23 13v14"/></g></svg>`;
    case 'rheostat': return `<svg viewBox="0 0 40 40"><g ${s}><path d="M4 22h5M31 22h5"/><rect x="9" y="17" width="22" height="10" rx="1"/><path d="M9 13h22"/><path d="M22 13v4"/><circle cx="22" cy="13" r="2.2"/></g></svg>`;
    case 'lamp': return `<svg viewBox="0 0 40 40"><g ${s}><circle cx="20" cy="18" r="8"/><path d="M14 18l2.5-3 2 6 2.5-6 2.5 6 2.5-3" transform="translate(0,-1)"/><path d="M16 26h8M17 29h6"/></g></svg>`;
    case 'ammeter': return `<svg viewBox="0 0 40 40"><g ${s}><circle cx="20" cy="20" r="11"/><path d="M12 26a9 9 0 0 1 16 0"/></g><text x="20" y="21" text-anchor="middle" font-size="9" fill="currentColor" stroke="none">A</text></svg>`;
    case 'voltmeter': return `<svg viewBox="0 0 40 40"><g ${s}><circle cx="20" cy="20" r="11"/><path d="M12 26a9 9 0 0 1 16 0"/></g><text x="20" y="21" text-anchor="middle" font-size="9" fill="currentColor" stroke="none">V</text></svg>`;
    case 'wire': return `<svg viewBox="0 0 40 40"><g ${s} stroke-width="2"><path d="M8 30c0-8 8-8 8-14s8-6 8-6"/><path d="M24 10c0 8-8 8-8 14s-6 6-6 6" opacity=".5"/><circle cx="8" cy="30" r="2.2"/><circle cx="32" cy="26" r="2.2"/></g></svg>`;
    default: return '';
  }
}

function renderShelf() {
  for (const cat of CATALOG) {
    const box = $(cat.group);
    if (!box) continue;
    box.innerHTML = '';
    for (const it of cat.items) {
      const cell = el('div', 'cell' + (it.type === '__wire' ? ' cat-wire' : ''));
      cell.dataset.type = it.type;
      cell.innerHTML = `<div class="art" style="color:#b9c4bd">${iconSvg(it.icon)}</div><span>${it.name}</span><i class="badge">${it.badge}</i>`;
      attachShelfDrag(cell, it);
      box.appendChild(cell);
    }
  }
}

function attachShelfDrag(cell, item) {
  let dragGhost = null, started = false, startPt = null;
  cell.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    startPt = { x: e.clientX, y: e.clientY };
    started = false;
    try { cell.setPointerCapture(e.pointerId); } catch {}
    const move = (ev) => {
      if (!started) {
        if (Math.hypot(ev.clientX - startPt.x, ev.clientY - startPt.y) < 10) return;
        started = true;
        dragGhost = el('div', '', '');
        dragGhost.style.cssText = `position:fixed;z-index:9998;pointer-events:none;width:70px;height:52px;border:1px solid #7fa090;border-radius:3px;background:#252c30;display:grid;place-items:center;color:#c9d6cc;font-size:11px;opacity:.92;box-shadow:0 8px 24px #0007`;
        dragGhost.textContent = item.name;
        document.body.appendChild(dragGhost);
      }
      if (dragGhost) {
        dragGhost.style.left = (ev.clientX - 35) + 'px';
        dragGhost.style.top = (ev.clientY - 26) + 'px';
      }
    };
    const up = (ev) => {
      cell.removeEventListener('pointermove', move);
      cell.removeEventListener('pointerup', up);
      cell.removeEventListener('pointercancel', up);
      if (dragGhost) dragGhost.remove();
      if (!started) { onPaletteTap(item); return; }
      const box = $('benchBox').getBoundingClientRect();
      if (ev.clientX >= box.left && ev.clientX <= box.right && ev.clientY >= box.top && ev.clientY <= box.bottom) {
        const world = screenToWorld({ x: ev.clientX - box.left, y: ev.clientY - box.top });
        if (item.type === '__wire') { toast('导线不需要单独放置：先点器材接线柱，再点另一个接线柱'); return; }
        addComponent(item.type, clamp(world.x, 70, W - 70), clamp(world.y, 60, H - 60));
      }
    };
    cell.addEventListener('pointermove', move);
    cell.addEventListener('pointerup', up);
    cell.addEventListener('pointercancel', up);
  });
}

function onPaletteTap(item) {
  if (item.type === '__wire') {
    showHint('接线方式：点击器材上一个接线柱，再点另一个器材的接线柱');
    toast('点接线柱即可连线');
    return;
  }
  const pos = layoutNext(state.scene.components.length);
  addComponent(item.type, pos.x, pos.y);
}

function layoutNext(i) {
  const cols = 4;
  return { x: 180 + (i % cols) * 160, y: 140 + Math.floor(i / cols) * 150 };
}

function renderShelfSelection() { /* 卡片高亮交给 hover 处理 */ }

/* ---------------- 顶栏 / 状态 ---------------- */
function updateDirtyLabel() {
  const meta = $('expMeta');
  if (state.wsState === 'connected' && state.room) {
    meta.textContent = `课堂配对 ${state.room.code} · ${state.wsRole === 'host' ? '主机' : '控制端'}`;
    return;
  }
  if (state.experimentId) meta.textContent = (state.dirty ? '有未保存的修改 · ' : '已保存 · ') + state.experimentId.slice(-6);
  else meta.textContent = state.dirty ? '本地场景 · 未保存云端' : '本地场景';
}
function renderHeaderStats() {
  renderSideSchematic();
}

function showHint(text) {
  const t = $('bTip');
  t.textContent = text;
  t.classList.remove('hide');
  clearTimeout(showHint.timer);
  showHint.timer = setTimeout(() => {
    t.textContent = state.editMode === 'schematic'
      ? '电路图编辑：点选或拖入器材，再点接线柱连线；右侧同步生成标准电路图'
      : '实物图编辑：拖动器材摆放，点接线柱连线；电表选好量程再接对应红柱';
  }, 6000);
}

/* ---------------- 实验记录 + 曲线 ---------------- */
function autoRecord() {
  const r = state.result;
  if (!r || !r.ok || !state.running) return;
  if (!r.batteries.length) return;
  const t = Date.now();
  if (t - (state.lastRecordAt || 0) < 1200) return;
  state.lastRecordAt = t;
  if (state.records.length && Math.abs(state.records[state.records.length - 1].i - r.main.current) < 1e-6 &&
      Math.abs(state.records[state.records.length - 1].u - r.main.voltage) < 1e-6) return;
  pushRecord();
}
function pushRecord() {
  const r = state.result;
  if (!r) return;
  const firstAmmeter = r.ammeters?.[0];
  const firstVolt = r.voltmeters?.[0];
  const rec = {
    t: Date.now(),
    i: firstAmmeter ? firstAmmeter.reading : r.main.current,
    u: firstVolt ? firstVolt.reading : r.main.voltage,
    p: r.main.power,
    state: r.state
  };
  state.records.push(rec);
  if (state.records.length > 240) state.records.shift();
  renderRecords();
}
function renderRecords() {
  const log = $('gptLog');
  const list = state.records.slice(-14).reverse();
  if (!list.length) {
    log.innerHTML = '<div class="gptEmpty">暂无实验记录…调整参数后自动记录</div>';
  } else {
    log.innerHTML = list.map((rec, idx) => {
      const time = new Date(rec.t).toTimeString().slice(0, 8);
      const hot = rec.state === 'danger' ? 'danger' : rec.state === 'warn' ? 'warn' : '';
      return `<div class="logRow"><time>${time}</time><span class="lg ${hot}">I <b>${fmt(rec.i, 3)}</b> A · U <b>${fmt(rec.u, 2)}</b> V</span></div>`;
    }).join('');
  }
  drawChart();
}
function drawChart() {
  const cvs = $('chartCanvas');
  const box = $('recordChartBox');
  const w = box.clientWidth || 300;
  const h = 84;
  const d = Math.min(window.devicePixelRatio || 1, 2);
  cvs.width = Math.round(w * d);
  cvs.height = Math.round(h * d);
  cvs.style.height = h + 'px';
  const c2 = cvs.getContext('2d');
  c2.setTransform(d, 0, 0, d, 0, 0);
  c2.clearRect(0, 0, w, h);
  c2.fillStyle = '#191f22';
  c2.fillRect(0, 0, w, h);
  c2.strokeStyle = 'rgba(140,170,160,.14)';
  c2.lineWidth = 1;
  for (let i = 1; i < 4; i++) { const y = (h / 4) * i; c2.beginPath(); c2.moveTo(0, y); c2.lineTo(w, y); c2.stroke(); }
  const recs = state.records.slice(-60);
  if (recs.length < 2) {
    c2.fillStyle = '#6f7b7f';
    c2.font = '9px "SF Mono", monospace';
    c2.textAlign = 'center';
    c2.fillText('调整参数后自动绘制 I–t 与 U–t 曲线', w / 2, h / 2 + 3);
    return;
  }
  const iMax = Math.max(...recs.map(r => r.i), 1e-4);
  const uMax = Math.max(...recs.map(r => r.u), 1e-4);
  const plot = (get, max, color) => {
    c2.beginPath();
    recs.forEach((r, i) => {
      const x = (i / (recs.length - 1)) * (w - 12) + 6;
      const y = h - 8 - (get(r) / (max * 1.15)) * (h - 20);
      if (i === 0) c2.moveTo(x, y); else c2.lineTo(x, y);
    });
    c2.strokeStyle = color;
    c2.lineWidth = 1.4;
    c2.stroke();
  };
  plot(r => r.u, uMax, '#c9b78a');
  plot(r => r.i, iMax, '#7fd6c6');
  c2.fillStyle = '#8b968f';
  c2.font = '8px "SF Mono", monospace';
  c2.textAlign = 'left';
  c2.fillText(`max I ${fmt(iMax, 3)} A`, 6, 10);
  c2.textAlign = 'right';
  c2.fillText(`max U ${fmt(uMax, 2)} V`, w - 6, 10);
}

$('gptLogClear').onclick = () => {
  state.records = [];
  renderRecords();
  toast('实验记录已清空（云端记录不受影响）');
};
$('btnRecord')?.addEventListener('click', () => pushRecord());

/* ---------------- 撤销/重做/工具按钮 ---------------- */
$('gptUndo').onclick = undo;
$('gptRedo').onclick = redo;
$('gptClear').onclick = clearBench;
$('gptTrash').onclick = deleteSelected;
$('zIn').onclick = () => { zoomAtPoint(clamp(state.view.scale * 1.2, 0.3, 2.6), { x: cw / 2, y: ch / 2 }); draw(); };
$('zOut').onclick = () => { zoomAtPoint(clamp(state.view.scale / 1.2, 0.3, 2.6), { x: cw / 2, y: ch / 2 }); draw(); };
$('zFit').onclick = () => fitView();

document.addEventListener('keydown', (e) => {
  if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement) return;
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); e.shiftKey ? redo() : undo(); return; }
  if (e.key === 'Delete' || e.key === 'Backspace') { if (state.selected.id) { e.preventDefault(); deleteSelected(); } }
  if (e.key === 'Escape') { state.pendingTerminal = null; select({ type: null, id: null }); draw(); }
});

/* ---------------- 设置面板 ---------------- */
$('gptSetBtn').onclick = () => $('gptSet').classList.toggle('on');
$('gsTheme').onclick = () => {
  const light = theme() === 'light';
  document.documentElement.setAttribute('data-theme', light ? 'dark' : 'light');
  $('gsTheme').textContent = light ? '深色' : '浅色';
  draw();
};
$('gsGrid').onclick = () => { state.grid = !state.grid; $('gsGrid').textContent = state.grid ? '显示' : '隐藏'; draw(); };
$('gsLabels').onclick = () => { state.labels = !state.labels; $('gsLabels').textContent = state.labels ? '显示' : '隐藏'; draw(); };
$('gsReset').onclick = () => { clearBench(); $('gptSet').classList.remove('on'); };
$('btnPanel').onclick = () => $('inspectPanel').classList.toggle('open');
$('modePhysical').onclick = () => setEditMode('physical');
$('modeSchematic').onclick = () => setEditMode('schematic');

/* =========================================================
   认证
   ========================================================= */
async function api(path, options = {}) {
  const res = await fetch('/api' + path, {
    credentials: 'include',
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
    ...options
  });
  let data = null;
  try { data = await res.json(); } catch {}
  if (!res.ok) {
    const err = new Error(data?.message || data?.error || `请求失败（${res.status}）`);
    err.code = data?.error || 'HTTP_' + res.status;
    err.status = res.status;
    throw err;
  }
  return data;
}

function authErr(msg, ok = false) {
  const box = $('authErr');
  box.className = 'authErr' + (ok ? ' ok' : '');
  box.textContent = msg || '';
}

$('tabLogin').onclick = () => switchAuthTab('login');
$('tabRegister').onclick = () => switchAuthTab('register');
function switchAuthTab(tab) {
  const login = tab === 'login';
  $('tabLogin').classList.toggle('on', login);
  $('tabRegister').classList.toggle('on', !login);
  $('paneLogin').classList.toggle('hidden', !login);
  $('paneRegister').classList.toggle('hidden', login);
  authErr('');
}

async function doLogin() {
  authErr('');
  const email = $('loginEmail').value.trim();
  const password = $('loginPassword').value;
  if (!email || !password) return authErr('请填写邮箱和密码');
  $('btnLogin').disabled = true;
  try {
    const data = await api('/auth/login', { method: 'POST', body: JSON.stringify({ email, password }) });
    state.user = data.user;
    authErr('登录成功，正在进入台面…', true);
    await enterApp();
  } catch (e) {
    authErr(e.message);
  } finally {
    $('btnLogin').disabled = false;
  }
}

async function doRegister() {
  authErr('');
  const invite = $('regInvite').value.trim().toUpperCase();
  const name = $('regName').value.trim();
  const school = $('regSchool').value.trim();
  const email = $('regEmail').value.trim();
  const password = $('regPassword').value;
  if (!invite) return authErr('特供版需要邀请码，请向老师索取');
  if (!name) return authErr('请填写姓名或昵称');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return authErr('请输入有效的邮箱地址');
  if (password.length < 8) return authErr('密码至少 8 位');
  $('btnRegister').disabled = true;
  try {
    const data = await api('/auth/register', { method: 'POST', body: JSON.stringify({ email, password, name, school, invite }) });
    state.user = data.user;
    authErr('邀请码验证通过，正在进入台面…', true);
    await enterApp();
  } catch (e) {
    authErr(e.message);
  } finally {
    $('btnRegister').disabled = false;
  }
}

async function doSetup() {
  authErr('');
  const name = $('setupName').value.trim() || '教师';
  const email = $('setupEmail').value.trim();
  const password = $('setupPassword').value;
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return authErr('请输入有效的邮箱地址');
  if (password.length < 8) return authErr('密码至少 8 位');
  $('btnSetup').disabled = true;
  try {
    const data = await api('/auth/setup', { method: 'POST', body: JSON.stringify({ name, email, password }) });
    state.user = data.user;
    authErr('初始化完成，正在进入台面…', true);
    await enterApp();
  } catch (e) {
    authErr(e.message);
  } finally {
    $('btnSetup').disabled = false;
  }
}

$('btnLogin').onclick = doLogin;
$('btnRegister').onclick = doRegister;
$('btnSetup').onclick = doSetup;
$('tabLogin').onclick = () => switchAuthTab('login');
$('tabRegister').onclick = () => switchAuthTab('register');
$('loginPassword').addEventListener('keydown', (e) => { if (e.key === 'Enter') doLogin(); });
$('regPassword').addEventListener('keydown', (e) => { if (e.key === 'Enter') doRegister(); });
$('setupPassword').addEventListener('keydown', (e) => { if (e.key === 'Enter') doSetup(); });

async function showAuth() {
  $('authGate').classList.add('on');
  $('splash').classList.add('out');
  try {
    const st = await api('/auth/state');
    if (st.needsSetup) {
      $('paneLogin').classList.add('hidden');
      $('paneRegister').classList.add('hidden');
      $('paneSetup').classList.remove('hidden');
      document.querySelector('.authTabs').style.display = 'none';
      return;
    }
  } catch {}
  document.querySelector('.authTabs').style.display = '';
  $('paneSetup').classList.add('hidden');
  switchAuthTab('login');
}
function hideAuth() { $('authGate').classList.remove('on'); }

async function enterApp() {
  hideAuth();
  $('splash').classList.add('out');
  $('userName').textContent = state.user.name;
  $('userRole').textContent = state.user.role === 'teacher' ? '教师' : '学生';
  resizeCanvas();
  fitView(false);
  rebuildRoutes();
  solve();
  renderRecords();
  updateDirtyLabel();
  connectSync();
}

async function loadSession() {
  try {
    const data = await api('/auth/me');
    state.user = data.user;
    return true;
  } catch { return false; }
}

/* ---------------- 账号弹窗 ---------------- */
function openAccountModal() {
  const body = $('modalBody');
  $('modalTitle').textContent = '账号';
  const u = state.user;
  body.innerHTML = `
    <div>
      <h3>当前账号</h3>
      <p>${u.name} · ${u.email || '（访客账号，无邮箱）'} · ${{ teacher: '教师', student: '学生', guest: '访客' }[u.role]}${u.school ? ' · ' + u.school : ''}</p>
    </div>
    <div>
      <h3>修改资料</h3>
      <div class="propRow"><div class="prHead"><span>姓名</span></div><div class="prNum"><input id="accName" maxlength="20" value="${escapeHtml(u.name)}"></div></div>
      <div class="propRow" style="margin-top:8px"><div class="prHead"><span>学校</span></div><div class="prNum"><input id="accSchool" maxlength="40" value="${escapeHtml(u.school || '')}"></div></div>
      <div class="mActions" style="margin-top:10px"><button class="mBtn pri" id="accSaveProfile">保存资料</button></div>
    </div>
    ${u.role === 'guest' ? '' : `<div>
      <h3>修改密码</h3>
      <div class="propRow"><div class="prHead"><span>当前密码</span></div><div class="prNum"><input id="accOld" type="password"></div></div>
      <div class="propRow" style="margin-top:8px"><div class="prHead"><span>新密码</span></div><div class="prNum"><input id="accNew" type="password"></div></div>
      <div class="mActions" style="margin-top:10px"><button class="mBtn" id="accSavePwd">更新密码</button></div>
    </div>`}
    ${u.role === 'teacher' ? `<div>
      <h3>邀请码（私域准入）</h3>
      <div class="mActions" style="margin-top:0"><button class="mBtn pri" id="accNewInvite">生成学生邀请码</button></div>
      <div id="accInvites" class="libList" style="margin-top:8px"><p>加载中…</p></div>
    </div>` : ''}
    <div>
      <h3>登录设备</h3>
      <div id="accSessions" class="libList"><p>加载中…</p></div>
    </div>
    <div class="mActions"><button class="mBtn danger" id="accLogout">退出登录</button></div>
  `;
  openModal();

  $('accSaveProfile').onclick = async () => {
    try {
      const data = await api('/auth/profile', { method: 'PATCH', body: JSON.stringify({ name: $('accName').value, school: $('accSchool').value }) });
      state.user = data.user;
      $('userName').textContent = state.user.name;
      toast('资料已更新');
    } catch (e) { toast(e.message, true); }
  };
  if ($('accSavePwd')) $('accSavePwd').onclick = async () => {
    try {
      await api('/auth/password', { method: 'POST', body: JSON.stringify({ oldPassword: $('accOld').value, newPassword: $('accNew').value }) });
      toast('密码已更新，其他设备已退出');
      $('accOld').value = ''; $('accNew').value = '';
    } catch (e) { toast(e.message, true); }
  };
  $('accLogout').onclick = doLogout;
  if ($('accNewInvite')) {
    const loadInvites = () => api('/invites').then(d => {
      const box = $('accInvites');
      if (!box) return;
      box.innerHTML = (d.invites || []).map(v => `
        <div class="libItem ${v.used || v.revoked ? 'dim' : ''}">
          <div class="liMain"><b style="letter-spacing:2px">${escapeHtml(v.code)}</b><span>${v.role === 'teacher' ? '教师' : '学生'} · 有效期至 ${new Date(v.expiresAt).toLocaleDateString('zh-CN')}${v.used ? ' · 已使用' : v.revoked ? ' · 已撤销' : ''}</span></div>
          <div class="liBtns">${!v.used && !v.revoked ? `<button class="mBtn" data-revoke="${v.code}">撤销</button>` : ''}</div>
        </div>`).join('') || '<p>还没有生成邀请码。每位学生需要一个一次性邀请码。</p>';
      box.querySelectorAll('button[data-revoke]').forEach(b => b.onclick = async () => {
        try { await api('/invites/' + b.dataset.revoke + '/revoke', { method: 'POST' }); loadInvites(); toast('已撤销'); } catch (e) { toast(e.message, true); }
      });
    }).catch(() => {});
    $('accNewInvite').onclick = async () => {
      try {
        const d = await api('/invites', { method: 'POST', body: JSON.stringify({ role: 'student', days: 7 }) });
        toast('已生成邀请码 ' + d.invite.code);
        loadInvites();
      } catch (e) { toast(e.message, true); }
    };
    loadInvites();
  }

  api('/auth/sessions').then(d => {
    const box = $('accSessions');
    if (!box) return;
    box.innerHTML = d.sessions.map(s => `
      <div class="libItem ${s.current ? '' : 'dim'}">
        <div class="liMain"><b>${s.current ? '当前设备' : '其他设备'}</b><span>${new Date(s.lastSeenAt).toLocaleString('zh-CN')} · ${escapeHtml(s.userAgent.slice(0, 46))}</span></div>
        <div class="liBtns">${s.current ? '<span class="visTag">使用中</span>' : `<button class="mBtn" data-sid="${s.id}">退出</button>`}</div>
      </div>`).join('');
    box.querySelectorAll('button[data-sid]').forEach(btn => {
      btn.onclick = async () => {
        try { await api('/auth/sessions/' + btn.dataset.sid, { method: 'DELETE' }); toast('该设备已退出'); openAccountModal(); }
        catch (e) { toast(e.message, true); }
      };
    });
  }).catch(() => {});
}

async function doLogout() {
  try { await api('/auth/logout', { method: 'POST' }); } catch {}
  closeSync();
  state.user = null;
  state.experimentId = null;
  state.scene = { version: 1, title: '未命名实验', components: [], wires: [] };
  closeModal();
  showAuth();
}

/* ---------------- 模态框 ---------------- */
function openModal() { $('modalBack').classList.add('on'); }
function closeModal() { $('modalBack').classList.remove('on'); }
$('modalClose').onclick = closeModal;
$('modalBack').addEventListener('click', (e) => { if (e.target === $('modalBack')) closeModal(); });

function escapeHtml(s) { return String(s ?? '').replace(/[&<>"']/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m])); }

/* ---------------- 实验库 ---------------- */
async function openLibrary() {
  const body = $('modalBody');
  $('modalTitle').textContent = '实验库';
  body.innerHTML = '<p>加载中…</p>';
  openModal();
  try {
    const data = await api('/experiments');
    const rows = data.experiments || [];
    body.innerHTML = `
      <div>
        <h3>预置实验（教材经典方案）</h3>
        <div class="libList" id="presetList">${PRESETS.map(p => `
          <div class="libItem">
            <div class="liMain"><b>${p.title}</b><span>${p.scene.components.length} 件器材 · ${p.scene.wires.length} 根导线</span></div>
            <div class="liBtns"><button class="mBtn pri" data-preset="${p.id}">载入</button></div>
          </div>`).join('')}</div>
      </div>
      <div>
        <h3>云端实验方案</h3>
        <p>${state.user.role === 'guest' ? '访客账号只能查看公开方案，注册后可保存自己的方案。' : '教师方案学生只能查看与复制，不能修改原件。'}</p>
        <div class="libList" id="expList">${rows.length ? rows.map(r => `
          <div class="libItem ${r.editable ? '' : 'dim'}">
            <div class="liMain"><b>${escapeHtml(r.title)}<span class="visTag ${r.visibility === 'public' ? 'pub' : ''}">${{ private: '私有', class: '班级', public: '公开' }[r.visibility]}</span></b>
              <span>${r.ownerName} · ${r.componentCount} 件器材 · ${new Date(r.updatedAt).toLocaleString('zh-CN')}</span></div>
            <div class="liBtns">
              <button class="mBtn" data-open="${r.id}">打开</button>
              <button class="mBtn" data-copy="${r.id}">复制</button>
              ${r.editable ? `<button class="mBtn danger" data-del="${r.id}">删除</button>` : ''}
            </div>
          </div>`).join('') : '<p>还没有云端方案。搭好电路后点顶栏“保存”。</p>'}</div>
      </div>
      <div class="mActions"><button class="mBtn pri" id="libSaveCurrent">保存当前台面为新方案</button></div>
    `;
    body.querySelectorAll('[data-preset]').forEach(btn => {
      btn.onclick = () => {
        const p = PRESETS.find(x => x.id === btn.dataset.preset);
        if (!p) return;
        snapshot();
        state.scene = normalizeScene(JSON.parse(JSON.stringify(p.scene)));
        state.experimentId = null;
        state.sharedReadonly = false;
        $('expTitle').value = p.title;
        $('sharedBanner').classList.add('hidden');
        state.records = [];
        select({ type: null, id: null });
        afterSceneChange({ reroute: true });
        fitView();
        renderRecords();
        closeModal();
        toast(`已载入：${p.title}`);
      };
    });
    body.querySelectorAll('[data-open]').forEach(btn => {
      btn.onclick = () => loadExperiment(btn.dataset.open, false);
    });
    body.querySelectorAll('[data-copy]').forEach(btn => {
      btn.onclick = () => loadExperiment(btn.dataset.copy, true);
    });
    body.querySelectorAll('[data-del]').forEach(btn => {
      btn.onclick = async () => {
        try { await api('/experiments/' + btn.dataset.del, { method: 'DELETE' }); toast('已删除'); openLibrary(); }
        catch (e) { toast(e.message, true); }
      };
    });
    $('libSaveCurrent').onclick = () => saveExperiment();
  } catch (e) {
    body.innerHTML = `<p>${escapeHtml(e.message)}</p><div class="mActions"><button class="mBtn pri" id="libRetry">重新加载</button></div>`;
    $('libRetry').onclick = openLibrary;
  }
}

async function loadExperiment(id, asCopy) {
  try {
    if (asCopy) {
      const data = await api(`/experiments/${id}/copy`, { method: 'POST', body: JSON.stringify({}) });
      applyExperiment(data.experiment, false);
      toast('已另存为你的副本');
    } else {
      const data = await api('/experiments/' + id);
      applyExperiment(data.experiment, !data.experiment.editable);
      toast(data.experiment.editable ? '已打开方案' : '已打开共享方案（只读）');
    }
    closeModal();
  } catch (e) { toast(e.message, true); }
}

function applyExperiment(exp, readonly) {
  snapshot();
  state.experimentId = exp.id || null;
  state.sharedReadonly = !!readonly;
  state.scene = normalizeScene(exp.scene || {});
  state.scene.title = exp.title || state.scene.title;
  $('expTitle').value = state.scene.title;
  state.records = [];
  select({ type: null, id: null });
  const banner = $('sharedBanner');
  if (readonly) {
    banner.classList.remove('hidden');
    $('sharedBannerText').textContent = `共享方案「${exp.title}」· ${exp.ownerName} · 可实验、可另存副本，不能修改原方案`;
  } else banner.classList.add('hidden');
  state.dirty = false;
  afterSceneChange({ reroute: true });
  fitView();
  renderRecords();
}

async function saveExperiment() {
  if (state.user.role === 'guest') return toast('访客不能保存云端方案，请注册账号', true);
  if (state.sharedReadonly) return toast('共享方案是只读的，请先“另存为我的副本”', true);
  const title = ($('expTitle').value || '').trim() || '未命名实验';
  state.scene.title = title;
  try {
    if (state.experimentId) {
      const data = await api('/experiments/' + state.experimentId, { method: 'PUT', body: JSON.stringify({ title, scene: state.scene, visibility: 'private' }) });
      state.dirty = false;
      toast('方案已更新到云端');
    } else {
      const data = await api('/experiments', { method: 'POST', body: JSON.stringify({ title, scene: state.scene, visibility: 'private', description: `${state.scene.components.length} 件器材 · ${state.scene.wires.length} 根导线` }) });
      state.experimentId = data.experiment.id;
      state.dirty = false;
      toast('已保存到云端实验库');
    }
    updateDirtyLabel();
  } catch (e) { toast(e.message, true); }
}

async function saveRunToCloud() {
  if (!state.experimentId) return toast('先把当前方案保存到云端，再保存实验记录', true);
  if (state.user.role === 'guest') return toast('访客不能保存云端记录，请注册账号', true);
  if (!state.records.length) return toast('还没有可保存的实验记录', true);
  try {
    await api(`/experiments/${state.experimentId}/runs`, { method: 'POST', body: JSON.stringify({
      summary: { main: state.result.main, state: state.result.state },
      rows: state.records.map(r => ({ t: r.t, i: r.i, u: r.u, p: r.p }))
    }) });
    toast('实验记录已保存到云端');
  } catch (e) { toast(e.message, true); }
}

/* ---------------- 手机配对 ---------------- */
let pairPollTimer = 0;

async function openPairModal() {
  if (state.user.role === 'guest') return toast('访客不能创建课堂配对，请注册账号', true);
  const body = $('modalBody');
  $('modalTitle').textContent = '连接手机';
  openModal();
  body.innerHTML = `<div class="pairStage">
    <div class="pairQR" id="pairQRBox"><div style="display:grid;place-items:center;height:100%;font-size:10px;color:#666">生成中…</div></div>
    <div class="pairInfo" id="pairInfo"><p>正在创建课堂场景…</p></div>
  </div>`;
  try {
    const data = await api('/classroom', { method: 'POST', body: JSON.stringify({ title: ($('expTitle').value || state.scene.title), scene: state.scene, running: state.running }) });
    renderPairBox(data);
    connectWs('host', data.code);
  } catch (e) {
    $('pairInfo').innerHTML = `<p>${escapeHtml(e.message)}</p>`;
  }
}

function renderPairBox(data) {
  $('modalTitle').textContent = '连接手机';
  const body = $('modalBody');
  const devices = data.devices || [];
  body.innerHTML = `
    <div class="pairStage">
      <div class="pairQR">${data.qrDataUrl ? `<img alt="配对二维码" src="${data.qrDataUrl}">` : ''}</div>
      <div class="pairInfo">
        <div><h3 style="margin:0 0 4px">手机扫码连接</h3><div class="pairCode">${data.code}</div></div>
        <div class="pairUrl">${escapeHtml(data.joinUrl || '')}</div>
        <p>手机上打开链接或用相机扫码，即可实时看到并修改这里的电路。同一教室的局域网或公网地址都可，无需刷新。</p>
        <div class="mActions">
          <button class="mBtn ${data.controlMode === 'control' ? 'pri' : ''}" data-mode="control">允许手机修改</button>
          <button class="mBtn ${data.controlMode === 'view' ? 'pri' : ''}" data-mode="view">手机只读</button>
          <button class="mBtn danger" id="pairClose">结束本次课堂</button>
        </div>
        <div>
          <h3 style="margin-bottom:6px">已连接设备 <span id="pairDevCount" style="font-weight:400;color:#7d8882">${devices.length}</span></h3>
          <div class="pairDevices" id="pairDevices">${devices.length ? devices.map(d => `<div class="pairDev"><i></i>${escapeHtml(d.label)}<span class="pdRole">${d.role === 'host' ? '主机' : d.role === 'viewer' ? '只读端' : '控制端'}</span></div>`).join('') : '<p style="margin:0">等待手机连接…</p>'}</div>
        </div>
      </div>
    </div>`;
  body.querySelectorAll('[data-mode]').forEach(btn => {
    btn.onclick = () => {
      if (state.ws && state.wsState === 'connected') state.ws.send(JSON.stringify({ type: 'room:settings', controlMode: btn.dataset.mode }));
      body.querySelectorAll('[data-mode]').forEach(b => b.classList.toggle('pri', b === btn));
    };
  });
  $('pairClose').onclick = () => {
    if (state.ws && state.wsState === 'connected') state.ws.send(JSON.stringify({ type: 'room:close' }));
    closeModal();
  };
}

function refreshPairDevices(devices) {
  const box = $('pairDevices');
  if (!box) return;
  $('pairDevCount').textContent = devices.length;
  box.innerHTML = devices.length ? devices.map(d => `<div class="pairDev"><i></i>${escapeHtml(d.label)}<span class="pdRole">${d.role === 'host' ? '主机' : d.role === 'viewer' ? '只读端' : '控制端'}</span></div>`).join('') : '<p style="margin:0">等待手机连接…</p>';
}

/* ---------------- WebSocket 同步 ---------------- */
let syncTimer = 0;
function scheduleSync(fromRemote = false) {
  clearTimeout(syncTimer);
  const roomOn = state.ws && state.wsState === 'connected';
  const acctOn = state.syncWs && state.syncWs.readyState === 1 && !state.syncApplying;
  if (!roomOn && !acctOn) return;
  syncTimer = setTimeout(() => {
    const payload = JSON.stringify({ type: 'scene:set', scene: state.scene, title: $('expTitle').value, running: state.running });
    if (roomOn && state.wsState === 'connected') state.ws.send(payload);
    if (acctOn && state.syncWs && state.syncWs.readyState === 1 && !state.syncApplying) state.syncWs.send(payload);
  }, 40);
}

/* ---------------- 同账号多端同步（手机 ↔ 电脑） ---------------- */
let syncReconnect = 0;
function connectSync() {
  if (!state.user) return;
  closeSync();
  const proto = location.protocol === 'https:' ? 'wss://' : 'ws://';
  const ws = new WebSocket(`${proto}${location.host}/ws?sync=1`);
  state.syncWs = ws;
  state.syncDevices = [];
  ws.onopen = () => {
    ws.send(JSON.stringify({ type: 'request:state' }));
    updateSyncBadge('on');
  };
  ws.onmessage = (ev) => {
    let msg; try { msg = JSON.parse(ev.data); } catch { return; }
    if (msg.type === 'welcome' || msg.type === 'state') {
      const st = msg.state;
      if (st) {
        state.syncApplying = true;
        try { applyRemoteState(st); } finally { state.syncApplying = false; }
        state.syncRev = st.rev || 0;
      }
    } else if (msg.type === 'presence') {
      state.syncDevices = msg.devices || [];
      updateSyncBadge('on');
    }
  };
  ws.onclose = () => {
    if (state.syncWs === ws) { state.syncWs = null; updateSyncBadge('off'); }
    if (state.user) { clearTimeout(syncReconnect); syncReconnect = setTimeout(connectSync, 2500); }
  };
  ws.onerror = () => {};
}
function closeSync() {
  clearTimeout(syncReconnect);
  if (state.syncWs) { const w = state.syncWs; state.syncWs = null; try { w.onclose = null; w.close(); } catch {} }
  updateSyncBadge('off');
}
function updateSyncBadge(mode) {
  let box = document.getElementById('syncBadge');
  if (!box) {
    const chip = document.querySelector('.userChipTop');
    box = document.createElement('div');
    box.id = 'syncBadge';
    box.title = '同一账号下的手机和电脑自动同步';
    box.style.cssText = 'display:flex;align-items:center;gap:6px;padding:0 9px;height:30px;border:1px solid #39454a;border-radius:3px;font-family:var(--mono);font-size:9px;color:#9aa6a0;letter-spacing:.5px;white-space:nowrap;margin-right:6px';
    if (chip && chip.parentNode) chip.parentNode.insertBefore(box, chip); else document.body.appendChild(box);
  }
  const n = (state.syncDevices || []).length;
  const online = mode === 'on' && state.syncWs && state.syncWs.readyState === 1;
  box.innerHTML = `<i style="width:6px;height:6px;border-radius:50%;background:${online ? '#7ed3a2' : '#6d777c'};box-shadow:${online ? '0 0 6px #7ed3a2' : 'none'}"></i><span>${online ? (n > 1 ? `已同步 · ${n} 台设备` : '已同步 · 等待手机') : '同步离线'}</span>`;
}

function connectWs(role, code) {
  if (state.ws) { try { state.ws.close(); } catch {} }
  const proto = location.protocol === 'https:' ? 'wss://' : 'ws://';
  const ws = new WebSocket(`${proto}${location.host}/ws?pair=${encodeURIComponent(code)}&role=${role}`);
  state.ws = ws;
  state.wsState = 'connecting';
  state.wsRole = role;
  ws.onopen = () => {
    state.wsState = 'connected';
    $('pairDot').classList.add('live');
    updateDirtyLabel();
    ws.send(JSON.stringify({ type: 'request:state' }));
    toast(role === 'host' ? '手机配对已建立，等待设备连接' : '已连接课堂主机');
  };
  ws.onmessage = (ev) => {
    let msg; try { msg = JSON.parse(ev.data); } catch { return; }
    if (msg.type === 'welcome' || msg.type === 'state') {
      const st = msg.state || msg.state;
      if (st) {
        state.room = { code: st.code, controlMode: st.controlMode, title: st.title };
        if (msg.type === 'state') applyRemoteState(st);
      }
      if (msg.type === 'welcome') {
        state.room = { code: msg.state.code, controlMode: msg.state.controlMode, title: msg.state.title };
        applyRemoteState(msg.state);
      }
    } else if (msg.type === 'presence') {
      refreshPairDevices(msg.devices || []);
    } else if (msg.type === 'error') {
      toast(msg.message, true);
    } else if (msg.type === 'room:closed') {
      toast('教师已结束本次课堂连接');
      state.wsState = 'closed';
      $('pairDot').classList.remove('live');
    }
  };
  ws.onclose = () => {
    state.wsState = 'closed';
    state.ws = null;
    $('pairDot').classList.remove('live');
    updateDirtyLabel();
  };
  ws.onerror = () => {};
}

function applyRemoteState(st) {
  if (!st || !st.scene) return;
  const incoming = JSON.stringify(st.scene);
  const current = JSON.stringify(state.scene);
  state.running = !!st.running;
  state.room = { ...(state.room || {}), code: st.code, controlMode: st.controlMode, title: st.title };
  $('btnPresentPause').textContent = state.running ? '暂停' : '开始';
  if (state.seat) { /* 手机端处理 */ }
  if (incoming !== current) {
    state.scene = normalizeScene(st.scene);
    state.scene.title = st.title || state.scene.title;
    if (!$('expTitle').matches(':focus')) $('expTitle').value = state.scene.title;
    state.result = st.result || null;
    rebuildRoutes();
    solve();
    renderHeaderStats();
    renderInspector();
    draw();
    renderPresentMetrics();
  } else if (st.result) {
    state.result = st.result;
    renderReadout();
    renderPresentMetrics();
    draw();
  }
  updateDirtyLabel();
}

/* ---------------- 课堂演示 ---------------- */
function togglePresent() {
  state.presenting = !state.presenting;
  $('presentBar').classList.toggle('on', state.presenting);
  $('benchScreen').classList.toggle('presenting', state.presenting);
  document.body.classList.toggle('presenting', state.presenting);
  renderPresentMetrics();
  setTimeout(() => { resizeCanvas(); fitView(); }, 60);
}
function renderPresentMetrics() {
  if (!state.presenting) return;
  const r = state.result || { main: {} };
  const box = $('presentMetrics');
  const items = [
    { k: '路端电压', v: r.main?.voltage, u: 'V', d: 2 },
    { k: '总电流', v: r.main?.current, u: 'A', d: 3 },
    { k: '总功率', v: r.main?.power, u: 'W', d: 2 }
  ];
  box.innerHTML = items.map(it => `<div class="pmCard"><small>${it.k}</small><b>${fmt(it.v, it.d)}<u>${it.u}</u></b></div>`).join('') +
    (r.batteries?.[0] ? `<div class="pmCard"><small>外电阻</small><b>${fmt(r.batteries[0].externalR, 2)}<u>Ω</u></b></div>` : '');
}
$('btnPresent').onclick = togglePresent;
$('btnPresentExit').onclick = togglePresent;
$('btnPresentPause').onclick = () => {
  state.running = !state.running;
  $('btnPresentPause').textContent = state.running ? '暂停' : '开始';
  if (state.wsState === 'connected') state.ws.send(JSON.stringify({ type: 'control', action: state.running ? 'start' : 'pause' }));
  if (state.running) solve();
  else { $('bsText').textContent = '已暂停'; draw(); }
};
$('btnPresentReset').onclick = () => {
  if (state.wsState === 'connected') state.ws.send(JSON.stringify({ type: 'control', action: 'reset' }));
  else {
    snapshot();
    state.scene = normalizeScene(JSON.parse(JSON.stringify(state.scene)));
    state.records = [];
    afterSceneChange({ reroute: true });
  }
  toast('已重置实验');
};
$('btnPresentPair').onclick = openPairModal;


/* ---------------- 电路图（原理图）浮层 ---------------- */
function openSchematic(variant) {
  setEditMode('schematic');
  const card = $('schematicCard');
  if (card && card.scrollIntoView) card.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
}
function closeSchematic() {
  setEditMode('physical');
}
function exportSchematicSvg() {
  const host = $('sideSchematic');
  const svg = host && host.querySelector('svg');
  if (!svg) return toast('还没有可导出的电路图', true);
  const text = `<?xml version="1.0" encoding="UTF-8"?>\n` + svg.outerHTML
    .replace(/var\(--sc-bg\)/g, '#f5f2e9')
    .replace(/var\(--sc-line\)/g, '#1e2a2c')
    .replace(/var\(--sc-flow\)/g, '#0b8d7b')
    .replace(/var\(--sc-dim\)/g, '#6f7b77')
    .replace(/var\(--sc-grid\)/g, 'rgba(40,65,60,.08)');
  const blob = new Blob([text], { type: 'image/svg+xml;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `电路图-${state.scene.title || '实验'}.svg`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  toast('已导出 SVG');
}

/* ---------------- 顶栏按钮 ---------------- */
$('btnSchemEdit').onclick = () => setEditMode('schematic');
$('btnSchemExport').onclick = exportSchematicSvg;
$('btnLibrary').onclick = openLibrary;
$('btnSave').onclick = saveExperiment;
$('btnPair').onclick = openPairModal;
$('btnAccount').onclick = openAccountModal;
$('btnCopyShared').onclick = async () => {
  if (!state.experimentId) return;
  try {
    const data = await api(`/experiments/${state.experimentId}/copy`, { method: 'POST', body: JSON.stringify({}) });
    applyExperiment(data.experiment, false);
    toast('已另存为你的副本，可以自由修改了');
  } catch (e) { toast(e.message, true); }
};
$('expTitle').addEventListener('change', () => {
  state.scene.title = $('expTitle').value.trim();
  state.dirty = true;
  updateDirtyLabel();
  if (state.wsState === 'connected') scheduleSync();
});

/* ---------------- 启动 ---------------- */
function waitGlobalTexts() {
  return new Promise((resolve) => {
    let done = false;
    const finish = () => { if (done) return; done = true; clearTimeout(timer); resolve(); };
    const check = () => {
      if (window.__globalTextsReady && typeof window.__globalTextsReady.then === 'function') window.__globalTextsReady.then(finish, finish);
    };
    window.addEventListener('DOMContentLoaded', check, { once: true });
    check();
    const timer = setTimeout(finish, 1500);
  });
}

async function boot() {
  await waitGlobalTexts();
  $('spStat').textContent = '正在准备电路求解器…';
  renderShelf();
  resizeCanvas();
  rebuildRoutes();
  solve();
  const has = await loadSession();
  if (has) {
    await enterApp();
  } else {
    await showAuth();
  }
  setTimeout(() => $('splash').classList.add('out'), 400);
}

boot();

/* 供外部脚本/调试使用的只读视图 */
window.__bench = {
  state, view: () => state.view, worldToScreen, screenToWorld,
  refresh: (reroute = true) => afterSceneChange({ reroute }),
  openSchematic, closeSchematic, flows: () => state.flows,
  wirePath: (id) => cables.get(id) || routes.get(id),
  termAt: (cid, t) => { const c = state.scene.components.find(x => x.id === cid); return c ? terminalPoint(c, t) : null; }
};
