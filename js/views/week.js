/* ===== 视图：每周菜单（午晚 × 7 天）===== */
import { INGREDIENTS, DISH_BY_ID } from '../data.js';
import { Store } from '../store.js';
import { Session } from '../session.js';
import { esc, fmtMoney, fmtQty } from '../utils.js';
import { buildFamilyFilter } from '../family.js';
import { weekShoppingList, failedMeals } from '../analysis.js';
import { AI } from '../ai.js';
import { check } from '../entitle.js';
import { showTip } from '../onboarding.js';
import { icon } from '../icons.js';

export function vWeek() {
  const plan = Store.state.weekPlan;
  const gen = Session.week.generating;
  const expired = Store.weekPlanExpired();

  let header;
  if (gen) {
    header = `
    <div class="card loading"><div class="spin"></div>
      <p>${gen.source === 'ai' ? '🤖 大模型' : '📐'} 正在排第 ${gen.i} / ${gen.total} 天的菜单…<br>
      <small class="mut">AI 模式每天一次调用约需 1 分钟，可离开此页，排完自动保存</small></p>
      <div class="pbar"><i style="width:${Math.round(gen.i / gen.total * 100)}%"></i></div>
      <button class="mini" data-act="stop-week" style="margin-top:10px">停止生成</button></div>`;
  } else if (!plan) {
    header = `
    <div class="card dz">
      <div class="dz-emoji">${icon('calendar-days')}</div>
      <p>一次排好本周 7 天的午餐和晚餐<br>自动清冰箱、跨餐不重样、汇总一张采购单</p>
      <button class="btn primary" data-act="${check('weekAI').ok ? 'gen-week-ai' : 'open-paywall'}" data-arg="${check('weekAI').ok ? '' : 'weekAI'}" ${AI.hasAI() ? '' : 'disabled style="opacity:.45"'}>${icon('bot')} 让大模型排一周${check('weekAI').ok ? '' : ' 🔒'}</button>
      <button class="btn ghost" data-act="gen-week-rules">${icon('list-checks')} 本地规则排一周</button>
      <small class="hint">${AI.hasAI() ? (check('weekAI').ok ? '按天生成，每天约 1 分钟，可单日重排' : '试用/会员功能：AI 排一周；也可以用下面的本地规则版') : 'AI 服务未连接，可先用本地规则版'}</small>
    </div>`;
  } else {
    const shop = weekShoppingList();
    const famGoals = buildFamilyFilter(Session.sel.memberIds).goals;
    const shopRows = Object.entries(shop.missing).map(([n, q]) =>
      `<div class="irow"><span>${esc((INGREDIENTS[n] || {}).emoji || '🥘')} ${esc(n)}</span><small class="mut">买 ${fmtQty(q, (INGREDIENTS[n] || {}).unit)}</small><b>${fmtMoney(shop.prices[n])}</b></div>`).join('');
    const failed = failedMeals();
    header = `
    ${expired ? `<div class="alertbar" data-act="roll-week">📆 这份周计划已过期。点此延续到本周（保留今天及以后的安排）→</div>` : ''}
    ${(() => {
      const today = Store.today();
      const empty = plan.days.filter(d => d.date >= today).filter(d => !['lunch', 'dinner'].every(m => ((d.meals[m] || {}).dishIds || []).length)).length;
      return empty ? `<div class="alertbar" data-act="fill-empty">🗓 还有 ${empty} 天没排，点此用本地规则补齐 →</div>` : '';
    })()}
    <div class="card">
      <div class="card-head"><span class="card-ic soft">${icon('calendar-days')}</span><b>本周 ${plan.source === 'ai' ? icon('bot') : icon('list-checks')} ${plan.headcount}人 · ${plan.equivalents}当量</b>
        <div class="btnrow" style="margin:0">
          <button class="mini" data-act="share-week" aria-label="生成本周菜单海报">${icon('image')} 海报</button>
          <button class="mini" data-act="gen-week-${plan.source === 'ai' ? 'rules' : 'ai'}">${icon('refresh-cw')} 换${plan.source === 'ai' ? '规则' : 'AI'}重排</button>
          <button class="mini" data-act="open-reset-week">${icon('trash-2')} 清空</button>
        </div>
      </div>
      <div class="chips" style="margin:8px 0 0">
        ${famGoals.has('slim') ? '<span class="badge fresh">🏃 减脂偏好</span>' : ''}
        ${famGoals.has('muscle') ? '<span class="badge fresh">💪 高蛋白偏好</span>' : ''}
        ${famGoals.has('sugar') ? '<span class="badge fresh">🩸 控糖偏好</span>' : ''}
      </div>
      ${failed.length ? `<button class="btn warnbtn" data-act="retry-failed" style="margin-top:10px">${icon('triangle-alert')} 有 ${failed.length} 餐没排出来，点此重试</button>` : ''}
    </div>
    <div class="card">
      <div class="card-head"><span class="card-ic soft">${icon('shopping-cart')}</span><b>本周采购单</b><small class="mut">${plan.purchased ? '已写入存粮' : '未做的餐 · 已减库存'}</small></div>
      ${shopRows || '<small class="mut">🎉 存粮够吃一周，什么都不用买</small>'}
      ${shopRows ? `<button class="btn primary" data-act="week-order" style="margin-top:10px">${icon('shopping-cart')} 生成购物清单（${fmtMoney(shop.buyCost)}）</button>
      <small class="hint">绿叶菜建议周三前吃完，中途可单独补买</small>` : ''}
    </div>`;
  }

  const daysHtml = plan ? plan.days.map((day, di) => {
    const w = new Date(day.date + 'T12:00:00').getDay();
    const isToday = day.date === Store.today();
    const isPast = day.date < Store.today();
    const dLabel = isToday ? '今天' : day.date === Store.today(1) ? '明天' : '周' + '日一二三四五六'[w];
    const mealRow = (meal, label) => {
      const mealName = meal === 'lunch' ? '午餐' : '晚餐';
      const slot = day.meals[meal] || { dishIds: [], status: 'planned' };
      const names = (slot.dishIds || []).map(id => {
        const d = DISH_BY_ID[id];
        return d ? `${esc(d.emoji)}${esc(d.name)}` : '';
      }).filter(Boolean).join(' · ') || (slot.source === 'failed' ? '⚠️ 这餐没排出来' : '—');
      const status = slot.status === 'done' ? `<span class="badge ok">${icon('check')} 已做</span>`
        : slot.status === 'skipped' ? '<span class="badge soft">在外吃</span>'
        : isToday ? '<span class="badge fresh">今天</span>'
        : isPast ? '<span class="badge soft">已过</span>'
        : '<span class="badge soft">待做</span>';
      const wantsButtons = slot.status === 'planned';
      const acts = wantsButtons
        ? `${(slot.dishIds || []).length && !isPast ? `<button class="mini ${isToday ? 'mini-pri' : ''}" data-act="cook-this-meal" data-arg="${di}-${meal}" aria-label="做这餐（${dLabel}${mealName}）">${icon('chef-hat')} 做这餐</button>` : ''}
           <button class="mini" data-act="reroll-meal" data-arg="${di}-${meal}" aria-label="${(slot.dishIds || []).length ? '重排' : '排这餐'}（${dLabel}${mealName}）">${(slot.dishIds || []).length ? '重排' : '排这餐'}</button>
           ${(slot.dishIds || []).length ? `<button class="mini" data-act="skip-meal" data-arg="${di}-${meal}" aria-label="在外吃：跳过${dLabel}${mealName}">在外吃</button>` : ''}`
        : slot.status === 'skipped' ? `<button class="mini" data-act="unskip-meal" data-arg="${di}-${meal}" aria-label="恢复${dLabel}${mealName}的安排">恢复</button>` : '';
      return `<div class="mealrow"><span class="mlabel">${label}</span>
        <div class="mnames">${names}</div>${status}<div class="macts">${acts}</div></div>`;
    };
    return `<div class="card daycard ${isToday ? 'today' : ''}">
      <div class="card-head"><span class="card-ic soft">${icon('calendar-days')}</span><b>${dLabel}</b><small class="mut">${esc(day.date.slice(5))}</small></div>
      ${mealRow('lunch', '☀️午')}
      ${mealRow('dinner', '🌙晚')}
    </div>`;
  }).join('') : '';

  return `
  <div class="top"><button class="back" data-act="week-back" aria-label="返回做饭页">${icon('arrow-left')}</button><h1>${icon('calendar-days', 'h-ic')} 本周菜单</h1><span class="topdate">午晚 × 7 天</span></div>
  ${showTip('week')}
  ${header}
  ${daysHtml}`;
}
