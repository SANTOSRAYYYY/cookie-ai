/* ===== 视图：省钱账单 ===== */
import { Store } from '../store.js';
import { Session } from '../session.js';
import { esc, fmtMoney, monthKey, calendarParts } from '../utils.js';
import { showTip } from '../onboarding.js';
import { icon } from '../icons.js';

// 'YYYY-MM' 偏移一个月（纯日历运算，不依赖时区）
function shiftMonth(key, delta) {
  const [y, m] = key.split('-').map(Number);
  const d = new Date(y, m - 1 + delta, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

function monthLabel(key) {
  const [y, m] = key.split('-').map(Number);
  return y === new Date().getFullYear() ? `${m}月` : `${y}年${m}月`;
}

export function vRecords() {
  const st = Store.state;
  const curMonth = monthKey(Store.today());
  // 默认本月；可向前浏览任意历史月份（没有记录的月份显示空态），但不能看未来
  let selMonth = Session.recordsMonth || curMonth;
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(selMonth)) selMonth = curMonth;
  if (selMonth > curMonth) selMonth = curMonth;
  Session.recordsMonth = selMonth;

  const isCurrent = selMonth === curMonth;
  const canNext = selMonth < curMonth;
  const label = monthLabel(selMonth);
  const prevLabel = monthLabel(shiftMonth(selMonth, -1));
  const nextLabel = monthLabel(shiftMonth(selMonth, 1));

  const meals = st.meals.filter(m => monthKey(m.ts) === selMonth).sort((a, b) => b.ts.localeCompare(a.ts));

  const monthNav = `
    <div class="months" role="group" aria-label="切换账单月份">
      <button class="mini msbtn" data-act="records-month" data-arg="prev" aria-label="查看上个月 ${prevLabel}">${icon('chevron-left')}</button>
      <b>${label}</b>
      <button class="mini msbtn" data-act="records-month" data-arg="next" aria-label="查看下个月 ${nextLabel}" ${canNext ? '' : 'disabled'}>${icon('chevron-right')}</button>
    </div>`;

  if (!meals.length) {
    return `
  <div class="top"><h1>${icon('piggy-bank', 'h-ic')} 省钱账单</h1>${monthNav}</div>
  <div class="card dz">
    <div class="dz-emoji">${icon('receipt')}</div>
    <p>${isCurrent ? '这个月' : esc(label)}还没有做饭记录</p>
    <button class="btn primary" data-act="tab" data-arg="cook">去做第一顿</button>
    ${isCurrent ? '' : '<button class="btn ghost" data-act="records-this-month">回到本月</button>'}
  </div>`;
  }

  const costRaw = meals.reduce((s, m) => s + m.homeCost, 0);
  const takeoutRaw = meals.reduce((s, m) => s + m.takeout, 0);
  const cost = Math.round(costRaw * 10) / 10;
  const takeout = Math.round(takeoutRaw * 10) / 10;
  const saved = Math.round((takeoutRaw - costRaw) * 10) / 10;
  const allDemo = isCurrent && meals.every(m => m.demo);

  // 柱状图天数：历史月份 = 该月天数；本月 = 今天
  const [selY, selM] = selMonth.split('-').map(Number);
  const daysInMonth = new Date(selY, selM, 0).getDate();
  const dayCount = isCurrent ? new Date().getDate() : daysInMonth;

  const daySums = {};
  meals.forEach(m => {
    const day = calendarParts(m.ts).day;
    if (day) daySums[day] = (daySums[day] || 0) + (Number(m.saved) || 0);
  });
  const max = Math.max(...Object.values(daySums), 1);
  const bars = Array.from({ length: dayCount }, (_, i) => i + 1).map(d => {
    const v = daySums[d] || 0;
    const h = v === 0 ? 3 : Math.max(6, Math.round(v / max * 100));
    return `<div class="bcol" title="${d}日 省${fmtMoney(v)}"><div class="bar" style="height:${h}%"></div>${d % 5 === 0 || d === dayCount ? `<i>${d}</i>` : '<i></i>'}</div>`;
  }).join('');

  const annual = Math.round(saved * 360 / dayCount);
  const hist = meals.map(m => `
    <div class="hrow">
      <div class="hinfo"><b>${esc(calendarParts(m.ts).label)} · ${m.people}人</b>${m.demo ? '<span class="chip soft">示例</span>' : ''}<small>${esc(m.names.join('、'))}</small><small>食材 ${fmtMoney(m.homeCost)} · 外食等价 ${fmtMoney(m.takeout)}</small></div>
      <div class="hright"><span class="savepill sm">省 ${fmtMoney(m.saved)}</span><button class="xbtn" data-act="meal-del" data-arg="${esc(m.id)}" aria-label="删除这条记账">${icon('x')}</button></div>
    </div>`).join('');

  return `
  <div class="top"><h1>${icon('piggy-bank', 'h-ic')} 省钱账单</h1>${monthNav}</div>
  ${allDemo ? '<div class="alertbar demo">当前是示例账单，完成第一顿真实做饭后会替换成你的数据</div>' : ''}
  <div class="hero card">
    <div class="hero-head"><span class="hero-kicker">${icon('trending-up')} ${isCurrent ? '本月' : label}做饭已省</span>${allDemo ? '<span class="badge demo-badge">示例</span>' : ''}</div>
    <div class="hero-num">${fmtMoney(saved)}</div>
    <div class="hero-sub">做饭 ${meals.length} 次 · 食材 ${fmtMoney(cost)} vs 外食 ${fmtMoney(takeout)}</div>
    ${annual ? `<div class="hero-sub2">按日均粗估，一年约省 ${fmtMoney(annual)}</div>` : ''}
    ${isCurrent ? `<button class="hero-link" data-act="share-month">${icon('image')} 分享本月战绩</button>` : ''}
  </div>
  ${showTip('records')}
  <div class="card">
    <b class="inline-ic">${icon('trending-up')} 每日省下</b>
    <div class="vbar">${bars}</div>
    <small class="mut">每根柱子 = 当天做饭比下馆子省的钱</small>
  </div>
  <div class="card">
    <b class="inline-ic">${icon('utensils')} 做饭 vs 外食</b>
    <div class="cmp">
      <div class="cmprow"><span>做饭</span><div class="cbar"><i style="width:${takeout ? Math.round(cost / takeout * 100) : 0}%"></i></div><b>${fmtMoney(cost)}</b></div>
      <div class="cmprow"><span>外食</span><div class="cbar o"><i style="width:100%"></i></div><b>${fmtMoney(takeout)}</b></div>
    </div>
    <small class="mut" style="display:block;margin-top:8px">口径：「外食等价」按同类菜的常见餐馆人均价估算，用于对比，不是真实外卖账单。</small>
  </div>
  <div class="card">
    <div class="row"><b class="inline-ic">${icon('receipt')} 账单明细</b><small class="mut">${meals.length} 条</small></div>
    ${hist}
  </div>`;
}
