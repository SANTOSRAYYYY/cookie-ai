/* ===== 视图：AI 助手对话 + 菜谱详情 ===== */
import { INGREDIENTS, DISH_BY_ID } from '../data.js';
import { allDishes } from '../store.js';
import { Session } from '../session.js';
import { esc, fmtMoney } from '../utils.js';
import { icon } from '../icons.js';

export function vChat() {
  const log = Session.chatLog;
  const bubbles = log.map(m => m.role === 'user'
    ? `<div class="bubble user">${esc(m.text)}</div>`
    : `<div class="bubble ai">${esc(m.text)}</div>`).join('');
  const typing = Session.chatTyping ? '<div class="bubble ai typing">AI 正在想…</div>' : '';
  const quick = ['冰箱里能做什么减脂餐？', '老人能吃今晚的菜吗？', '这周采购要注意什么？']
    .map(q => `<button class="fchip" data-act="chat-quick" data-arg="${esc(q)}">${esc(q)}</button>`).join('');
  return `
  <div class="top"><button class="back" data-act="chat-back" aria-label="返回做饭页">${icon('arrow-left')}</button><h1>${icon('message-circle', 'h-ic')} 问AI小灶</h1></div>
  <div class="card chatlog">${bubbles || '<small class="mut">基于你的存粮、成员画像、今晚菜单和记账提问</small>'}${typing}
    ${!log.length && !Session.chatTyping ? `<div class="chips" style="margin:10px 0 0">${quick}</div>` : ''}</div>
  <div class="card row2" style="align-items:center">
    <input id="chat-in" aria-label="输入问题" placeholder="输入问题，如：今晚吃什么不长胖">
    <button class="btn primary" style="width:auto;padding:10px 16px;margin:0" data-act="chat-send" aria-label="发送问题">${icon('arrow-up')}</button>
  </div>
  ${log.length ? `<div class="chips">${quick}</div>` : ''}`;
}

export function vDish() {
  const d = DISH_BY_ID[Session.params.dishId];
  if (!d) return '';
  const mk = (d.protein * 4 + d.carb * 4 + d.fat * 9) || 1;
  const sim = allDishes().filter(x => x.id !== d.id &&
    (x.proteinType === d.proteinType || x.method === d.method)).slice(0, 3);
  const ingRows = d.ing.map(([n, q]) => {
    const info = INGREDIENTS[n] || { emoji: '🥘', unit: '' };
    return `<div class="irow"><span>${esc(info.emoji)} ${esc(n)}</span><small class="mut">${q}${esc(info.unit)}</small></div>`;
  }).join('');
  return `
  <div class="top"><button class="back" data-act="dish-back" aria-label="返回做饭页">${icon('arrow-left')}</button><h1>${esc(d.emoji)} ${esc(d.name)}</h1></div>
  <div class="card">
    <div class="dish-m" style="margin-top:0"><span>${esc(d.cat)}</span><span>${d.kcal} kcal/人</span><span>⏱${d.time}分钟</span><span>外食约${fmtMoney(d.takeout)}</span></div>
    ${d.source === 'ai' ? `<div style="margin-top:8px"><span class="badge fresh">${icon('bot')} AI 创作</span></div>` : ''}
    <div class="macros">
      <div><small>蛋白质 ${d.protein}g</small><div class="mbar"><i style="width:${Math.round(d.protein * 4 / mk * 100)}%;background:var(--macro-p)"></i></div></div>
      <div><small>碳水 ${d.carb}g</small><div class="mbar"><i style="width:${Math.round(d.carb * 4 / mk * 100)}%;background:var(--macro-c)"></i></div></div>
      <div><small>脂肪 ${d.fat}g</small><div class="mbar"><i style="width:${Math.round(d.fat * 9 / mk * 100)}%;background:var(--macro-f)"></i></div></div>
    </div>
    <button class="btn primary" data-act="dish-add" data-arg="${esc(d.id)}" style="margin-top:12px">${icon('plus')} 加入今晚菜单</button>
  </div>
  <div class="card"><div class="row"><b class="inline-ic">${icon('package')} 食材（每人份）</b></div>${ingRows}</div>
  <div class="card"><div class="row"><b class="inline-ic">${icon('chef-hat')} 步骤</b></div>
    <ol class="olist">${d.steps.map(s => `<li><span class="ck">•</span><span class="grow">${esc(s)}</span></li>`).join('')}</ol></div>
  ${d.robotSteps ? `<div class="card"><div class="row"><b class="inline-ic">${icon('bot')} 机器人可做</b><small class="mut">${d.robotSteps.length}步时间线</small></div>
    <pre class="jsonbox">${esc(JSON.stringify(d.robotSteps, null, 1))}</pre></div>` : ''}
  ${sim.length ? `<div class="card"><b class="inline-ic">${icon('utensils')} 相似菜</b>${sim.map(x =>
    `<div class="irow"><span>${esc(x.emoji)} ${esc(x.name)}</span><button class="mini" data-act="dish-detail" data-arg="${esc(x.id)}" aria-label="查看${esc(x.name)}的详情">详情</button></div>`).join('')}</div>` : ''}`;
}
