/* ===== 家庭画像过滤与「当量人数」=====
 * 成员模板/目标模板在 data.js；这里负责把「勾选的成员」翻译成推荐/用量口径。
 */
import { GOAL_TEMPLATES } from './data.js';
import { Store } from './store.js';
import { Session } from './session.js';
import { esc } from './utils.js';

// 人头数：勾选的成员数 + 访客数
export function selHeadcount() {
  return Session.sel.memberIds.length + Session.sel.guests;
}

// 当量人数：Σ成员饭量系数 + 访客×1.0（食材用量/热量按它缩放）
export function selEquivalents() {
  const members = (Store.state && Store.state.members) || [];
  const f = Session.sel.memberIds.reduce((s, id) => {
    const m = members.find(x => x.id === id);
    return s + (m ? m.kcalFactor : 1);
  }, 0);
  return Math.max(0.5, Math.round((f + Session.sel.guests) * 10) / 10);
}

// 菜是否命中忌口食材
export function dishHitsDislikes(dish, dislikeSet) {
  return dish.ing.some(([n]) => dislikeSet.has(n));
}

// 合并所选成员的过滤条件：不吃辣 / 忌口并集 / 健康目标集合
export function buildFamilyFilter(memberIds) {
  const ids = memberIds || (Session.sel ? Session.sel.memberIds : []) || [];
  const members = ((Store.state && Store.state.members) || [])
    .filter(m => m && ids.includes(m.id));
  const noSpicy = members.some(m => m.noSpicy) ||
    !!((Store.state.settings && Store.state.settings.noSpicy));
  const dislikes = new Set();
  members.forEach(m => (m.dislikes || []).forEach(n => dislikes.add(n)));
  const goals = new Set(members.map(m => m.goal).filter(g => g && g !== 'balanced'));
  return { members, noSpicy, dislikes, goals };
}

// 成员餐盘：确认页/庆祝页显示每个成员的分配热量与目标建议
// est 只需含 kcal（每标准人份）；分配 = kcal × 成员饭量系数
export function memberPlateHTML(est) {
  const fam = buildFamilyFilter();
  if (!fam.members.length) return '';
  const rows = fam.members.map(m => {
    const g = GOAL_TEMPLATES[m.goal || 'balanced'] || GOAL_TEMPLATES.balanced;
    const kcal = Math.round(est.kcal * (m.kcalFactor || 1));
    const advice = m.goal === 'slim' ? '多吃蛋白菜，主食减半'
      : m.goal === 'muscle' ? '高蛋白主菜优先'
      : m.goal === 'sugar' ? '避开含糖菜，主食少量'
      : '均衡搭配即可';
    return `<div class="irow"><span>${esc(m.emoji)} ${esc(m.name)} <small class="mut">${g.emoji}${g.label}</small></span>
      <small class="mut">${advice}</small><b>${kcal} kcal</b></div>`;
  }).join('');
  return `<div class="card"><div class="row"><b>🍽 成员餐盘</b><small class="mut">按饭量系数分配 · 全桌 ${Math.round(est.kcal * fam.members.reduce((s, m) => s + (m.kcalFactor || 1), 0))} kcal</small></div>${rows}</div>`;
}

// 硬性健康过滤：控糖家庭直接剔除含糖/可乐的菜（不只是扣分）
export function filterByGoals(dishIds, dishesById, memberIds) {
  const fam = buildFamilyFilter(memberIds);
  if (!fam.goals.has('sugar')) return dishIds;
  return dishIds.filter(id => {
    const d = dishesById[id];
    if (!d) return false;
    return !d.ing.some(([n]) => n === '糖' || n === '可乐');
  });
}

export function isSugary(dish) {
  return dish.ing.some(([n]) => n === '糖' || n === '可乐');
}

// 按人数套菜单结构模板（供 AI prompt 与规则引擎共用）
export function menuTemplates(people) {
  if (people <= 1) return [['荤菜', '素菜'], ['素菜', '主食']];
  if (people === 2) return [['荤菜', '素菜'], ['荤菜', '素菜', '汤'], ['素菜', '主食', '汤']];
  if (people === 3) return [['荤菜', '素菜', '汤'], ['荤菜', '荤菜', '素菜'], ['荤菜', '素菜', '主食']];
  if (people === 4) return [['荤菜', '荤菜', '素菜', '汤'], ['荤菜', '素菜', '素菜', '汤'], ['荤菜', '荤菜', '素菜', '主食']];
  const meat = Math.ceil(people / 2);
  const veg = Math.max(1, people - meat - 1);
  const base = [];
  for (let i = 0; i < meat; i++) base.push('荤菜');
  for (let i = 0; i < veg; i++) base.push('素菜');
  base.push('汤');
  return [base, base.map(c => (c === '汤' ? '主食' : c))];
}
