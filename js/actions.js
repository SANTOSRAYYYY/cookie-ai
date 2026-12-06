/* ===== 跨模块动作：AI 排菜调度 / 快速流程 / 下单 / 记账 / 周计划生成 ===== */
import { DISH_BY_ID, INGREDIENTS, estimateMeal } from './data.js';
import { Store } from './store.js';
import { Session } from './session.js';
import { toast, render, go } from './ui.js';
import { selHeadcount, selEquivalents, buildFamilyFilter, filterByGoals } from './family.js';
import { weekShoppingList, failedMeals } from './analysis.js';
import { recommendMenu, recommendCore, planWeekRules, buildRecCtx, menuReasons } from './rec.js';
import { AI } from './ai.js';
import { check, consume } from './entitle.js';
import { buildMarketJump } from './market.js';

// 控糖硬过滤后，热量/成本/理由必须按过滤后的菜单重算（否则首页/确认页数字对不上）
function normalizeFilteredRec(rec) {
  if (!rec || !rec.menu || !Array.isArray(rec.ids)) return rec;
  const filtered = filterByGoals(rec.ids, DISH_BY_ID, Session.sel.memberIds);
  if (filtered.length === rec.ids.length) return rec;
  const people = rec.people || selHeadcount();
  const equivalents = rec.equivalents || selEquivalents();
  const ctx = buildRecCtx(people, Session.sel.portion, equivalents);
  const est = estimateMeal(filtered, equivalents, Store.state.pantry, Session.sel.portion);
  return { ...rec, ids: filtered, est, reasons: menuReasons(filtered, people, est, ctx) };
}

// ---------- 大模型排菜调度（含降级 + 请求令牌）----------
export async function startAIPlan(headcount, avoidNames = []) {
  // 配额/权限：游客需登录；试用每天 10 次；试用结束每天 3 次；会员不限
  const gate = check('aiPlan');
  if (!gate.ok) {
    Session.aiBlocked = gate.reason;
    Session.rec = recommendMenu(headcount, Session.aiAvoidNames || [], selEquivalents());
    render();
    return;
  }
  Session.aiBlocked = '';
  consume('aiPlan');

  const reqId = ++Session.planRequestId;
  const eqAtStart = selEquivalents();
  const seen = (Session.rec && Session.rec.people === headcount) ? (Session.rec.seen || []) : [];
  // 已有菜单时保留它（界面先显示规则结果），只在没有菜单时显示 loading
  const prev = Session.rec && Session.rec.menu ? Session.rec : null;
  Session.rec = prev
    ? { ...prev, aiPending: true, dirty: false }
    : { menu: false, source: 'ai', ids: [], reasons: [], est: null, ctx: null,
        seen, people: headcount, equivalents: eqAtStart, dirty: false, aiPending: true };
  render();
  // 等待计时：让「正在排菜」有具体感，而不是干等
  clearInterval(Session.aiTimer);
  const t0 = Date.now();
  Session.aiTimer = setInterval(() => {
    const el = document.getElementById('ai-wait');
    if (el) el.textContent = `已等待 ${Math.round((Date.now() - t0) / 1000)} 秒`;
  }, 1000);
  let rec;
  try {
    rec = await AI.planMenu(headcount, { avoidNames, seen, equivalents: eqAtStart });
  } catch (e) {
    console.warn('大模型排菜失败，降级本地规则：', e);
    Session.recError = e.message || '大模型调用失败';
    toast('大模型排菜失败，已用本地规则引擎');
    rec = recommendMenu(headcount, seen, eqAtStart);
  }
  clearInterval(Session.aiTimer);
  if (reqId !== Session.planRequestId) return;   // 期间有更新的请求/已取消 → 丢弃旧结果
  if (!Session.recError) Session.recError = '';
  Session.rec = normalizeFilteredRec(rec);
  render();
}

export function clearRecError() { Session.recError = ''; render(); }

export function cancelAIPlan() {
  clearInterval(Session.aiTimer);
  Session.planRequestId += 1;                    // 作废在途请求
  Session.rec = recommendMenu(selHeadcount(), [], selEquivalents());
  toast('已取消 AI 排菜，先用本地规则菜单');
  render();
}

// ---------- ⚡快速模式：拍一张 → 入库 → 排菜 → 确认页 ----------
export async function runQuickFlow(dataURL, meta, opts = {}) {
  const genId = ++Session.quickGenId;
  Session.quickPhase = 'recognizing';
  Session.recog = { img: dataURL, sceneLabel: '', meta, loading: true, items: null, chosen: [] };
  render();

  let items;
  try {
    // 示例照片（opts.allowMock）显式允许演示数据；真实拍照必须真实识别成功
    items = await AI.recognize(dataURL, meta, { noMockFallback: !opts.allowMock });
  } catch (e) {
    if (genId !== Session.quickGenId) return;
    Session.quickFlow = false; Session.quickPhase = '';
    Session.recog.loading = false;
    render();
    toast('识别失败：' + (e.message || '请重试'));
    return;
  }
  if (genId !== Session.quickGenId) return;      // 用户已返回/重入，丢弃

  const added = (items || []).filter(it => it.conf >= 0.55);
  if (!added.length) {
    toast('没认出什么食材，换个角度再拍一张试试');
    Session.quickFlow = false; Session.quickPhase = '';
    Session.recog.loading = false; Session.recog.items = items;
    render();
    return;
  }
  Store.batch(() => {
    added.forEach(it => Store.addIngredient(it.name, it.qty, Store.today(it.shelf)));
  });
  Session.quickPhase = 'planning';
  render();

  const headcount = selHeadcount();
  const eq = selEquivalents();
  let rec;
  if (AI.hasAI()) {
    try { rec = await AI.planMenu(headcount, { equivalents: eq }); }
    catch (e) { console.warn(e); toast('大模型排菜失败，已用本地规则'); }
  }
  if (genId !== Session.quickGenId) return;
  if (!rec) rec = recommendMenu(headcount, [], eq);
  rec = normalizeFilteredRec(rec);
  Session.rec = rec;
  Session.sel.dishIds = [...rec.ids];
  Session.quickFlow = false; Session.quickPhase = '';
  toast(`已入库 ${added.length} 种食材，今晚的菜单排好了 🎉`);
  go('confirm');
}

// ---------- 做饭模式 ----------
const COOK_KEY = 'ai_cook_progress';

export function saveCookProgress() {
  try {
    sessionStorage.setItem(COOK_KEY, JSON.stringify({
      sig: Session.cookSteps.sig,
      ts: Date.now(),
      done: Session.cookSteps.list.map(d => d.done),
    }));
  } catch (e) { /* 忽略 */ }
}

export function clearCookProgress() {
  try { sessionStorage.removeItem(COOK_KEY); } catch (e) { /* 忽略 */ }
  Session.cookSteps = { sig: '', list: [] };
}

export function startCooking() {
  const sig = Session.sel.dishIds.join(',');
  let saved = null;
  try {
    const raw = sessionStorage.getItem(COOK_KEY);
    if (raw) {
      const j = JSON.parse(raw);
      if (j.sig === sig && Array.isArray(j.done) && Date.now() - (j.ts || 0) < 12 * 3600e3) saved = j.done;
    }
  } catch (e) { /* 忽略 */ }

  Session.cookSteps = {
    sig,
    list: Session.sel.dishIds.map((id, i) => {
      const d = DISH_BY_ID[id];
      if (!d) return null;
      const done = (saved && Array.isArray(saved[i]) && saved[i].length === d.steps.length)
        ? saved[i] : d.steps.map(() => false);
      return { id, name: d.name, emoji: d.emoji, steps: d.steps, done };
    }).filter(Boolean),
  };
  go('cookmode');
}

// ---------- 购物清单（不假装商超已经接单）----------
export function currentOrderDraft(remote) {
  const st = Store.state;
  const plat = Session.order.platform;
  const factor = plat === '盒马' ? 1.05 : 1;
  const weekMode = !!Session.order.fromWeek;
  let missing = {};
  if (weekMode) missing = weekShoppingList().missing;
  else missing = estimateMeal(Session.sel.dishIds, selEquivalents(), st.pantry, Session.sel.portion).missing;
  const items = Object.entries(missing)
    .filter(([n, q]) => INGREDIENTS[n] && Number.isFinite(q) && q > 0)
    .map(([n, q]) => ({
      name: n, qty: q, unit: INGREDIENTS[n].unit,
      price: Math.round(q * INGREDIENTS[n].price * factor * 10) / 10,
    }));
  const total = Math.round(items.reduce((s, i) => s + i.price, 0) * 10) / 10;
  return { items, total, plat, fromWeek: weekMode, jump: buildMarketJump(plat, items, remote) };
}

// 用户确认「我已经买好」之后才写入存粮。这不是商超订单回传。
export function importPurchased(items, platform) {
  const prepared = (items || []).map(i => {
    if (!i) return null;
    const name = Store.validName(i.name);
    const qty = Number(i.qty);
    if (!name || !Number.isFinite(qty) || qty <= 0) return null;
    const info = INGREDIENTS[name] || {};
    return { name, qty, unit: i.unit || info.unit || '', shelf: i.shelf || info.shelf || 7 };
  }).filter(Boolean);
  if (!prepared.length) return { ok: false, msg: '没有可入库的食材' };
  const added = [];
  Store.batch(() => {
    prepared.forEach(i => {
      const wrote = Store.addIngredient(i.name, i.qty, Store.today(i.shelf), true);
      if (wrote) added.push({ name: i.name, qty: i.qty, unit: i.unit });
    });
    if (!added.length) return;
    Store.state.orders.unshift({
      id: 'imp' + Date.now(),
      ts: new Date().toISOString(),
      platform: platform || '手动导入',
      items: added,
      total: 0,
      source: 'user-import',
    });
    if (Session.order.fromWeek && Store.state.weekPlan) Store.state.weekPlan.purchased = true;
  });
  if (!added.length) return { ok: false, msg: '没有可入库的食材' };
  return { ok: true, count: added.length };
}

// 识别结果入库。未勾选、空数量和非法名称不计入成功数。
export function importRecognized(items) {
  const prepared = (items || []).map(it => {
    if (!it || it.chosen === false) return null;
    const name = Store.validName(it.name);
    const qty = Number(it.qty);
    if (!name || !Number.isFinite(qty) || qty <= 0) return null;
    const shelf = Number(it.shelf);
    return { name, qty, shelf: Number.isFinite(shelf) && shelf > 0 ? shelf : 7 };
  }).filter(Boolean);
  const added = [];
  Store.batch(() => {
    prepared.forEach(it => {
      if (Store.addIngredient(it.name, it.qty, Store.today(it.shelf))) added.push(it.name);
    });
  });
  return { ok: added.length > 0, count: added.length, names: added };
}

// ---------- 记账 ----------
export function finishMeal() {
  const st = Store.state;
  if (!Session.sel.dishIds.length) {
    toast('还没有选定菜品');
    return;
  }
  const headcount = selHeadcount();
  const eq = selEquivalents();
  const est = estimateMeal(Session.sel.dishIds, eq, st.pantry, Session.sel.portion);
  // 只记录当时库存里真正扣得掉的量。菜谱用量更大、或根本没有这味库存时，
  // 删除记账不能把差额补成新库存。
  const used = [];
  Object.entries(est.need).forEach(([n, q]) => {
    const row = st.pantry[n];
    const have = row && Number(row.qty);
    if (!Number.isFinite(have) || have <= 0 || !Number.isFinite(q) || q <= 0) return;
    used.push({
      name: n,
      qty: Math.min(have, q),
      expiry: (typeof row.expiry === 'string' && row.expiry) || Store.today(7),
    });
  });
  clearCookProgress();   // 这一餐结束，清掉进度快照
  const meal = {
    id: 'm' + Date.now(), ts: new Date().toISOString(),
    dishes: [...Session.sel.dishIds],
    names: Session.sel.dishIds.map(id => (DISH_BY_ID[id] || {}).name || '已下架菜品'),
    people: headcount, equivalents: eq,
    homeCost: est.homeCost, takeout: est.takeout, saved: est.saved,
    used,
  };
  // 扣库存、记账、周计划状态同一次落盘，避免中途只写下一半
  Store.batch(() => {
    used.forEach(row => Store.deduct(row.name, row.qty));
    st.meals.push(meal);
    if (Session.weekCooking && st.weekPlan) {
      const { dayIdx, meal: mealType } = Session.weekCooking;
      const day = st.weekPlan.days[dayIdx];
      if (day && day.meals[mealType]) day.meals[mealType].status = 'done';
    }
    Session.weekCooking = null;
  });
  Session.lastMeal = meal;
  Session.sel.dishIds = [];
  go('celebrate');
}

// ---------- 周计划生成 ----------
export async function startWeekPlanAI() {
  if (Session.week.generating) return;
  const gate = check('weekAI');
  if (!gate.ok) { Session.weekBlocked = gate.reason; render(); return; }
  Session.weekBlocked = '';
  consume('weekAI');
  const genId = ++Session.weekGenId;
  const headcount = selHeadcount();
  const equivalents = selEquivalents();
  const memberIds = [...Session.sel.memberIds];

  const plan = {
    createdAt: new Date().toISOString(),
    startDate: Store.today(),
    source: 'ai',
    headcount, equivalents, portion: Session.sel.portion, memberIds,
    purchased: false,
    days: Array.from({ length: 7 }, (_, d) => ({ date: Store.today(d), meals: {} })),
  };
  Store.state.weekPlan = plan;
  Session.weekStop = false;
  Session.week.generating = { i: 0, total: 7, source: 'ai' };
  Store.save();
  render();

  // 分批并行：每批 2 天同时生成（批间串行保留跨餐避重）
  const groups = [[0, 1], [2, 3], [4, 5], [6]];
  for (const g of groups) {
    if (Session.weekStop || genId !== Session.weekGenId) break;
    await Promise.all(g.map(async d => {
      if (Session.weekStop) return;
      const plannedNames = plan.days.flatMap(day => Object.values(day.meals))
        .filter(s => s.dishIds && s.dishIds.length)
        .flatMap(s => s.dishIds.map(id => (DISH_BY_ID[id] || {}).name)).filter(Boolean);
      try {
        const res = await AI.planWeekDay(d, {
          headcount, equivalents, memberIds, plannedNames, date: plan.days[d].date,
        });
        if (genId !== Session.weekGenId) return;
        plan.days[d].meals.lunch = { dishIds: filterByGoals(res.lunch, DISH_BY_ID, memberIds), source: 'ai', status: 'planned' };
        plan.days[d].meals.dinner = { dishIds: filterByGoals(res.dinner, DISH_BY_ID, memberIds), source: 'ai', status: 'planned' };
      } catch (e) {
        console.warn('周计划第 ' + (d + 1) + ' 天失败：', e);
        if (genId !== Session.weekGenId) return;
        plan.days[d].meals.lunch = { dishIds: [], source: 'failed', status: 'planned' };
        plan.days[d].meals.dinner = { dishIds: [], source: 'failed', status: 'planned' };
      }
      Session.week.generating.i = plan.days.filter(day =>
        Object.values(day.meals).some(m => (m.dishIds || []).length)).length;
      Store.save();
      render();
    }));
  }

  const stopped = Session.weekStop || genId !== Session.weekGenId;
  Session.week.generating = null;
  Session.weekStop = false;
  Store.save();
  render();
  const failedCount = failedMeals().length;
  if (stopped) toast('已停止生成，已排好的天已保存');
  else if (failedCount) toast(`已排好 ${14 - failedCount} 餐，${failedCount} 餐失败，可点「重试」`);
  else toast('本周 14 餐菜单排好了 🎉');
}

export function stopWeekPlan() {
  Session.weekStop = true;
  Session.weekGenId += 1;
  Session.week.generating = null;
  Store.save();
  toast('已停止生成');
  render();
}

export function startWeekPlanRules() {
  if (Session.week.generating) return;
  const plan = planWeekRules(selHeadcount(), selEquivalents(), Session.sel.portion, Session.sel.memberIds);
  plan.startDate = Store.today();
  Store.state.weekPlan = plan;
  Store.save();
  render();
  toast('已按存粮排好本周 14 餐 🎉');
}

// 重试所有没排出来的餐（AI 可用时用 AI，否则规则补）
export async function retryFailedMeals() {
  const plan = Store.state.weekPlan;
  if (!plan || Session.week.generating) return;
  const failed = failedMeals();
  if (!failed.length) { toast('没有需要重试的餐'); return; }

  const genId = ++Session.weekGenId;
  Session.week.generating = { i: 0, total: failed.length, source: AI.hasAI() ? 'ai' : 'rules' };
  render();

  for (let k = 0; k < failed.length; k++) {
    if (genId !== Session.weekGenId) break;
    const { di, meal } = failed[k];
    const plannedNames = plan.days.flatMap((day, i) => Object.values(day.meals)
      .filter(s => !(i === di && s === plan.days[di].meals[meal]))
      .filter(s => (s.dishIds || []).length)
      .flatMap(s => s.dishIds.map(id => (DISH_BY_ID[id] || {}).name))).filter(Boolean);
    try {
      if (AI.hasAI()) {
        const res = await AI.planWeekDay(di, {
          headcount: plan.headcount, equivalents: plan.equivalents,
          memberIds: plan.memberIds || Session.sel.memberIds,
          plannedNames, date: plan.days[di].date,
        });
        if (genId !== Session.weekGenId) break;
        plan.days[di].meals[meal] = { dishIds: res[meal], source: 'ai', status: 'planned' };
        plan.purchased = false;
      } else {
        const core = recommendCore(plan.headcount, plan.equivalents, plan.portion, {
          lunch: meal === 'lunch', family: buildFamilyFilter(plan.memberIds || Session.sel.memberIds),
        });
        plan.days[di].meals[meal] = core
          ? { dishIds: core.best, source: 'rules', status: 'planned' }
          : { dishIds: [], source: 'failed', status: 'planned' };
      }
    } catch (e) { console.warn('重试失败：', e); }
    Session.week.generating.i = k + 1;
    Store.save();
    render();
  }

  Session.week.generating = null;
  Store.save();
  render();
  toast('重试完成');
}

// 把周计划里空着的餐用本地规则补齐（即时，不耗 AI）
export function fillEmptyWeekDays() {
  const plan = Store.state.weekPlan;
  if (!plan || Session.week.generating) return 0;
  const today = Store.today();
  let filled = 0;
  plan.days.forEach(day => {
    if (day.date < today) return;
    ['lunch', 'dinner'].forEach(meal => {
      const slot = day.meals[meal];
      if (slot && (slot.dishIds || []).length) return;
      const core = recommendCore(plan.headcount, plan.equivalents, plan.portion, {
        lunch: meal === 'lunch', family: buildFamilyFilter(plan.memberIds || Session.sel.memberIds),
      });
      if (core) {
        day.meals[meal] = { dishIds: core.best, source: 'rules', status: 'planned' };
        filled++;
      }
    });
  });
  if (filled) { plan.purchased = false; Store.save(); }
  render();
  toast(filled ? `已补齐 ${filled} 餐` : '没有需要补的餐');
  return filled;
}

// 单餐重排（AI / 规则）
export async function rerollMeal(di, meal) {
  const plan = Store.state.weekPlan;
  if (!plan || Session.week.generating) return;
  const plannedNames = plan.days.flatMap((day, i) => Object.values(day.meals)
    .filter(s => !(i === di && s === plan.days[di].meals[meal]))
    .filter(s => (s.dishIds || []).length)
    .flatMap(s => s.dishIds.map(id => (DISH_BY_ID[id] || {}).name))).filter(Boolean);

  if (plan.source === 'ai' && AI.hasAI()) {
    toast('AI 重排这一餐中…');
    try {
      const res = await AI.planWeekDay(di, {
        headcount: plan.headcount, equivalents: plan.equivalents,
        memberIds: plan.memberIds || Session.sel.memberIds,
        plannedNames, date: plan.days[di].date,
      });
      // 校验计划身份：期间若被清空/换成新计划，丢弃结果
      if (Store.state.weekPlan !== plan) return;
      plan.days[di].meals[meal] = { dishIds: res[meal], source: 'ai', status: 'planned' };
      Store.save(); render(); toast('这一餐重排好了 ✅');
    } catch (e) { toast('重排失败：' + e.message); }
  } else {
    const core = recommendCore(plan.headcount, plan.equivalents, plan.portion, {
      lunch: meal === 'lunch', family: buildFamilyFilter(plan.memberIds || Session.sel.memberIds),
    });
    if (core) {
      plan.days[di].meals[meal] = { dishIds: core.best, source: 'rules', status: 'planned' };
      plan.purchased = false;
      Store.save(); render(); toast('这一餐重排好了 ✅');
    } else toast('候选不够，重排失败');
  }
}
