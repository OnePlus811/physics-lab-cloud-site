/* 手机控制端：扫码/配对码连接电脑端课堂，实时改参数、控制实验 */
import { COMPONENT_TYPES, PROP_LIMITS, METER_RANGES, normalizeProps, fmt } from '/shared/engine.js';

const $ = (id) => document.getElementById(id);
const el = (tag, cls, html) => { const e = document.createElement(tag); if (cls) e.className = cls; if (html != null) e.innerHTML = html; return e; };

const S = { ws: null, code: null, state: null, role: 'controller', controlMode: 'control', pendingProps: new Map(), mode: null, reconnect: 0 };

/* 同账号同步：手机登录后自动连 /ws?sync=1，电脑端同一账号自动在同一个同步房间 */
async function api(path, opt = {}) {
  const r = await fetch('/api' + path, { credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, ...opt });
  const t = await r.text(); let j = {};
  try { j = t ? JSON.parse(t) : {}; } catch {}
  if (!r.ok) throw new Error(j.message || '请求失败');
  return j;
}
function showPane(which) {
  $('mPaneLogin').style.display = which === 'login' ? 'block' : 'none';
  $('mPaneCode').style.display = which === 'code' ? 'block' : 'none';
  $('mTabLogin').classList.toggle('on', which === 'login');
  $('mTabCode').classList.toggle('on', which === 'code');
}
$('mTabLogin').onclick = () => showPane('login');
$('mTabCode').onclick = () => showPane('code');
$('mLogin').onclick = async () => {
  const email = ($('mEmail').value || '').trim(); const password = $('mPass').value || '';
  if (!email || !password) { $('mErr').textContent = '请输入邮箱和密码'; return; }
  $('mErr').textContent = ''; $('mLogin').disabled = true; $('mLogin').textContent = '登录中…';
  try {
    await api('/auth/login', { method: 'POST', body: JSON.stringify({ email, password }) });
    connectSync();
  } catch (e) { $('mErr').textContent = e.message || '登录失败'; }
  $('mLogin').disabled = false; $('mLogin').textContent = '登录并同步';
};
$('mPass').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('mLogin').click(); });
function connectSync() {
  closeWs(); clearTimeout(S.reconnect);
  S.mode = 'account';
  const proto = location.protocol === 'https:' ? 'wss://' : 'ws://';
  const ws = new WebSocket(`${proto}${location.host}/ws?sync=1`);
  S.ws = ws;
  $('mLiveText').textContent = '同步连接中';
  ws.onopen = () => {
    $('mLive').classList.add('on'); $('mLiveText').textContent = '已同步';
    $('mJoin').style.display = 'none'; $('mMain').style.display = 'flex';
    ws.send(JSON.stringify({ type: 'request:state' }));
  };
  ws.onmessage = (ev) => {
    let msg; try { msg = JSON.parse(ev.data); } catch { return; }
    if (msg.type === 'welcome' || msg.type === 'state') { if (msg.you) S.role = msg.you.role; applyState(msg.state); }
    else if (msg.type === 'error') { toastLine(msg.message); }
  };
  ws.onclose = () => {
    $('mLive').classList.remove('on'); $('mLiveText').textContent = '同步断开';
    if (S.mode === 'account' && S.loggedIn !== false) S.reconnect = setTimeout(() => { if (S.mode === 'account') connectSync(); }, 2500);
  };
  ws.onerror = () => {};
}
async function tryAutoSync() {
  try { const d = await api('/auth/me'); if (d && d.user) { S.loggedIn = true; connectSync(); return true; } } catch {}
  S.loggedIn = false; return false;
}

const params = new URLSearchParams(location.search);
const presetCode = (params.get('pair') || '').toUpperCase();
if (presetCode) $('mCode').value = presetCode;

$('mConnect').onclick = () => {
  const code = ($('mCode').value || '').trim().toUpperCase();
  if (!/^[A-Z0-9]{6}$/.test(code)) { $('mErr').textContent = '配对码是 6 位字母或数字，请核对电脑端显示'; return; }
  $('mErr').textContent = '';
  connect(code);
};
$('mCode').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('mConnect').click(); });

function connect(code) {
  clearTimeout(S.reconnect); S.mode = 'pair';
  closeWs();
  const proto = location.protocol === 'https:' ? 'wss://' : 'ws://';
  const ws = new WebSocket(`${proto}${location.host}/ws?pair=${encodeURIComponent(code)}&role=control`);
  S.ws = ws;
  S.code = code;
  $('mLiveText').textContent = '连接中';
  ws.onopen = () => {
    $('mLive').classList.add('on');
    $('mLiveText').textContent = '已连接';
    $('mJoin').style.display = 'none';
    $('mMain').style.display = 'flex';
    ws.send(JSON.stringify({ type: 'request:state' }));
  };
  ws.onmessage = (ev) => {
    let msg; try { msg = JSON.parse(ev.data); } catch { return; }
    if (msg.type === 'welcome') {
      S.role = msg.you.role;
      applyState(msg.state);
    } else if (msg.type === 'state') {
      applyState(msg.state);
    } else if (msg.type === 'presence') {
      // 设备变化提示
    } else if (msg.type === 'error') {
      $('mErr').textContent = msg.message;
      toastLine(msg.message);
    } else if (msg.type === 'room:closed') {
      $('mLive').classList.remove('on');
      $('mLiveText').textContent = '课堂已结束';
      $('mJoin').style.display = 'flex';
      $('mMain').style.display = 'none';
    }
  };
  ws.onclose = () => {
    $('mLive').classList.remove('on');
    $('mLiveText').textContent = '连接断开';
    toastLine('与电脑端的连接已断开，请重新扫码');
  };
  ws.onerror = () => {};
}
function closeWs() { if (S.ws) { try { S.ws.close(); } catch {} S.ws = null; } }

function toastLine(text) { $('mErr').textContent = text; }

function applyState(st) {
  if (!st) return;
  S.state = st;
  S.controlMode = st.controlMode;
  S.isSync = String(st.code || '').startsWith('SYNC_');
  $('mRoom').textContent = S.isSync ? `${st.title || '同步实验'} · 同账号同步` : `${st.title || '课堂实验'} · ${st.code}`;
  $('mCtrlHint').textContent = st.controlMode === 'view' ? '教师已设为只读' : '可实时修改';
  $('mToggle').textContent = st.running ? '暂停' : '开始';
  $('mToggle').disabled = st.controlMode === 'view';
  $('mReset').disabled = st.controlMode === 'view';

  const r = st.result || {};
  const dotCls = { ok: '', warn: 'warn', danger: 'danger', open: 'warn', idle: 'idle', error: 'danger' }[r.state] || '';
  $('mDot').className = 'st ' + dotCls;
  $('mStateText').textContent = (st.running ? '' : '已暂停 · ') + (r.stateText || '等待数据');

  $('mReadouts').innerHTML = `
    <div class="mRO"><small>路端电压</small><b>${fmt(r.main?.voltage, 2)}<u>V</u></b></div>
    <div class="mRO"><small>总电流</small><b>${fmt(r.main?.current, 3)}<u>A</u></b></div>
    <div class="mRO"><small>总功率</small><b>${fmt(r.main?.power, 2)}<u>W</u></b></div>
    <div class="mRO"><small>器材 / 导线</small><b>${st.scene.components.length}<u>件</u> / ${st.scene.wires.length}<u>根</u></b></div>`;

  renderComps(st, r);

  $('mStatus').innerHTML = (r.statuses && r.statuses.length)
    ? r.statuses.slice(0, 4).map(s => `<div class="mState"><i class="st ${s.level === 'danger' ? 'danger' : s.level === 'warn' ? 'warn' : ''}"></i><span>${s.message}</span></div>`).join('')
    : '<div class="mEmpty">暂无异常。</div>';
}

function renderComps(st, r) {
  const box = $('mComps');
  const comps = st.scene.components;
  $('mCompCount').textContent = comps.length + ' 件';
  if (!comps.length) { box.innerHTML = '<div class="mEmpty">电脑端还没有放置器材。</div>'; return; }
  const readOnly = st.controlMode === 'view';
  const html = comps.map(c => {
    const type = COMPONENT_TYPES[c.type];
    const res = r.components?.[c.id];
    const lim = PROP_LIMITS[c.type] || {};
    const uid = c.id;
    let controls = '';
    if (c.type === 'switch') {
      controls = `<div class="mtg" data-id="${uid}">
        <button data-act="open" class="${c.props.closed ? '' : 'on'}">断开</button>
        <button data-act="close" class="${c.props.closed ? 'on' : ''}">闭合</button></div>`;
    } else if (c.type === 'lamp') {
      controls = `<div class="mtg" data-id="${uid}">
        <button data-act="burn" class="${c.props.burned ? 'on' : ''}">${c.props.burned ? '灯丝已断，点击修复' : '模拟灯丝烧断'}</button></div>`;
    } else if (c.type === 'ammeter' || c.type === 'voltmeter') {
      const ranges = METER_RANGES[c.type] || [];
      controls = `<div class="mtg" data-range-ctrl="${uid}">
        ${ranges.map(r => `<button type="button" data-range="${r}" class="${Math.abs(Number(c.props.range) - r) < 1e-6 ? 'on' : ''}" ${readOnly ? 'disabled' : ''}>${r} ${c.type === 'ammeter' ? 'A' : 'V'}</button>`).join('')}
      </div><div class="mr"><span>量程</span><span>红柱接所选量程</span></div>`;
    } else {
      for (const key of Object.keys(lim)) {
        const spec = lim[key];
        const v = Number(c.props[key]);
        controls += `<div class="mtg" style="flex-direction:column;align-items:stretch;gap:3px">
          <div class="cn" style="font-size:10.5px;color:#9aa6a0"><span>${spec.label}</span><em>${fmt(v, spec.step < 1 ? 2 : 0)} ${spec.unit}</em></div>
          <input type="range" data-id="${uid}" data-key="${key}" min="${spec.min}" max="${spec.max}" step="${spec.step}" value="${v}" ${readOnly ? 'disabled' : ''}>
        </div>`;
      }
    }
    let readouts = '';
    if (res) {
      if (c.type === 'ammeter') readouts = `<span>读数 <b>${fmt(res.reading, 3)}</b> A</span>`;
      else if (c.type === 'voltmeter') readouts = `<span>读数 <b>${fmt(res.reading, 2)}</b> V</span>`;
      else if (c.type === 'lamp') readouts = `<span>U <b>${fmt(res.voltage, 2)}</b> V</span><span>P <b>${fmt(res.power, 2)}</b> W</span>`;
      else if (c.type === 'battery') readouts = `<span>I <b>${fmt(res.currentAbs, 3)}</b> A</span><span>U <b>${fmt(res.voltage, 2)}</b> V</span>`;
      else if (res.current !== undefined) readouts = `<span>I <b>${fmt(res.currentAbs, 3)}</b> A</span><span>U <b>${fmt(Math.abs(res.voltage), 2)}</b> V</span>`;
    }
    return `<div class="mComp">
      <div class="cn"><span>${type.label} <em style="color:#6f7b7f">${c.id.slice(-4)}</em></span><em>${c.type === 'battery' ? fmt(c.props.emf, 1) + ' V' : ''}</em></div>
      ${controls}
      ${readouts ? `<div class="mr">${readouts}</div>` : ''}
    </div>`;
  }).join('');
  box.innerHTML = html;

  box.querySelectorAll('input[type=range]').forEach(inp => {
    inp.addEventListener('input', () => {
      const comp = findComp(inp.dataset.id);
      if (!comp) return;
      const v = Number(inp.value);
      comp.props[inp.dataset.key] = v;
      const label = inp.parentElement.querySelector('em');
      if (label) {
        const spec = PROP_LIMITS[comp.type][inp.dataset.key];
        label.textContent = `${fmt(v, spec.step < 1 ? 2 : 0)} ${spec.unit}`;
      }
      sendProp(comp.id, { [inp.dataset.key]: v });
    });
  });
  box.querySelectorAll('[data-range-ctrl] button[data-range]').forEach(btn => {
    btn.addEventListener('click', () => {
      const cid = btn.closest('[data-range-ctrl]').dataset.rangeCtrl;
      const comp = findComp(cid);
      if (!comp) return;
      const rg = Number(btn.dataset.range);
      comp.props.range = rg;
      btn.parentElement.querySelectorAll('button').forEach(b => b.classList.toggle('on', b === btn));
      sendProp(comp.id, { range: rg });
    });
  });
  box.querySelectorAll('.mtg button[data-act]').forEach(btn => {
    btn.onclick = () => {
      const comp = findComp(btn.closest('.mtg').dataset.id);
      if (!comp) return;
      const act = btn.dataset.act;
      if (act === 'open') sendProp(comp.id, { closed: false });
      if (act === 'close') sendProp(comp.id, { closed: true });
      if (act === 'burn') sendProp(comp.id, { burned: !comp.props.burned });
    };
  });
}

function findComp(id) { return S.state?.scene.components.find(c => c.id === id); }

let propTimer = null;
const pending = new Map();
function sendProp(id, props) {
  pending.set(id, { ...(pending.get(id) || {}), ...props });
  clearTimeout(propTimer);
  propTimer = setTimeout(() => {
    for (const [cid, patch] of pending) {
      if (S.ws && S.ws.readyState === 1) S.ws.send(JSON.stringify({ type: 'component:update', id: cid, props: patch }));
    }
    pending.clear();
  }, 55);
}

$('mToggle').onclick = () => {
  if (!S.ws || S.ws.readyState !== 1) return toastLine('连接已断开');
  S.ws.send(JSON.stringify({ type: 'control', action: S.state?.running ? 'pause' : 'start' }));
};
$('mReset').onclick = () => {
  if (!S.ws || S.ws.readyState !== 1) return toastLine('连接已断开');
  S.ws.send(JSON.stringify({ type: 'control', action: 'reset' }));
};
$('mDisconnect').onclick = async () => {
  if (S.mode === 'account') { try { await api('/auth/logout', { method: 'POST' }); } catch {} S.loggedIn = false; }
  clearTimeout(S.reconnect); S.mode = null;
  closeWs();
  $('mJoin').style.display = 'flex';
  $('mMain').style.display = 'none';
  $('mLive').classList.remove('on');
  $('mLiveText').textContent = '未连接';
  $('mCode').value = '';
};

showPane('login');
if (presetCode) { showPane('code'); setTimeout(() => $('mConnect').click(), 80); }
else setTimeout(() => tryAutoSync(), 60);
