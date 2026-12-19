/* 全局文案覆盖：开发者保存的文案同步到教师端、学生端、手机端和开发者页。
   加载页与登录页也包含在内。文案按纯文本处理，换行显示为 <br>，避免 HTML 注入和乱码。 */
(function () {
  'use strict';
  var items = [];
  var applying = false;

  function escapeHtml(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c];
    });
  }
  function renderValue(kind, value) {
    if (kind === 'html') {
      // 只允许 <br> 换行标签，其余 HTML 一律转义
      return escapeHtml(String(value || '').replace(/<br\s*\/?>/gi, '\n')).replace(/\n/g, '<br>');
    }
    return escapeHtml(String(value == null ? '' : value).replace(/\r\n/g, '\n')).replace(/\n/g, '<br>');
  }
  function applyOne(item) {
    var nodes;
    try { nodes = document.querySelectorAll(item.selector); } catch (e) { return; }
    if (!nodes || !nodes.length) return;
    var html = renderValue(item.kind, item.value);
    for (var i = 0; i < nodes.length; i++) {
      var el = nodes[i];
      if (el.getAttribute('data-global-text') === item.selector + '\u0001' + html) continue;
      if (el.innerHTML === html) { el.setAttribute('data-global-text', item.selector + '\u0001' + html); continue; }
      el.innerHTML = html;
      el.setAttribute('data-global-text', item.selector + '\u0001' + html);
    }
  }
  function applyAll() {
    if (applying || !items.length) return;
    applying = true;
    try { for (var i = 0; i < items.length; i++) applyOne(items[i]); }
    finally { applying = false; }
  }
  function load() {
    return fetch('/api/texts', { cache: 'no-store', credentials: 'same-origin' })
      .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
      .then(function (data) { items = Array.isArray(data && data.texts) ? data.texts : []; applyAll(); return items; })
      .catch(function (e) { console.warn('[global-texts] 文案加载失败：' + (e && e.message || e)); return []; });
  }
  function showFatal(msg) {
    try {
      var box = document.getElementById('globalErr');
      if (!box) {
        box = document.createElement('div');
        box.id = 'globalErr';
        box.style.cssText = 'position:fixed;left:50%;bottom:16px;transform:translateX(-50%);z-index:99999;max-width:90vw;padding:8px 12px;border:1px solid #9e5a52;border-radius:4px;background:#2b1c1a;color:#f3c7bf;font:12px/1.5 sans-serif;display:none;white-space:pre-wrap';
        document.body.appendChild(box);
      }
      box.textContent = msg;
      box.style.display = 'block';
      clearTimeout(showFatal._t);
      showFatal._t = setTimeout(function () { box.style.display = 'none'; }, 6000);
    } catch (e) {}
  }
  window.addEventListener('error', function (ev) {
    console.error('[page error]', ev.error || ev.message);
    showFatal('页面脚本出错：' + (ev.message || '未知错误'));
  });
  window.addEventListener('unhandledrejection', function (ev) {
    var reason = ev.reason;
    console.error('[unhandled promise]', reason);
    showFatal('页面请求出错：' + (reason && reason.message || reason || '未知错误'));
  });

  var scheduled = false;
  function schedule() {
    if (scheduled) return;
    scheduled = true;
    (window.requestAnimationFrame || setTimeout)(function () { scheduled = false; applyAll(); }, 16);
  }
  function start() {
    window.__globalTextsReady = load();
    if (document.body && window.MutationObserver) {
      new MutationObserver(function (muts) {
        if (applying || !items.length) return;
        for (var i = 0; i < muts.length; i++) {
          if (muts[i].type === 'childList' && muts[i].addedNodes.length) { schedule(); break; }
        }
      }).observe(document.body, { childList: true, subtree: true });
    }
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
  window.__globalTexts = { reload: load, list: function () { return items.slice(); } };
})();
