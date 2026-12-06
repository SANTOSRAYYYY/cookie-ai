/* ===== 应用入口：路由 / 动作表 / 事件绑定 / 启动 ===== */
import {
  INGREDIENTS, DISH_BY_ID, MOCK_ORDERS, guessShelf,
  RECOGNITION_SCENES, MEMBER_TEMPLATES, DISLIKE_TAGS, estimateMeal,
} from './data.js';
import { Store, expiringNames } from './store.js';
import { Session } from './session.js';
import {
  $, toast, sheet, closeSheet, speak, shareText,
  setNavigator, setRenderer, go,
} from './ui.js';
import { esc, fmtMoney, monthKey, delay, httpUrl } from './utils.js';
import { selHeadcount, selEquivalents } from './family.js';
import { recommendMenu, swapRecDish, buildRecCtx, menuReasons } from './rec.js';
import { AI } from './ai.js';
import { ROBOT, dispatchResult } from './robot.js';
import { parseOrderText } from './market.js';
import {
  startAIPlan, cancelAIPlan, clearRecError, runQuickFlow, startCooking, currentOrderDraft, importPurchased, importRecognized, finishMeal,
  saveCookProgress, clearCookProgress,
  startWeekPlanAI, stopWeekPlan, startWeekPlanRules, retryFailedMeals, rerollMeal,
} from './actions.js';
import { vHome, pantryRowsHTML } from './views/home.js';
import { vRecognize } from './views/recognize.js';
import { vCook, dishListHTML } from './views/cook.js';
import { vConfirm, vOrder, vCookMode, vCelebrate } from './views/mealflow.js';
import { vRecords } from './views/records.js';
import { vSettings, memberEditSheet, renderMemberSheet } from './views/settings.js';
import { vWeek } from './views/week.js';
import { vChat, vDish } from './views/assistant.js';
import { vAuth } from './views/auth.js';
import {
  accountStatus, statusLine, check, consume, register, login, logout,
  PLANS, FEATURES, FREE_MODE, describePayment, applyServerEntitlement,
} from './entitle.js';
import { Api } from './api.js';
import { Sync } from './sync.js';
import { syncLabel } from './sync-policy.js';
import { registerAccount, loginAccount, logoutAccount, resetAccountPassword } from './account.js';
import { fillEmptyWeekDays } from './actions.js';
import { openSharePreview, saveCurrentCard, shareCurrentCard } from './sharecard.js';
import { dismissTip, resetTips } from './onboarding.js';
import { pantryEditSheet, stepQty, manualAddSheet, importSheet } from './views/sheets.js';
import { icon } from './icons.js';

// ---------- 路由 ----------
const VIEWS = {
  home: vHome, recognize: vRecognize, cook: vCook, confirm: vConfirm, order: vOrder,
  cookmode: vCookMode, celebrate: vCelebrate, records: vRecords, settings: vSettings,
  week: vWeek, chat: vChat, dish: vDish, auth: vAuth,
};
const TAB_PAGES = ['home', 'cook', 'records', 'settings'];
const FALLBACK = { confirm: 'cook', dish: 'cook', celebrate: 'home', order: 'confirm', cookmode: 'confirm' };

// ---------- 外观主题 ----------
// auto 跟随系统；light / dark 由用户在「我的 → 外观」里固定
function themeMode() {
  const m = Store.state && Store.state.settings ? Store.state.settings.theme : 'auto';
  return ['auto', 'light', 'dark'].includes(m) ? m : 'auto';
}

function applyTheme() {
  const mode = themeMode();
  const sysDark = !!(window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches);
  const dark = mode === 'dark' || (mode === 'auto' && sysDark);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  document.documentElement.style.colorScheme = dark ? 'dark' : 'light';
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.content = dark ? '#111713' : '#f5f2ea';
}

// index.html 里的静态图标（tabbar / 回到顶部）
function paintStaticIcons() {
  document.querySelectorAll('[data-icon]').forEach(el => {
    el.innerHTML = icon(el.dataset.icon);
  });
}


function navigate(page, params = {}) {
  Session.page = page;
  Session.params = params || {};
  renderScreen();
}

// opts.keepScroll：高频局部操作（选菜/勾步骤）不跳回顶部
function renderScreen(opts = {}) {
  const fn = VIEWS[Session.page] || vHome;
  let html = '';
  try {
    html = fn();
  } catch (e) {
    console.error('视图渲染失败：', e);
    html = `<div class="card"><b>页面出错了</b><small class="hint">${esc(e.message)}</small>
      <button class="btn ghost" data-act="tab" data-arg="home">回厨房</button></div>`;
  }
  if (!html) {
    // 视图自身判定该跳走（数据不足/菜不存在）
    const page = FALLBACK[Session.page];
    if (page) { Session.page = page; renderScreen(); return; }
  }
  $('#screen').innerHTML = html;
  $('#screen').classList.toggle('no-anim', !!opts.keepScroll);
  $('#tabbar').style.display = TAB_PAGES.includes(Session.page) ? 'flex' : 'none';
  document.querySelectorAll('#tabbar button').forEach(b => {
    const on = b.dataset.arg === Session.page;
    b.classList.toggle('on', on);
    if (on) b.setAttribute('aria-current', 'page');
    else b.removeAttribute('aria-current');
  });
  if (!opts.keepScroll && !opts.keepFocus) window.scrollTo(0, 0);
  enhanceA11y();
  updateBackTop();
}

// ---------- 回到顶部 ----------
function updateBackTop() {
  const btn = document.getElementById('backtop');
  if (!btn) return;
  const y = window.scrollY || 0;
  const show = y > 420;
  btn.classList.toggle('show', show);
  btn.hidden = !show;

  // 避开底部悬浮元素：底部 tabbar / 确认页 CTA / 选菜栏
  const tabbarShown = $('#tabbar').style.display !== 'none';
  btn.classList.toggle('no-tab', !tabbarShown);
  document.documentElement.style.setProperty('--tab-offset', (tabbarShown ? ($('#tabbar').offsetHeight || 64) : 0) + 'px');
  const bar = document.querySelector('.cta-bar') || document.querySelector('.selbar');
  document.documentElement.style.setProperty('--bar-h', ((bar && bar.offsetHeight) || 0) + (bar ? 8 : 0) + 'px');
}

window.addEventListener('scroll', updateBackTop, { passive: true });
window.addEventListener('resize', updateBackTop);

document.getElementById('backtop').addEventListener('click', () => {
  const reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  window.scrollTo({ top: 0, behavior: reduce ? 'auto' : 'smooth' });
  updateBackTop();
});

// 让「挂在 div 上的按钮」也能被键盘/读屏使用
function enhanceA11y() {
  document.querySelectorAll('#screen [data-act], #sheet [data-act]').forEach(el => {
    if (el.tagName === 'BUTTON' || el.tagName === 'INPUT' || el.tagName === 'SELECT') return;
    if (!el.hasAttribute('role')) el.setAttribute('role', 'button');
    if (!el.hasAttribute('tabindex')) el.setAttribute('tabindex', '0');
  });
}

setNavigator(navigate);
setRenderer(() => renderScreen({ keepScroll: true }));   // 异步刷新不打断滚动

// ---------- 动作表 ----------
// ---------- 付费墙（支付宝；免费模式或缺少密钥时不会开通）----------
function openPaywall(featureKey) {
  const f = FEATURES[featureKey];
  const st = accountStatus();
  const plans = Object.values(PLANS).map(p => `
    <div class="platcard plan ${p.key === 'yearly' ? 'hot' : ''}" data-act="pay-plan" data-arg="${p.key}">
      <b>${p.label} ¥${p.price}</b><small>${p.note}</small>
      ${p.key === 'yearly' ? '<span class="badge warn" style="margin-left:6px">推荐</span>' : ''}
    </div>`).join('');
  sheet(`
    <h3>${f ? f.icon : '✨'} ${f ? esc(f.label) : '会员专享'}</h3>
    ${f ? `<small class="hint">${esc(f.desc)}</small>
    <div class="irow"><span>免费/游客</span><small class="mut">${esc(f.free)}</small></div>
    <div class="irow"><span>注册试用</span><small class="mut">${esc(f.trial)}</small></div>
    <div class="irow"><span>会员</span><b style="color:#15803d">${esc(f.member)}</b></div>` : ''}
    <div class="plat" style="margin-top:14px">${plans}</div>
    <button class="btn primary" data-act="pay-checkout">${describePayment(Session.publicConfig && Session.publicConfig.pay && Session.publicConfig.pay.alipay).canCharge ? '去支付宝支付' : '查看支付说明'}</button>
    ${st.status === 'guest' ? '<button class="btn ghost" data-act="tab" data-arg="auth">先注册领 7 天试用</button>' : ''}
    <small class="hint center">${esc(describePayment(Session.publicConfig && Session.publicConfig.pay && Session.publicConfig.pay.alipay).text)}</small>`);
}

const ACTIONS = {
  // 导航
  'tab': arg => go(arg),

  // 注册 / 登录（邮箱 + 密码）
  'auth-mode': arg => {
    readAuthFields();
    Session.auth.mode = arg;
    Session.auth.err = '';
    renderScreen();
  },
  'auth-send-code': async () => {
    readAuthFields();
    const email = (Session.auth.email || '').trim();
    Session.auth.email = email;
    const btn = document.querySelector('[data-act="auth-send-code"]');
    if (btn && btn.disabled) return;
    if (!email || !email.includes('@')) {
      Session.auth.err = '请先填写邮箱';
      renderScreen();
      return;
    }
    const purpose = Session.auth.mode === 'reset' ? 'reset' : 'register';
    if (btn) { btn.disabled = true; btn.textContent = '发送中…'; }
    try {
      const r = await Api.sendCode(email, purpose);
      Session.auth.err = '';
      toast(r.message || '验证码已处理');
    } catch (e) {
      Session.auth.err = e.message || '验证码发送失败';
      renderScreen();
    } finally {
      const again = document.querySelector('[data-act="auth-send-code"]');
      if (again) { again.disabled = false; again.textContent = '获取验证码'; }
    }
  },
  'auth-oauth': async arg => {
    try {
      const r = await Api.oauthStart(arg);
      const href = httpUrl(r && r.url);
      if (!href) { toast(r && r.url ? '登录地址无效' : '登录地址没有生成'); return; }
      location.href = href;
    } catch (e) {
      toast(e.message || '该登录方式未配置');
    }
  },
  'auth-submit': async () => {
    const email = (($('#auth-email') || {}).value || '').trim();
    const password = (($('#auth-password') || {}).value || '');
    const code = (($('#auth-code') || {}).value || '').trim();
    const agreed = Session.auth.mode === 'reset' ? true : !!($('#auth-agree') || {}).checked;
    Session.auth.email = email; Session.auth.password = password; Session.auth.code = code; Session.auth.agreed = agreed;
    if (!agreed) { Session.auth.err = '请先同意用户协议与隐私政策'; renderScreen(); return; }
    if (Session.auth.busy) return;
    Session.auth.busy = true;
    const btn = document.querySelector('[data-act="auth-submit"]');
    if (btn) { btn.disabled = true; btn.textContent = '请稍候…'; }
    try {
      const mode = Session.auth.mode;
      if (mode === 'reset') {
        const r = await resetAccountPassword(email, code, password);
        Session.auth.err = r.ok ? '' : r.msg;
        if (r.ok) { Session.auth.mode = 'login'; Session.auth.password = ''; toast(r.msg); }
        renderScreen();
        return;
      }
      const r = mode === 'login' ? await loginAccount(email, password) : await registerAccount(email, password, code);
      if (!r.ok) { Session.auth.err = r.msg; renderScreen(); return; }
      Session.auth.password = '';
      Session.auth.code = '';
      Session.rec.dirty = true;
      Session.auth.err = '';
      const msg = r.offline
        ? (r.msg || '已进入本机模式')
        : (mode === 'login' ? '登录成功，数据已同步 ☁️' : '注册成功，已开启云同步 ☁️');
      toast(msg);
      go('home');
    } finally {
      Session.auth.busy = false;
      const b2 = document.querySelector('[data-act="auth-submit"]');
      if (b2) {
        b2.disabled = false;
        b2.textContent = Session.auth.mode === 'login' ? '登录' : (Session.auth.mode === 'reset' ? '重置密码' : '注册并开始使用');
      }
    }
  },
  'auth-guest': () => {
    Session.auth.password = '';
    Session.auth.code = '';
    Store.state.seenWelcome = true;
    Store.save();
    go('home');
  },
  'auth-logout': async () => {
    await logoutAccount();
    Session.auth.password = '';
    Session.rec.dirty = true;
    toast('已退出登录');
    go('settings');
  },
  'cloud-bind': () => {
    const a = Store.state.account;
    Session.auth = { email: a ? a.email : '', password: '', code: '', agreed: true, mode: 'login', err: '' };
    go('auth');
  },
  'sync-now': () => Sync.syncNow(),
  'sync-keep-cloud': () => Sync.keepCloud(),
  'sync-keep-local': () => Sync.keepLocal(),
  'import-data': () => $('#data-file').click(),
  'do-import': () => {
    const data = Session.pendingImport;
    if (!data) { closeSheet(); return; }
    Session.pendingImport = null;
    // 备份文件不含账号/配额，导入后要保留当前登录态，避免「导入一次就掉线」
    const keep = {
      account: Store.state.account,
      usage: Store.state.usage,
      seenWelcome: Store.state.seenWelcome,
    };
    Store.replaceState(data);
    if (keep.account) Store.state.account = keep.account;
    if (keep.usage) Store.state.usage = keep.usage;
    if (keep.seenWelcome) Store.state.seenWelcome = true;
    Store.state.updatedAt = Date.now();
    Store.save();                       // 触发同步上传
    Session.rec.dirty = true;
    closeSheet();
    toast('数据已导入 ✅');
    go('home');
  },
  'open-paywall': arg => {
    if (FREE_MODE) { toast('当前所有功能免费开放，无需开通'); return; }
    openPaywall(arg || 'member');
  },
  'pay-checkout': async () => {
    const pay = Session.publicConfig && Session.publicConfig.pay && Session.publicConfig.pay.alipay;
    const desc = describePayment(pay);
    if (!desc.canCharge) { toast(desc.text); return; }
    if (accountStatus().status === 'guest') { closeSheet(); go('auth'); return; }
    const planKey = Session.payPlan || 'yearly';
    try {
      const r = await Api.createAlipayOrder(planKey);
      Session.pendingPay = r;
      if (r.paid) { toast('服务器返回了已支付，但创建订单不应该直接成功'); return; }
      const payHref = httpUrl(r.payUrl);
      if (payHref) window.open(payHref, '_blank', 'noopener,noreferrer');
      sheet(`<h3>等待支付宝确认</h3>
        <small class="hint">订单 ${esc(r.orderId)} 仍是待支付。完成付款后点刷新；没到账不会开通会员。</small>
        <button class="btn primary" data-act="pay-refresh">我已支付，刷新状态</button>`);
    } catch (e) {
      toast(e.message || '没有创建支付订单');
    }
  },
  'pay-refresh': async () => {
    const id = Session.pendingPay && Session.pendingPay.orderId;
    if (!id) { toast('没有待确认的订单'); return; }
    try {
      const r = await Api.payOrder(id);
      if (!r.order || r.order.status !== 'paid') { toast('订单仍未支付'); return; }
      const me = await Api.me();
      applyServerEntitlement(me.user);
      Store.save();
      closeSheet();
      toast('支付已确认，会员期限已更新');
      renderScreen({ keepScroll: true });
    } catch (e) {
      toast(e.message || '还不能确认支付结果');
    }
  },
  'pay-plan': arg => { Session.payPlan = arg; toast(`已选 ${PLANS[arg].label} ¥${PLANS[arg].price}`); },
  'close-sheet': () => {
    if (Session.sheetDirty) {
      Session.sheetDirty = false;
      sheet(`<h3>放弃未保存的修改？</h3>
        <div class="btnrow"><button class="btn ghost" data-act="keep-editing">继续编辑</button>
        <button class="btn danger" data-act="do-close-sheet">放弃</button></div>`);
      return;
    }
    closeSheet();
  },
  'do-close-sheet': () => { closeSheet(); },
  'keep-editing': () => { renderMemberSheet(); },

  // 识别 / ⚡快速模式
  'open-recognize': () => {
    Session.recog = { img: null, sceneLabel: '', meta: null, loading: false, items: null, chosen: [] };
    Session.quickFlow = false; Session.quickPhase = '';
    go('recognize');
  },
  'retake': () => {
    Session.recog = { img: null, sceneLabel: '', meta: null, loading: false, items: null, chosen: [] };
    Session.quickPhase = '';
    renderScreen();
  },
  'recog-back': () => {
    Session.quickGenId += 1;                 // 作废在途识别/排菜
    Session.quickFlow = false; Session.quickPhase = '';
    go('home');
  },
  'choose-photo': () => { Session.quickFlow = false; $('#file-input').click(); },
  'quick-photo': () => { Session.quickFlow = true; $('#file-input').click(); },
  'demo-photo': async () => {
    if (Session.quickGenId && Session.quickPhase) { toast('正在处理上一张照片…'); return; }
    const scene = RECOGNITION_SCENES[AI.sceneIdx % RECOGNITION_SCENES.length];
    Session.recog = { img: 'demo', sceneLabel: scene.label, meta: { size: Date.now(), name: 'qdemo' + AI.sceneIdx }, loading: true, items: null, chosen: [] };
    AI.sceneIdx += 1;
    Session.quickFlow = true; Session.quickPhase = 'recognizing';
    renderScreen();
    await delay(900);
    await runQuickFlow('demo', Session.recog.meta, { allowMock: true });
  },
  'demo-photo-normal': async () => {
    const scene = RECOGNITION_SCENES[AI.sceneIdx % RECOGNITION_SCENES.length];
    Session.recog = { img: 'demo', sceneLabel: scene.label, meta: { size: Date.now(), name: 'demo' + AI.sceneIdx }, loading: true, items: null, chosen: [] };
    AI.sceneIdx += 1;
    renderScreen();
    await delay(1000);
    Session.recog.items = AI.demoScene();
    Session.recog.loading = false;
    Session.recog.chosen = Session.recog.items.map(() => true);
    renderScreen();
  },
  'confirm-add': () => {
    const boxes = [...document.querySelectorAll('[data-rchk]')];
    const qtys = [...document.querySelectorAll('[data-rqty]')];
    const picked = (Session.recog.items || []).map((it, i) => ({
      name: it.name,
      qty: parseFloat(qtys[i] && qtys[i].value) || it.qty,
      shelf: it.shelf,
      chosen: !!(boxes[i] && boxes[i].checked),
    }));
    const r = importRecognized(picked);
    if (r.ok) { toast(`已入库 ${r.count} 种食材 🎉`); go('home'); }
    else toast(picked.some(it => it.chosen) ? '没有可入库的食材' : '未选择任何食材');
  },

  // 存粮
  'open-manual': () => manualAddSheet(),
  'ma-save': () => {
    const rawName = ($('#ma-name').value || '').trim();
    const name = Store.validName(rawName);
    if (!name) { toast('名称无效（1~20 字，且不能是特殊保留名）'); return; }
    const qtyNum = parseFloat($('#ma-qty').value);
    if (!Number.isFinite(qtyNum) || qtyNum <= 0) { toast('请填写数量'); return; }
    const qty = Math.max(0.1, qtyNum);
    const exp = $('#ma-exp').value || Store.today(7);
    const info = INGREDIENTS[name];
    const unitSel = document.getElementById('ma-unit');
    const unit = info ? info.unit : ((unitSel && unitSel.value) || 'g');
    const refreshBox = document.getElementById('ma-refresh-exp');
    const refreshExpiry = !!(refreshBox && refreshBox.checked);
    Store.batch(() => {
      Store.addIngredient(name, qty, exp, refreshExpiry);
      const p = Store.state.pantry[name];
      if (p) p.unit = unit;                 // 自定义食材的单位不再被丢弃；目录食材同步目录单位
    });
    closeSheet();
    toast(info ? `${name} 已入库 🎉` : `${name} 已入库（自定义食材暂不参与菜谱缺货计算）`);
    renderScreen({ keepScroll: true });
  },
  'open-import': () => importSheet(),
  'do-import-order': arg => {
    const o = MOCK_ORDERS[+arg];
    if (!o) return;
    Store.batch(() => {
      o.items.forEach(([n, q]) => Store.addIngredient(n, q, Store.today((INGREDIENTS[n] || {}).shelf || 7), true));
    });
    closeSheet(); toast(`已把示例清单写入存粮（${o.items.length} 种）`);
    renderScreen({ keepScroll: true });
  },
  'pantry-edit': arg => pantryEditSheet(arg),
  'pe-minus': () => stepQty(-1),
  'pe-plus': () => stepQty(1),
  'pe-save': arg => {
    const q = Math.max(0, parseFloat($('#pe-qty').value) || 0);
    const e = $('#pe-exp').value || Store.today(7);
    Store.batch(() => {
      const old = Store.state.pantry[arg];
      const unit = old && old.unit;
      Store.setIngredient(arg, q, e);
      if (unit && Store.state.pantry[arg]) Store.state.pantry[arg].unit = unit;   // setIngredient 会重建条目
    });
    closeSheet(); renderScreen({ keepScroll: true });
  },
  'pe-del': arg => {
    sheet(`<h3>删除「${esc(arg)}」？</h3>
      <small class="hint">删除后无法恢复。</small>
      <div class="btnrow"><button class="btn ghost" data-act="close-sheet">取消</button>
      <button class="btn danger" data-act="pe-del-yes" data-arg="${esc(arg)}">删除</button></div>`);
  },
  'pe-del-yes': arg => {
    Store.removeIngredient(arg); closeSheet(); renderScreen({ keepScroll: true }); toast('已删除');
  },

  // 存粮筛选：只刷新列表，不整页重绘（chips 的选中态就地更新）
  'pantry-filter': arg => {
    Session.pantryFilter = arg || '全部';
    document.querySelectorAll('[data-act="pantry-filter"]').forEach(b => {
      const on = b.dataset.arg === Session.pantryFilter;
      b.classList.toggle('on', on);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
    const rows = document.getElementById('pantryrows');
    if (rows) rows.innerHTML = pantryRowsHTML();
  },
  'pantry-clear-filter': () => {
    Session.pantryFilter = '全部';
    Session.pantryQuery = '';
    const q = document.getElementById('pantry-q');
    if (q) q.value = '';
    document.querySelectorAll('[data-act="pantry-filter"]').forEach(b => {
      const on = b.dataset.arg === '全部';
      b.classList.toggle('on', on);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
    const rows = document.getElementById('pantryrows');
    if (rows) rows.innerHTML = pantryRowsHTML();
  },

  // 存粮批量选择
  'pantry-select-mode': () => {
    Session.pantrySelect = !Session.pantrySelect;
    Session.pantrySel = [];
    const btn = document.querySelector('[data-act="pantry-select-mode"]');
    if (btn) {
      btn.innerHTML = Session.pantrySelect ? icon('check') + ' 完成' : icon('list-checks') + ' 整理';
      btn.setAttribute('aria-label', Session.pantrySelect ? '退出存粮整理' : '整理存粮');
    }
    const rows = document.getElementById('pantryrows');
    if (rows) rows.innerHTML = pantryRowsHTML();
  },
  'pantry-check': arg => {
    if (!Session.pantrySelect || !arg) return;
    const sel = Array.isArray(Session.pantrySel) ? Session.pantrySel : [];
    const i = sel.indexOf(arg);
    if (i >= 0) sel.splice(i, 1); else sel.push(arg);
    Session.pantrySel = sel;
    const rows = document.getElementById('pantryrows');
    if (rows) rows.innerHTML = pantryRowsHTML();
  },
  'pantry-select-all': () => {
    if (!Session.pantrySelect) return;
    const sel = Array.isArray(Session.pantrySel) ? Session.pantrySel : [];
    document.querySelectorAll('#pantryrows .pitem[data-act="pantry-check"]').forEach(el => {
      const n = el.dataset.arg;
      if (n && !sel.includes(n)) sel.push(n);
    });
    Session.pantrySel = sel;
    const rows = document.getElementById('pantryrows');
    if (rows) rows.innerHTML = pantryRowsHTML();
  },
  'pantry-select-cancel': () => {
    Session.pantrySelect = false;
    Session.pantrySel = [];
    const btn = document.querySelector('[data-act="pantry-select-mode"]');
    if (btn) { btn.innerHTML = icon('list-checks') + ' 整理'; btn.setAttribute('aria-label', '整理存粮'); }
    const rows = document.getElementById('pantryrows');
    if (rows) rows.innerHTML = pantryRowsHTML();
  },
  'pantry-batch-del': () => {
    const sel = Array.isArray(Session.pantrySel) ? Session.pantrySel.filter(n => Store.state.pantry[n]) : [];
    if (!sel.length) { toast('请先选择要删除的食材'); return; }
    sheet(`<h3>删除选中的 ${sel.length} 项存粮？</h3>
      <small class="hint">${sel.slice(0, 6).map(n => esc(n)).join('、')}${sel.length > 6 ? ` 等 ${sel.length} 项` : ''}，删除后无法恢复。</small>
      <div class="btnrow"><button class="btn ghost" data-act="close-sheet">取消</button>
      <button class="btn danger" data-act="pantry-batch-del-yes">${icon('trash-2')} 删除</button></div>`);
  },
  'pantry-batch-del-yes': () => {
    const sel = Array.isArray(Session.pantrySel) ? Session.pantrySel.filter(n => Store.state.pantry[n]) : [];
    if (sel.length) Store.batch(() => sel.forEach(n => Store.removeIngredient(n)));
    Session.pantrySelect = false;
    Session.pantrySel = [];
    closeSheet();
    toast(sel.length ? `已删除 ${sel.length} 项` : '没有可删除的食材');
    renderScreen({ keepScroll: true });
  },
  'pantry-clear-used': () => {
    const names = Object.keys(Store.state.pantry).filter(n => Number(Store.state.pantry[n].qty) <= 0.001);
    if (!names.length) { toast('没有已用完的食材'); return; }
    sheet(`<h3>清空 ${names.length} 项已用完的存粮？</h3>
      <small class="hint">只删除库存为 0 的条目，删除后无法恢复。</small>
      <div class="btnrow"><button class="btn ghost" data-act="close-sheet">取消</button>
      <button class="btn danger" data-act="pantry-clear-used-yes">清空</button></div>`);
  },
  'pantry-clear-used-yes': () => {
    const names = Object.keys(Store.state.pantry).filter(n => Number(Store.state.pantry[n].qty) <= 0.001);
    if (names.length) Store.batch(() => names.forEach(n => Store.removeIngredient(n)));
    if (Array.isArray(Session.pantrySel)) Session.pantrySel = Session.pantrySel.filter(n => Store.state.pantry[n]);
    if (Session.pantryFilter === '已用完') Session.pantryFilter = '全部';
    closeSheet();
    toast(names.length ? `已清空 ${names.length} 项已用完食材` : '没有已用完的食材');
    renderScreen({ keepScroll: true });
  },

  // 做饭流程
  'cat': arg => { Session.cookCat = arg; renderScreen({ keepScroll: true }); },
  'portion': arg => {
    if (Session.rec.aiPending) return;
    Session.sel.portion = parseFloat(arg) || 1;
    // 份量只影响用量/热量，不影响菜单本身 → 本地重算，避免白等一次 AI 排菜
    if (Session.rec.menu && Session.rec.ids.length) {
      const eqNow = selEquivalents();
      const est = estimateMeal(Session.rec.ids, eqNow, Store.state.pantry, Session.sel.portion);
      // 理由里的「需补 N 样/¥X」也随份量变化，必须一起重算
      const ctx = buildRecCtx(Session.rec.people || selHeadcount(), Session.sel.portion, eqNow);
      const reasons = menuReasons(Session.rec.ids, Session.rec.people || selHeadcount(), est, ctx);
      Session.rec = { ...Session.rec, est, reasons, dirty: false };
    }
    Session.rec.dirty = false;
    renderScreen({ keepScroll: true });
    toast(Session.sel.portion === 1 ? '按标准份量计算' : `按${Session.sel.portion === 0.8 ? '清淡' : '加量'}份量计算，食材用量已调整`);
  },
  'use-rec': () => {
    if (!selHeadcount()) { toast('先勾选吃饭的成员或加访客'); return; }
    Session.sel.dishIds = [...Session.rec.ids];
    Session.aiAvoidNames = [];
    go('confirm');
  },
  'retry-plan': () => {
    Session.recError = '';
    startAIPlan(selHeadcount(), Session.aiAvoidNames || []);   // 真正重新请求
  },
  'ai-replan': () => {
    if (Session.rec.aiPending) return;
    startAIPlan(selHeadcount(), Session.aiAvoidNames || []);
  },
  'clear-rec-error': () => clearRecError(),
  'shuffle-rec': () => {
    if (Session.rec.aiPending) return;
    if (AI.hasAI()) {
      const cur = Session.rec.ids.map(id => (DISH_BY_ID[id] || {}).name).filter(Boolean);
      Session.aiAvoidNames = [...new Set([...Session.aiAvoidNames, ...cur])].slice(-20);
      startAIPlan(selHeadcount(), Session.aiAvoidNames);
      return;
    }
    Session.rec.seen = [...(Session.rec.seen || []), Session.rec.ids];
    if (Session.rec.seen.length > 4) Session.rec.seen = Session.rec.seen.slice(-2);
    Session.rec = recommendMenu(selHeadcount(), Session.rec.seen, selEquivalents());
    renderScreen({ keepScroll: true });
    toast('已按你的存粮重新配了一份菜单');
  },
  'cancel-plan': () => cancelAIPlan(),
  'swap-dish': arg => { swapRecDish(+arg); renderScreen({ keepScroll: true }); },
  'toggle-quick': () => {
    const s = Store.state.settings;
    s.quickMode = !s.quickMode;
    Store.save();
    Session.rec = { ...Session.rec, menu: false, dirty: true };   // 口味偏好变了 → 重新排
    toast(s.quickMode ? '快手优先：推荐会偏向 25 分钟内的菜' : '已取消快手优先');
    renderScreen({ keepScroll: true });
  },
  'toggle-nospicy': () => {
    const s = Store.state.settings;
    s.noSpicy = !s.noSpicy;
    Store.save();
    Session.rec = { ...Session.rec, menu: false, dirty: true };   // 口味偏好变了 → 重新排
    toast(s.noSpicy ? '不吃辣：已从推荐里去掉辣菜' : '已恢复推荐辣菜');
    renderScreen({ keepScroll: true });
  },
  'guest-plus': () => {
    if (Session.rec.aiPending) return;
    Session.sel.guests = Math.min(6, Session.sel.guests + 1);
    Session.rec.dirty = true;
    renderScreen({ keepScroll: true });
  },
  'guest-minus': () => {
    if (Session.rec.aiPending) return;
    Session.sel.guests = Math.max(0, Session.sel.guests - 1);
    Session.rec.dirty = true;
    renderScreen({ keepScroll: true });
  },
  'toggle-member': arg => {
    if (Session.rec.aiPending) return;
    const i = Session.sel.memberIds.indexOf(arg);
    if (i >= 0) Session.sel.memberIds.splice(i, 1);
    else Session.sel.memberIds.push(arg);
    Session.rec.dirty = true;
    renderScreen({ keepScroll: true });
  },
  'toggle-dish': arg => {
    const i = Session.sel.dishIds.indexOf(arg);
    if (i >= 0) Session.sel.dishIds.splice(i, 1);
    else if (Session.sel.dishIds.length >= 6) { toast('最多选 6 道菜'); return; }
    else Session.sel.dishIds.push(arg);
    renderScreen({ keepScroll: true });
  },
  'open-confirm': () => {
    if (!Session.sel.dishIds.length) { toast('先选至少 1 道菜'); return; }
    if (!selHeadcount()) { toast('先勾选吃饭的成员或加访客'); return; }
    go('confirm');
  },
  'confirm-back': () => { Session.weekCooking = null; go('cook'); },
  'open-order': () => { Session.order.fromWeek = false; go('order'); },
  'order-back': () => { Session.order.fromWeek = false; go('confirm'); },
  'pick-platform': arg => { Session.order.platform = arg; renderScreen({ keepScroll: true }); },
  'place-order': () => {
    const draft = currentOrderDraft(Session.publicConfig && Session.publicConfig.market);
    if (!draft.items.length) { toast('没有需要买的食材'); return; }
    Session.shopping = draft;
    const jump = draft.jump;
    sheet(`<h3>购物清单 · ${esc(draft.plat)}</h3>
      <small class="hint">${esc(jump.disclaimer)}</small>
      <pre class="jsonbox">${esc(jump.text)}</pre>
      <div class="btnrow">
        <button class="btn ghost" data-act="copy-shopping">复制清单</button>
        <button class="btn primary" data-act="open-market-jump" ${jump.configured ? '' : 'disabled'}>${jump.configured ? '打开搜索' : '搜索地址未配置'}</button>
      </div>
      <button class="btn ghost" data-act="import-shopping">我已买好，写入存粮</button>
      <small class="hint">参考合计 ${fmtMoney(draft.total)}。写入存粮表示你确认已经买到，不是商超回传的订单。</small>`);
  },
  'copy-shopping': () => {
    const text = Session.shopping && Session.shopping.jump && Session.shopping.jump.text;
    if (!text) { toast('没有清单'); return; }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(() => toast('清单已复制')).catch(() => toast('复制失败'));
    } else toast('当前环境不能一键复制');
  },
  'open-market-jump': () => {
    const jump = Session.shopping && Session.shopping.jump;
    if (!jump) return;
    const href = httpUrl(jump.h5);
    if (href) {
      window.open(href, '_blank', 'noopener,noreferrer');
      toast('已打开搜索页，不会自动下单');
      return;
    }
    if (jump.miniProgram) {
      const path = jump.miniProgram.path;
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(path).catch(() => {});
      }
      toast('已复制小程序路径。这里不能直接替你下单。');
      return;
    }
    toast('还没有配置搜索地址。请复制清单后自己打开小象或盒马搜索。');
  },
  'import-shopping': () => {
    const draft = Session.shopping;
    if (!draft) return;
    const r = importPurchased(draft.items, draft.plat);
    if (!r.ok) { toast(r.msg); return; }
    closeSheet();
    toast(`已写入存粮 ${r.count} 种`);
    renderScreen({ keepScroll: true });
  },
  'import-pasted': () => {
    const text = (($('#import-paste') || {}).value) || '';
    const parsed = parseOrderText(text);
    if (!parsed.ok) { toast(parsed.msg); return; }
    const r = importPurchased(parsed.accepted, parsed.platform || '手动导入');
    if (!r.ok) { toast(r.msg); return; }
    closeSheet();
    toast(`已写入存粮 ${r.count} 种`);
    renderScreen({ keepScroll: true });
  },
  'order-back-week': () => { closeSheet(); go('week'); },
  'order-back-menu': () => { closeSheet(); go('confirm'); },
  'order-start-cook': () => { closeSheet(); startCooking(); },
  'start-cooking': () => {
    const est = estimateMeal(Session.sel.dishIds, selEquivalents(), Store.state.pantry, Session.sel.portion);
    const miss = Object.keys(est.missing).length;
    if (miss) toast(`有 ${miss} 样缺货没补，按现有存粮开炒，成本仍按菜谱估算`);
    startCooking();
  },
  'confirm-back2': () => {
    const any = Session.cookSteps.list.some(d => d.done.some(Boolean));
    if (!any) { go('confirm'); return; }
    sheet(`<h3>先离开做饭吗？</h3>
      <small class="hint">当前进度已保存，12 小时内回来可继续。</small>
      <div class="btnrow"><button class="btn ghost" data-act="close-sheet">继续做</button>
      <button class="btn primary" data-act="cook-keep-leave">先离开</button></div>
      <button class="btn danger" data-act="cook-discard" style="margin-top:8px">放弃进度</button>`);
  },
  'cook-keep-leave': () => { closeSheet(); go('confirm'); },
  'cook-discard': () => { clearCookProgress(); closeSheet(); go('confirm'); },

  // 做饭模式：勾选步骤（局部更新，不整屏重建）
  'step-toggle': arg => {
    const [di, si] = String(arg).split('-').map(Number);
    toggleStep(di, si);
  },
  'step-done-next': () => {
    for (let di = 0; di < Session.cookSteps.list.length; di++) {
      const si = Session.cookSteps.list[di].done.indexOf(false);
      if (si >= 0) { toggleStep(di, si); return; }
    }
  },
  'font-toggle': () => {
    Session.bigFont = !Session.bigFont;
    Store.state.settings.bigFont = Session.bigFont;
    Store.save();
    renderScreen({ keepScroll: true });
    toast(Session.bigFont ? '大字模式已开启，灶台边也看得清' : '已切回标准字号');
  },
  'step-speak': arg => {
    const [di, si] = String(arg).split('-').map(Number);
    const d = Session.cookSteps.list[di];
    if (d && d.steps[si]) speak('第' + (si + 1) + '步，' + d.steps[si]);
  },
  'voice-toggle': () => {
    Session.voiceMode = !Session.voiceMode;
    if (Session.voiceMode) {
      const next = nextUndoneStep();
      speak(next ? '语音模式已开启。下一步：' + next.text : '语音模式已开启，全部步骤已完成');
    } else if ('speechSynthesis' in window) speechSynthesis.cancel();
    renderScreen({ keepScroll: true });
  },
  'finish-meal': () => finishMeal(),
  'cook-again': () => { Session.sel.dishIds = []; go('cook'); },
  'show-robot-job': () => {
    const job = ROBOT.buildJob(Session.sel.dishIds, selEquivalents());
    Session.lastJob = job;
    const vendor = Session.publicConfig && Session.publicConfig.robot;
    const vendorText = vendor && vendor.configured
      ? `已配置 ${vendor.mode}。预览不会联系设备，确认后才下发。`
      : ((vendor && vendor.reason) || '未配置设备时只能预览，不会假装已经下发。');
    sheet(`<h3>炒菜机器人工单</h3>
      <small class="hint">CookJob v${esc(job.version)} · ${esc(vendorText)} 开火前需要确认，也可以中止。</small>
      <pre class="jsonbox" id="jobjson">${esc(JSON.stringify(job, null, 2))}</pre>
      <div class="btnrow">
        <button class="btn ghost" data-act="copy-job">复制工单</button>
        <button class="btn primary" data-act="robot-dispatch">下发到设备</button>
      </div>
      <div class="btnrow">
        <button class="btn ghost" data-act="robot-confirm">我在厨房，确认开火</button>
        <button class="btn danger" data-act="robot-abort">中止</button>
      </div>`);
  },
  'robot-dispatch': async () => {
    if (!Session.lastJob) return;
    try {
      const r = await Api.robotDispatch(Session.lastJob, false);
      toast(dispatchResult(r).text);
    } catch (e) {
      const payload = e.payload || {};
      toast(dispatchResult({ ...payload, error: e.message, delivered: false }).text);
    }
  },
  'robot-confirm': async () => {
    const id = Session.lastJob && Session.lastJob.job_id;
    if (!id) { toast('没有工单'); return; }
    try {
      const r = await Api.robotConfirm(id);
      toast(dispatchResult(r).text);
    } catch (e) {
      toast(dispatchResult({ delivered: false, error: e.message }).text);
    }
  },
  'robot-abort': async () => {
    const id = Session.lastJob && Session.lastJob.job_id;
    if (!id) { toast('没有工单'); return; }
    try {
      const r = await Api.robotAbort(id);
      toast(dispatchResult(r).text);
    } catch (e) {
      toast(dispatchResult({ delivered: false, error: e.message }).text);
    }
  },
  'sessions-open': async () => {
    try {
      const r = await Api.sessions();
      const rows = (r.sessions || []).map(s => `<div class="irow"><span>${esc(s.device)}${s.current ? ' · 本机' : ''}</span><small class="mut">${esc(s.ip || '')}</small>
        ${s.current ? '' : `<button class="mini" data-act="session-revoke" data-arg="${esc(s.id)}">退出</button>`}</div>`).join('');
      sheet(`<h3>登录设备</h3>${rows || '<small class="hint">没有其他会话</small>'}
        <button class="btn ghost" data-act="sessions-revoke-others">退出其他设备</button>`);
    } catch (e) {
      toast(e.message || '读不到登录设备');
    }
  },
  'session-revoke': async arg => {
    try {
      await Api.revokeSession(arg);
      toast('已让该设备退出');
      closeSheet();
    } catch (e) { toast(e.message || '没能退出该设备'); }
  },
  'sessions-revoke-others': async () => {
    try {
      const r = await Api.revokeOtherSessions();
      toast(`已退出其他设备 ${r.revoked || 0} 台`);
      closeSheet();
    } catch (e) { toast(e.message || '没能退出其他设备'); }
  },
  'push-enable': async () => {
    const push = Session.publicConfig && Session.publicConfig.push;
    if (!push || !push.enabled || !push.publicKey) {
      toast((push && push.reason) || 'Web Push 未启用');
      return;
    }
    if (!('serviceWorker' in navigator) || !('PushManager' in window)) {
      toast('这个浏览器不支持 Web Push');
      return;
    }
    const perm = await Notification.requestPermission().catch(() => 'denied');
    if (perm !== 'granted') { toast('没有通知权限，推送不会开启'); return; }
    try {
      const reg = await navigator.serviceWorker.ready;
      const sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(push.publicKey),
      });
      await Api.pushSubscribe(sub.toJSON());
      Store.state.settings.reminder = true;
      Store.save();
      toast('已订阅。应用关掉后，服务器仍可推送晚饭提醒。');
      renderScreen({ keepScroll: true });
    } catch (e) {
      toast(e.message || '订阅失败，没有开启推送');
    }
  },
  'copy-job': () => {
    if (!Session.lastJob) { toast('没有可复制的工单'); return; }
    const txt = JSON.stringify(Session.lastJob, null, 2);
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(txt).then(() => toast('工单已复制到剪贴板 ✅')).catch(() => toast('复制失败，请手动选择复制'));
    } else toast('当前环境不支持一键复制，请手动选择');
  },

  // 账单
  'records-month': arg => {
    const cur = Session.recordsMonth || monthKey(Store.today());
    const [y, m] = cur.split('-').map(Number);
    const d = new Date(y, m - 1 + (arg === 'next' ? 1 : -1), 1);
    const next = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
    // 不允许翻到未来月份
    if (next > monthKey(Store.today())) return;
    Session.recordsMonth = next;
    renderScreen({ keepScroll: true });
  },
  'meal-del': arg => {
    Session.delId = arg;
    sheet(`<h3>删除这条记账？</h3><div class="btnrow">
      <button class="btn ghost" data-act="close-sheet">取消</button>
      <button class="btn danger" data-act="meal-del-yes">删除</button></div>`);
  },
  'meal-del-yes': () => {
    const meal = (Store.state.meals || []).find(m => m.id === Session.delId);
    Store.batch(() => {
      if (meal && Array.isArray(meal.used)) Store.restoreUsed(meal.used);
      Store.state.meals = (Store.state.meals || []).filter(m => m.id !== Session.delId);
    });
    closeSheet(); renderScreen({ keepScroll: true });
    toast(meal && Array.isArray(meal.used) && meal.used.length ? '已删除并回补库存' : '已删除');
  },

  // 设置
  'save-settings': () => {
    const s = Store.state.settings;
    const kcal = $('#set-kcal-v');
    if (kcal) s.kcalGoal = parseInt(kcal.textContent, 10) || 2000;
    Store.save();
    AI.refreshProxyStatus();
    toast('设置已保存 ✅');
  },
  'test-ai': async () => {
    if (Session.testing) { toast('正在测试中，请稍候'); return; }
    Session.testing = true;
    toast('识别测试中…');
    const c = document.createElement('canvas');
    c.width = c.height = 64;
    c.getContext('2d').fillRect(0, 0, 64, 64);
    try {
      const items = await AI.recognize(c.toDataURL(), {});
      toast(`识别返回 ${items.length} 种食材（当前模式）`);
    } catch (e) { toast('识别失败：' + e.message); }
    finally { Session.testing = false; }
  },
  'test-plan': async () => {
    if (Session.testing) { toast('正在测试中，请稍候'); return; }
    if (!AI.hasAI()) { toast('AI 服务暂未连接，请改用本地规则排菜'); return; }
    Session.testing = true;
    toast('大模型排菜测试中…（约 30~90 秒）');
    try {
      const rec = await AI.planMenu(2, {});
      const names = rec.ids.map(id => (DISH_BY_ID[id] || {}).name).join('、');
      toast(`✅ 排菜成功：${names}`);
    } catch (e) {
      toast('❌ 排菜失败：' + e.message);
    } finally { Session.testing = false; }
  },
  'kcal-minus': () => {
    const el = $('#set-kcal-v');
    el.textContent = Math.max(1200, parseInt(el.textContent, 10) - 100);
    Store.state.settings.kcalGoal = parseInt(el.textContent, 10); Store.save();
  },
  'kcal-plus': () => {
    const el = $('#set-kcal-v');
    el.textContent = Math.min(3500, parseInt(el.textContent, 10) + 100);
    Store.state.settings.kcalGoal = parseInt(el.textContent, 10); Store.save();
  },
  // 新手引导
  'dismiss-tip': arg => { dismissTip(arg); renderScreen({ keepScroll: true }); },
  'reset-tips': () => { resetTips(); toast('已重置引导，逛一圈会重新出现'); renderScreen({ keepScroll: true }); },
  'set-theme': arg => {
    if (!['auto', 'light', 'dark'].includes(arg)) return;
    Store.state.settings.theme = arg;
    Store.save();
    applyTheme();
    renderScreen({ keepScroll: true });
  },
  // 空态快捷入口
  'focus-cook-search': () => {
    const el = document.getElementById('cook-q');
    if (el) { el.scrollIntoView({ block: 'center' }); el.focus(); }
  },
  'clear-cook-query': () => { Session.cookQuery = ''; renderScreen({ keepScroll: true }); },
  'records-this-month': () => { delete Session.recordsMonth; renderScreen({ keepScroll: true }); },
  'clear-demo': () => {
    const r = Store.clearDemo();
    Session.rec.dirty = true;
    toast(`已清空 ${r.meals} 条示例账单与示例存粮`);
    go('home');
  },
  // 分享图片卡
  'share-tonight': () => openSharePreview('tonight'),
  'share-month-card': () => openSharePreview('month', { month: Session.recordsMonth }),
  'share-week': () => openSharePreview('week'),
  'sharecard-save': () => saveCurrentCard(),
  'sharecard-share': () => shareCurrentCard(),

  'share-meal': () => {
    const m = Session.lastMeal;
    if (!m) { toast('还没有记账数据'); return; }
    const mk = monthKey(Store.today());
    const ms = Store.state.meals.filter(x => monthKey(x.ts) === mk);
    const monthSaved = Math.round((ms.reduce((s, x) => s + x.takeout, 0) - ms.reduce((s, x) => s + x.homeCost, 0)) * 10) / 10;
    shareText(`我用AI小灶做了${m.names.join('、')}，${m.people}个人吃，食材花了${fmtMoney(m.homeCost)}，比下馆子省了${fmtMoney(m.saved)}！这个月已经省了${fmtMoney(monthSaved)}💰`);
  },
  'share-month': () => {
    const st = Store.state;
    const mk = monthKey(Store.today());
    const meals = st.meals.filter(m => monthKey(m.ts) === mk);
    if (!meals.length) { toast('本月还没有做饭记录'); return; }
    const costRaw = meals.reduce((s, m) => s + m.homeCost, 0);
    const takeoutRaw = meals.reduce((s, m) => s + m.takeout, 0);
    const saved = Math.round((takeoutRaw - costRaw) * 10) / 10;
    shareText(`这个月我用AI小灶做了 ${meals.length} 顿饭，食材花了${fmtMoney(costRaw)}，同样的菜下馆子要${fmtMoney(takeoutRaw)}——省了${fmtMoney(saved)}！按这个节奏一年能省${fmtMoney(Math.round(saved * 360 / new Date().getDate()))}💰`);
  },
  'open-reset': () => sheet(`<h3>重置全部数据？</h3><small class="hint">会<b>退出登录</b>、清空本机的存粮/账单/成员/计划/账号，并恢复示例数据。<br>云端数据不会被删除，重新登录可恢复。</small>
    <div class="btnrow"><button class="btn ghost" data-act="close-sheet">取消</button>
    <button class="btn danger" data-act="do-reset">重置</button></div>`),
  'do-reset': async () => {
    Session.weekGenId += 1; Session.week.generating = null; Session.weekStop = false;
    Session.planRequestId += 1; Session.quickGenId += 1;
    // 先断开云同步，避免把示例数据推上云端（云端数据不会被删除）
    if (Api.loggedIn) { await Api.logout(); Api.clearToken(); }
    Sync.reset();
    Store.reset();
    applyTheme();
    Session.aiAvoidNames = []; Session.chatLog = [];
    Session.sel.memberIds = (Store.state.members || []).map(m => m.id);
    closeSheet(); toast('已重置'); go('home');
  },
  'toggle-reminder': async () => {
    const st = Store.state.settings;
    if (st.reminder) { st.reminder = false; Store.save(); renderScreen({ keepScroll: true }); toast('已关闭提醒'); return; }
    if (!('Notification' in window)) { toast('当前浏览器不支持通知'); return; }
    const perm = await Notification.requestPermission().catch(() => 'denied');
    if (perm !== 'granted') { toast('未获得通知权限，可在浏览器设置里开启'); return; }
    st.reminder = true; Store.save(); renderScreen({ keepScroll: true });
    toast('已开启：每天 17:30 提醒你做饭');
    maybeNotifyDinner(true);
  },
  'install-app': async () => {
    if (Session.installPrompt) {
      Session.installPrompt.prompt();
      await Session.installPrompt.userChoice.catch(() => {});
      Session.installPrompt = null;
      renderScreen({ keepScroll: true });
      toast('安装完成后可从桌面直接打开');
    } else {
      toast('当前浏览器未提供安装入口；iOS 可用「分享 → 添加到主屏幕」');
    }
  },
  'export-data': () => {
    try {
      const exportable = JSON.parse(JSON.stringify(Store.state));
      // 备份只含可迁移的业务数据：不含账号、本机密码哈希、配额与欢迎标记
      ['account', 'accounts', 'usage', 'seenWelcome', 'onboarding', 'lastNotifyDate'].forEach(k => delete exportable[k]);
      if (exportable.settings) delete exportable.settings.apiKey;
      const blob = new Blob([JSON.stringify(exportable, null, 2)], { type: 'application/json' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `ai-kitchen-backup-${Store.today()}.json`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 3000);
      toast('数据已导出为 JSON 文件 ✅');
    } catch (e) { toast('导出失败：' + e.message); }
  },

  // 家庭成员
  'member-edit': arg => {
    if (!arg) {
      const gate = check('extraMembers');       // 新增成员受人数上限约束
      if (!gate.ok) { openPaywall('extraMembers'); return; }
    }
    memberEditSheet(arg || null);
  },
  'me-tmpl': arg => {
    const t = MEMBER_TEMPLATES.find(x => x.key === arg);
    if (!t) return;
    Session.sheetDirty = true;
    Object.assign(Session.meDraft, { emoji: t.emoji, kcalFactor: t.kcalFactor });
    Session.meDraft.goal = { diet: 'slim', fit: 'muscle' }[t.key] || 'balanced';
    if (!Session.meDraft.name) Session.meDraft.name = ($('#me-name') || {}).value || t.label;
    renderMemberSheet();
  },
  'me-emoji': arg => {
    Session.sheetDirty = true;
    Session.meDraft.emoji = arg;
    Session.meDraft.name = ($('#me-name') || {}).value || Session.meDraft.name;
    renderMemberSheet();
  },
  'me-goal': arg => {
    if (!check('healthGoals').ok) { openPaywall('healthGoals'); return; }
    Session.sheetDirty = true;
    Session.meDraft.goal = arg;
    Session.meDraft.name = ($('#me-name') || {}).value || Session.meDraft.name;
    renderMemberSheet();
  },
  'me-tag': arg => {
    const t = DISLIKE_TAGS.find(x => x.label === arg);
    if (!t) return;
    Session.sheetDirty = true;
    const allOn = t.items.every(i => Session.meDraft.dislikes.includes(i));
    if (allOn) Session.meDraft.dislikes = Session.meDraft.dislikes.filter(n => !t.items.includes(n));
    else Session.meDraft.dislikes = [...new Set([...Session.meDraft.dislikes, ...t.items])];
    Session.meDraft.name = ($('#me-name') || {}).value || Session.meDraft.name;
    renderMemberSheet();
  },
  'me-spicy': () => {
    Session.sheetDirty = true;
    Session.meDraft.noSpicy = !Session.meDraft.noSpicy;
    Session.meDraft.name = ($('#me-name') || {}).value || Session.meDraft.name;
    renderMemberSheet();
  },
  'me-add-custom': () => {
    Session.sheetDirty = true;
    const name = (($('#me-custom') || {}).value || '').trim();
    if (!name) { toast('输入忌口食材名'); return; }
    if (name.length > 20) { toast('名称太长'); return; }
    if (!Session.meDraft.dislikes.includes(name)) Session.meDraft.dislikes.push(name);
    Session.meDraft.name = ($('#me-name') || {}).value || Session.meDraft.name;
    renderMemberSheet();
  },
  'me-save': () => {
    const d = Session.meDraft;
    d.name = (($('#me-name') || {}).value || '').trim().slice(0, 20) || d.name || '成员';
    if (!Array.isArray(Store.state.members)) Store.state.members = [];
    const i = Store.state.members.findIndex(x => x.id === d.id);
    if (i >= 0) Store.state.members[i] = d; else Store.state.members.push(d);
    Session.sheetDirty = false;
    Store.save(); closeSheet(); renderScreen({ keepScroll: true });
    toast(`${d.emoji} ${d.name} 已保存 ✅`);
  },
  'me-del': () => {
    const m = (Store.state.members || []).find(x => x.id === Session.meEditId);
    const last = (Store.state.members || []).length <= 1;
    sheet(`<h3>删除成员 ${esc(m ? m.name : '')}？</h3>
      <small class="hint">删除后该成员的画像与忌口设置一并移除，历史账单不受影响。${last ? '<br><b>这是最后一名成员，删完后需要重新添加才能排菜。</b>' : ''}</small>
      <div class="btnrow"><button class="btn ghost" data-act="close-sheet">取消</button>
      <button class="btn danger" data-act="me-del-yes">删除</button></div>`);
  },
  'me-del-yes': () => {
    Store.state.members = (Store.state.members || []).filter(x => x.id !== Session.meEditId);
    Session.sel.memberIds = Session.sel.memberIds.filter(id => id !== Session.meEditId);
    Session.sheetDirty = false;
    Store.save(); closeSheet(); renderScreen({ keepScroll: true }); toast('已删除');
  },

  // 每周菜单
  'open-week': () => go('week'),
  'week-back': () => go('cook'),
  'gen-week-ai': () => {
    if (Session.week.generating) return;
    if (!selHeadcount()) { toast('先回「做饭」勾选吃饭的成员'); return; }
    startWeekPlanAI();
  },
  'gen-week-rules': () => {
    if (Session.week.generating) return;
    if (!selHeadcount()) { toast('先回「做饭」勾选吃饭的成员'); return; }
    startWeekPlanRules();
  },
  'stop-week': () => stopWeekPlan(),
  'retry-failed': () => retryFailedMeals(),
  'roll-week': () => {
    Store.rollWeekPlan();
    toast('已延续到本周，点「补齐」生成空缺的天');
    renderScreen({ keepScroll: true });
  },
  'fill-empty': () => fillEmptyWeekDays(),
  'open-reset-week': () => sheet(`<h3>清空本周菜单？</h3>
    <div class="btnrow"><button class="btn ghost" data-act="close-sheet">取消</button>
    <button class="btn danger" data-act="do-reset-week">清空</button></div>`),
  'do-reset-week': () => {
    Session.weekGenId += 1;                 // 作废在途生成，避免往旧计划写
    Session.week.generating = null;
    Session.weekStop = false;
    Store.state.weekPlan = null;
    Store.save(); closeSheet(); renderScreen({ keepScroll: true }); toast('已清空');
  },
  'reroll-meal': arg => {
    const [di, meal] = String(arg).split('-');
    rerollMeal(+di, meal);
  },
  'skip-meal': arg => {
    const [di, meal] = String(arg).split('-');
    const slot = Store.state.weekPlan && Store.state.weekPlan.days[di] && Store.state.weekPlan.days[di].meals[meal];
    if (slot) { slot.status = 'skipped'; Store.save(); renderScreen({ keepScroll: true }); }
  },
  'unskip-meal': arg => {
    const [di, meal] = String(arg).split('-');
    const slot = Store.state.weekPlan && Store.state.weekPlan.days[di] && Store.state.weekPlan.days[di].meals[meal];
    if (slot) { slot.status = 'planned'; Store.save(); renderScreen({ keepScroll: true }); }
  },
  'cook-this-meal': arg => {
    const [di, meal] = String(arg).split('-');
    const plan = Store.state.weekPlan;
    const slot = plan && plan.days[di] && plan.days[di].meals[meal];
    if (!slot || !(slot.dishIds || []).length) { toast('这一餐还没有菜单'); return; }
    Session.sel.dishIds = [...slot.dishIds];
    Session.weekCooking = { dayIdx: +di, meal };
    go('confirm');
  },
  'week-order': () => { Session.order.fromWeek = true; go('order'); },

  // AI 助手
  'open-chat': () => go('chat'),
  'chat-back': () => go('cook'),
  'chat-send': async text => {
    const inp = $('#chat-in');
    const q = ((text || '') || (inp && inp.value) || '').trim();
    if (!q || Session.chatTyping) return;
    if (q.length > 200) { toast('问题太长，精简一下'); return; }
    const genId = ++Session.quickGenId;      // 复用令牌：离开页面即作废
    Session.chatLog.push({ role: 'user', text: q });
    Session.chatTyping = true;
    renderScreen({ keepScroll: true });
    let ans;
    if (AI.hasAI()) {
      try { ans = await AI.chatAsk(q, Session.chatLog.slice(-6)); }
      catch (e) { ans = 'AI 调用失败：' + e.message; }
    } else {
      ans = 'AI 服务暂不可用，稍后再试。存粮、菜单与记账等基础功能不受影响。';
    }
    if (genId !== Session.quickGenId) return;
    Session.chatLog.push({ role: 'ai', text: ans });
    Session.chatTyping = false;
    renderScreen({ keepScroll: true });
    const cl = document.querySelector('.chatlog');
    if (cl) cl.scrollTop = cl.scrollHeight;
  },
  'chat-quick': arg => { if (!Session.chatTyping) ACTIONS['chat-send'](arg); },

  // 菜谱详情
  'dish-detail': arg => { Session.cookScroll = window.scrollY; go('dish', { dishId: arg }); },
  'dish-back': () => {
    go('cook');
    if (typeof Session.cookScroll === 'number') window.scrollTo(0, Session.cookScroll);
  },
  'dish-add': arg => {
    const i = Session.sel.dishIds.indexOf(arg);
    if (i >= 0) { toast('这道菜已经在今晚菜单里了'); return; }
    if (Session.sel.dishIds.length >= 6) { toast('今晚最多 6 道菜'); return; }
    Session.sel.dishIds.push(arg);
    go('cook');
    toast('已加入今晚菜单 ✅');
  },
};

// ---------- 辅助 ----------
// 切换某一步并局部更新界面（勾选/语音/进度/「下一步」卡都走这里）
function toggleStep(di, si) {
  const d = Session.cookSteps.list[di];
  if (!d || si == null || !d.steps[si]) return;
  d.done[si] = !d.done[si];

  const li = document.getElementById(`step-${di}-${si}`);
  if (li) {
    li.classList.toggle('did', d.done[si]);
    const ck = li.querySelector('.ck');
    if (ck) ck.innerHTML = d.done[si] ? icon('circle-check') : '<i class="ckdot" aria-hidden="true"></i>';
  }
  const total = Session.cookSteps.list.reduce((s, x) => s + x.steps.length, 0);
  const done = Session.cookSteps.list.reduce((s, x) => s + x.done.filter(Boolean).length, 0);
  const bar = document.getElementById('cook-progress');
  const txt = document.getElementById('cook-progress-text');
  if (bar) bar.style.width = (total ? Math.round(done / total * 100) : 0) + '%';
  if (txt) txt.textContent = `${done}/${total}`;

  saveCookProgress();
  // 「下一步」吸顶卡内容同步更新（不整屏重建）
  const ns = document.querySelector('.nextstep .ns-info');
  if (ns) {
    let next = null;
    for (let i = 0; i < Session.cookSteps.list.length && !next; i++) {
      const j = Session.cookSteps.list[i].done.indexOf(false);
      if (j >= 0) next = { dish: Session.cookSteps.list[i].name, text: Session.cookSteps.list[i].steps[j] };
    }
    ns.innerHTML = next
      ? `<small class="mut">下一步 · ${esc(next.dish)}</small><b>${esc(next.text)}</b>`
      : '<small class="mut">全部完成 🎉</small><b>可以开饭啦</b>';
    const btn = document.querySelector('[data-act="step-done-next"]');
    if (btn) btn.hidden = !next;
  }

  if (Session.voiceMode && d.done[si]) {
    const next = nextUndoneStep();
    speak(next ? '下一步：' + next.text : '全部步骤完成，可以开饭啦');
  }
}

function nextUndoneStep() {
  for (const d of Session.cookSteps.list) {
    for (let i = 0; i < d.done.length; i++) {
      if (!d.done[i]) return { text: d.steps[i], dish: d.name };
    }
  }
  return null;
}

// ---------- 事件绑定 ----------
document.addEventListener('click', e => {
  const el = e.target.closest('[data-act]');
  if (!el || el.disabled) return;
  const act = ACTIONS[el.dataset.act];
  if (act) act(el.dataset.arg, el, e);
});

let searchTimer;
document.addEventListener('input', e => {
  if (e.target.id === 'cook-q') {
    Session.cookQuery = e.target.value;
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {                 // 防抖：连续输入不逐字重算
      if (Session.cookQuery !== e.target.value) return;
      const el = document.getElementById('dishlist');
      if (el) el.innerHTML = dishListHTML(selEquivalents(), Store.state.pantry, new Set(expiringNames(3)));
      revealEmpty(el);
    }, 140);
  }
  if (e.target.id === 'pantry-q') {
    Session.pantryQuery = e.target.value;
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      const el = document.getElementById('pantryrows');
      if (el) el.innerHTML = pantryRowsHTML();
      revealEmpty(el);
    }, 140);
  }
  if (e.target.id === 'me-name') Session.sheetDirty = true;
});

function trapSheetTab(e) {
  const sheetEl = document.getElementById('sheet');
  if (!sheetEl || !sheetEl.classList.contains('on')) return;
  const dialog = sheetEl.querySelector('.sheet');
  if (!dialog) return;
  const nodes = [...dialog.querySelectorAll('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])')]
    .filter(n => !n.disabled && n.getAttribute('aria-hidden') !== 'true');
  if (!nodes.length) { e.preventDefault(); return; }
  const first = nodes[0];
  const last = nodes[nodes.length - 1];
  if (e.shiftKey && (document.activeElement === first || !dialog.contains(document.activeElement))) {
    e.preventDefault();
    last.focus();
  } else if (!e.shiftKey && document.activeElement === last) {
    e.preventDefault();
    first.focus();
  }
}

document.addEventListener('keydown', e => {
  if (e.key === 'Tab') { trapSheetTab(e); return; }
  if (e.key === 'Escape') {
    const sheetEl = document.getElementById('sheet');
    if (sheetEl && sheetEl.classList.contains('on')) {
      e.preventDefault();
      ACTIONS['close-sheet']();
    }
    return;
  }
  if (e.target && e.target.id === 'chat-in' && e.key === 'Enter') {
    e.preventDefault();
    ACTIONS['chat-send'](e.target.value);
    return;
  }
  // 键盘激活挂在 div 上的 [data-act]
  if (e.key === 'Enter' || e.key === ' ') {
    const el = e.target && e.target.closest ? e.target.closest('[data-act]') : null;
    if (el && el.tagName !== 'BUTTON' && el.tagName !== 'INPUT' && el.tagName !== 'SELECT') {
      e.preventDefault();
      const act = ACTIONS[el.dataset.act];
      if (act) act(el.dataset.arg, el, e);
    }
  }
});

function readAuthFields() {
  const email = document.getElementById('auth-email');
  const password = document.getElementById('auth-password');
  const code = document.getElementById('auth-code');
  const agree = document.getElementById('auth-agree');
  if (email) Session.auth.email = email.value;
  if (password) Session.auth.password = password.value;
  if (code) Session.auth.code = code.value;
  if (agree) Session.auth.agreed = !!agree.checked;
}

function revealEmpty(root) {
  const empty = root && root.querySelector ? root.querySelector('.empty') : null;
  if (empty && empty.scrollIntoView) empty.scrollIntoView({ block: 'nearest' });
}

let fileBusy = false;
document.addEventListener('change', async e => {
  if (e.target.id === 'auth-agree') Session.auth.agreed = !!e.target.checked;
  if (e.target.id === 'data-file') {
    const f = e.target.files[0];
    e.target.value = '';
    if (!f) return;
    try {
      const text = await f.text();
      const data = JSON.parse(text);
      const check = Store.validateBackup(data);
      if (!check.ok) throw new Error(check.msg);
      Session.pendingImport = data;
      const { meals, pantry, members } = check.summary;
      sheet(`<h3>导入这份备份？</h3>
        <small class="hint">包含 ${pantry} 种存粮、${meals} 条账单${members ? '、' + members + ' 位成员' : ''}。
        导入会替换本机现有数据（云端同步会随后更新）。</small>
        <div class="btnrow"><button class="btn ghost" data-act="close-sheet">取消</button>
        <button class="btn primary" data-act="do-import">确认导入</button></div>`);
    } catch (err) {
      toast('导入失败：' + err.message);
    }
    return;
  }
  if (e.target.id === 'ma-name') {
    const name = (e.target.value || '').trim();
    if (INGREDIENTS[name] && $('#ma-exp')) $('#ma-exp').value = Store.today(guessShelf(name, INGREDIENTS[name].cat));
    return;
  }
  if (e.target.id !== 'file-input') return;
  const f = e.target.files[0];
  if (!f) return;
  if (fileBusy) { e.target.value = ''; toast('正在处理上一张照片…'); return; }
  fileBusy = true;
  try {
    const url = await AI.compress(f);
    if (Session.quickFlow) {
      e.target.value = '';
      await runQuickFlow(url, { size: f.size, name: f.name });
      return;
    }
    Session.recog = { img: url, sceneLabel: '', meta: { size: f.size, name: f.name }, loading: true, items: null, chosen: [] };
    renderScreen();
    const items = await AI.recognize(url, Session.recog.meta);
    Session.recog.loading = false;
    Session.recog.items = items;
    Session.recog.chosen = items.map(it => (it.conf || 0) >= 0.7);   // 低置信度默认不勾，避免误入库
    renderScreen();
  } catch (err) {
    toast('图片处理失败：' + err.message);
  } finally {
    fileBusy = false;
    e.target.value = '';
  }
});

// PWA 安装提示（浏览器允许时，设置页会出现「安装到桌面」）
window.addEventListener('beforeinstallprompt', e => {
  e.preventDefault();
  Session.installPrompt = e;
  renderScreen({ keepScroll: true });
});

// 多标签页：别让另一个标签的旧快照覆盖新数据
window.addEventListener('storage', e => {
  if (e.key !== Store.KEY) return;
  try {
    if (!e.newValue) return;
    const incoming = JSON.parse(e.newValue);
    const theirs = Number(incoming && incoming.updatedAt) || 0;
    const mine = Number(Store.state && Store.state.updatedAt) || 0;
    if (theirs < mine) return;
    Store.state = Store.migrate(incoming);
    AI.registerStoredDishes();          // 另一标签新增的 AI 菜也要注册到本标签索引
  } catch (_) { /* 忽略损坏数据 */ }
  Session.dataVersion += 1;
  Session.rec.dirty = true;
  renderScreen({ keepScroll: true });
});

// ---------- 启动 ----------
Store.init();
paintStaticIcons();
applyTheme();
if (window.matchMedia) {
  const mq = window.matchMedia('(prefers-color-scheme: dark)');
  const onScheme = () => { if (themeMode() === 'auto') applyTheme(); };
  if (mq.addEventListener) mq.addEventListener('change', onScheme);
  else if (mq.addListener) mq.addListener(onScheme);
}
AI.registerStoredDishes();
Session.sel.memberIds = (Store.state.members || []).map(m => m.id);   // 默认全家都吃
Session.bigFont = !!Store.state.settings.bigFont;                    // 恢复大字模式偏好
AI.refreshProxyStatus();
// 支持 PWA 快捷方式/通知深链：#cook、#week
const hashPage = (location.hash || '').replace('#', '');
if (['cook', 'week', 'records', 'home'].includes(hashPage)) Session.page = hashPage;
// 未注册且没选择过「先逛逛」→ 先看注册页
if (!Store.state.account && !Store.state.seenWelcome) Session.page = 'auth';
Store.onPersist = () => Sync.schedulePush();     // 本地保存 → 防抖上传云端
Store.onReplace = () => {                        // 云端/导入替换后重建索引
  AI.registerStoredDishes();
  Session.sel.memberIds = (Store.state.members || []).map(m => m.id);
  applyTheme();
};
Sync.init();                                    // 已登录则拉取/合并
loadPublicConfig();
renderScreen();

async function loadPublicConfig() {
  try {
    Session.publicConfig = await Api.publicConfig();
    if (Session.page === 'settings' || Session.page === 'auth' || Session.page === 'order') {
      renderScreen({ keepScroll: true });
    }
  } catch (e) {
    Session.publicConfig = null;
  }
}

function urlBase64ToUint8Array(base64String) {
  const padding = '='.repeat((4 - base64String.length % 4) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(base64);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

// 调试/自动化入口（本地原型：便于在控制台查看状态与回归测试）
window.__AIK = { Session, Store, AI, ROBOT, ACTIONS, navigate, renderScreen, Api, Sync };

// 每天 17:30 后提醒一次（仅应用打开时；force=true 用于刚开启时试发）
function maybeNotifyDinner(force = false) {
  const st = Store.state.settings;
  if (!st.reminder || !('Notification' in window) || Notification.permission !== 'granted') return;
  const now = new Date();
  if (!force && now.getHours() < 17) return;
  const today = Store.today();
  if (!force && Store.state.lastNotifyDate === today) return;
  Store.state.lastNotifyDate = today;
  Store.save();
  let body = '今晚想吃什么？AI小灶已经帮你排好了';
  try {
    const p = Store.state.weekPlan && Store.state.weekPlan.days.find(d => d.date === today);
    const names = p ? Object.values(p.meals).flatMap(s => (s.dishIds || []).map(id => (DISH_BY_ID[id] || {}).name)).filter(Boolean) : [];
    if (names.length) body = '今晚菜单：' + names.slice(0, 3).join('、');
  } catch (e) { /* 忽略 */ }
  try { new Notification('AI小灶 · 该做饭啦', { body, tag: 'aik-dinner' }); } catch (e) { /* 忽略 */ }
}
setInterval(() => maybeNotifyDinner(), 5 * 60 * 1000);
setTimeout(() => maybeNotifyDinner(), 3000);

// PWA：注册 service worker（不存在 sw.js 时静默失败）+ 新版本提示
if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch(() => { /* 未启用 PWA 时忽略 */ });
  });
  navigator.serviceWorker.addEventListener('message', e => {
    if (e.data && e.data.type === 'SW_UPDATED') {
      toast('有新版本，刷新页面即可更新');
    }
  });
}
