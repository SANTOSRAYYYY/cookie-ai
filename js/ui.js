/* ===== UI 基础件：DOM 查询 / 弹层 / 轻提示 / 语音 / 分享 / 导航 =====
 * 视图层与动作层都依赖它；它不依赖任何业务模块，避免循环引用。
 */
export const $ = s => document.querySelector(s);

// 导航由 app.js 启动时注入，避免 ui → app 反向依赖
let _navigate = null;
export function setNavigator(fn) { _navigate = fn; }
export function go(page, params = {}) {
  if (_navigate) _navigate(page, params);
}

// 全局重渲染钩子（供 ai.js 等异步模块在拿到新数据后刷新界面）
let _render = null;
export function setRenderer(fn) { _render = fn; }
export function render() { if (_render) _render(); }

let _sheetReturn = null;
export function sheet(html) {
  const el = $('#sheet');
  if (!el) return;
  if (!el.classList.contains('on')) _sheetReturn = document.activeElement || null;
  el.innerHTML = `<div class="mask" data-act="close-sheet" aria-hidden="true"></div><div class="sheet" role="dialog" aria-modal="true">${html}</div>`;
  el.classList.add('on');
  // 弹层打开时锁住背景滚动（关闭时恢复，避免页面被“带跑”）
  if (document.body && document.body.style) document.body.style.overflow = 'hidden';
  const dialog = el.querySelector('.sheet');
  const title = dialog && dialog.querySelector('h3');
  if (dialog && title) {
    title.id = 'sheet-title';
    dialog.setAttribute('aria-labelledby', 'sheet-title');
  } else if (dialog) {
    dialog.setAttribute('aria-label', '对话框');
  }
  const focusable = dialog && dialog.querySelector('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])');
  if (focusable && focusable.focus) focusable.focus();
  else if (dialog && dialog.focus) {
    dialog.setAttribute('tabindex', '-1');
    dialog.focus();
  }
}
export function closeSheet() {
  const el = $('#sheet');
  if (el) el.classList.remove('on');
  if (document.body && document.body.style) document.body.style.overflow = '';
  const back = _sheetReturn;
  _sheetReturn = null;
  if (back && back.focus && document.contains && document.contains(back)) back.focus();
}

let toastTimer;
export function toast(msg) {
  const t = $('#toast');
  if (!t) return;
  t.textContent = msg;
  t.classList.add('on');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('on'), 2200);
}

// 语音播报（TTS，浏览器原生；不支持时静默）
export function speak(text) {
  if (!('speechSynthesis' in window)) return;
  try {
    const u = new SpeechSynthesisUtterance(text);
    u.lang = 'zh-CN'; u.rate = 1.05;
    speechSynthesis.cancel();
    speechSynthesis.speak(u);
  } catch (e) { /* 忽略 */ }
}

export function shareText(text) {
  if (navigator.share) {
    navigator.share({ title: 'AI小灶 · 做饭省钱', text })
      .then(() => toast('已分享 🎉')).catch(() => {});
  } else if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(text)
      .then(() => toast('分享文案已复制 ✅'))
      .catch(() => toast('分享失败'));
  } else toast('当前环境不支持分享');
}
