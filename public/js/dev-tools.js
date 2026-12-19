/* 开发者控制台：口令验证、总览、账号、邀请码、全局文案、修改口令 */
(function () {
  'use strict';
  var $ = function (id) { return document.getElementById(id); };
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c];
    });
  }
  function api(path, opt) {
    opt = opt || {};
    var headers = { 'Content-Type': 'application/json' };
    if (opt.headers) for (var k in opt.headers) headers[k] = opt.headers[k];
    return fetch('/api' + path, Object.assign({ credentials: 'same-origin', headers: headers }, opt))
      .then(function (res) {
        return res.text().then(function (t) {
          var data = {};
          try { data = t ? JSON.parse(t) : {}; } catch (e) {}
          if (!res.ok) { var err = new Error(data.message || data.error || ('请求失败 ' + res.status)); err.status = res.status; err.code = data.error; throw err; }
          return data;
        });
      });
  }
  var toastTimer;
  function toast(msg, bad) {
    var t = $('devToast');
    if (!t) return;
    t.textContent = msg;
    t.className = 'on' + (bad ? ' bad' : '');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.className = bad ? 'bad' : ''; }, 2400);
  }
  function setMsg(id, text, ok) {
    var e = $(id); if (!e) return;
    e.textContent = text || '';
    e.className = 'devMsg' + (ok ? ' ok' : '');
  }
  function fmtTime(iso) {
    if (!iso) return '—';
    var d = new Date(iso);
    if (isNaN(d.getTime())) return String(iso);
    function p(n) { return n < 10 ? '0' + n : '' + n; }
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
  }
  function fmtDuration(sec) {
    sec = Math.max(0, Number(sec) || 0);
    var d = Math.floor(sec / 86400); var h = Math.floor(sec % 86400 / 3600); var m = Math.floor(sec % 3600 / 60);
    return (d ? d + ' 天 ' : '') + h + ' 小时 ' + m + ' 分';
  }

  /* ---------- 登录 ---------- */
  var appShown = false;
  function showAuth() {
    appShown = false;
    $('devApp').hidden = true;
    $('devAuth').style.display = 'flex';
    $('devPassword').value = '';
    setTimeout(function () { try { $('devPassword').focus(); } catch (e) {} }, 40);
  }
  function showApp() {
    appShown = true;
    $('devAuth').style.display = 'none';
    $('devApp').hidden = false;
    loadOverview();
    loadUsers();
    loadInvites();
    loadTexts();
  }
  $('devLoginForm').addEventListener('submit', function (ev) {
    ev.preventDefault();
    var pwd = $('devPassword').value;
    if (!pwd) { setMsg('devLoginMsg', '请输入开发者口令'); return; }
    var btn = $('devLoginBtn');
    btn.disabled = true; btn.textContent = '验证中…'; setMsg('devLoginMsg', '');
    api('/dev/login', { method: 'POST', body: JSON.stringify({ password: pwd }) })
      .then(function (d) {
        btn.disabled = false; btn.textContent = '验证并进入';
        setMsg('devLoginMsg', '口令正确，正在进入…', true);
        showApp();
        if (d && d.mustChange) toast('当前仍是默认口令，建议到“口令”页修改');
      })
      .catch(function (e) {
        btn.disabled = false; btn.textContent = '验证并进入';
        setMsg('devLoginMsg', e.message || '口令验证失败');
      });
  });
  $('devLogout').addEventListener('click', function () {
    api('/dev/logout', { method: 'POST', body: '{}' }).catch(function () {}).then(function () { showAuth(); });
  });

  /* ---------- Tabs ---------- */
  Array.prototype.forEach.call(document.querySelectorAll('#devTabs button'), function (btn) {
    btn.addEventListener('click', function () {
      var tab = btn.dataset.tab;
      Array.prototype.forEach.call(document.querySelectorAll('#devTabs button'), function (b) { b.classList.toggle('on', b === btn); });
      Array.prototype.forEach.call(document.querySelectorAll('.devTab'), function (sec) { sec.classList.toggle('on', sec.id === 'tab-' + tab); });
      if (tab === 'overview') loadOverview();
      if (tab === 'users') loadUsers();
      if (tab === 'invites') loadInvites();
      if (tab === 'texts') loadTexts();
    });
  });

  /* ---------- 总览 ---------- */
  function loadOverview() {
    api('/dev/overview').then(function (d) {
      var c = d.counts || {};
      var cards = [
        ['普通账号', c.users], ['教师', c.teachers], ['学生', c.students],
        ['实验方案', c.experiments], ['可用邀请码', c.activeInvites], ['全部邀请码', c.invites],
        ['已覆盖文案', c.texts], ['24 小时访问', c.visits24h], ['累计访问', c.visits]
      ];
      $('devStats').innerHTML = cards.map(function (x) {
        return '<div class="stat"><small>' + esc(x[0]) + '</small><b>' + esc(x[1] == null ? 0 : x[1]) + '</b></div>';
      }).join('');
      var s = d.server || {};
      $('devServerMeta').textContent = 'PID ' + (s.pid || '—');
      var rows = [
        ['运行时长', fmtDuration(s.uptimeSec)], ['启动时间', fmtTime(s.startedAt)],
        ['Node', s.node || '—'], ['内存', (s.memoryMB == null ? '—' : s.memoryMB + ' MB')],
        ['公网地址', s.publicUrl || '未配置'], ['近期服务端错误', (s.errors && s.errors.length) ? String(s.errors.length) + ' 条' : '无']
      ];
      $('devServer').innerHTML = rows.map(function (r) { return '<div><span>' + esc(r[0]) + '</span><b>' + esc(r[1]) + '</b></div>'; }).join('');
      var files = d.files || [];
      $('devFileMeta').textContent = files.length + ' 个文件 / ' + (d.totalLines || 0) + ' 行';
      $('devFiles').innerHTML = files.map(function (f) {
        return '<div class="fileRow"><span>' + esc(f.path) + '</span><span>' + esc(f.lines) + ' 行</span><span>' + esc(f.bytes) + ' B</span></div>';
      }).join('') || '<div class="kv"><div><span>没有可展示的文件</span></div></div>';
    }).catch(function (e) {
      if (e.status === 401) return showAuth();
      toast(e.message || '总览加载失败', true);
    });
  }

  /* ---------- 账号 ---------- */
  function loadUsers() {
    api('/dev/users').then(function (d) {
      var users = d.users || [];
      if (!users.length) { $('devUsers').innerHTML = '<div class="kv"><div><span>暂无账号</span></div></div>'; return; }
      var rows = users.map(function (u) {
        var roleCls = u.role === 'developer' ? 'developer' : u.role === 'teacher' ? 'teacher' : '';
        var roleName = u.role === 'developer' ? '开发者' : u.role === 'teacher' ? '教师' : '学生';
        var login = [u.loginName, u.email].filter(Boolean).join(' / ') || '—';
        var acts = '';
        if (u.role !== 'developer') {
          acts = '<div class="acts">' +
            '<button type="button" data-act="role" data-id="' + esc(u.id) + '" data-next="' + (u.role === 'teacher' ? 'student' : 'teacher') + '">设为' + (u.role === 'teacher' ? '学生' : '教师') + '</button>' +
            '<button type="button" data-act="pass" data-id="' + esc(u.id) + '" data-name="' + esc(u.name) + '">改密码</button>' +
            '<button type="button" class="danger" data-act="del" data-id="' + esc(u.id) + '" data-name="' + esc(u.name) + '">注销</button>' +
            '</div>';
        }
        return '<tr>' +
          '<td>' + esc(u.name || '未命名') + '</td>' +
          '<td class="mono">' + esc(login) + '</td>' +
          '<td><span class="tag ' + roleCls + '">' + esc(roleName) + '</span></td>' +
          '<td>' + esc(u.school || '—') + '</td>' +
          '<td class="mono">' + esc(fmtTime(u.createdAt)) + '</td>' +
          '<td>' + acts + '</td></tr>';
      }).join('');
      $('devUsers').innerHTML = '<table class="tbl"><thead><tr><th>姓名</th><th>登录名 / 邮箱</th><th>角色</th><th>学校</th><th>创建时间</th><th>操作</th></tr></thead><tbody>' + rows + '</tbody></table>';
    }).catch(function (e) { if (e.status === 401) showAuth(); else toast(e.message || '账号加载失败', true); });
  }
  $('devUsersReload').addEventListener('click', loadUsers);
  $('devUsers').addEventListener('click', function (ev) {
    var btn = ev.target.closest('button[data-act]');
    if (!btn) return;
    var uid = btn.dataset.id;
    if (btn.dataset.act === 'role') {
      var next = btn.dataset.next;
      btn.disabled = true;
      api('/dev/users/' + encodeURIComponent(uid) + '/role', { method: 'PATCH', body: JSON.stringify({ role: next }) })
        .then(function () { toast('角色已更新'); loadUsers(); loadOverview(); })
        .catch(function (e) { btn.disabled = false; toast(e.message || '修改失败', true); });
    } else if (btn.dataset.act === 'del') {
      if (!window.confirm('确定注销「' + btn.dataset.name + '」吗？此操作不可撤销。')) return;
      api('/dev/users/' + encodeURIComponent(uid), { method: 'DELETE' })
        .then(function () { toast('账号已注销'); loadUsers(); loadOverview(); })
        .catch(function (e) { toast(e.message || '注销失败', true); });
    } else if (btn.dataset.act === 'pass') {
      openPassModal(uid, btn.dataset.name);
    }
  });
  $('devUserForm').addEventListener('submit', function (ev) {
    ev.preventDefault();
    var payload = {
      name: $('uName').value.trim(), username: $('uLogin').value.trim(), email: $('uEmail').value.trim(),
      password: $('uPass').value, role: $('uRole').value, school: $('uSchool').value.trim()
    };
    if (!payload.name) { setMsg('devUserMsg', '请填写姓名'); return; }
    if (payload.password.length < 6) { setMsg('devUserMsg', '密码至少 6 位'); return; }
    var submit = ev.submitter || $('devUserForm').querySelector('button[type=submit]');
    submit.disabled = true; setMsg('devUserMsg', '正在创建…', true);
    api('/dev/users', { method: 'POST', body: JSON.stringify(payload) })
      .then(function (d) {
        submit.disabled = false;
        setMsg('devUserMsg', '已创建：' + (d.user && d.user.name || payload.name), true);
        $('uPass').value = '';
        loadUsers(); loadOverview();
      })
      .catch(function (e) { submit.disabled = false; setMsg('devUserMsg', e.message || '创建失败'); });
  });
  function openPassModal(uid, name) {
    $('devModalTitle').textContent = '为「' + name + '」设置新密码';
    $('devModalBody').innerHTML = '<label>新密码（6–72 位）<input id="modalNewPass" type="password" autocomplete="new-password"></label>' +
      '<div class="formAct"><button type="button" id="modalPassSave">保存新密码</button><span class="devMsg" id="modalPassMsg"></span></div>';
    $('devModal').hidden = false;
    setTimeout(function () { try { $('modalNewPass').focus(); } catch (e) {} }, 40);
    $('modalPassSave').onclick = function () {
      var pwd = $('modalNewPass').value;
      if (pwd.length < 6 || pwd.length > 72) { setMsg('modalPassMsg', '密码长度需为 6–72 位'); return; }
      api('/dev/users/' + encodeURIComponent(uid) + '/password', { method: 'POST', body: JSON.stringify({ password: pwd }) })
        .then(function () { closeModal(); toast('密码已更新，该账号其他会话已退出'); loadUsers(); })
        .catch(function (e) { setMsg('modalPassMsg', e.message || '修改失败'); });
    };
  }
  function closeModal() { $('devModal').hidden = true; $('devModalBody').innerHTML = ''; }
  $('devModalClose').addEventListener('click', closeModal);
  $('devModal').addEventListener('click', function (ev) { if (ev.target === $('devModal')) closeModal(); });

  /* ---------- 邀请码 ---------- */
  function loadInvites() {
    api('/dev/invites').then(function (d) {
      var list = d.invites || [];
      if (!list.length) { $('devInvites').innerHTML = '<div class="kv"><div><span>还没有邀请码</span></div></div>'; return; }
      var rows = list.map(function (iv) {
        var expired = iv.expiresAt && new Date(iv.expiresAt).getTime() < Date.now();
        var state = iv.revoked ? '<span class="tag off">已撤销</span>' : iv.used ? '<span class="tag">已使用</span>' : expired ? '<span class="tag off">已过期</span>' : '<span class="tag ok">可用</span>';
        var acts = iv.revoked || iv.used ? '' : '<button type="button" class="danger" data-code="' + esc(iv.code) + '">撤销</button>';
        return '<tr>' +
          '<td class="mono">' + esc(iv.code) + '</td>' +
          '<td>' + (iv.role === 'teacher' ? '教师' : '学生') + '</td>' +
          '<td class="mono">' + esc(iv.expiresAt ? fmtTime(iv.expiresAt) : '长期') + '</td>' +
          '<td>' + state + (iv.used && iv.usedName ? ' · ' + esc(iv.usedName) : '') + '</td>' +
          '<td><div class="acts">' + acts + '</div></td></tr>';
      }).join('');
      $('devInvites').innerHTML = '<table class="tbl"><thead><tr><th>邀请码</th><th>角色</th><th>有效期</th><th>状态</th><th>操作</th></tr></thead><tbody>' + rows + '</tbody></table>';
    }).catch(function (e) { if (e.status === 401) showAuth(); else toast(e.message || '邀请码加载失败', true); });
  }
  $('devInvitesReload').addEventListener('click', loadInvites);
  $('devInvites').addEventListener('click', function (ev) {
    var btn = ev.target.closest('button[data-code]');
    if (!btn) return;
    var code = btn.dataset.code;
    if (!window.confirm('确定撤销邀请码「' + code + '」吗？')) return;
    btn.disabled = true;
    api('/dev/invites/' + encodeURIComponent(code), { method: 'DELETE' })
      .then(function () { toast('已撤销'); loadInvites(); loadOverview(); })
      .catch(function (e) { btn.disabled = false; toast(e.message || '撤销失败', true); });
  });
  $('devInviteForm').addEventListener('submit', function (ev) {
    ev.preventDefault();
    var payload = { code: $('iCode').value.trim().toUpperCase(), role: $('iRole').value, days: Number($('iDays').value) || 0 };
    if (!/^[A-Z0-9_-]{3,24}$/.test(payload.code)) { setMsg('devInviteMsg', '邀请码需为 3–24 位字母、数字、横线或下划线'); return; }
    var submit = ev.submitter || $('devInviteForm').querySelector('button[type=submit]');
    submit.disabled = true; setMsg('devInviteMsg', '正在创建…', true);
    api('/dev/invites', { method: 'POST', body: JSON.stringify(payload) })
      .then(function (d) {
        submit.disabled = false;
        setMsg('devInviteMsg', '已生成邀请码：' + (d.invite && d.invite.code || payload.code), true);
        $('iCode').value = '';
        loadInvites(); loadOverview();
      })
      .catch(function (e) { submit.disabled = false; setMsg('devInviteMsg', e.message || '创建失败'); });
  });

  /* ---------- 全局文案 ---------- */
  var QUICK = [
    ['启动页 · 标题', '#splashName'], ['启动页 · 副标题', '#splashSub'], ['启动页 · 加载提示', '#spStat'],
    ['登录页 · 大标题', '#authHeadline'], ['登录页 · 小标签', '#authTag'], ['登录页 · 说明', '#authDesc'],
    ['登录页 · 公式行', '#authFormula'], ['登录页 · 底部说明', '#authPrivateNote'],
    ['开发者登录 · 标题', '#devAuthHeadline'], ['开发者登录 · 同步说明', '#devAuthSyncNote'],
    ['开发者登录 · 功能列表', '#devAuthFeatures'],
    ['手机端 · 登录标题', '#mLoginTitle'], ['手机端 · 登录说明', '#mLoginDesc'],
    ['手机端 · 配对标题', '#mPairTitle'], ['手机端 · 配对说明', '#mPairDesc']
  ];
  var textCache = [];
  function renderQuick() {
    $('quickTexts').innerHTML = QUICK.map(function (q) {
      return '<button type="button" data-sel="' + esc(q[1]) + '">' + esc(q[0]) + '<span style="color:#66736e;margin-left:5px;font-family:monospace">' + esc(q[1]) + '</span></button>';
    }).join('');
  }
  function loadTexts(keepMsg) {
    api('/dev/texts').then(function (d) {
      textCache = d.texts || [];
      $('devTextCount').textContent = textCache.length + ' 条';
      if (!textCache.length) {
        $('devTexts').innerHTML = '<div class="kv"><div><span>还没有覆盖任何文案；页面会显示原本文字</span></div></div>';
      } else {
        var rows = textCache.map(function (t) {
          var preview = String(t.value || '').replace(/\n/g, ' ⏎ ');
          if (preview.length > 80) preview = preview.slice(0, 80) + '…';
          return '<tr>' +
            '<td class="mono">' + esc(t.selector) + '</td>' +
            '<td>' + esc(preview) + '</td>' +
            '<td class="mono">' + esc(fmtTime(t.updated_at)) + '</td>' +
            '<td><div class="acts"><button type="button" data-edit="' + esc(t.selector) + '">编辑</button>' +
            '<button type="button" class="danger" data-del="' + esc(t.selector) + '">删除</button></div></td></tr>';
        }).join('');
        $('devTexts').innerHTML = '<table class="tbl"><thead><tr><th>节点</th><th>当前文案</th><th>更新时间</th><th>操作</th></tr></thead><tbody>' + rows + '</tbody></table>';
      }
      fillEditor($('tSelector').value.trim(), false, keepMsg);
    }).catch(function (e) { if (e.status === 401) showAuth(); else toast(e.message || '文案加载失败', true); });
  }
  function fillEditor(selector, focus, keepMsg) {
    if (!selector) return;
    $('tSelector').value = selector;
    $('devTextTargetHint').textContent = '目标：' + selector;
    var found = null;
    for (var i = 0; i < textCache.length; i++) if (textCache[i].selector === selector) found = textCache[i];
    $('tValue').value = found ? found.value : '';
    $('tValue').placeholder = found ? '' : '该节点尚未覆盖。留空保存会恢复页面原本文案。';
    if (!keepMsg) setMsg('devTextMsg', found ? '已读取当前覆盖文案' : '当前未覆盖，显示页面原本文案');
    if (focus) { try { $('tValue').focus(); } catch (e) {} }
  }
  $('quickTexts').addEventListener('click', function (ev) {
    var btn = ev.target.closest('button[data-sel]');
    if (!btn) return;
    fillEditor(btn.dataset.sel, true);
  });
  $('tSelector').addEventListener('change', function () { fillEditor($('tSelector').value.trim(), false); });
  $('tLoad').addEventListener('click', function () {
    var sel = $('tSelector').value.trim();
    if (!/^#[A-Za-z][A-Za-z0-9_-]{0,79}$/.test(sel)) { setMsg('devTextMsg', '节点必须是 #id 形式'); return; }
    fillEditor(sel, false);
  });
  $('tSave').addEventListener('click', function () {
    var sel = $('tSelector').value.trim();
    if (!/^#[A-Za-z][A-Za-z0-9_-]{0,79}$/.test(sel)) { setMsg('devTextMsg', '节点必须是 #id 形式'); return; }
    var val = $('tValue').value;
    var btn = $('tSave'); btn.disabled = true; setMsg('devTextMsg', '正在保存…', true);
    api('/dev/texts', { method: 'POST', body: JSON.stringify({ selector: sel, kind: 'text', value: val }) })
      .then(function (d) {
        btn.disabled = false;
        textCache = d.texts || [];
        setMsg('devTextMsg', val.trim() ? '已保存，所有端刷新后同步生效' : '已删除覆盖，恢复原本文案', true);
        toast(val.trim() ? '文案已同步保存' : '已恢复原本文案');
        loadTexts(true);
      })
      .catch(function (e) { btn.disabled = false; setMsg('devTextMsg', e.message || '保存失败'); });
  });
  $('tClear').addEventListener('click', function () {
    var sel = $('tSelector').value.trim();
    if (!/^#[A-Za-z][A-Za-z0-9_-]{0,79}$/.test(sel)) { setMsg('devTextMsg', '节点必须是 #id 形式'); return; }
    if (!window.confirm('删除「' + sel + '」的覆盖文案，恢复页面原本文字？')) return;
    api('/dev/texts?selector=' + encodeURIComponent(sel), { method: 'DELETE' })
      .then(function (d) {
        textCache = d.texts || [];
        $('tValue').value = '';
        setMsg('devTextMsg', '已恢复原本文案', true);
        toast('已恢复原本文案');
        loadTexts(true);
      })
      .catch(function (e) { setMsg('devTextMsg', e.message || '删除失败'); });
  });
  $('devTexts').addEventListener('click', function (ev) {
    var editBtn = ev.target.closest('button[data-edit]');
    if (editBtn) { fillEditor(editBtn.dataset.edit, true); try { $('tSelector').scrollIntoView({ block: 'center', behavior: 'smooth' }); } catch (e) {} return; }
    var delBtn = ev.target.closest('button[data-del]');
    if (!delBtn) return;
    var sel = delBtn.dataset.del;
    if (!window.confirm('删除「' + sel + '」的覆盖文案，恢复页面原本文字？')) return;
    api('/dev/texts?selector=' + encodeURIComponent(sel), { method: 'DELETE' })
      .then(function (d) {
        textCache = d.texts || [];
        if ($('tSelector').value.trim() === sel) $('tValue').value = '';
        toast('已恢复原本文案');
        loadTexts();
      })
      .catch(function (e) { toast(e.message || '删除失败', true); });
  });

  /* ---------- 修改开发者口令 ---------- */
  $('devPassForm').addEventListener('submit', function (ev) {
    ev.preventDefault();
    var cur = $('pCurrent').value, next = $('pNext').value, next2 = $('pNext2').value;
    if (next.length < 6 || next.length > 72) { setMsg('devPassMsg', '新口令长度需为 6–72 位'); return; }
    if (next !== next2) { setMsg('devPassMsg', '两次输入的新口令不一致'); return; }
    var btn = $('devPassForm').querySelector('button[type=submit]');
    btn.disabled = true; setMsg('devPassMsg', '正在修改…', true);
    api('/dev/password', { method: 'POST', body: JSON.stringify({ current: cur, next: next }) })
      .then(function () {
        btn.disabled = false;
        setMsg('devPassMsg', '口令已更新，即将返回登录页…', true);
        setTimeout(showAuth, 1200);
      })
      .catch(function (e) { btn.disabled = false; setMsg('devPassMsg', e.message || '修改失败'); });
  });

  /* ---------- 启动 ---------- */
  renderQuick();
  api('/dev/me').then(function () { showApp(); }).catch(function () { showAuth(); });
})();