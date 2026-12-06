/* ===== 视图：首页（厨房总览）===== */
import { INGREDIENTS, DISH_BY_ID } from '../data.js';
import { Store, daysTo, expiringNames } from '../store.js';
import { Session } from '../session.js';
import { fmtMoney, fmtQty, monthKey, esc } from '../utils.js';
import { selHeadcount, selEquivalents } from '../family.js';
import { usagePerDay } from '../analysis.js';
import { recommendMenu } from '../rec.js';
import { AI } from '../ai.js';
import { icon } from '../icons.js';

// 存粮筛选 / 批量选择的会话默认值（Session 本身是纯内存状态，不落盘）
Session.pantryFilter = Session.pantryFilter || '全部';
if (typeof Session.pantrySelect !== 'boolean') Session.pantrySelect = false;
if (!Array.isArray(Session.pantrySel)) Session.pantrySel = [];

export function vHome() {
  const st = Store.state;
  const mk = monthKey(Store.today());
  const meals = st.meals.filter(m => monthKey(m.ts) === mk);
  const costRaw = meals.reduce((s, m) => s + m.homeCost, 0);
  const takeoutRaw = meals.reduce((s, m) => s + m.takeout, 0);
  const cost = Math.round(costRaw * 10) / 10;
  const takeout = Math.round(takeoutRaw * 10) / 10;
  const saved = Math.round((takeoutRaw - costRaw) * 10) / 10;
  const expiring = expiringNames(3);
  const hc = selHeadcount();
  const selecting = !!Session.pantrySelect;

  // 明天的安排（来自周计划）
  const tomorrow = Store.today(1);
  const tmDay = st.weekPlan && Array.isArray(st.weekPlan.days)
    ? st.weekPlan.days.find(d => d.date === tomorrow) : null;
  const tmNames = tmDay ? ['lunch', 'dinner'].flatMap(m =>
    ((tmDay.meals[m] || {}).dishIds || []).map(id => (DISH_BY_ID[id] || {}).name).filter(Boolean)) : [];
  const tomorrowHTML = tmNames.length
    ? `<div class="card tonight tomorrow" data-act="open-week">
         <div class="card-head"><span class="card-ic soft">${icon('calendar-days')}</span><b>明天吃什么</b><span class="tonight-go">看周计划 ${icon('chevron-right')}</span></div>
         <div class="tonight-dishes">${tmNames.map(n => esc(n)).join(' · ')}</div></div>`
    : '';

  // 今晚推荐：复用做饭页已有的推荐（fresh 时零计算）；规则模式下首页只算一次并回写
  let tonightHTML = '';
  try {
    const cur = Session.rec;
    const fresh = cur && cur.menu && !cur.dirty && cur.people === hc && cur.ids.length;
    if (fresh) {
      tonightHTML = cur.ids.map(id => `${(DISH_BY_ID[id] || {}).emoji || '🥘'} ${esc((DISH_BY_ID[id] || {}).name || '')}`).join(' · ') +
        `　<small class="mut">${hc}人 · ${cur.est.kcal} kcal/标准份</small>`;
    } else if (Session.rec && Session.rec.aiPending) {
      tonightHTML = `<small class="mut inline-ic">${icon('bot')} 正在为你排今晚的菜单…（约 1 分钟）</small>`;
    } else if (AI.hasAI()) {
      tonightHTML = '<small class="mut">进入「做饭」页，让大模型为你现想今晚的菜单</small>';
    } else {
      const r = recommendMenu(hc, [], selEquivalents());
      Session.rec = r;                       // 回写：进做饭页不再重复计算
      tonightHTML = r.ids.map(id => `${DISH_BY_ID[id].emoji} ${esc(DISH_BY_ID[id].name)}`).join(' · ') +
        `　<small class="mut">${hc}人 · ${r.est.kcal} kcal/标准份</small>`;
    }
  } catch (e) { tonightHTML = '打开「做饭」查看推荐'; }

  function tonightLabel() {
    return '今晚吃什么？';
  }

  return `
  <div class="top brand">
    <div class="brand-mark">${icon('chef-hat')}</div>
    <div class="brand-text"><h1>AI小灶</h1><small>你的厨房搭子</small></div>
    <span class="topdate">${Store.today().slice(5).replace('-', '/')}</span>
  </div>
  <div class="hero card">
    <div class="hero-head">
      <span class="hero-kicker">${icon('trending-up')} 本月做饭已省</span>
      ${st.demoSeed ? '<span class="badge demo-badge">示例数据</span>' : ''}
    </div>
    <div class="hero-num">${fmtMoney(saved)}</div>
    <div class="hero-sub">做饭 ${meals.length} 次 · 食材花了 ${fmtMoney(cost)}，下馆子要 ${fmtMoney(takeout)}</div>
    <button class="hero-link" data-act="tab" data-arg="records" aria-label="查看省钱账单">查看省钱账单 ${icon('arrow-right')}</button>
  </div>
  ${st.demoSeed
    ? `<div class="alertbar demo" data-act="clear-demo">${icon('sparkles')}<span>当前是示例厨房（示例存粮与账单）。点此清空，开始记录你自己的</span>${icon('chevron-right', 'alert-go')}</div>`
    : (expiring.length ? `<div class="alertbar" data-act="tab" data-arg="cook">${icon('leaf')}<span>有 ${expiring.length} 样食材快过期，去挑能「清冰箱」的菜</span>${icon('chevron-right', 'alert-go')}</div>` : '')}
  <div class="card tonight tonight-main" data-act="tab" data-arg="cook">
    <div class="card-head"><span class="card-ic">${icon('sparkles')}</span><b>${tonightLabel()}</b><span class="tonight-go">去查看 ${icon('chevron-right')}</span></div>
    <div class="tonight-dishes">${tonightHTML}</div>
  </div>
  ${tomorrowHTML}
  <div class="qrow">
    <button class="qbtn" data-act="open-recognize" aria-label="拍一下出菜单：拍照识别食材"><span class="qbtn-ic">${icon('camera')}</span><b>拍一下出菜单</b><small>识别食材直接排菜</small></button>
    <button class="qbtn" data-act="open-manual" aria-label="手动添加食材"><span class="qbtn-ic">${icon('plus')}</span><b>手动添加</b><small>补录冰箱存粮</small></button>
    <button class="qbtn" data-act="open-import" aria-label="从历史订单导入食材"><span class="qbtn-ic">${icon('shopping-cart')}</span><b>订单导入</b><small>从商超订单入库</small></button>
  </div>
  <div class="card pantry-card">
    <div class="card-head">
      <span class="card-ic soft">${icon('package')}</span>
      <b>我的存粮</b>
      <small class="mut">${Object.values(st.pantry).filter(p => p.qty > 0.001).length} 种有货</small>
      <button class="mini" data-act="pantry-select-mode" aria-label="${selecting ? '退出存粮整理' : '整理存粮'}">${selecting ? icon('check') + ' 完成' : icon('list-checks') + ' 整理'}</button>
    </div>
    <div class="searchwrap">${icon('search')}<input class="searchbox" id="pantry-q" placeholder="搜食材，如 番茄" value="${esc(Session.pantryQuery || '')}" aria-label="搜索存粮"></div>
    <div id="pantrytools">${pantryToolsHTML()}</div>
    <div id="pantryrows">${pantryRowsHTML()}</div>
  </div>`;
}

// ---------- 存粮筛选 / 批量管理 ----------
const PANTRY_CATS = ['蔬菜', '肉蛋', '水产', '主食', '调料', '其他'];
const QTY_EPS = 0.001;

function pantryFilter() {
  const f = Session.pantryFilter || '全部';
  if (f === '全部' || f === '临期' || f === '已用完') return f;
  // 当前分类已经没有任何有货条目（被删光/用光）→ 回到「全部」，避免 chip 消失后仍卡在空列表
  if (pantryCatOptions().includes(f)) return f;
  Session.pantryFilter = '全部';
  return '全部';
}

function pantrySelected() {
  return Array.isArray(Session.pantrySel) ? Session.pantrySel : [];
}

function pantryCat(name) {
  return (INGREDIENTS[name] || {}).cat || '其他';
}

function pantryUsedNames() {
  const p = Store.state.pantry;
  return Object.keys(p).filter(n => Number(p[n].qty) <= QTY_EPS);
}

// 分类 chips 只列当前「有货」的分类，避免点进只有已用完条目的空分类
function pantryCatOptions() {
  const have = new Set();
  Object.keys(Store.state.pantry).forEach(n => {
    if (Number(Store.state.pantry[n].qty) > QTY_EPS) have.add(pantryCat(n));
  });
  return PANTRY_CATS.filter(c => have.has(c));
}

// 筛选区：全部 / 临期 / 已用完 / 当前已有分类（点击后局部刷新列表，不会整页重绘）
export function pantryToolsHTML() {
  if (!Object.keys(Store.state.pantry).length) return '';
  const cur = pantryFilter();
  const chips = [['全部', '全部'], ['临期', '临期（≤3天）'], ['已用完', '已用完']]
    .concat(pantryCatOptions().map(c => [c, c]));
  const used = pantryUsedNames().length;
  return `<div class="pantry-toolbar" role="toolbar" aria-label="存粮筛选">${chips.map(([val, label]) =>
    `<button class="fchip ${cur === val ? 'on' : ''}" data-act="pantry-filter" data-arg="${esc(val)}" aria-pressed="${cur === val ? 'true' : 'false'}">${esc(label)}</button>`).join('')}</div>
    ${used ? `<div class="row pantry-used"><small class="mut">${used} 项已用完</small><button class="mini" data-act="pantry-clear-used" aria-label="清空已用完的 ${used} 项存粮">${icon('trash-2')} 清空已用完（${used}）</button></div>` : ''}`;
}

function pantryBatchBarHTML() {
  const n = pantrySelected().length;
  return `<div class="batchbar" role="region" aria-label="存粮批量操作">
    <span class="grow">已选 ${n} 项</span>
    <button class="mini" data-act="pantry-select-all">全选</button>
    <button class="mini" data-act="pantry-select-cancel">取消</button>
    <button class="btn danger" data-act="pantry-batch-del">${icon('trash-2')} 删除</button>
  </div>`;
}

// 存粮列表：搜索 / 筛选 / 批量选择 / 按到期日排序 / 用完预测 / 空态
export function pantryRowsHTML() {
  const st = Store.state;
  const q = (Session.pantryQuery || '').trim();
  if (!Object.keys(st.pantry).length) {
    return `<div class="empty">${icon('package', 'empty-ic')} <b>冰箱还是空的</b><br>拍张照片或手动添加，AI 就能开始排菜
      <div class="btnrow" style="padding:0 10px;margin-top:10px">
        <button class="btn ghost" data-act="open-recognize">${icon('camera')} 拍照识别</button>
        <button class="btn ghost" data-act="open-manual">${icon('plus')} 手动添加</button>
      </div></div>`;
  }

  const filter = pantryFilter();
  const selecting = !!Session.pantrySelect;
  const selected = pantrySelected();
  const usedCount = pantryUsedNames().length;

  // 搜索与筛选叠加；「已用完」只在对应筛选里出现，「临期」排除已用完与常备调料
  const entries = Object.entries(st.pantry).filter(([n, p]) => {
    if (q && !n.includes(q)) return false;
    const empty = Number(p.qty) <= QTY_EPS;
    if (filter === '已用完') return empty;
    if (empty) return false;
    if (filter === '临期') return !(INGREDIENTS[n] && INGREDIENTS[n].staple) && daysTo(p.expiry) <= 3;
    if (filter === '全部') return true;
    return pantryCat(n) === filter;
  });

  if (!entries.length) {
    const hint = q ? '没有匹配的食材' : (filter === '全部' ? '没有在用的存粮' : '该筛选下没有食材');
    return `<div class="empty">${hint}<br>
      <button class="mini" data-act="pantry-clear-filter">清除筛选</button>
      ${filter === '全部' && usedCount ? `<button class="mini" data-act="pantry-filter" data-arg="已用完">查看已用完</button>` : ''}
    </div>${selecting ? pantryBatchBarHTML() : ''}`;
  }

  const usage = usagePerDay(14);
  const rows = PANTRY_CATS.map(cat => {
    const items = entries
      .filter(([n]) => pantryCat(n) === cat)
      .sort((a, b) => {
        const za = Number(a[1].qty) <= QTY_EPS, zb = Number(b[1].qty) <= QTY_EPS;
        if (za !== zb) return za - zb;                       // 用完的沉底
        return daysTo(a[1].expiry) - daysTo(b[1].expiry);    // 快过期的排前
      });
    if (!items.length) return '';
    return `<div class="pcat">${cat}</div>` + items.map(([n, p]) => {
      const info = INGREDIENTS[n] || { emoji: '🥘', unit: 'g' };
      const unit = p.unit || info.unit || 'g';
      const d = daysTo(p.expiry);
      const empty = Number(p.qty) <= QTY_EPS;
      const checked = selected.includes(n);
      let chip = '';
      if (empty) chip = '<span class="chip soft">已用完</span>';
      else if (d <= 0) chip = '<span class="chip bad">已过期</span>';
      else if (d <= 3) chip = `<span class="chip warn">${d}天后到期</span>`;
      else {
        const u = usage[n];
        const left = u > 0.01 ? Math.ceil(p.qty / u) : Infinity;
        chip = left <= 7
          ? `<span class="chip info">约${left}天后用完</span>`
          : `<span class="chip soft">${d}天后</span>`;
      }
      return `<div class="pitem ${empty ? 'done' : ''} ${selecting && checked ? 'sel' : ''}" data-act="${selecting ? 'pantry-check' : 'pantry-edit'}" data-arg="${esc(n)}">
        ${selecting ? `<input type="checkbox" class="pck" data-act="pantry-check" data-arg="${esc(n)}" ${checked ? 'checked' : ''} aria-label="选择${esc(n)}">` : ''}
        <span class="pe">${info.emoji}</span>
        <div class="pinfo"><b>${esc(n)}</b><small>库存 ${fmtQty(p.qty, unit)}</small></div>
        ${chip}
      </div>`;
    }).join('');
  }).join('');

  return `${rows}${selecting ? pantryBatchBarHTML() : ''}`;
}
