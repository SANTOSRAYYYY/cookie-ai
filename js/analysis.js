/* ===== 派生分析：缺货判断 / 消耗预测 / 口味画像 / 周采购汇总 =====
 * 这里全部是「从 Store 数据算出来的东西」，带按数据版本失效的缓存。
 * 注意：演示种子账单（demo=true）不参与消耗预测与口味画像——否则会给出假提醒。
 */
import { INGREDIENTS, estimateMeal } from './data.js';
import { Store, allDishes } from './store.js';
import { Session } from './session.js';

// 某道菜在给定当量人数（×份量系数）下的缺货样数
export function dishMissing(dish, equivalents, pantry, portion = 1) {
  const factor = equivalents * (portion || 1);
  let miss = 0;
  dish.ing.forEach(([n, amt]) => {
    const info = INGREDIENTS[n];
    if (!info || info.staple) return;
    const have = (pantry[n] && pantry[n].qty) || 0;
    if (amt * factor > have + 0.001) miss++;
  });
  return miss;
}

export function dishUses(dish, nameSet) {
  return dish.ing.some(([n]) => nameSet.has(n));
}

// 近 N 天平均每天消耗量（按「数据版本+天数」缓存；演示账单不计）
// 口径：用当量人数（老人小孩吃多少算多少），并按实际有记录的天数摊薄
export function usagePerDay(days = 14) {
  const key = `${Session.dataVersion}:${days}`;
  if (!Session.cache.usageByDays) Session.cache.usageByDays = {};
  if (Session.cache.usageByDays[key]) return Session.cache.usageByDays[key];

  const since = Date.now() - days * 86400000;
  const usage = {};
  let earliest = Infinity;
  (Store.state.meals || [])
    .filter(m => !m.demo && new Date(m.ts).getTime() >= since)
    .forEach(m => {
      const est = estimateMeal(m.dishes, m.equivalents || m.people, {});
      Object.entries(est.need).forEach(([n, q]) => { usage[n] = (usage[n] || 0) + q; });
      earliest = Math.min(earliest, new Date(m.ts).getTime());
    });
  // 分母：不超过窗口长度，也不超过「第一条记录到今天」的跨度（至少 1 天）
  const spanDays = earliest === Infinity ? days : Math.max(1, Math.ceil((Date.now() - earliest) / 86400000) + 1);
  const denom = Math.min(days, spanDays);
  Object.keys(usage).forEach(n => { usage[n] = usage[n] / denom; });

  Session.cache.usageByDays[key] = usage;
  return usage;
}

// 自动补货提醒：按消耗速度预测 5 天内会用完的食材
export function restockAlerts() {
  const usage = usagePerDay(14);
  const out = [];
  Object.entries(Store.state.pantry).forEach(([n, p]) => {
    if ((INGREDIENTS[n] || {}).staple || p.qty <= 0.001) return;
    const u = usage[n];
    if (u > 0.01) {
      const left = Math.ceil(p.qty / u);
      if (left <= 5) out.push(`${(INGREDIENTS[n] || {}).emoji || '🥘'} ${n}约${left}天后用完`);
    }
  });
  return out.slice(0, 3);
}

// 口味画像：家里最常做的菜（排除演示账单）
export function tasteProfileTop(n = 2) {
  const cnt = {};
  (Store.state.meals || [])
    .filter(m => !m.demo)
    .forEach(m => (m.dishes || []).forEach(id => { cnt[id] = (cnt[id] || 0) + 1; }));
  const byId = {};
  allDishes().forEach(d => { byId[d.id] = d; });
  return Object.entries(cnt).sort((a, b) => b[1] - a[1]).slice(0, n)
    .map(([id, c]) => ({ name: (byId[id] || {}).name || '', count: c }))
    .filter(x => x.name && x.count >= 2);
}

// 汇总周计划全部餐次（跳过「在外吃」）的食材需求，减去库存，按起售量取整
// 返回缺失数量统一为数字（与 estimateMeal.missing 一致），价格另表
export function weekShoppingList() {
  const plan = Store.state.weekPlan;
  const need = {};
  const today = Store.today();
  (plan ? plan.days : []).forEach(day => {
    if (day.date < today) return;                    // 过去的餐已扣过库存，不再计入采购
    Object.values(day.meals || {}).forEach(slot => {
    if (slot.status === 'skipped' || slot.status === 'done' || !(slot.dishIds || []).length) return;
    const est = estimateMeal(slot.dishIds, plan.equivalents || plan.headcount || 2, {}, plan.portion || 1);
    Object.entries(est.need).forEach(([n, q]) => { need[n] = (need[n] || 0) + q; });
    });
  });

  const missing = {};   // 食材 -> 建议购买数量（数字）
  const prices = {};    // 食材 -> 该数量对应价格
  let buyCost = 0;
  Object.entries(need).forEach(([n, q]) => {
    const info = INGREDIENTS[n];
    if (!info || info.staple) return;
    const have = (Store.state.pantry[n] && Store.state.pantry[n].qty) || 0;
    const miss = Math.max(0, q - have);
    if (miss > 0.001) {
      const bq = Math.max(info.minBuy, Math.ceil(miss));
      missing[n] = bq;
      prices[n] = Math.round(bq * info.price * 10) / 10;
      buyCost += bq * info.price;
    }
  });
  return { need, missing, prices, buyCost: Math.round(buyCost * 10) / 10 };
}

// 周计划里失败的餐次（用于「一键重排失败天」）
export function failedMeals() {
  const plan = Store.state.weekPlan;
  if (!plan) return [];
  const out = [];
  plan.days.forEach((day, di) => Object.entries(day.meals || {}).forEach(([meal, slot]) => {
    if (slot.source === 'failed' || !(slot.dishIds || []).length) out.push({ di, meal });
  }));
  return out;
}
