/* 台面器材的拟真绘制（实物外观，画在 118×86 的卡片内）
   只画器材本体：接线柱、选中描边、文字读数由 app.js 负责 */

const roundRect = (ctx, x, y, w, h, r) => {
  ctx.beginPath();
  if (ctx.roundRect) ctx.roundRect(x, y, w, h, r);
  else {
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }
};

function plastic(ctx, x, y, w, h, r, base, light) {
  const g = ctx.createLinearGradient(x, y, x, y + h);
  g.addColorStop(0, light ? '#f4f6f3' : '#3a4247');
  g.addColorStop(0.45, base);
  g.addColorStop(1, light ? '#d5dad4' : '#1e2529');
  roundRect(ctx, x, y, w, h, r);
  ctx.fillStyle = g;
  ctx.fill();
  ctx.strokeStyle = light ? 'rgba(90,110,100,.5)' : 'rgba(0,0,0,.55)';
  ctx.lineWidth = 1;
  ctx.stroke();
}

function metal(ctx, x, y, w, h, r = 2) {
  const g = ctx.createLinearGradient(x, y, x, y + h);
  g.addColorStop(0, '#cfd6d6');
  g.addColorStop(0.35, '#8e9a9a');
  g.addColorStop(0.62, '#e2e8e6');
  g.addColorStop(1, '#6f7b7b');
  roundRect(ctx, x, y, w, h, r);
  ctx.fillStyle = g;
  ctx.fill();
}

function brass(ctx, x, y, w, h) {
  const g = ctx.createLinearGradient(x, y, x, y + h);
  g.addColorStop(0, '#e8d59d');
  g.addColorStop(0.5, '#b8964f');
  g.addColorStop(1, '#8d6f33');
  ctx.fillStyle = g;
  ctx.fillRect(x, y, w, h);
}

/* 导线本体的拟真画法由 app.js 的路径绘制调用 */
export function drawWireStyle(ctx, light, selected, hover) {
  ctx.strokeStyle = selected ? '#7fd6c6' : hover ? '#e8d69f' : light ? '#a8863f' : '#d9c184';
}

/* ---------- 各器材 ---------- */
function battery(ctx, c, res, opt) {
  const light = opt.light;
  const base = light ? '#e9ece6' : '#2c3338';
  // 底座的顶面与右侧面
  ctx.beginPath();
  ctx.moveTo(12, 24); ctx.lineTo(106, 24); ctx.lineTo(110, 20); ctx.lineTo(16, 20);
  ctx.closePath();
  ctx.fillStyle = light ? '#d6dad2' : '#3a4348';
  ctx.fill();
  ctx.strokeStyle = light ? 'rgba(75,85,78,.45)' : 'rgba(0,0,0,.5)';
  ctx.lineWidth = 0.8; ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(106, 24); ctx.lineTo(110, 20); ctx.lineTo(110, 60); ctx.lineTo(106, 64);
  ctx.closePath();
  ctx.fillStyle = light ? '#bcc2b8' : '#1d2427';
  ctx.fill(); ctx.stroke();
  plastic(ctx, 12, 24, 94, 40, 4, base, light);
  // 下沿高光
  ctx.strokeStyle = light ? 'rgba(255,255,255,.7)' : 'rgba(255,255,255,.14)';
  ctx.beginPath();
  ctx.moveTo(16, 62.5); ctx.lineTo(102, 62.5);
  ctx.stroke();

  // 两节电池（竖放）+ 卡槽
  for (let i = 0; i < 2; i++) {
    const bx = 26 + i * 30;
    const g = ctx.createLinearGradient(bx, 30, bx + 26, 30);
    g.addColorStop(0, '#3d474d');
    g.addColorStop(0.42, '#7b878d');
    g.addColorStop(0.5, '#e7ece9');
    g.addColorStop(0.58, '#6a757b');
    g.addColorStop(1, '#333c41');
    roundRect(ctx, bx, 30, 26, 31, 3);
    ctx.fillStyle = g; ctx.fill();
    // 正极帽
    metal(ctx, bx + 9, 27, 8, 4, 1.5);
    // 负极环
    ctx.fillStyle = '#20262a';
    ctx.fillRect(bx, 57, 26, 2.5);
    // 标签
    ctx.fillStyle = 'rgba(255,255,255,.16)';
    ctx.font = '600 4px -apple-system, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('+', bx + 13, 39);
  }
  // 接线柱底座
  ctx.fillStyle = light ? '#dfe4dd' : '#141a1d';
  ctx.fillRect(6, 34, 7, 30);
  ctx.fillRect(101, 34, 7, 30);
  // 电压标签
  ctx.fillStyle = light ? '#5d6b63' : '#cfcab9';
  ctx.font = '600 6px "SF Mono", monospace';
  ctx.textAlign = 'right';
  ctx.fillText(`${c.props.emf}V`, 104, 78);
}

function switchCell(ctx, c, res, opt) {
  const light = opt.light;
  // 底座顶面 + 右侧面
  ctx.beginPath();
  ctx.moveTo(16, 32); ctx.lineTo(102, 32); ctx.lineTo(106, 28); ctx.lineTo(20, 28);
  ctx.closePath();
  ctx.fillStyle = light ? '#d6dad2' : '#394247';
  ctx.fill();
  ctx.strokeStyle = light ? 'rgba(75,85,78,.45)' : 'rgba(0,0,0,.5)';
  ctx.lineWidth = 0.8; ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(102, 32); ctx.lineTo(106, 28); ctx.lineTo(106, 54); ctx.lineTo(102, 58);
  ctx.closePath();
  ctx.fillStyle = light ? '#bcc2b8' : '#1d2427';
  ctx.fill(); ctx.stroke();
  plastic(ctx, 16, 32, 86, 26, 3, light ? '#e7ece5' : '#2b3237', light);
  // 两个黄铜触点柱
  for (const x of [30, 88]) {
    brass(ctx, x - 2.5, 30, 5, 14);
    ctx.beginPath();
    ctx.arc(x, 31, 4, 0, Math.PI * 2);
    ctx.fillStyle = '#e9d9a9'; ctx.fill();
    ctx.strokeStyle = '#7d6a34'; ctx.lineWidth = 1; ctx.stroke();
  }
  const closed = !!c.props.closed;
  const x1 = 30, y1 = 31;
  const x2 = closed ? 86 : 60, y2 = closed ? 31 : 12;
  // 刀杆
  ctx.save();
  ctx.lineCap = 'round';
  ctx.strokeStyle = '#8b969a';
  ctx.lineWidth = 5;
  ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke();
  ctx.strokeStyle = '#dce2e0';
  ctx.lineWidth = 2.4;
  ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke();
  // 手钮
  ctx.beginPath();
  ctx.arc(x2, y2, 3.6, 0, Math.PI * 2);
  ctx.fillStyle = closed ? '#7fd6c6' : '#c9a06a';
  ctx.fill();
  ctx.restore();
  ctx.fillStyle = light ? '#6b7a72' : '#98a49e';
  ctx.font = '600 6px "SF Mono", monospace';
  ctx.textAlign = 'center';
  ctx.fillText(closed ? 'ON' : 'OFF', 59, 72);
}

function resistor(ctx, c, res, opt) {
  const light = opt.light;
  // 引脚
  metal(ctx, 8, 41, 30, 4, 2);
  metal(ctx, 80, 41, 30, 4, 2);
  // 瓷体
  const g = ctx.createLinearGradient(0, 32, 0, 54);
  g.addColorStop(0, light ? '#f7ecd6' : '#e6d6b4');
  g.addColorStop(0.45, light ? '#e8d6b4' : '#cbb489');
  g.addColorStop(1, light ? '#cdb88f' : '#9d8660');
  roundRect(ctx, 36, 32, 46, 22, 8);
  ctx.fillStyle = g; ctx.fill();
  ctx.strokeStyle = 'rgba(80,60,30,.35)';
  ctx.lineWidth = 1; ctx.stroke();
  // 色环（按阻值给一组固定配色，纯装饰）
  const bands = ['#6b4a2a', '#2b2320', '#8a5c2a', '#c9a24a'];
  bands.forEach((col, i) => {
    ctx.fillStyle = col;
    const bx = 44 + i * 8.4;
    ctx.fillRect(bx, 32, 3.2, 22);
  });
  // 阻值
  ctx.fillStyle = light ? '#5d5340' : '#e6dcc7';
  ctx.font = '600 6px "SF Mono", monospace';
  ctx.textAlign = 'center';
  ctx.fillText(`${c.props.resistance}Ω`, 59, 76);
}

function rheostat(ctx, c, res, opt) {
  const light = opt.light;
  const maxR = c.props.maxResistance || 20;
  const t = Math.max(0, Math.min(1, (c.props.resistance || 0) / maxR));

  // 两只支架
  metal(ctx, 26, 50, 6, 22, 1.5);
  metal(ctx, 86, 50, 6, 22, 1.5);
  metal(ctx, 20, 68, 92, 4, 2);

  // 瓷管 + 绕组
  const g = ctx.createLinearGradient(0, 30, 0, 48);
  g.addColorStop(0, light ? '#efe2c8' : '#d8c6a4');
  g.addColorStop(1, light ? '#c9b58e' : '#9d8763');
  roundRect(ctx, 20, 32, 78, 18, 6);
  ctx.fillStyle = g; ctx.fill();
  // 绕线
  ctx.strokeStyle = 'rgba(120,80,40,.55)';
  ctx.lineWidth = 1;
  for (let x = 24; x < 96; x += 3.2) {
    ctx.beginPath(); ctx.moveTo(x, 34); ctx.lineTo(x, 48); ctx.stroke();
  }

  // 滑片导轨
  metal(ctx, 18, 22, 82, 3, 1.5);
  // 滑片
  const kx = 20 + t * 78;
  ctx.fillStyle = '#8b969a';
  roundRect(ctx, kx - 4, 20, 8, 12, 2); ctx.fill();
  ctx.strokeStyle = '#e4eae8'; ctx.lineWidth = 1.2; ctx.stroke();
  ctx.beginPath();
  ctx.arc(kx, 20, 3.2, 0, Math.PI * 2);
  ctx.fillStyle = '#c7d2cf'; ctx.fill();
  // 滑片引线
  metal(ctx, kx - 1, 10, 2, 12, 1);

  // 拖拽提示
  if (opt.selected) {
    ctx.beginPath();
    ctx.arc(kx, 20, 7, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(127,214,198,.8)';
    ctx.lineWidth = 1.4;
    ctx.stroke();
  }
  ctx.fillStyle = light ? '#5d5340' : '#e6dcc7';
  ctx.font = '600 6px "SF Mono", monospace';
  ctx.textAlign = 'center';
  ctx.fillText(`${Math.min(c.props.resistance, maxR)}Ω / ${maxR}Ω`, 59, 78);
}

function meter(ctx, c, res, opt, letter) {
  const light = opt.light;
  const isA = letter === 'A';
  const ranges = isA ? [0.6, 3] : [3, 15];
  const activeRange = Math.abs(Number(c.props.range) - ranges[0]) < 1e-6 ? ranges[0] : ranges[1];
  const reading = Number(opt.readout) || 0;

  // 立体：顶面 + 右侧面，做出一点 3/4 视角
  ctx.beginPath();
  ctx.moveTo(7, 10); ctx.lineTo(111, 10); ctx.lineTo(116.5, 4.5); ctx.lineTo(12.5, 4.5);
  ctx.closePath();
  ctx.fillStyle = light ? '#d3d7cf' : '#3c464a';
  ctx.fill();
  ctx.strokeStyle = light ? 'rgba(70,80,75,.45)' : 'rgba(0,0,0,.5)';
  ctx.lineWidth = 0.8;
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(111, 10); ctx.lineTo(116.5, 4.5); ctx.lineTo(116.5, 65.5); ctx.lineTo(111, 71);
  ctx.closePath();
  ctx.fillStyle = light ? '#b6bcb2' : '#212729';
  ctx.fill();
  ctx.strokeStyle = light ? 'rgba(70,80,75,.45)' : 'rgba(0,0,0,.55)';
  ctx.stroke();

  // 表壳：深色胶木外壳，四角螺丝
  plastic(ctx, 7, 10, 104, 61, 4, light ? '#e9e6dd' : '#30373a', light);
  ctx.strokeStyle = light ? 'rgba(70,80,75,.55)' : 'rgba(0,0,0,.55)';
  ctx.lineWidth = 1;
  roundRect(ctx, 7, 10, 104, 61, 4); ctx.stroke();
  for (const [sx, sy] of [[12, 15], [106, 15], [12, 66], [106, 66]]) {
    ctx.beginPath(); ctx.arc(sx, sy, 1.7, 0, Math.PI * 2);
    ctx.fillStyle = light ? 'rgba(90,100,95,.38)' : 'rgba(190,200,196,.25)'; ctx.fill();
  }

  // 表盘窗口
  roundRect(ctx, 20, 14, 78, 42, 3);
  const faceG = ctx.createLinearGradient(0, 14, 0, 56);
  faceG.addColorStop(0, '#fbfaf2'); faceG.addColorStop(1, '#e9e7da');
  ctx.fillStyle = faceG; ctx.fill();
  ctx.strokeStyle = 'rgba(30,36,36,.72)'; ctx.lineWidth = 1.2; ctx.stroke();
  // 玻璃反光
  ctx.save(); roundRect(ctx, 20, 14, 78, 42, 3); ctx.clip();
  ctx.strokeStyle = 'rgba(255,255,255,.55)'; ctx.lineWidth = 4;
  ctx.beginPath(); ctx.moveTo(16, 48); ctx.lineTo(50, 12); ctx.stroke();
  ctx.restore();

  // 双排刻度：外圈大量程、内圈小量程
  const cx = 59, cy = 53;
  const ang0 = Math.PI * 1.10, ang1 = Math.PI * 1.90;
  const drawArcScale = (r, color, width) => {
    ctx.beginPath(); ctx.arc(cx, cy, r, ang0, ang1); ctx.strokeStyle = color; ctx.lineWidth = width; ctx.stroke();
  };
  const ink = '#232a2c';
  const red = '#a43830';
  drawArcScale(31, ink, 0.75);
  drawArcScale(25, red, 0.65);
  // 外圈刻度（大量程）
  for (let i = 0; i <= 15; i++) {
    const a = ang0 + (i / 15) * (ang1 - ang0);
    const major = i % 5 === 0, mid = i % 1 === 0 && !major;
    const len = major ? 5.4 : 2.7;
    ctx.beginPath();
    ctx.moveTo(cx + Math.cos(a) * 31, cy + Math.sin(a) * 31);
    ctx.lineTo(cx + Math.cos(a) * (31 - len), cy + Math.sin(a) * (31 - len));
    ctx.strokeStyle = ink; ctx.lineWidth = major ? 0.85 : 0.48; ctx.stroke();
  }
  // 内圈刻度（小量程）
  for (let i = 0; i <= 15; i++) {
    const a = ang0 + (i / 15) * (ang1 - ang0);
    const major = i % 5 === 0;
    const len = major ? 4.0 : 2.0;
    ctx.beginPath();
    ctx.moveTo(cx + Math.cos(a) * 25, cy + Math.sin(a) * 25);
    ctx.lineTo(cx + Math.cos(a) * (25 - len), cy + Math.sin(a) * (25 - len));
    ctx.strokeStyle = red; ctx.lineWidth = major ? 0.75 : 0.4; ctx.stroke();
  }
  // 刻度数字：外圈用大量程，内圈用小量程
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  const hiMax = ranges[1], loMax = ranges[0];
  for (let k = 0; k <= 5; k++) {
    const a = ang0 + (k / 5) * (ang1 - ang0);
    const hiTxt = String(+(hiMax * k / 5).toFixed(hiMax >= 10 ? 0 : 1));
    const loTxt = String(+(loMax * k / 5).toFixed(1));
    const nx = cx + Math.cos(a) * 36.3, ny = cy + Math.sin(a) * 36.3 + 0.2;
    ctx.font = '600 3.7px "SF Mono", monospace'; ctx.fillStyle = ink;
    ctx.fillText(hiTxt, nx, ny);
    const mx = cx + Math.cos(a) * 19.8, my = cy + Math.sin(a) * 19.8 + 0.2;
    ctx.font = '600 3.3px "SF Mono", monospace'; ctx.fillStyle = red;
    ctx.fillText(loTxt, mx, my);
  }
  ctx.textBaseline = 'alphabetic';

  // 中心仪表符号
  ctx.fillStyle = '#1e2526';
  ctx.font = '700 10.5px "SF Mono", monospace'; ctx.textAlign = 'center';
  ctx.fillText(letter, cx, cy - 7.5);
  ctx.font = '600 3.8px "SF Mono", monospace'; ctx.fillStyle = '#5c6563';
  ctx.fillText(isA ? '直流电流表' : '直流电压表', cx, cy + 1.2);
  ctx.fillStyle = '#6b716c'; ctx.font = '500 3.5px "SF Mono", monospace';
  ctx.fillText('DC', 29, 52.8);

  // 指针与转轴
  let frac = reading / activeRange;
  if (res && res.reversed) frac = -0.035;
  frac = Math.max(-0.05, Math.min(1.06, frac));
  const a = ang0 + frac * (ang1 - ang0);
  ctx.beginPath();
  ctx.moveTo(cx, cy);
  ctx.lineTo(cx + Math.cos(a) * 29.5, cy + Math.sin(a) * 29.5);
  ctx.strokeStyle = (res && (res.overRange || res.reversed)) ? '#b63b31' : '#c34134';
  ctx.lineWidth = 1.05;
  ctx.stroke();
  ctx.beginPath(); ctx.arc(cx, cy, 2.3, 0, Math.PI * 2); ctx.fillStyle = '#232a2c'; ctx.fill();
  ctx.beginPath(); ctx.arc(cx, cy, 0.9, 0, Math.PI * 2); ctx.fillStyle = '#c9c8bb'; ctx.fill();

  // 调零旋钮（左下角）
  ctx.beginPath(); ctx.arc(28, 51.8, 2.6, 0, Math.PI * 2);
  ctx.strokeStyle = '#5d6664'; ctx.lineWidth = 0.8; ctx.stroke();
  ctx.beginPath(); ctx.moveTo(26.4, 51.8); ctx.lineTo(29.6, 51.8); ctx.strokeStyle = '#5d6664'; ctx.lineWidth = 0.6; ctx.stroke();

  // 下部接线柱底板
  ctx.fillStyle = light ? '#d7d9d2' : '#171c1e';
  roundRect(ctx, 7, 69, 104, 11, 2); ctx.fill();
  ctx.strokeStyle = light ? 'rgba(70,80,75,.45)' : 'rgba(255,255,255,.08)'; ctx.lineWidth = 0.7; ctx.stroke();
}
function lamp(ctx, c, res, opt) {
  const light = opt.light;
  const bright = opt.bright || 0;
  // 灯座
  plastic(ctx, 42, 56, 32, 18, 3, light ? '#dfe4dd' : '#2b3236', light);
  metal(ctx, 52, 66, 5, 8, 1.5);
  metal(ctx, 61, 66, 5, 8, 1.5);
  // 螺口
  metal(ctx, 50, 50, 18, 8, 1.5);
  // 玻璃泡
  const cx = 59, cy = 38;
  if (bright > 0.03) {
    const g = ctx.createRadialGradient(cx, cy, 2, cx, cy, 30);
    g.addColorStop(0, `rgba(255,232,168,${0.6 * Math.min(bright, 1.3)})`);
    g.addColorStop(1, 'rgba(255,220,120,0)');
    ctx.fillStyle = g;
    ctx.beginPath(); ctx.arc(cx, cy, 30, 0, Math.PI * 2); ctx.fill();
  }
  const gb = ctx.createRadialGradient(cx - 4, cy - 5, 1, cx, cy, 15);
  gb.addColorStop(0, bright > 0.03 ? `rgba(255,246,214,${0.55 + 0.4 * Math.min(bright, 1)})` : (light ? '#f4f8f4' : '#3a464a'));
  gb.addColorStop(1, bright > 0.03 ? 'rgba(255,214,130,.55)' : (light ? '#c9d4cb' : '#20282b'));
  ctx.beginPath(); ctx.arc(cx, cy, 14, 0, Math.PI * 2);
  ctx.fillStyle = gb; ctx.fill();
  ctx.strokeStyle = light ? 'rgba(90,110,100,.45)' : 'rgba(220,235,225,.28)';
  ctx.lineWidth = 1; ctx.stroke();
  // 灯丝
  ctx.beginPath();
  ctx.moveTo(cx - 6, cy - 7);
  ctx.lineTo(cx - 3, cy + 3); ctx.lineTo(cx, cy - 5); ctx.lineTo(cx + 3, cy + 3);
  ctx.lineTo(cx + 6, cy - 7);
  ctx.strokeStyle = c.props.burned ? '#6d443c' : bright > 0.03 ? '#c08a3a' : (light ? '#8b968d' : '#93a69c');
  ctx.lineWidth = 1.2;
  ctx.stroke();
}

export function drawRealComponent(ctx, c, res, opt = {}) {
  const light = !!opt.light;
  ctx.save();
  switch (c.type) {
    case 'battery': battery(ctx, c, res, opt); break;
    case 'switch': switchCell(ctx, c, res, opt); break;
    case 'resistor': resistor(ctx, c, res, opt); break;
    case 'rheostat': rheostat(ctx, c, res, opt); break;
    case 'ammeter': meter(ctx, c, res, opt, 'A'); break;
    case 'voltmeter': meter(ctx, c, res, opt, 'V'); break;
    case 'lamp': lamp(ctx, c, res, opt); break;
  }
  ctx.restore();
}

/* 电流方向箭头（台面导线与电路图共用同一套符号） */
export function drawArrow(ctx, x, y, angle, size, color) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(angle);
  ctx.beginPath();
  ctx.moveTo(size, 0);
  ctx.lineTo(-size * 0.7, -size * 0.62);
  ctx.lineTo(-size * 0.7, size * 0.62);
  ctx.closePath();
  ctx.fillStyle = color;
  ctx.fill();
  ctx.restore();
}
