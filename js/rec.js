/* ===== AI 菜单推荐引擎 =====
 * 思路：不做黑盒。按人数套「菜单结构模板」（荤素汤的合理组合），
 * 在候选组合里做多维打分，选出最优的一份菜单，并给出可解释的推荐理由。
 *
 * 打分维度（scoreMenu）：
 *   1. 清冰箱   —— 菜单用到临期食材，每样 +12
 *   2. 缺货成本 —— 每缺一样 -6，缺货金额按比例罚（鼓励存粮直接做）
 *   3. 不重复   —— 今天吃过 -60 / 昨天 -30 / 近3天 -12 / 本周 -5 / 没吃过 +3
 *   4. 热量命中 —— 每标准人份目标（跟随设置×0.35），按偏离比例罚
 *   5. 蛋白质   —— 每标准人份 ≥25g 加分；主蛋白种类越多越加分
 *   6. 做法多样 —— 炒/炖/蒸/煮/拌等做法 ≥2/≥3 种加分
 *   7. 食材重叠 —— 非常备食材跨菜重复，轻微惩罚
 *   8. 快手模式 —— 开关开启时，超过 25 分钟的菜按时间罚
 *   9. 健康目标 —— 减脂罚高碳水供能比/奖高蛋白，增肌奖足量蛋白，控糖罚含糖食材
 *  10. 口味学习 —— 家里常做（≥2 次）且近期没吃，加分反哺
 *
 * 「人」的口径：people = 人头数（决定菜单结构模板）；ctx.equivalents = 当量人数
 * （Σ成员饭量系数 + 访客），食材用量/缺货/成本按当量缩放——老人小孩吃多少算多少。
 */
import { DISHES, DISH_BY_ID, CATS, INGREDIENTS, estimateMeal } from './data.js';
import { Store, expiringNames } from './store.js';
import { Session } from './session.js';
import { fmtMoney } from './utils.js';
import { buildFamilyFilter, dishHitsDislikes, menuTemplates } from './family.js';

// 午餐轻结构（比晚餐简单）
const LUNCH_TEMPLATES = [['主食', '素菜'], ['荤菜', '主食'], ['素菜', '汤']];

// 单道菜的先验分（决定它进入每类候选池的排序）
function dishPreScore(d, ctx) {
  let s = 0;
  const last = ctx.lastCooked[d.id];
  if (last === undefined) s += 3;
  else if (last === 0) s -= 60;
  else if (last === 1) s -= 30;
  else if (last <= 3) s -= 12;
  else if (last <= 7) s -= 5;
  // 口味学习：家里常做（≥2 次）且近期没吃 → 说明爱吃，加分反哺
  const cooked = ctx.cookedCount ? (ctx.cookedCount[d.id] || 0) : 0;
  if (cooked >= 2 && (last === undefined || last > 7)) s += 6;
  d.ing.forEach(([n]) => { if (ctx.expSet.has(n)) s += 10; });   // 临期食材优先入池
  if (ctx.quick && d.time > 25) s -= (d.time - 25) * 1.2;
  return s;
}

// 整份菜单的打分
function scoreMenu(ids, people, ctx) {
  const est = estimateMeal(ids, ctx.equivalents || people, ctx.pantry, ctx.portion || 1);
  let s = 100;
  const usedExp = new Set();
  ids.forEach(id => DISH_BY_ID[id].ing.forEach(([n]) => { if (ctx.expSet.has(n)) usedExp.add(n); }));
  s += usedExp.size * 12;
  s -= Object.keys(est.missing).length * 6 + Math.min(40, est.buyCost * 0.3);
  ids.forEach(id => {
    const d = ctx.lastCooked[id];
    if (d === undefined) s += 3;
    else if (d === 0) s -= 60;
    else if (d === 1) s -= 30;
    else if (d <= 3) s -= 12;
    else if (d <= 7) s -= 5;
  });
  s -= Math.abs(est.kcal - (ctx.kcalTarget || 700)) * 0.12;   // 每标准人份热量目标（跟随设置）
  if (est.macro.p >= 25) s += 8;
  if (ctx.goals && ctx.goals.size) {                          // 健康目标打分（无人选目标时完全跳过）
    const carbShare = (est.macro.c * 4) / ((est.macro.p * 4 + est.macro.c * 4 + est.macro.f * 9) || 1);
    if (ctx.goals.has('slim')) {
      if (carbShare > 0.45) s -= 10;
      if (est.macro.p >= 30) s += 6;
    }
    if (ctx.goals.has('muscle') && est.macro.p >= 35) s += 8;
    if (ctx.goals.has('sugar')) {
      let sugarHit = false;
      ids.forEach(id => DISH_BY_ID[id].ing.forEach(([n]) => { if (n === '糖' || n === '可乐') sugarHit = true; }));
      if (sugarHit) s -= 15;
    }
  }
  const prots = new Set(ids.map(id => DISH_BY_ID[id].proteinType));
  s += Math.min(15, prots.size * 5);
  const methods = new Set(ids.map(id => DISH_BY_ID[id].method));
  if (methods.size >= 3) s += 10;
  else if (methods.size === 2) s += 6;
  const seenIng = {};                                 // 非常备食材重叠
  ids.forEach(id => DISH_BY_ID[id].ing.forEach(([n]) => {
    const info = INGREDIENTS[n];
    if (info && !info.staple) seenIng[n] = (seenIng[n] || 0) + 1;
  }));
  s -= Object.values(seenIng).reduce((a, c) => a + (c > 1 ? (c - 1) * 3 : 0), 0);
  if (ctx.quick) ids.forEach(id => {
    const d = DISH_BY_ID[id];
    if (d.time > 25) s -= (d.time - 25) * 0.8;
  });
  return s;
}

// 生成推荐理由（可解释性：让用户知道为什么推荐这份菜单）
function menuReasons(ids, people, est, ctx) {
  const r = [];
  const usedExp = new Set();
  ids.forEach(id => DISH_BY_ID[id].ing.forEach(([n]) => { if (ctx.expSet.has(n)) usedExp.add(n); }));
  if (usedExp.size) r.push(`🥬 清冰箱：用掉${usedExp.size}样临期`);
  if (!Object.keys(est.missing).length) r.push('✅ 存粮直接做');
  else r.push(`🛒 只需补${Object.keys(est.missing).length}样（约${fmtMoney(est.buyCost)}）`);
  const fresh = ids.every(id => { const d = ctx.lastCooked[id]; return d === undefined || d > 3; });
  if (fresh) r.push('🍽 最近几天没吃过');
  const prots = new Set(ids.map(id => DISH_BY_ID[id].proteinType));
  if (prots.size >= 2) r.push('🥩 荤素搭配');
  if (est.macro.p >= 25) r.push(`💪 蛋白质 ${est.macro.p}g/标准份`);
  r.push(`🔥 ${est.kcal} kcal/标准份`);
  return r.slice(0, 4);
}

// 从已有的一组菜构建推荐对象（换一道菜时复用）
function buildRec(ids, people, ctx, seen, source = 'rules') {
  const est = estimateMeal(ids, ctx.equivalents || people, Store.state.pantry, ctx.portion || 1);
  return {
    menu: true, source, ids, people, equivalents: ctx.equivalents || people, est,
    reasons: menuReasons(ids, people, est, ctx),
    ctx, seen: seen || [], dirty: false,
  };
}

// 推荐上下文：临期食材、最近吃过什么、热量目标、份量、当量人数（规则引擎与 AI 共用）
function buildRecCtx(people, portion = 1, equivalents) {
  const st = Store.state;
  const ctx = {
    pantry: st.pantry,
    expSet: new Set(expiringNames(3)),
    lastCooked: {},
    quick: !!(st.settings && st.settings.quickMode),
    portion: portion || 1,
    equivalents: equivalents || people,
    kcalTarget: Math.round(((st.settings && st.settings.kcalGoal) || 2000) * 0.35),  // 晚餐约占全天35%
    goals: buildFamilyFilter(Session.sel.memberIds).goals,     // 成员健康目标（只含 slim/muscle/sugar）
    cookedCount: {},                                  // 口味学习：历史里每道菜做过几次
  };
  (Array.isArray(st.meals) ? st.meals : []).forEach(m => {
    if (!m || m.demo || !Array.isArray(m.dishes)) return;
    const d = daysAgo(m.ts);
    if (!Number.isFinite(d)) return;
    m.dishes.forEach(id => {
      ctx.cookedCount[id] = (ctx.cookedCount[id] || 0) + 1;
      if (ctx.lastCooked[id] === undefined || d < ctx.lastCooked[id]) ctx.lastCooked[id] = d;
    });
  });
  return ctx;
}

// 核心：在候选组合里打分选优（单顿推荐 / 周计划单餐共用）
// opts: { seen:避开菜单, lastOverride:伪最近吃过(周计划跨餐防重), lunch:午餐轻结构, family:家庭过滤 }
function recommendCore(headcount, equivalents, portion, opts = {}) {
  const st = Store.state;
  const settings = st.settings || {};
  const ctx = buildRecCtx(headcount, portion, equivalents);
  if (opts.lastOverride) Object.assign(ctx.lastCooked, opts.lastOverride);
  const fam = opts.family || buildFamilyFilter(Session.sel.memberIds);
  const byCat = {};
  CATS.forEach(cat => {
    byCat[cat] = DISHES
      .filter(d => d.cat === cat && (!fam.noSpicy || !d.spicy) && !dishHitsDislikes(d, fam.dislikes)
        && (!fam.goals.has('sugar') || !d.ing.some(([n]) => n === '糖' || n === '可乐')))
      .map(d => ({ d, s: dishPreScore(d, ctx) }))
      .sort((a, b) => b.s - a.s)
      .slice(0, 10)
      .map(x => x.d);
  });
  const templates = opts.lunch ? LUNCH_TEMPLATES : menuTemplates(headcount);
  const scan = (excludeSet, out) => {
    templates.forEach(tpl => {
      const groups = tpl.map(cat => byCat[cat].filter(d => !excludeSet.has(d.id)));
      if (groups.some(g => !g.length)) return;
      let combos = [[]];
      groups.forEach(g => {
        const next = [];
        g.forEach(d => combos.forEach(c => { if (next.length < 900) next.push([...c, d.id]); }));
        combos = next;
      });
      combos.forEach(ids => {
        const s = scoreMenu(ids, headcount, ctx);
        if (s > out.bestScore) { out.bestScore = s; out.best = ids; }
      });
    });
  };
  const banned = new Set((opts.seen || []).flat());
  const out = { best: null, bestScore: -Infinity };
  scan(banned, out);
  if (!out.best && banned.size) scan(new Set(), out);
  return out.best ? { best: out.best, ctx } : null;
}

// 主入口（本地规则引擎）：推荐一份菜单
// seen：换一批时已展示过的菜单（id 数组的数组），优先避开
function recommendMenu(headcount, seen = [], equivalents) {
  const eq = equivalents || headcount;
  const portion = Session.sel.portion || 1;
  const core = recommendCore(headcount, eq, portion, { seen });
  if (!core) return { menu: false, source: 'rules', ids: [], reasons: [], est: null, ctx: null, seen: seen || [], people: headcount, equivalents: eq, dirty: false };
  return buildRec(core.best, headcount, core.ctx, seen, 'rules');
}

// 规则版周计划：7天 × 午晚，伪 lastCooked 跨餐防重复，临期食材排进前两天
function planWeekRules(headcount, equivalents, portion, memberIds) {
  const plan = {
    createdAt: new Date().toISOString(), source: 'rules',
    headcount, equivalents: equivalents || headcount, portion: portion || 1,
    purchased: false, days: [],
  };
  const fam = buildFamilyFilter(memberIds || Session.sel.memberIds);
  const usedIds = [];                                    // 本周已用菜：默认一周一菜，候选枯竭才放开重复
  for (let d = 0; d < 7; d++) {
    const day = { date: Store.today(d), meals: {} };
    ['lunch', 'dinner'].forEach(meal => {
      const core = recommendCore(headcount, plan.equivalents, plan.portion, {
        lunch: meal === 'lunch',
        seen: [usedIds],
        family: fam,
      });
      if (core) {
        day.meals[meal] = { dishIds: core.best, source: 'rules', status: 'planned' };
        core.best.forEach(id => { if (!usedIds.includes(id)) usedIds.push(id); });
      } else {
        day.meals[meal] = { dishIds: [], source: 'failed', status: 'planned' };
      }
    });
    plan.days.push(day);
  }
  return plan;
}

// 换掉菜单中的某一道菜：同品类里找让整份菜单得分最高的替代
// 候选池 = 全部已注册菜品（预设菜谱 + 大模型生成的菜）
function swapRecDish(index) {
  const rec = Session.rec;
  if (!rec.menu || !rec.ids[index] || !rec.ctx) return;
  const ids = rec.ids.slice();
  const oldId = ids[index];
  const cat = DISH_BY_ID[oldId] && DISH_BY_ID[oldId].cat;
  if (!cat) return;
  const fam = buildFamilyFilter(Session.sel.memberIds);
  const cands = Object.values(DISH_BY_ID).filter(d =>
    d.cat === cat && d.id !== oldId && !ids.includes(d.id) &&
    (!fam.noSpicy || !d.spicy) && !dishHitsDislikes(d, fam.dislikes) &&
    (!fam.goals.has('sugar') || !d.ing.some(([n]) => n === '糖' || n === '可乐')));
  let best = null, bestS = -Infinity;
  cands.forEach(d => {
    const trial = ids.slice();
    trial[index] = d.id;
    const s = scoreMenu(trial, rec.people, rec.ctx);
    if (s > bestS) { bestS = s; best = d.id; }
  });
  if (best) Session.rec = buildRec(ids.map((id, i) => (i === index ? best : id)), rec.people, rec.ctx, rec.seen, rec.source);
}

// 距离今天几天（当天=0）
export function daysAgo(ts) {
  const day = x => { const d = new Date(x); d.setHours(0, 0, 0, 0); return d.getTime(); };
  return Math.round((day(Date.now()) - day(ts)) / 86400000);
}

export {
  LUNCH_TEMPLATES, dishPreScore, scoreMenu, menuReasons, buildRec, buildRecCtx,
  recommendCore, recommendMenu, planWeekRules, swapRecDish,
};
