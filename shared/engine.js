/* ============================================================
   电学实验平台 · 电路求解与规则引擎（前后端共用）
   采用改进节点法（MNA）求解直流电阻网络：
   - 理想导线/闭合开关按节点合并
   - 电源 = 理想电压源 + 串联内阻
   - 电流表/电压表带真实内阻
   - 小灯泡按灯丝温度非线性迭代
   - 输出逐器材电压、电流、功率与电路诊断状态
   ============================================================ */

export const METER_RANGES = {
  ammeter: [0.6, 3],
  voltmeter: [3, 15]
};
export function pickMeterRange(type, raw) {
  const list = METER_RANGES[type] || [];
  const n = Number(raw);
  if (!list.length) return n;
  return list.reduce((best, cur) => Math.abs(cur - n) < Math.abs(best - n) ? cur : best, list[0]);
}

export const COMPONENT_TYPES = {
  battery:   { label: '电源',       terminals: ['−', '+'], defaults: { emf: 6, internalR: 0.5 } },
  switch:    { label: '开关',       terminals: ['A', 'B'], defaults: { closed: true } },
  resistor:  { label: '定值电阻',   terminals: ['−', '+'], defaults: { resistance: 10 } },
  rheostat:  { label: '滑动变阻器', terminals: ['A', 'B'], defaults: { resistance: 10, maxResistance: 20 } },
  ammeter:   { label: '电流表',     terminals: ['−', '+'], defaults: { range: 0.6, internalR: 0.01 } },
  voltmeter: { label: '电压表',     terminals: ['−', '+'], defaults: { range: 3, internalR: 100000 } },
  lamp:      { label: '小灯泡',     terminals: ['−', '+'], defaults: { ratedVoltage: 2.5, ratedCurrent: 0.3, burned: false } }
};

export const TYPE_ORDER = ['battery', 'switch', 'resistor', 'rheostat', 'ammeter', 'voltmeter', 'lamp'];

const clamp = (v, min, max, fallback) => {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
};

export function makeId(prefix = 'c') {
  return prefix + '_' + Math.random().toString(36).slice(2, 9);
}

export function defaultProps(type) {
  return { ...(COMPONENT_TYPES[type]?.defaults || {}) };
}

export function createComponent(type, x = 100, y = 100, props = {}) {
  if (!COMPONENT_TYPES[type]) throw new Error('未知器材类型: ' + type);
  return {
    id: makeId(type.slice(0, 3)),
    type,
    x: Math.round(Number(x) || 0),
    y: Math.round(Number(y) || 0),
    props: { ...defaultProps(type), ...props }
  };
}

export function normalizeProps(type, raw = {}) {
  const d = defaultProps(type);
  switch (type) {
    case 'battery':
      return { emf: clamp(raw.emf, 0, 24, d.emf), internalR: clamp(raw.internalR, 0.01, 10, d.internalR) };
    case 'switch':
      return { closed: raw.closed !== false };
    case 'resistor':
      return { resistance: clamp(raw.resistance, 0.1, 200, d.resistance) };
    case 'rheostat':
      return {
        maxResistance: clamp(raw.maxResistance, 1, 100, d.maxResistance),
        resistance: clamp(raw.resistance, 0, 100, d.resistance)
      };
    case 'ammeter':
      return { range: pickMeterRange('ammeter', raw.range ?? d.range), internalR: clamp(raw.internalR, 0.001, 1, d.internalR) };
    case 'voltmeter':
      return { range: pickMeterRange('voltmeter', raw.range ?? d.range), internalR: clamp(raw.internalR, 100, 1e7, d.internalR) };
    case 'lamp':
      return {
        ratedVoltage: clamp(raw.ratedVoltage, 0.5, 24, d.ratedVoltage),
        ratedCurrent: clamp(raw.ratedCurrent, 0.02, 5, d.ratedCurrent),
        burned: raw.burned === true
      };
    default:
      return d;
  }
}

export function normalizeScene(raw) {
  const input = raw && typeof raw === 'object' ? raw : {};
  const comps = [];
  const seen = new Set();
  for (const c of Array.isArray(input.components) ? input.components.slice(0, 80) : []) {
    if (!c || !COMPONENT_TYPES[c.type]) continue;
    const id = typeof c.id === 'string' && /^[A-Za-z0-9_\-]{1,40}$/.test(c.id) ? c.id : makeId(c.type.slice(0, 3));
    if (seen.has(id)) continue;
    seen.add(id);
    comps.push({
      id,
      type: c.type,
      x: clamp(c.x, 0, 1000, 100),
      y: clamp(c.y, 0, 620, 100),
      props: normalizeProps(c.type, c.props)
    });
  }
  const wires = [];
  const wireKeys = new Set();
  const termOf = (t) => (t === 'a' || t === 0 || t === '0' ? 'a' : t === 'b' || t === 1 || t === '1' ? 'b' : null);
  for (const w of Array.isArray(input.wires) ? input.wires.slice(0, 240) : []) {
    if (!w || !w.a || !w.b) continue;
    const c1 = seen.has(w.a.component), c2 = seen.has(w.b.component);
    const t1 = termOf(w.a.terminal), t2 = termOf(w.b.terminal);
    if (!c1 || !c2 || !t1 || !t2) continue;
    if (w.a.component === w.b.component && t1 === t2) continue;
    const k = [w.a.component + ':' + t1, w.b.component + ':' + t2].sort().join('|');
    if (wireKeys.has(k)) continue;
    wireKeys.add(k);
    const id = typeof w.id === 'string' && /^[A-Za-z0-9_\-]{1,40}$/.test(w.id) ? w.id : makeId('w');
    wires.push({ id, a: { component: w.a.component, terminal: t1 }, b: { component: w.b.component, terminal: t2 } });
  }
  return {
    version: 1,
    title: typeof input.title === 'string' ? input.title.slice(0, 60) : '',
    components: comps,
    wires
  };
}

export function cloneScene(scene) {
  return JSON.parse(JSON.stringify(scene));
}

export function createEmptyScene() {
  return { version: 1, title: '未命名实验', components: [], wires: [] };
}

/* ---------- 线性方程组求解：高斯消元（部分主元） ---------- */
function solveLinear(A, b) {
  const n = b.length;
  if (n === 0) return [];
  const M = A.map((row, i) => [...row, b[i]]);
  for (let col = 0; col < n; col++) {
    let pivot = col;
    for (let r = col + 1; r < n; r++) {
      if (Math.abs(M[r][col]) > Math.abs(M[pivot][col])) pivot = r;
    }
    if (Math.abs(M[pivot][col]) < 1e-12) return null;
    if (pivot !== col) [M[pivot], M[col]] = [M[col], M[pivot]];
    const p = M[col][col];
    for (let r = col + 1; r < n; r++) {
      const f = M[r][col] / p;
      if (f === 0) continue;
      for (let c = col; c <= n; c++) M[r][c] -= f * M[col][c];
    }
  }
  const x = new Array(n).fill(0);
  for (let i = n - 1; i >= 0; i--) {
    let s = M[i][n];
    for (let j = i + 1; j < n; j++) s -= M[i][j] * x[j];
    x[i] = s / M[i][i];
  }
  return x;
}

/* ---------- 并查集：导线与闭合开关合并节点 ---------- */
class UnionFind {
  constructor() { this.p = new Map(); }
  add(k) { if (!this.p.has(k)) this.p.set(k, k); }
  find(k) {
    if (!this.p.has(k)) this.p.set(k, k);
    let r = k;
    while (this.p.get(r) !== r) r = this.p.get(r);
    let cur = k;
    while (this.p.get(cur) !== r) { const n = this.p.get(cur); this.p.set(cur, r); cur = n; }
    return r;
  }
  union(a, b) {
    const ra = this.find(a), rb = this.find(b);
    if (ra !== rb) this.p.set(ra, rb);
  }
}

function lampEffectiveR(lamp, current) {
  const ratedR = lamp.props.ratedVoltage / lamp.props.ratedCurrent;
  const coldR = ratedR * 0.22;
  const ratio = Math.min(2.2, Math.abs(current) / lamp.props.ratedCurrent);
  return coldR + (ratedR - coldR) * Math.pow(ratio, 1.55);
}

function buildCircuit(scene, lampRs) {
  const comps = scene.components;
  const byId = new Map(comps.map(c => [c.id, c]));
  const uf = new UnionFind();
  for (const c of comps) for (const t of ['a', 'b']) uf.add(c.id + ':' + t);

  for (const w of scene.wires) uf.union(w.a.component + ':' + w.a.terminal, w.b.component + ':' + w.b.terminal);
  for (const c of comps) {
    if (c.type === 'switch' && c.props.closed) uf.union(c.id + ':a', c.id + ':b');
  }

  const rootOf = (c, t) => uf.find(c.id + ':' + t);
  const nodeIndex = new Map();
  const nodeRoots = [];
  const getNode = (root) => {
    if (!nodeIndex.has(root)) { nodeIndex.set(root, nodeRoots.length); nodeRoots.push(root); }
    return nodeIndex.get(root);
  };

  const batteries = comps.filter(c => c.type === 'battery');
  const resistors = []; // {comp, aNode, bNode, R, kind, label}
  const sources = [];   // {comp, posNode(internal), negNode, emf, internalNode, posTerminalNode}
  const shortedComps = new Map();
  const openComps = new Map();

  // 先把所有节点（包括导线合并后的）纳入
  for (const c of comps) for (const t of ['a', 'b']) getNode(rootOf(c, t));

  for (const c of comps) {
    if (c.type === 'switch') {
      if (!c.props.closed) {
        const aN = rootOf(c, 'a'), bN = rootOf(c, 'b');
        openComps.set(c.id, { aNode: getNode(aN), bNode: getNode(bN), reason: 'open-switch' });
      }
      continue;
    }
    if (c.type === 'lamp' && c.props.burned) {
      const aN = rootOf(c, 'a'), bN = rootOf(c, 'b');
      openComps.set(c.id, { aNode: getNode(aN), bNode: getNode(bN), reason: 'burned' });
      continue;
    }
    if (c.type === 'battery') {
      const negNode = getNode(rootOf(c, 'a'));
      const posTerminalNode = getNode(rootOf(c, 'b'));
      const internalKey = 'internal:' + c.id;
      const internalNode = getNode(internalKey);
      // 理想电压源在 internalNode 与 negNode 之间；内阻在 internalNode 与 posTerminalNode 之间
      sources.push({
        component: c,
        posNode: internalNode,
        negNode,
        emf: c.props.emf,
        posTerminalNode,
        internalNode,
        internalR: c.props.internalR,
        shorted: rootOf(c, 'a') === rootOf(c, 'b')
      });
      resistors.push({
        component: c, aNode: internalNode, bNode: posTerminalNode,
        R: c.props.internalR, kind: 'battery-internal'
      });
      continue;
    }
    const na = rootOf(c, 'a'), nb = rootOf(c, 'b');
    if (na === nb) {
      shortedComps.set(c.id, { node: getNode(na) });
      continue;
    }
    const aNode = getNode(na), bNode = getNode(nb);
    let R;
    if (c.type === 'resistor') R = c.props.resistance;
    else if (c.type === 'rheostat') R = Math.min(c.props.resistance, c.props.maxResistance);
    else if (c.type === 'ammeter') R = c.props.internalR;
    else if (c.type === 'voltmeter') R = c.props.internalR;
    else if (c.type === 'lamp') R = lampRs.get(c.id) ?? lampEffectiveR(c, 0);
    else continue;
    resistors.push({ component: c, aNode, bNode, R: Math.max(R, 1e-6), kind: c.type });
  }

  // 按连通岛分别选接地节点：每个岛优先电源负极，纯电阻岛取首节点
  // 这样悬空元件、孤立支路不会让整个方程变成奇异矩阵
  const nodeCount = nodeRoots.length;
  const adj = new Map();
  for (let n = 0; n < nodeCount; n++) adj.set(n, new Set());
  for (const r of resistors) { adj.get(r.aNode).add(r.bNode); adj.get(r.bNode).add(r.aNode); }
  for (const src of sources) { adj.get(src.posNode).add(src.negNode); adj.get(src.negNode).add(src.posNode); }
  const islandOf = new Array(nodeCount).fill(-1);
  const islands = [];
  for (let n = 0; n < nodeCount; n++) {
    if (islandOf[n] >= 0) continue;
    const idx = islands.length;
    const queue = [n];
    islandOf[n] = idx;
    const nodes = [];
    while (queue.length) {
      const cur = queue.pop();
      nodes.push(cur);
      for (const nb of adj.get(cur)) if (islandOf[nb] < 0) { islandOf[nb] = idx; queue.push(nb); }
    }
    islands.push(nodes);
  }
  const groundNodes = new Set();
  const groundRoots = [];
  for (const nodes of islands) {
    if (!nodes.length) continue;
    let pick = nodes[0];
    const src = sources.find(s => islandOf[s.negNode] === islandOf[nodes[0]]);
    if (src) pick = src.negNode;
    groundNodes.add(pick);
    groundRoots.push(nodeRoots[pick]);
  }
  const groundNode = groundNodes.size ? [...groundNodes][0] : null;
  const isGround = (n) => groundNodes.has(n);
  const unknownNodeCount = nodeCount - groundNodes.size;
  const totalUnknowns = unknownNodeCount + sources.length;
  const nodeVar = new Map();
  let vi = 0;
  for (let n = 0; n < nodeCount; n++) {
    if (groundNodes.has(n)) continue;
    nodeVar.set(n, vi++);
  }

  const A = Array.from({ length: totalUnknowns }, () => new Array(totalUnknowns).fill(0));
  const rhs = new Array(totalUnknowns).fill(0);

  const stampG = (n1, n2, G) => {
    if (n1 === n2) return;
    const i1 = isGround(n1) ? -1 : nodeVar.get(n1);
    const i2 = isGround(n2) ? -1 : nodeVar.get(n2);
    if (i1 !== undefined && i1 >= 0) A[i1][i1] += G;
    if (i2 !== undefined && i2 >= 0) A[i2][i2] += G;
    if (i1 >= 0 && i2 >= 0) { A[i1][i2] -= G; A[i2][i1] -= G; }
  };

  for (const r of resistors) stampG(r.aNode, r.bNode, 1 / r.R);

  sources.forEach((s, k) => {
    const varIdx = unknownNodeCount + k;
    const ip = isGround(s.posNode) ? -1 : nodeVar.get(s.posNode);
    const ineg = isGround(s.negNode) ? -1 : nodeVar.get(s.negNode);
    if (ip >= 0) { A[ip][varIdx] += 1; A[varIdx][ip] += 1; }
    if (ineg >= 0) { A[ineg][varIdx] -= 1; A[varIdx][ineg] -= 1; }
    rhs[varIdx] += s.emf; // V(pos) - V(neg) = emf
  });

  return { nodeRoots, nodeIndex, groundNode, groundNodes, groundRoots, nodeVar, totalUnknowns, A, rhs, resistors, sources, shortedComps, openComps, byId, rootOf };
}

function solveOnce(scene, lampRs) {
  const built = buildCircuit(scene, lampRs);
  const { totalUnknowns, A, rhs, nodeRoots, groundNode, nodeVar, resistors, sources, shortedComps, openComps } = built;
  let x = [];
  let singular = false;
  if (totalUnknowns > 0) {
    const sol = solveLinear(A, rhs);
    if (!sol) { singular = true; x = new Array(totalUnknowns).fill(0); }
    else x = sol;
  }
  const vNode = new Array(nodeRoots.length).fill(0);
  const grounds = built.groundNodes || new Set([groundNode]);
  for (let n = 0; n < nodeRoots.length; n++) {
    if (grounds.has(n)) vNode[n] = 0;
    else vNode[n] = x[nodeVar.get(n)] ?? 0;
  }
  const voltageOfRoot = (root) => {
    const idx = built.nodeIndex.get(root);
    return idx === undefined ? 0 : vNode[idx];
  };
  return { built, vNode, x, singular, voltageOfRoot };
}

export function solveScene(rawScene) {
  const scene = normalizeScene(rawScene);
  const t0 = (typeof performance !== 'undefined' ? performance.now() : Date.now());
  const comps = scene.components;
  const batteries = comps.filter(c => c.type === 'battery');
  const lamps = comps.filter(c => c.type === 'lamp' && !c.props.burned);

  // 初始灯丝电阻取冷态
  let lampRs = new Map(lamps.map(l => [l.id, lampEffectiveR(l, 0)]));
  let last = solveOnce(scene, lampRs);
  let iterations = 0;
  if (lamps.length && !last.singular) {
    for (let iter = 0; iter < 80; iter++) {
      iterations = iter + 1;
      let maxDelta = 0;
      const next = new Map(lampRs);
      for (const l of lamps) {
        const nA = last.built.rootOf(l, 'a'), nB = last.built.rootOf(l, 'b');
        const idxA = last.built.nodeIndex.get(nA), idxB = last.built.nodeIndex.get(nB);
        const U = (last.vNode[idxA] ?? 0) - (last.vNode[idxB] ?? 0);
        const Rold = lampRs.get(l.id);
        const I = U / Rold;
        const Rnew = lampEffectiveR(l, I);
        const damped = Rold + (Rnew - Rold) * 0.65;
        next.set(l.id, damped);
        maxDelta = Math.max(maxDelta, Math.abs(damped - Rold) / Math.max(Rold, 1e-6));
      }
      lampRs = next;
      last = solveOnce(scene, lampRs);
      if (last.singular || maxDelta < 1e-4) break;
    }
  }

  const { built, vNode, singular, voltageOfRoot } = last;
  const { nodeIndex, resistors, sources, shortedComps, openComps } = built;
  const V = (comp, term) => {
    const root = built.rootOf(comp, term);
    const idx = nodeIndex.get(root);
    return idx === undefined ? 0 : vNode[idx];
  };

  const resultMap = {};
  const compResults = [];
  const statuses = [];
  let maxCurrent = 0;

  const pushStatus = (level, code, message) => {
    if (!statuses.some(s => s.code === code && s.message === message)) statuses.push({ level, code, message });
  };

  const addResult = (comp, r) => {
    const entry = { id: comp.id, type: comp.type, label: COMPONENT_TYPES[comp.type].label, ...r };
    resultMap[comp.id] = entry;
    compResults.push(entry);
  };

  // 电源：先算每个电源输出
  const batteryEntries = [];
  for (const s of sources) {
    const c = s.component;
    const vNeg = vNode[s.negNode];
    const vInt = vNode[s.internalNode];
    const vPos = vNode[s.posTerminalNode];
    const rInt = s.internalR;
    const Iout = (vInt - vPos) / rInt; // 从正极流出到外电路
    const Uterm = vPos - vNeg;
    const Pout = Uterm * Iout;
    const Ptotal = s.emf * Iout;
    const Ploss = Iout * Iout * rInt;
    const Rext = Math.abs(Iout) > 1e-7 ? Math.abs(Uterm / Iout) : null;
    maxCurrent = Math.max(maxCurrent, Math.abs(Iout));
    const entry = {
      voltage: Uterm, emf: s.emf, current: Iout, currentAbs: Math.abs(Iout),
      power: Math.max(0, Pout), totalPower: Ptotal, internalLoss: Math.max(0, Ploss),
      internalR: rInt, externalR: Rext, shorted: s.shorted, signedCurrent: Iout
    };
    addResult(c, entry);
    batteryEntries.push({ comp: c, ...entry });
  }

  // 其他元件
  for (const c of comps) {
    if (c.type === 'battery') continue;
    const short = shortedComps.get(c.id);
    const open = openComps.get(c.id);
    if (c.type === 'switch') {
      const ua = V(c, 'a'), ub = V(c, 'b');
      if (open) {
        addResult(c, { voltage: ua - ub, current: 0, currentAbs: 0, power: 0, closed: false });
        pushStatus('info', 'switch-open', `开关「${shortLabel(c)}」处于断开状态`);
      } else {
        addResult(c, { voltage: 0, current: 0, currentAbs: 0, power: 0, closed: true });
      }
      continue;
    }
    if (c.type === 'lamp' && c.props.burned) {
      addResult(c, { voltage: V(c, 'a') - V(c, 'b'), current: 0, currentAbs: 0, power: 0, resistance: null, burned: true });
      pushStatus('danger', 'lamp-burned', `小灯泡「${shortLabel(c)}」灯丝已烧断，电路处于断路状态`);
      continue;
    }
    if (short) {
      addResult(c, { voltage: 0, current: 0, currentAbs: 0, power: 0, shorted: true, resistance: c.type === 'resistor' ? c.props.resistance : null });
      if (c.type === 'lamp') pushStatus('warn', 'lamp-shorted', `小灯泡「${shortLabel(c)}」被导线短接，实际不工作`);
      continue;
    }
    const ua = V(c, 'a'), ub = V(c, 'b');
    const U = ua - ub;
    if (c.type === 'resistor') {
      const R = c.props.resistance;
      const I = U / R;
      addResult(c, { voltage: U, current: I, currentAbs: Math.abs(I), power: U * U / R, resistance: R });
    } else if (c.type === 'rheostat') {
      const R = Math.min(c.props.resistance, c.props.maxResistance);
      const I = U / R;
      addResult(c, { voltage: U, current: I, currentAbs: Math.abs(I), power: R > 0 ? U * U / R : 0, resistance: R });
      if (R <= 1e-9 && Math.abs(U) > 1e-6) pushStatus('warn', 'rheostat-zero', `滑动变阻器「${shortLabel(c)}」接入阻值为 0，相当于导线`);
    } else if (c.type === 'ammeter') {
      const R = c.props.internalR;
      const rawI = (ub - ua) / R; // 电流从“+”接线柱流入为正
      const reading = Math.abs(rawI);
      const reversed = rawI < -1e-5 && reading > 1e-4;
      const over = reading > c.props.range + 1e-9;
      maxCurrent = Math.max(maxCurrent, reading);
      addResult(c, {
        voltage: U, current: rawI, currentAbs: reading, reading, range: c.props.range,
        power: U * U / R, internalR: R, reversed, overRange: over
      });
      if (over) pushStatus('danger', 'ammeter-overrange', `电流表「${shortLabel(c)}」读数 ${fmt(reading, 3)} A 超过量程 ${c.props.range} A`);
      if (reversed) pushStatus('warn', 'ammeter-reversed', `电流表「${shortLabel(c)}」正负接线柱反接，指针反偏`);
    } else if (c.type === 'voltmeter') {
      const R = c.props.internalR;
      const rawU = ub - ua; // 电压表 + 接线柱对 − 接线柱
      const reading = Math.abs(rawU);
      const reversed = rawU < -1e-4 && reading > 1e-3;
      const over = reading > c.props.range + 1e-9;
      addResult(c, {
        voltage: rawU, current: rawU / R, currentAbs: Math.abs(rawU / R), reading,
        range: c.props.range, power: rawU * rawU / R, internalR: R, reversed, overRange: over
      });
      if (over) pushStatus('danger', 'voltmeter-overrange', `电压表「${shortLabel(c)}」读数 ${fmt(reading, 2)} V 超过量程 ${c.props.range} V`);
      if (reversed) pushStatus('warn', 'voltmeter-reversed', `电压表「${shortLabel(c)}」正负接线柱反接，指针反偏`);
    } else if (c.type === 'lamp') {
      const R = lampRs.get(c.id) ?? lampEffectiveR(c, 0);
      const I = U / R;
      const P = U * U / R;
      const ratedP = c.props.ratedVoltage * c.props.ratedCurrent;
      const over = Math.abs(U) > c.props.ratedVoltage * 1.08 || Math.abs(I) > c.props.ratedCurrent * 1.08 || P > ratedP * 1.12;
      addResult(c, {
        voltage: U, current: I, currentAbs: Math.abs(I), power: P, resistance: R,
        ratedVoltage: c.props.ratedVoltage, ratedCurrent: c.props.ratedCurrent, ratedPower: ratedP,
        overRated: over, brightness: Math.min(1, Math.abs(P) / ratedP), burned: false
      });
      if (over) pushStatus('warn', 'lamp-overrated', `小灯泡「${shortLabel(c)}」实际功率 ${fmt(P, 2)} W 超过额定功率 ${fmt(ratedP, 2)} W，有烧坏风险`);
    }
  }

  // 电路总体状态判断
  if (batteries.length === 0) {
    pushStatus('info', 'no-battery', '尚未接入电源');
  } else if (singular) {
    pushStatus('danger', 'solver-error', '电路方程无解，请检查是否存在电源直接并联冲突');
  } else {
    const anyBatteryShorted = batteryEntries.some(b => b.shorted);
    if (anyBatteryShorted) pushStatus('danger', 'short-wire', '电源两端被导线直接短接，发生短路，电源和导线会迅速发热');
    const maxBatteryI = Math.max(...batteryEntries.map(b => Math.abs(b.current)), 0);
    const minExtR = Math.min(...batteryEntries.map(b => b.externalR === null ? Infinity : Math.abs(b.externalR)));
    if (!anyBatteryShorted && maxBatteryI > 1e-4 && (maxBatteryI > 12 || (minExtR < 0.6 && maxBatteryI > 2))) {
      pushStatus('danger', 'short-ext', `外电路电阻仅 ${fmt(minExtR, 2)} Ω，电流达到 ${fmt(maxBatteryI, 2)} A，属于短路或严重过载`);
    }
    const allCurrentZero = batteryEntries.every(b => Math.abs(b.current) < 1e-7);
    if (allCurrentZero) {
      const hasOpenSwitch = comps.some(c => c.type === 'switch' && !c.props.closed);
      const hasBurned = comps.some(c => c.type === 'lamp' && c.props.burned);
      if (!hasOpenSwitch && !hasBurned) pushStatus('warn', 'open-circuit', '电路未形成闭合回路，电流为 0');
    }
    // 仅有一个电源时补充总功率信息
  }

  const hasDanger = statuses.some(s => s.level === 'danger');
  const hasWarn = statuses.some(s => s.level === 'warn');
  const allCurrentZero = batteries.length > 0 && batteryEntries.every(b => Math.abs(b.current) < 1e-7);
  let state = 'ok';
  let stateText = '电路闭合，工作正常';
  if (batteries.length === 0) { state = 'idle'; stateText = '未接入电源'; }
  else if (singular) { state = 'error'; stateText = '电路方程无解'; }
  else if (hasDanger) { state = 'danger'; stateText = statuses.find(s => s.level === 'danger').message; }
  else if (allCurrentZero) { state = 'open'; stateText = statuses.find(s => s.level === 'warn' && /断路|断开|烧断/.test(s.message))?.message || '电路断路，电流为 0'; }
  else if (hasWarn) { state = 'warn'; stateText = statuses.find(s => s.level === 'warn').message; }

  const firstBattery = batteryEntries[0] || null;
  const mainCurrent = firstBattery ? Math.abs(firstBattery.current) : 0;
  const mainVoltage = firstBattery ? firstBattery.voltage : 0;
  const totalPower = batteryEntries.reduce((sum, b) => sum + Math.abs(b.totalPower || 0), 0);
  // 针对常见“单电源 + 电阻/灯泡”读数，便于课堂大屏显示
  const ammeters = compResults.filter(r => r.type === 'ammeter');
  const voltmeters = compResults.filter(r => r.type === 'voltmeter');
  const lampsRes = compResults.filter(r => r.type === 'lamp');

  const elapsed = (typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0;
  return {
    ok: !singular,
    state,
    stateText,
    statuses,
    components: resultMap,
    compResults,
    lamps: lampsRes,
    ammeters,
    voltmeters,
    batteries: batteryEntries,
    main: {
      voltage: mainVoltage,
      current: mainCurrent,
      power: totalPower,
      externalResistance: firstBattery ? firstBattery.externalR : null
    },
    stats: {
      maxCurrent: Math.max(maxCurrent, mainCurrent),
      maxPower: totalPower,
      componentCount: comps.length,
      wireCount: scene.wires.length,
      lampIterations: iterations
    },
    solverTimeMs: Math.round(elapsed * 100) / 100
  };
}

function shortLabel(c) {
  const m = String(c.id).match(/(\d+)$/);
  if (m) return '#' + m[1];
  const cleaned = String(c.id).replace(/^[a-z]+_/, '');
  return cleaned.length > 4 ? cleaned.slice(-4) : cleaned;
}

export function fmt(value, digits = 2) {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  const abs = Math.abs(value);
  if (abs !== 0 && abs < 0.001) return value.toExponential(2);
  return Number(value).toFixed(digits).replace(/\.?0+$/, m => m.includes('.') ? '' : m);
}

/* ============================================================
   预置实验方案（真实连线坐标，可直接求解）
   ============================================================ */
function wire(id, c1, t1, c2, t2) {
  return { id, a: { component: c1, terminal: t1 }, b: { component: c2, terminal: t2 } };
}

export const PRESETS = [
  {
    id: 'series',
    title: '串联电路：电流与电压规律',
    description: '6V 电源串联两只定值电阻，电流表测干路电流，电压表测 R₁ 两端电压。',
    scene: {
      version: 1, title: '串联电路：电流与电压规律',
      components: [
        { id: 'bat1', type: 'battery', x: 160, y: 150, props: { emf: 6, internalR: 0.5 } },
        { id: 'sw1', type: 'switch', x: 410, y: 150, props: { closed: true } },
        { id: 'r1', type: 'resistor', x: 660, y: 150, props: { resistance: 10 } },
        { id: 'r2', type: 'resistor', x: 410, y: 430, props: { resistance: 20 } },
        { id: 'amp1', type: 'ammeter', x: 660, y: 430, props: { range: 0.6, internalR: 0.01 } },
        { id: 'volt1', type: 'voltmeter', x: 850, y: 290, props: { range: 3, internalR: 100000 } }
      ],
      wires: [
        wire('w1', 'bat1', 'b', 'sw1', 'a'),
        wire('w2', 'sw1', 'b', 'r1', 'a'),
        wire('w3', 'r1', 'b', 'amp1', 'b'),
        wire('w4', 'amp1', 'a', 'r2', 'b'),
        wire('w5', 'r2', 'a', 'bat1', 'a'),
        wire('w6', 'r1', 'a', 'volt1', 'b'),
        wire('w7', 'r1', 'b', 'volt1', 'a')
      ]
    }
  },
  {
    id: 'parallel',
    title: '并联电路：干路与支路电流',
    description: '两只电阻并联，电流表测干路电流，观察并联总电阻与支路电流分配。',
    scene: {
      version: 1, title: '并联电路：干路与支路电流',
      components: [
        { id: 'bat1', type: 'battery', x: 150, y: 290, props: { emf: 6, internalR: 0.5 } },
        { id: 'sw1', type: 'switch', x: 350, y: 290, props: { closed: true } },
        { id: 'amp1', type: 'ammeter', x: 550, y: 290, props: { range: 3, internalR: 0.01 } },
        { id: 'r1', type: 'resistor', x: 760, y: 140, props: { resistance: 10 } },
        { id: 'r2', type: 'resistor', x: 760, y: 440, props: { resistance: 20 } }
      ],
      wires: [
        wire('w1', 'bat1', 'b', 'sw1', 'a'),
        wire('w2', 'sw1', 'b', 'amp1', 'b'),
        wire('w3', 'amp1', 'a', 'r1', 'a'),
        wire('w4', 'amp1', 'a', 'r2', 'a'),
        wire('w5', 'r1', 'b', 'r2', 'b'),
        wire('w6', 'r2', 'b', 'bat1', 'a')
      ]
    }
  },
  {
    id: 'ohm',
    title: '欧姆定律：伏安法测电阻',
    description: '滑动变阻器与待测电阻串联，电压表并联在待测电阻两端，移动滑片改变电压和电流。',
    scene: {
      version: 1, title: '欧姆定律：伏安法测电阻',
      components: [
        { id: 'bat1', type: 'battery', x: 150, y: 160, props: { emf: 4.5, internalR: 0.5 } },
        { id: 'sw1', type: 'switch', x: 360, y: 160, props: { closed: true } },
        { id: 'rhe1', type: 'rheostat', x: 580, y: 160, props: { resistance: 10, maxResistance: 20 } },
        { id: 'rx', type: 'resistor', x: 580, y: 440, props: { resistance: 10 } },
        { id: 'amp1', type: 'ammeter', x: 790, y: 300, props: { range: 0.6, internalR: 0.01 } },
        { id: 'volt1', type: 'voltmeter', x: 850, y: 440, props: { range: 3, internalR: 100000 } }
      ],
      wires: [
        wire('w1', 'bat1', 'b', 'sw1', 'a'),
        wire('w2', 'sw1', 'b', 'rhe1', 'a'),
        wire('w3', 'rhe1', 'b', 'amp1', 'b'),
        wire('w4', 'amp1', 'a', 'rx', 'a'),
        wire('w5', 'rx', 'b', 'bat1', 'a'),
        wire('w6', 'rx', 'a', 'volt1', 'b'),
        wire('w7', 'rx', 'b', 'volt1', 'a')
      ]
    }
  },
  {
    id: 'power',
    title: '电功率：测量小灯泡功率',
    description: '小灯泡额定 2.5V 0.3A，滑动变阻器分压，电压表并联灯泡，电流表串联测电流。',
    scene: {
      version: 1, title: '电功率：测量小灯泡功率',
      components: [
        { id: 'bat1', type: 'battery', x: 140, y: 170, props: { emf: 3, internalR: 0.3 } },
        { id: 'sw1', type: 'switch', x: 320, y: 170, props: { closed: true } },
        { id: 'rhe1', type: 'rheostat', x: 500, y: 170, props: { resistance: 6, maxResistance: 20 } },
        { id: 'amp1', type: 'ammeter', x: 690, y: 170, props: { range: 0.6, internalR: 0.01 } },
        { id: 'lamp1', type: 'lamp', x: 500, y: 440, props: { ratedVoltage: 2.5, ratedCurrent: 0.3, burned: false } },
        { id: 'volt1', type: 'voltmeter', x: 820, y: 440, props: { range: 3, internalR: 100000 } }
      ],
      wires: [
        wire('w1', 'bat1', 'b', 'sw1', 'a'),
        wire('w2', 'sw1', 'b', 'rhe1', 'a'),
        wire('w3', 'rhe1', 'b', 'amp1', 'b'),
        wire('w4', 'amp1', 'a', 'lamp1', 'a'),
        wire('w5', 'lamp1', 'b', 'bat1', 'a'),
        wire('w6', 'lamp1', 'a', 'volt1', 'b'),
        wire('w7', 'lamp1', 'b', 'volt1', 'a')
      ]
    }
  },
  {
    id: 'fault',
    title: '电路故障分析：断路与短路',
    description: '包含开关、灯泡和定值电阻的基础电路，可断开开关或直接短接元件，观察电表示数变化。',
    scene: {
      version: 1, title: '电路故障分析：断路与短路',
      components: [
        { id: 'bat1', type: 'battery', x: 150, y: 180, props: { emf: 4.5, internalR: 0.5 } },
        { id: 'sw1', type: 'switch', x: 360, y: 180, props: { closed: true } },
        { id: 'lamp1', type: 'lamp', x: 580, y: 180, props: { ratedVoltage: 2.5, ratedCurrent: 0.3, burned: false } },
        { id: 'r1', type: 'resistor', x: 580, y: 430, props: { resistance: 10 } },
        { id: 'amp1', type: 'ammeter', x: 810, y: 300, props: { range: 0.6, internalR: 0.01 } },
        { id: 'volt1', type: 'voltmeter', x: 850, y: 450, props: { range: 3, internalR: 100000 } }
      ],
      wires: [
        wire('w1', 'bat1', 'b', 'sw1', 'a'),
        wire('w2', 'sw1', 'b', 'lamp1', 'a'),
        wire('w3', 'lamp1', 'b', 'amp1', 'b'),
        wire('w4', 'amp1', 'a', 'r1', 'a'),
        wire('w5', 'r1', 'b', 'bat1', 'a'),
        wire('w6', 'r1', 'a', 'volt1', 'b'),
        wire('w7', 'r1', 'b', 'volt1', 'a')
      ]
    }
  }
];

export function getPreset(id) {
  const p = PRESETS.find(x => x.id === id);
  return p ? { ...p, scene: normalizeScene(JSON.parse(JSON.stringify(p.scene))) } : null;
}

/* 常用组件参数的可编辑范围，前端与后端共用 */
export const PROP_LIMITS = {
  battery: {
    emf: { min: 0, max: 24, step: 0.5, unit: 'V', label: '电源电压' },
    internalR: { min: 0.01, max: 10, step: 0.01, unit: 'Ω', label: '电源内阻' }
  },
  resistor: { resistance: { min: 0.1, max: 200, step: 0.5, unit: 'Ω', label: '阻值' } },
  rheostat: {
    resistance: { min: 0, max: 100, step: 0.5, unit: 'Ω', label: '接入阻值' },
    maxResistance: { min: 1, max: 100, step: 1, unit: 'Ω', label: '最大阻值' }
  },
  ammeter: {},
  voltmeter: {},
  lamp: {
    ratedVoltage: { min: 0.5, max: 24, step: 0.1, unit: 'V', label: '额定电压' },
    ratedCurrent: { min: 0.02, max: 5, step: 0.02, unit: 'A', label: '额定电流' }
  }
};
