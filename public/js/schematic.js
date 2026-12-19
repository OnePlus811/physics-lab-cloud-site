/* 电路图（原理图）生成：按初三物理教材的串并联画法绘制
   1. 导线并成节点 → 元件为边，得到电路拓扑
   2. 以电源两端为端口，对网络做“串联/并联”归约（SP 分解）
   3. 串联：元件水平排成一串；并联：支路上下叠放，两端用竖直导线汇合
   4. 电流方向箭头 + 节点分支点，绝不出现斜线、重叠、乱分叉 */

class UF {
  constructor() { this.p = new Map(); }
  add(k) { if (!this.p.has(k)) this.p.set(k, k); }
  find(k) { this.add(k); let r = k; while (this.p.get(r) !== r) r = this.p.get(r); let c = k; while (this.p.get(c) !== c) { const n = this.p.get(c); this.p.set(c, r); c = n; } return r; }
  union(a, b) { const ra = this.find(a), rb = this.find(b); if (ra !== rb) this.p.set(ra, rb); }
}
const termKey = (c, t) => c.id + ':' + t;

/* 元件内部电流（a→b 为正） */
function elementCurrent(comp, res) {
  if (!res) return 0;
  const cur = Number(res.current);
  if (!Number.isFinite(cur)) return 0;
  if (comp.type === 'ammeter' || comp.type === 'voltmeter') return -cur;
  return cur;
}
function portFlow(comp, term, result) {
  if (comp.type === 'switch') return 0;
  if (comp.type === 'lamp' && comp.props.burned) return 0;
  const cur = elementCurrent(comp, result?.components?.[comp.id]);
  return term === 'b' ? cur : -cur;
}

/* 导线合节点后的电路图模型 */
function buildCircuit(scene, result) {
  const uf = new UF();
  for (const c of scene.components) for (const t of ['a', 'b']) uf.add(termKey(c, t));
  for (const w of scene.wires) uf.union(termKey({ id: w.a.component }, w.a.terminal), termKey({ id: w.b.component }, w.b.terminal));
  const nodeMap = new Map(); const nodes = [];
  const nodeOf = (id, term) => {
    const root = uf.find(termKey({ id }, term));
    if (!nodeMap.has(root)) { nodeMap.set(root, nodes.length); nodes.push({ id: nodes.length }); }
    return nodeMap.get(root);
  };
  for (const c of scene.components) for (const t of ['a', 'b']) nodeOf(c.id, t);
  const inj = new Array(nodes.length).fill(0);
  for (const c of scene.components) {
    if (c.type === 'switch') continue;
    for (const t of ['a', 'b']) inj[nodeOf(c.id, t)] += portFlow(c, t, result);
  }
  const edges = [];
  for (const c of scene.components) {
    if (c.type === 'lamp' && c.props.burned) continue;
    const a = nodeOf(c.id, 'a'), b = nodeOf(c.id, 'b');
    if (a === b) continue;                       // 被导线短接的元件不画进原理图
    let cur = elementCurrent(c, result?.components?.[c.id]);
    if (c.type === 'switch') cur = c.props.closed ? inj[a] : 0;
    edges.push({ id: c.id, comp: c, a, b, flow: cur || 0 });
  }
  return { nodes, edges };
}

/* ---------------- 串并联归约（SP 分解） ---------------- */
function spDecompose(edges, tA, tB) {
  // 工作边：{ u, v, tree }，tree 方向约定：从 u 画到 v
  let list = edges.map(e => ({ u: e.a, v: e.b, tree: { type: 'leaf', edge: e } }));
  const rev = (tree) => ({ type: 'rev', child: tree });

  let guard = 0;
  while (list.length > 1 && guard++ < 2000) {
    let merged = false;

    // 1) 并联：两端点相同的两条边
    outer: for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        const A = list[i], B = list[j];
        const same = A.u === B.u && A.v === B.v;
        const flip = A.u === B.v && A.v === B.u;
        if (!same && !flip) continue;
        const tB2 = flip ? rev(B.tree) : B.tree;
        const tree = { type: 'parallel', children: [A.tree, tB2] };
        list = list.filter((_, k) => k !== i && k !== j);
        list.push({ u: A.u, v: A.v, tree });
        merged = true;
        break outer;
      }
    }
    if (merged) continue;

    // 2) 串联：非端点上度数为 2 的顶点
    const deg = new Map();
    for (const e of list) { deg.set(e.u, (deg.get(e.u) || 0) + 1); deg.set(e.v, (deg.get(e.v) || 0) + 1); }
    for (const [v, d] of deg) {
      if (d !== 2 || v === tA || v === tB) continue;
      const inc = list.filter(e => e.u === v || e.v === v);
      if (inc.length !== 2) continue;
      const E1 = inc[0], E2 = inc[1];
      // E1 从 u1 画到 v，E2 从 v 画到 w
      let t1 = E1.v === v ? E1.tree : rev(E1.tree);
      const u1 = E1.v === v ? E1.u : E1.v;
      let t2 = E2.u === v ? E2.tree : rev(E2.tree);
      const w2 = E2.u === v ? E2.v : E2.u;
      if (u1 === w2) { // 自环，忽略
        list = list.filter(e => e !== E1 && e !== E2);
        merged = true; break;
      }
      const tree = { type: 'series', children: [t1, t2] };
      list = list.filter(e => e !== E1 && e !== E2);
      list.push({ u: u1, v: w2, tree });
      merged = true;
      break;
    }
  }
  if (list.length !== 1) return null;
  const root = list[0];
  // 根边方向对齐到从 tA 画到 tB
  const tree = root.u === tA && root.v === tB ? root.tree : rev(root.tree);
  return tree;
}

/* ---------------- 布局尺寸 ---------------- */
const LEAF_W = 88, LEAF_H = 58, SERIES_GAP = 16, PAR_GAP = 18, RAIL_PAD = 22;

function measure(t) {
  if (t.type === 'rev') return measure(t.child);
  if (t.type === 'leaf') {
    const vertical = false;
    return { w: LEAF_W, h: LEAF_H };
  }
  if (t.type === 'series') {
    const kids = t.children.map(measure);
    return { w: kids.reduce((s, k) => s + k.w, 0) + SERIES_GAP * (kids.length - 1), h: Math.max(...kids.map(k => k.h)) };
  }
  const kids = t.children.map(measure);
  return { w: Math.max(...kids.map(k => k.w)) + RAIL_PAD * 2, h: kids.reduce((s, k) => s + k.h, 0) + PAR_GAP * (kids.length - 1) };
}

/* ---------------- 符号 ---------------- */
const esc = (s) => String(s).replace(/[&<>]/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[m]));

function labelOf(e) {
  const c = e.comp;
  switch (c.type) {
    case 'battery': return `${c.props.emf}V`;
    case 'resistor': return `${c.props.resistance}Ω`;
    case 'rheostat': return `${Math.min(c.props.resistance, c.props.maxResistance)}Ω`;
    case 'lamp': return `${c.props.ratedVoltage}V ${c.props.ratedCurrent}A`;
    case 'switch': return c.props.closed ? '闭合' : '断开';
    case 'ammeter': return `${c.props.range}A`;
    default: return `${c.props.range}V`;
  }
}

function symbolSvg(e, L, flow) {
  const c = e.comp, stroke = 'var(--sc-line)';
  const s = [];
  const half = L / 2;
  switch (c.type) {
    case 'battery': {
      // 左短（负）右长（正）：长线在右侧
      s.push(`<path d="M${-half} 0H-9M9 0h${half - 9}" stroke="${stroke}" stroke-width="1.6"/>`);
      s.push(`<path d="M-9 -12v24M-2 -7v14M3 -12v24M10 -7v14" stroke="${stroke}" stroke-width="1.9"/>`);
      s.push(`<text x="-13" y="-15" font-size="9" font-family="monospace" fill="var(--sc-dim)">−</text>`);
      s.push(`<text x="12" y="-15" font-size="9" font-family="monospace" fill="var(--sc-dim)">＋</text>`);
      break;
    }
    case 'switch': {
      s.push(`<path d="M${-half} 0H-12M12 0h${half - 12}" stroke="${stroke}" stroke-width="1.6"/>`);
      s.push(`<circle cx="-12" cy="0" r="2.8" fill="var(--sc-line)"/><circle cx="12" cy="0" r="2.8" fill="var(--sc-line)"/>`);
      if (c.props.closed) s.push(`<path d="M-12 0H12" stroke="${stroke}" stroke-width="1.8"/>`);
      else s.push(`<path d="M-12 0L11 -10" stroke="${stroke}" stroke-width="1.8"/>`);
      break;
    }
    case 'resistor':
      s.push(`<path d="M${-half} 0H-15M15 0h${half - 15}" stroke="${stroke}" stroke-width="1.6"/>`);
      s.push(`<rect x="-15" y="-7" width="30" height="14" fill="none" stroke="${stroke}" stroke-width="1.9"/>`);
      break;
    case 'rheostat':
      s.push(`<path d="M${-half} 0H-17M17 0h${half - 17}" stroke="${stroke}" stroke-width="1.6"/>`);
      s.push(`<rect x="-17" y="-6" width="34" height="12" fill="none" stroke="${stroke}" stroke-width="1.9"/>`);
      s.push(`<path d="M13 -16V-6M13 -16H4" stroke="${stroke}" stroke-width="1.5" marker-end="url(#scArrow)"/>`);
      break;
    case 'lamp':
      s.push(`<path d="M${-half} 0H-11M11 0h${half - 11}" stroke="${stroke}" stroke-width="1.6"/>`);
      s.push(`<circle cx="0" cy="0" r="11" fill="none" stroke="${stroke}" stroke-width="1.9"/>`);
      s.push(`<path d="M-7.8 -7.8L7.8 7.8M7.8 -7.8L-7.8 7.8" stroke="${stroke}" stroke-width="1.6"/>`);
      break;
    case 'ammeter':
    case 'voltmeter':
      s.push(`<path d="M${-half} 0H-13M13 0h${half - 13}" stroke="${stroke}" stroke-width="1.6"/>`);
      s.push(`<circle cx="0" cy="0" r="13" fill="var(--sc-bg)" stroke="${stroke}" stroke-width="1.9"/>`);
      s.push(`<text x="0" y="4.5" text-anchor="middle" font-size="12.5" font-family="monospace" font-weight="600" fill="${stroke}">${c.type === 'ammeter' ? 'A' : 'V'}</text>`);
      break;
  }
  return s.join('');
}

/* 单个元件（水平放置，左端在 x，垂直中心 y） */
function drawLeaf(e, flow, x, y) {
  const L = 62;
  const cx = x + LEAF_W / 2;
  const left = cx - L / 2, right = cx + L / 2;
  let out = '';
  // 两侧引脚导线
  out += `<path d="M${x} ${y}H${left}M${right} ${y}H${x + LEAF_W}" stroke="var(--sc-line)" stroke-width="1.6"/>`;
  // 电流箭头（左侧引线上）
  if (Math.abs(flow) > 1e-4) {
    const ax = x + (left - x) / 2;
    out += `<g transform="translate(${ax},${y}) rotate(${flow >= 0 ? 0 : 180})"><path d="M6 0l-7 -4.2v8.4z" fill="var(--sc-flow)"/></g>`;
    out += `<text x="${cx}" y="${y + 27}" text-anchor="middle" font-size="9" font-family="monospace" fill="var(--sc-flow)">${Math.abs(flow).toFixed(3)}A</text>`;
  }
  out += `<g transform="translate(${cx},${y})">${symbolSvg(e, L, flow)}</g>`;
  // 额定值标注
  const ly = (e.comp && e.comp.type === 'rheostat') ? y - 28 : y - 16;
  out += `<text x="${cx}" y="${ly}" text-anchor="middle" font-size="10" font-family="monospace" fill="var(--sc-dim)">${esc(labelOf(e))}</text>`;
  return out;
}

/* 递归绘制：树占据 [x,x+w]×[y,y+h]，左右端口位于 (x, y+h/2) 与 (x+w, y+h/2) */
function drawTree(t, x, y, w, h, flipFlow = false) {
  const mid = y + h / 2;
  if (t.type === 'rev') {
    // 反向：串联倒序，流量取反
    if (t.child.type === 'series') return drawTree({ ...t.child, children: t.child.children.slice().reverse() }, x, y, w, h, !flipFlow);
    if (t.child.type === 'parallel') return drawTree({ ...t.child, children: t.child.children.slice().reverse() }, x, y, w, h, flipFlow);
    return drawTree(t.child, x, y, w, h, !flipFlow);
  }
  if (t.type === 'leaf') {
    const f = flipFlow ? -t.edge.flow : t.edge.flow;
    return drawLeaf(t.edge, f, x, mid);
  }
  if (t.type === 'series') {
    const kids = t.children;
    const sizes = kids.map(measure);
    let cur = x;
    let out = '';
    for (let i = 0; i < kids.length; i++) {
      const s = sizes[i];
      const ky = mid - s.h / 2;
      out += drawTree(kids[i], cur, ky, s.w, s.h, flipFlow);
      cur += s.w;
      if (i < kids.length - 1) {
        // 串联连接线
        out += `<path d="M${cur} ${mid}H${cur + SERIES_GAP}" stroke="var(--sc-line)" stroke-width="1.6"/>`;
        cur += SERIES_GAP;
      }
    }
    return out;
  }
  // parallel：支路上下排列，两侧竖直汇流排
  const kids = t.children;
  const sizes = kids.map(measure);
  const totalH = sizes.reduce((s, k) => s + k.h, 0) + PAR_GAP * (kids.length - 1);
  const railL = x + 12, railR = x + w - 12;
  const topY = mid - totalH / 2;
  let topMid = null, bottomMid = null;
  let out = '';
  // 左侧端口到汇流排
  out += `<path d="M${x} ${mid}H${railL}" stroke="var(--sc-line)" stroke-width="1.6"/>`;
  let curY = topY;
  for (let i = 0; i < kids.length; i++) {
    const s = sizes[i];
    const rowMid = curY + s.h / 2;
    if (i === 0) topMid = rowMid;
    if (i === kids.length - 1) bottomMid = rowMid;
    const innerX = railL + 10;
    const innerW = railR - railL - 20;
    const kx = innerX + (innerW - s.w) / 2;
    out += `<path d="M${railL} ${rowMid}H${kx}M${kx + s.w} ${rowMid}H${railR}" stroke="var(--sc-line)" stroke-width="1.6"/>`;
    out += drawTree(kids[i], kx, curY, s.w, s.h, flipFlow);
    curY += s.h + PAR_GAP;
  }
  // 左右竖直汇流排
  out += `<path d="M${railL} ${topMid}V${bottomMid}M${railR} ${topMid}V${bottomMid}" stroke="var(--sc-line)" stroke-width="1.8"/>`;
  out += `<path d="M${railR} ${mid}H${x + w}" stroke="var(--sc-line)" stroke-width="1.6"/>`;
  // 分支/汇合节点（实心圆点）：只在 T 形汇合处，拐角不点
  out += `<circle cx="${railL}" cy="${mid}" r="3.4" fill="var(--sc-flow)"/><circle cx="${railR}" cy="${mid}" r="3.4" fill="var(--sc-flow)"/>`;
  let ry = topY;
  for (let i = 0; i < kids.length; i++) {
    const rowMid = ry + sizes[i].h / 2;
    if (i > 0 && i < kids.length - 1) {
      out += `<circle cx="${railL}" cy="${rowMid}" r="3.4" fill="var(--sc-flow)"/><circle cx="${railR}" cy="${rowMid}" r="3.4" fill="var(--sc-flow)"/>`;
    }
    ry += sizes[i].h + PAR_GAP;
  }
  return out;
}

/* 电源符号（画在回路外侧导线上） */
function drawBatteryEdge(e, flow, cx, cy) {
  const L = 62;
  const left = cx - L / 2, right = cx + L / 2;
  let out = `<g transform="translate(${cx},${cy})">${symbolSvg(e, L, flow)}</g>`;
  out += `<text x="${cx}" y="${cy + 26}" text-anchor="middle" font-size="10" font-family="monospace" fill="var(--sc-dim)">${esc(labelOf(e))}</text>`;
  if (Math.abs(flow) > 1e-4) {
    // 箭头放在电源左侧引线上：电流由 + 极流出（正方向为 b→a 绕外电路，这里 flow 以 a→b 计）
    const ax = cx - L / 2 - 22;
    out += `<g transform="translate(${ax},${cy}) rotate(${flow >= 0 ? 0 : 180})"><path d="M6 0l-7 -4.2v8.4z" fill="var(--sc-flow)"/></g>`;
    out += `<text x="${cx}" y="${cy - 30}" text-anchor="middle" font-size="9" font-family="monospace" fill="var(--sc-flow)">${Math.abs(flow).toFixed(3)}A</text>`;
  }
  return out;
}

/* 主渲染 */
export function renderSchematic(scene, result, variant = 'loop') {
  const circ = buildCircuit(scene, result);
  const batIdx = circ.edges.findIndex(e => e.comp.type === 'battery');
  if (batIdx < 0) return emptySvg('电路里没有电源，无法画原理图。');
  const bat = circ.edges[batIdx];
  const others = circ.edges.filter((_, i) => i !== batIdx);

  // 以电源两端为端口做串并联分解；外围只含电阻/灯/表等
  let tree = others.length ? spDecompose(others, bat.a, bat.b) : null;
  // 非串并联（如电桥）退回：按度数画成梳状也不画斜线，这里给提示
  if (!tree && others.length) return fallbackSvg(others, bat);

  const size = tree ? measure(tree) : { w: 0, h: 0 };
  const padX = 70, padTop = 58, padBottom = 92;
  const netX = padX, netY = padTop;
  const width = Math.max(size.w + padX * 2, 300);
  const height = size.h + padTop + padBottom;
  const midY = netY + size.h / 2;
  const leftX = netX, rightX = netX + size.w;

  let out = `<rect x="0" y="0" width="${width}" height="${height}" fill="var(--sc-bg)"/>`;
  // 网格
  const grid = [];
  for (let gx = 40; gx < width; gx += 40) grid.push(`M${gx} 0v${height}`);
  for (let gy = 40; gy < height; gy += 40) grid.push(`M0 ${gy}h${width}`);
  out += `<path d="${grid.join('')}" stroke="var(--sc-grid)" stroke-width="1" fill="none" opacity=".55"/>`;

  // 外电路网络
  if (tree) out += drawTree(tree, netX, netY, size.w, size.h);

  // 回路外壳：网络左端 → 左下 → 电源 → 右下 → 网络右端
  const outerL = Math.max(26, netX - 52), outerR = Math.min(width - 26, rightX + 52);
  const bottomY = height - padBottom + 34;
  const batH = bat.flow || 0;
  const batCenter = width / 2;
  const batHalf = 46;
  out += `<path d="M${leftX} ${midY}H${outerL}V${bottomY}H${batCenter - batHalf}" stroke="var(--sc-line)" stroke-width="1.8" fill="none" stroke-linejoin="round"/>`;
  out += `<path d="M${rightX} ${midY}H${outerR}V${bottomY}H${batCenter + batHalf}" stroke="var(--sc-line)" stroke-width="1.8" fill="none" stroke-linejoin="round"/>`;
  // 电源：横放在底边。约定电源正极 b 在外侧，电流从 b 流出 → 底边方向
  // 底边上：右半边接网络右端。令电源右端=正极，flow 以 a→b 计（进正极）为正
  const batFlowDrawn = -batH; // 沿底边从左往右看
  out += drawBatteryEdge(bat, batFlowDrawn, batCenter, bottomY);

  // 外壳上的电流箭头
  const arrowAt = (x, y, ang) => `<g transform="translate(${x},${y}) rotate(${ang})"><path d="M6 0l-7 -4.2v8.4z" fill="var(--sc-flow)"/></g>`;
  if (Math.abs(batH) > 1e-4) {
    // 电源正极在右：电流自右端流出，沿右侧上行回到网络右端
    const dir = batH >= 0 ? 1 : -1;   // 1 表示从右端（正极）流出
    // 右侧竖线：向上
    out += arrowAt(outerR, (midY + bottomY) / 2, -90 * dir + (dir < 0 ? 180 : 0));
    // 左侧竖线：向下
    out += arrowAt(outerL, (midY + bottomY) / 2, 90 * dir + (dir < 0 ? 180 : 0));
  }

  // 底部说明
  out += `<text x="16" y="${height - 12}" font-size="9.5" font-family="monospace" fill="var(--sc-dim)">箭头 = 电流方向（箭头旁为电流值） · 节点 = 分支 / 汇合 · 串联、并联按教材画法排布</text>`;
  return `<svg class="schematic" viewBox="0 0 ${width} ${height}" preserveAspectRatio="xMidYMid meet" xmlns="http://www.w3.org/2000/svg">
    <defs><marker id="scArrow" markerWidth="6" markerHeight="6" refX="5" refY="3" orient="auto"><path d="M0 0l6 3l-6 3z" fill="var(--sc-line)"/></marker></defs>
    ${out}
  </svg>`;
}

function emptySvg(msg) {
  return `<svg class="schematic" viewBox="0 0 520 200" preserveAspectRatio="xMidYMid meet" xmlns="http://www.w3.org/2000/svg">
    <rect width="520" height="200" fill="var(--sc-bg)"/>
    <text x="260" y="104" text-anchor="middle" font-size="13" fill="var(--sc-dim)" font-family="sans-serif">${esc(msg)}</text></svg>`;
}

/* 非串并联电路（如电桥）：只作提示，不硬画成乱七八糟的分叉 */
function fallbackSvg(edges, bat) {
  const W = 560, H = 260;
  const totalI = Math.abs(bat.flow) || 0;
  let out = `<rect width="${W}" height="${H}" fill="var(--sc-bg)"/>`;
  out += `<text x="${W / 2}" y="56" text-anchor="middle" font-size="13" fill="var(--sc-text,#dbe4de)" font-family="sans-serif">该电路不是纯串联 / 并联结构（例如电桥）</text>`;
  out += `<text x="${W / 2}" y="82" text-anchor="middle" font-size="11" fill="var(--sc-dim)" font-family="sans-serif">教材原理图无法用串并联方式展开，台面读数仍然有效</text>`;
  out += `<text x="${W / 2}" y="150" text-anchor="middle" font-size="11" fill="var(--sc-flow)" font-family="monospace">干路电流 ${totalI.toFixed(3)} A · 共 ${edges.length + 1} 个元件</text>`;
  return `<svg class="schematic" viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMid meet" xmlns="http://www.w3.org/2000/svg">${out}</svg>`;
}

/* 台面导线电流（供台面画箭头）——保留原来的端子级生成树流法 */
function solveTreeFlows(nodeCount, edges, injection) {
  const adj = Array.from({ length: nodeCount }, () => []);
  edges.forEach((e, i) => { adj[e.a].push({ n: e.b, i }); adj[e.b].push({ n: e.a, i }); });
  const parent = new Array(nodeCount).fill(-2);
  const parentEdge = new Array(nodeCount).fill(-1);
  const order = [];
  for (let s = 0; s < nodeCount; s++) {
    if (parent[s] !== -2) continue;
    parent[s] = -1;
    const q = [s];
    while (q.length) {
      const u = q.shift();
      order.push(u);
      for (const link of adj[u]) {
        if (parent[link.n] !== -2) continue;
        parent[link.n] = u;
        parentEdge[link.n] = link.i;
        q.push(link.n);
      }
    }
  }
  const sub = injection.slice();
  const flow = new Array(edges.length).fill(0);
  for (let k = order.length - 1; k >= 0; k--) {
    const u = order[k];
    if (parent[u] < 0) continue;
    const eIdx = parentEdge[u];
    const e = edges[eIdx];
    const f = -sub[u];
    flow[eIdx] = (e.a === parent[u] && e.b === u) ? f : -f;
    sub[parent[u]] += sub[u];
  }
  return flow;
}

export function wireFlows(scene, result) {
  const uf = new UF();
  for (const c of scene.components) for (const t of ['a', 'b']) uf.add(termKey(c, t));
  for (const c of scene.components) if (c.type === 'switch' && c.props.closed) uf.union(termKey(c, 'a'), termKey(c, 'b'));
  const nodeMap = new Map(); const nodes = [];
  const nodeOf = (id, term) => {
    const root = uf.find(termKey({ id }, term));
    if (!nodeMap.has(root)) { nodeMap.set(root, nodes.length); nodes.push({ id: nodes.length, terms: [] }); }
    const idx = nodeMap.get(root);
    nodes[idx].terms.push({ comp: id, term });
    return idx;
  };
  for (const c of scene.components) for (const t of ['a', 'b']) nodeOf(c.id, t);
  const inj = new Array(nodes.length).fill(0);
  for (const c of scene.components) {
    for (const t of ['a', 'b']) inj[nodeOf(c.id, t)] += portFlow(c, t, result);
  }
  const wireEdges = scene.wires.map((w) => ({
    id: w.id, wire: w,
    a: nodeOf(w.a.component, w.a.terminal),
    b: nodeOf(w.b.component, w.b.terminal)
  }));
  const degree = new Array(nodes.length).fill(0);
  for (const e of wireEdges) { degree[e.a]++; degree[e.b]++; }
  const flows = solveTreeFlows(nodes.length, wireEdges, inj);
  const map = new Map();
  wireEdges.forEach((e, i) => map.set(e.id, flows[i]));
  return { flows: map, nodes, degree };
}

export function schematicVariants() {
  return [
    { id: 'loop', name: '教材原理图' }
  ];
}
