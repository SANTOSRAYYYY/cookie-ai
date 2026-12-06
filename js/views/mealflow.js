/* ===== 视图：菜单确认 / 缺货下单 / 做饭模式 / 记账成功 ===== */
import { INGREDIENTS, DISH_BY_ID, estimateMeal } from '../data.js';
import { Store } from '../store.js';
import { Session } from '../session.js';
import { esc, fmtMoney, fmtQty, monthKey } from '../utils.js';
import { selHeadcount, selEquivalents, memberPlateHTML } from '../family.js';
import { weekShoppingList } from '../analysis.js';
import { showTip } from '../onboarding.js';
import { icon } from '../icons.js';

// ---------- 菜单确认（热量 / 缺货 / 成本）----------
export function vConfirm() {
  if (!Session.sel.dishIds.length) return '';
  const dishIds = Session.sel.dishIds;
  const headcount = selHeadcount();
  const eq = selEquivalents();
  const pantry = Store.state.pantry;
  const est = estimateMeal(dishIds, eq, pantry, Session.sel.portion);

  const ingEntries = Object.entries(est.need);
  const mainList = ingEntries.filter(([n]) => !(INGREDIENTS[n] || {}).staple);
  const stapleList = ingEntries.filter(([n]) => (INGREDIENTS[n] || {}).staple);
  const ingRows = mainList.map(([n, q]) => {
    const info = INGREDIENTS[n] || { emoji: '🥘', unit: 'g' };
    const have = (pantry[n] && pantry[n].qty) || 0;
    const right = have >= q - 0.001
      ? `<span class="chip ok">✔ 库存${fmtQty(have, info.unit)}</span>`
      : `<span class="chip warn">缺${fmtQty(q - have, info.unit)}</span>`;
    return `<div class="irow"><span>${esc(info.emoji)} ${esc(n)}</span><small class="mut">需 ${fmtQty(q, info.unit)}</small>${right}</div>`;
  }).join('') + (stapleList.length
    ? `<div class="irow staple-sum"><span class="inline-ic">${icon('utensils')} 常备调料</span><small class="mut">${stapleList.slice(0, 5).map(([n, q]) => esc(n) + fmtQty(q, (INGREDIENTS[n] || {}).unit)).join(' · ')}${stapleList.length > 5 ? ` 等${stapleList.length}样` : ''}</small><span class="chip soft">已备齐</span></div>`
    : '');

  const goal = Store.state.settings.kcalGoal || 2000;
  const portion = Session.sel.portion || 1;
  const kcalThis = Math.round(est.kcal * portion);     // 份量会改变实际摄入
  const pct = Math.min(100, Math.round(kcalThis / goal * 100));
  const m = est.macro;
  const mk = (m.p * 4 + m.c * 4 + m.f * 9) || 1;
  const dishLine = dishIds.map(id => {
    const d = DISH_BY_ID[id];
    return d ? `${esc(d.emoji)}${esc(d.name)}` : '';
  }).filter(Boolean).join(' · ');
  const missCount = Object.keys(est.missing).length;

  return `
  <div class="top"><button class="back" data-act="confirm-back" aria-label="返回做饭页">${icon('arrow-left')}</button><h1>菜单确认</h1><span class="topdate">${headcount}人 · ${eq}当量</span></div>
  <div class="card"><div class="row"><b>${dishLine}</b></div><small class="mut">${dishIds.length}道菜 · ${headcount}人吃（当量 ${eq} · ${portion === 1 ? '标准份' : portion === 0.8 ? '清淡 0.8 份' : '加量 1.25 份'}）</small></div>

  ${showTip('confirm')}
  <div class="card">
    <div class="card-head"><span class="card-ic soft">${icon('package')}</span><b>食材清单</b><small class="mut">当量 ${eq} 人份</small></div>
    ${ingRows}
  </div>

  <div class="card">
    <div class="card-head"><span class="card-ic warm">${icon('flame')}</span><b>热量与营养</b><small class="mut">每标准人份</small></div>
    <div class="knum">${kcalThis} <i>kcal</i></div>
    <div class="pbar"><i style="width:${pct}%"></i></div>
    <small class="mut">占每日参考（${goal} kcal）的 ${pct}% · 全桌约 ${Math.round(kcalThis * eq)} kcal</small>
    <div class="macros">
      <div><small>蛋白质 ${m.p}g</small><div class="mbar"><i style="width:${Math.round(m.p * 4 / mk * 100)}%;background:var(--macro-p)"></i></div></div>
      <div><small>碳水 ${m.c}g</small><div class="mbar"><i style="width:${Math.round(m.c * 4 / mk * 100)}%;background:var(--macro-c)"></i></div></div>
      <div><small>脂肪 ${m.f}g</small><div class="mbar"><i style="width:${Math.round(m.f * 9 / mk * 100)}%;background:var(--macro-f)"></i></div></div>
    </div>
  </div>

  ${memberPlateHTML({ kcal: kcalThis })}

  <div class="card">
    <div class="card-head"><span class="card-ic soft">${icon('wallet')}</span><b>这顿的成本</b></div>
    <div class="costline"><span>食材成本</span><b>${fmtMoney(est.homeCost)}</b></div>
    <div class="costline"><span>其中需购买</span><b>${fmtMoney(est.buyCost)}</b></div>
    <div class="costline"><span>同样这顿下馆子约</span><b>${fmtMoney(est.takeout)}</b></div>
    <div class="savepill">✨ 预计省下 ${fmtMoney(est.saved)}</div>
  </div>

  <button class="btn ghost" data-act="share-tonight">${icon('image')} 分享今晚菜单（图片）</button>
  ${missCount ? `<button class="btn warnbtn" data-act="open-order">${icon('shopping-cart')} 缺 ${missCount} 样，生成购物清单（约${fmtMoney(est.buyCost)}）</button>` : ''}
  <div style="height:86px"></div>
  <div class="cta-bar">
    <div class="cta-info"><b>${fmtMoney(est.homeCost)}</b><small class="mut">食材成本 · ${kcalThis} kcal/人份</small></div>
    <button class="btn primary" data-act="start-cooking">${icon('circle-play')} 开始做饭</button>
  </div>`;
}

// ---------- 缺货清单（搜索跳转，不是商超官方下单）----------
export function vOrder() {
  const weekMode = !!Session.order.fromWeek;
  const plat = Session.order.platform;
  const factor = plat === '盒马' ? 1.05 : 1;

  // 两种来源都统一成「食材 -> 数字数量」，避免对象被当数字用
  let missing = {};
  let prices = {};
  if (weekMode) {
    const shop = weekShoppingList();
    missing = shop.missing;
    Object.entries(shop.prices).forEach(([n, p]) => { prices[n] = Math.round(p * factor * 10) / 10; });
  } else {
    const est = estimateMeal(Session.sel.dishIds, selEquivalents(), Store.state.pantry, Session.sel.portion);
    missing = est.missing;
    Object.entries(missing).forEach(([n, q]) => {
      const info = INGREDIENTS[n];
      prices[n] = Math.round(q * info.price * factor * 10) / 10;
    });
  }

  const items = Object.entries(missing).map(([n, q]) => ({
    n, q, price: prices[n], info: INGREDIENTS[n],
  }));
  const total = Math.round(items.reduce((s, i) => s + i.price, 0) * 10) / 10;
  const rows = items.map(i =>
    `<div class="irow"><span>${esc(i.info.emoji)} ${esc(i.n)}</span><small class="mut">${fmtQty(i.q, i.info.unit)}</small><b>${fmtMoney(i.price)}</b></div>`).join('');

  return `
  <div class="top"><button class="back" data-act="order-back" aria-label="返回菜单确认">${icon('arrow-left')}</button><h1>购物清单</h1><span class="topdate">${items.length ? items.length + ' 样' : '无需购买'}</span></div>
  <div class="plat">
    ${['小象超市', '盒马'].map(p => `
    <div class="platcard ${plat === p ? 'on' : ''}" data-act="pick-platform" data-arg="${p}" role="button" aria-pressed="${plat === p ? 'true' : 'false'}">
      <b>${p === '盒马' ? '🦛 盒马' : '🐘 小象超市'}</b>
      <small>${p === '盒马' ? '搜索跳转 · 参考价 +5%' : '搜索跳转 · 参考价'}</small>
    </div>`).join('')}
  </div>
  <div class="card">
    <div class="card-head"><span class="card-ic soft">${icon('shopping-cart')}</span><b>购物清单${weekMode ? '（本周未做的餐）' : ''}</b><small class="mut">参考价</small></div>
    ${rows || `<div class="empty">${icon('circle-check', 'empty-ic')} <b>存粮够用</b><br>没有需要购买的食材</div>`}
    <div class="costline hl"><span>合计</span><b>${fmtMoney(total)}</b></div>
    ${weekMode ? '<small class="hint">绿叶菜建议周三前吃完，中途可单独补买</small>' : ''}
  </div>
  <div class="card"><small class="mut">小象超市和盒马没有公开的下单接口。下一步只生成清单：配置了地址就打开搜索，买完后由你确认写入存粮。</small></div>
  ${items.length
    ? `<button class="btn primary" data-act="place-order">${icon('shopping-cart')} 生成购物清单（参考 ${fmtMoney(total)}）</button>
       <small class="hint center">不会向商超提交订单，也不会自动入库。</small>`
    : `<button class="btn primary" data-act="order-back">${icon('arrow-left')} 返回菜单</button>`}`;
}

// ---------- 做饭模式（步骤清单）----------
export function vCookMode() {
  const list = Session.cookSteps.list;
  const total = list.reduce((s, d) => s + d.steps.length, 0);
  const done = list.reduce((s, d) => s + d.done.filter(Boolean).length, 0);
  const big = !!Session.bigFont;

  // 下一步（吸顶显示，做饭时不用滑找）
  let nextIdx = null;
  for (let di = 0; di < list.length && !nextIdx; di++) {
    const si = list[di].done.indexOf(false);
    if (si >= 0) nextIdx = { di, si };
  }
  const nextText = nextIdx ? list[nextIdx.di].steps[nextIdx.si] : '';
  const nextDish = nextIdx ? list[nextIdx.di].name : '';

  const blocks = list.map((d, di) => `
    <div class="card">
      <div class="row"><b>${esc(d.emoji)} ${esc(d.name)}</b></div>
      <ol class="olist">${d.steps.map((s, si) => `
        <li id="step-${di}-${si}" class="${d.done[si] ? 'did' : ''}">
          <span class="ck" data-act="step-toggle" data-arg="${di}-${si}">${d.done[si] ? icon('circle-check') : '<i class="ckdot" aria-hidden="true"></i>'}</span>
          <span class="grow" data-act="step-toggle" data-arg="${di}-${si}">${esc(s)}</span>
          <button class="mini mini-icon" data-act="step-speak" data-arg="${di}-${si}" aria-label="朗读这一步">${icon('volume-2')}</button>
        </li>`).join('')}</ol>
    </div>`).join('');
  return `
  <div class="top"><button class="back" data-act="confirm-back2" aria-label="返回菜单确认">${icon('arrow-left')}</button><h1>${icon('chef-hat', 'h-ic')} 开工！</h1>
    <button class="mini ${big ? 'mini-pri' : ''}" data-act="font-toggle" style="margin-left:auto" aria-label="切换大字模式">Aa 大字</button>
  </div>
  <div class="card row">
    <b>进度</b>
    <div class="pbar grow"><i id="cook-progress" style="width:${total ? Math.round(done / total * 100) : 0}%"></i></div>
    <small class="mut" id="cook-progress-text">${done}/${total}</small>
  </div>
  <div class="nextstep ${big ? 'big' : ''}">
    <div class="ns-info">
      <small class="mut">${nextIdx ? '下一步 · ' + esc(nextDish) : '全部完成 🎉'}</small>
      <b>${nextIdx ? esc(nextText) : '可以开饭啦'}</b>
    </div>
    ${nextIdx ? `<button class="mini mini-pri" data-act="step-done-next">${icon('check')} 完成了</button>` : ''}
  </div>
  <div class="card row">
    <b class="inline-ic">${icon('volume-2')} 语音模式</b>
    <small class="mut grow" style="text-align:left">勾完一步自动播报下一步，炒菜时不用看手机</small>
    <button class="mini ${Session.voiceMode ? 'mini-pri' : ''}" data-act="voice-toggle" aria-label="语音播报：${Session.voiceMode ? '已开启，点击关闭' : '点击开启'}">${Session.voiceMode ? '已开启' : '开启'}</button>
  </div>
  <div class="cookmode ${big ? 'big' : ''}">${blocks}</div>
  ${list.some(d => DISH_BY_ID[d.id] && DISH_BY_ID[d.id].robotSteps) ? `<button class="btn ghost" data-act="show-robot-job">${icon('bot')} 发给炒菜机器人（预览工单）</button>` : ''}
  <button class="btn primary" data-act="finish-meal">${icon('circle-check')} 做完了，扣库存并记账</button>`;
}

// ---------- 记账成功 ----------
export function vCelebrate() {
  const meal = Session.lastMeal;
  if (!meal) return '';
  const mk = monthKey(Store.today());
  const monthMeals = Store.state.meals.filter(m => monthKey(m.ts) === mk);
  const monthSaved = Math.round((monthMeals.reduce((s, m) => s + m.takeout, 0) -
    monthMeals.reduce((s, m) => s + m.homeCost, 0)) * 10) / 10;
  // 账单里不存每标准人份热量，这里按 1 人 1 份重算，供成员餐盘分配
  const kcalPer = estimateMeal(meal.dishes, 1, {}, 1).kcal;
  return `
  <div class="celebrate">
    <div class="confetti">${['🎉','✨','🎊','💰','🥳','💚','🌟','🎉'].map((em, i) =>
      `<i style="left:${6 + i * 12}%;animation-delay:${(i * 0.09).toFixed(2)}s">${em}</i>`).join('')}</div>
    <div class="celeb-emoji">🎉</div>
    <h2>这顿记账成功</h2>
    ${meal.demo ? '<span class="chip soft">示例</span>' : ''}
    <p class="mut">${esc(meal.names.join(' · '))}<br>${meal.people}人吃</p>
    <div class="card">
      <div class="costline"><span>食材成本</span><b>${fmtMoney(meal.homeCost)}</b></div>
      <div class="costline"><span>下馆子约</span><b>${fmtMoney(meal.takeout)}</b></div>
      <div class="savepill big">这顿省了 ${fmtMoney(meal.saved)}</div>
    </div>
    <div class="card"><small class="mut">本月累计已省</small><div class="knum g">${fmtMoney(monthSaved)}</div></div>
    ${memberPlateHTML({ kcal: kcalPer })}
    <button class="btn primary" data-act="tab" data-arg="home">${icon('house')} 回厨房</button>
    <button class="btn ghost" data-act="share-tonight">${icon('image')} 生成这顿战绩图</button>
    <button class="btn ghost" data-act="share-meal">${icon('share-2')} 分享文字</button>
    <button class="btn ghost" data-act="cook-again">${icon('refresh-cw')} 再做一顿</button>
  </div>`;
}
