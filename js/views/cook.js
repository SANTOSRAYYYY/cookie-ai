/* ===== 视图：选菜（AI 推荐为默认路径）===== */
import { DISH_BY_ID, CATS } from '../data.js';
import { Store, expiringNames, allDishes } from '../store.js';
import { Session } from '../session.js';
import { esc, fmtMoney } from '../utils.js';
import { selHeadcount, selEquivalents, buildFamilyFilter, dishHitsDislikes } from '../family.js';
import { dishMissing, dishUses, restockAlerts, tasteProfileTop } from '../analysis.js';
import { recommendMenu, swapRecDish } from '../rec.js';
import { AI } from '../ai.js';
import { startAIPlan } from '../actions.js';
import { check, accountStatus, FREE_MODE } from '../entitle.js';
import { showTip } from '../onboarding.js';
import { icon } from '../icons.js';

export function vCook() {
  const headcount = selHeadcount();
  const eq = selEquivalents();
  const st = Store.state;
  const pantry = st.pantry;
  const settings = st.settings || {};
  const expSet = new Set(expiringNames(3));

  // 只在「没有菜单 / 人数变化」时自动排菜；库存/记账变化不触发（避免每次开页都烧一次 AI）
  // 用户想按最新存粮重排时，点「换一批」或调人数即可
  if (!Session.rec.aiPending &&
      (!Session.rec.menu || Session.rec.people !== headcount)) {
    // 先立刻给一份本地规则菜单（首屏不干等），AI 可用时再后台优化替换
    const seen = Session.rec.people === headcount ? (Session.rec.seen || []) : [];
    Session.rec = recommendMenu(headcount, seen, eq);
    if (AI.hasAI() && check('aiPlan').ok) startAIPlan(headcount, Session.aiAvoidNames || []);
  }
  const rec = Session.rec;

  let recCard = '';
  if (!headcount) {
    recCard = `
    <div class="card dz">
      <div class="dz-emoji">👨‍👩‍👧</div>
      <p>还没有勾选吃饭的人<br>先选成员，或直接加访客人数</p>
      <button class="btn primary" data-act="tab" data-arg="settings">去添加家庭成员</button>
      <button class="btn ghost" data-act="guest-plus">按 1 位访客开始</button>
    </div>`;
  } else if (rec.aiPending && !rec.menu) {
    recCard = `
    <div class="card rec loading"><div class="spin"></div>
      <p>🤖 大模型正在看你的存粮、口味和近期吃过的菜，<br>现想一份今晚的菜单…</p>
      <small class="mut" id="ai-wait">已等待 0 秒</small>
      <small class="hint">通常 30~90 秒；可以先去别的页面，回来就能看到结果</small>
      <button class="mini" data-act="cancel-plan" style="margin-top:6px" aria-label="取消 AI 排菜">${icon('x')} 取消</button></div>`;
  } else if (rec.menu) {
    const modeChip = rec.aiPending
      ? '<span class="badge soft">' + icon('bot') + ' AI 优化中…</span>'
      : (rec.source === 'ai'
        ? '<span class="badge fresh">' + icon('bot') + ' 大模型排菜</span>'
        : '<span class="badge soft">' + icon('list-checks') + ' 本地规则</span>');
    const recDishes = rec.ids.map((id, i) => {
      const d = DISH_BY_ID[id];
      if (!d) return '';
      return `<div class="rdish"><span class="de">${esc(d.emoji)}</span>
        <div class="rinfo"><b>${esc(d.name)}</b><small>${esc(d.cat)} · ${d.kcal} kcal/人 · ⏱${d.time}分钟</small></div>
        <button class="swapbtn" data-act="swap-dish" data-arg="${i}" aria-label="换一道（${esc(d.name)}）">${icon('refresh-cw')} 换一道</button></div>`;
    }).join('');
    // reasons 已在 ai.js 转义；规则引擎的 reasons 为本地生成，这里再兜一层
    const reasonChips = rec.reasons.map(r => `<span class="rchip">${esc(String(r))}</span>`).join('');
    recCard = `
    <div class="card rec">
      <div class="card-head"><span class="card-ic">${icon('sparkles')}</span><b>AI 已排好今晚的菜单</b>${modeChip}</div>
      ${recDishes}
      <div class="rchips">${reasonChips}</div>
      <div class="btnrow">
        <button class="btn ghost" data-act="shuffle-rec" ${rec.aiPending ? 'disabled' : ''}>${icon('refresh-cw')} 换一批</button>
        <button class="btn primary" data-act="use-rec">${icon('check')} 就用这个菜单</button>
      </div>
      ${rec.source === 'rules' && AI.hasAI() && !rec.aiPending ? '<button class="btn ghost" data-act="ai-replan">' + icon('sparkles') + ' 用 AI 重排这份菜单</button>' : ''}
      ${!FREE_MODE && rec.source !== 'ai' && AI.hasAI() ? '<small class="hint">AI 排菜为试用/会员功能：注册享 7 天试用，每天 10 次；会员不限次</small>' : ''}
    </div>`;
  } else {
    recCard = `
    <div class="card"><div class="row"><b>暂时排不出菜单</b><small class="mut">可试试手动挑菜</small></div>
      <small class="hint">可能是家庭成员忌口过多导致候选不足，去「我的」检查忌口设置；或直接从下方手动挑菜。</small>
      <div class="btnrow">
        <button class="btn ghost" data-act="focus-cook-search">手动挑菜</button>
        <button class="btn ghost" data-act="tab" data-arg="settings">去检查忌口</button>
      </div>
    </div>`;
  }

  const quick = settings.quickMode
    ? `<button class="fchip on" data-act="toggle-quick">⚡ 快手优先</button>`
    : `<button class="fchip" data-act="toggle-quick">⚡ 快手优先</button>`;
  const nospicy = settings.noSpicy
    ? `<button class="fchip on" data-act="toggle-nospicy">🚫 不吃辣</button>`
    : `<button class="fchip" data-act="toggle-nospicy">🚫 不吃辣</button>`;

  const chips = ['全部', ...CATS].map(c =>
    `<button class="fchip ${Session.cookCat === c ? 'on' : ''}" data-act="cat" data-arg="${c}">${c}</button>`).join('');
  const cards = dishListHTML(eq, pantry, expSet);
  const selChips = Session.sel.dishIds.map(id =>
    `<span class="selchip" data-act="toggle-dish" data-arg="${esc(id)}">${esc((DISH_BY_ID[id] || {}).name || '已下架')} ✕</span>`).join('');

  const portionBtn = (v, label) =>
    `<button class="fchip ${Session.sel.portion === v ? 'on' : ''}" data-act="portion" data-arg="${v}">${label}</button>`;
  const members = Store.state.members || [];
  const memberChips = members.map(m => {
    const on = Session.sel.memberIds.includes(m.id);
    const tag = (m.kcalFactor && m.kcalFactor !== 1 ? ` ×${m.kcalFactor}` : '') + (m.noSpicy ? ' 🚫' : '');
    return `<button class="fchip ${on ? 'on' : ''}" data-act="toggle-member" data-arg="${esc(m.id)}">${esc(m.emoji)}${esc(m.name)}${tag}</button>`;
  }).join('');

  const taste = tasteProfileTop(2);
  const restock = restockAlerts();

  return `
  <div class="top"><h1>${icon('chef-hat', 'h-ic')} 今晚做什么？</h1><span class="topdate">按存粮实时推荐</span></div>
  <div class="card">
    <div class="card-head"><span class="card-ic soft">${icon('users')}</span><b>今晚谁吃</b><small class="mut" title="老人/小孩按饭量系数折算成「当量」，决定食材用量">${headcount} 人 · 当量 ${eq} 人份</small></div>
    <div class="chips" style="margin:10px 0 6px">${memberChips || '<small class="mut">还没有成员，去「我的」添加</small>'}</div>
    <div class="row" style="margin-top:6px">
      <small class="mut">＋访客</small>
      <div class="stepper"><button data-act="guest-minus" aria-label="减少访客">${icon('minus')}</button><b>${Session.sel.guests}</b><button data-act="guest-plus" aria-label="增加访客">${icon('plus')}</button></div>
    </div>
  </div>
  <div class="card row">
    <b class="inline-ic">${icon('utensils')} 份量</b>
    <div class="chips" style="margin:0">${portionBtn(0.8, '清淡')}${portionBtn(1, '标准')}${portionBtn(1.25, '加量')}</div>
  </div>
  ${recCard}
  ${showTip('cook')}
  ${(() => {
    const st = accountStatus();
    const gate = check('aiPlan');
    if (AI.hasAI() && !gate.ok && Session.rec.menu) {
      const msg = gate.reason === 'login'
        ? `登录后可让 AI 现想菜单（当前为本地规则）`
        : gate.reason === 'quota'
          ? `今日 AI 排菜已用完（${gate.used}/${gate.limit}），会员不限次`
          : `开通会员可使用 AI 排菜`;
      return `<div class="alertbar" data-act="${gate.reason === 'login' ? 'tab' : 'open-paywall'}" data-arg="${gate.reason === 'login' ? 'auth' : 'aiPlan'}">✨ ${msg} →</div>`;
    }
    return '';
  })()}
  ${Session.recError ? `<div class="alertbar">⚠️ 大模型排菜失败：${esc(Session.recError)}（已用本地规则）
    <button class="mini" data-act="retry-plan" style="margin-left:8px">重试</button>
    <button class="mini" data-act="clear-rec-error">知道了</button></div>` : ''}
  <button class="btn ghost" data-act="open-week">${icon('calendar-days')} 排本周菜单（午晚 × 7 天，一次买齐）</button>
  <button class="btn ghost" data-act="open-chat">${icon('message-circle')} 问AI小灶（基于你的存粮和菜单）</button>
  ${taste.length ? `<div class="card row" style="padding:10px 16px"><small class="mut inline-ic">${icon('heart-pulse')} 家里常做：${taste.map(x => esc(x.name) + '×' + x.count).join('、')}（推荐已照顾口味）</small></div>` : ''}
  ${expSet.size ? `<div class="alertbar flat">${icon('leaf')}<span>有 ${expSet.size} 样食材快过期，优先做带 ❄️ 的菜</span></div>` : ''}
  ${restock.length ? `<div class="alertbar" data-act="open-week">${icon('shopping-cart')}<span>${restock.map(esc).join('、')}，建议加入本周采购</span>${icon('chevron-right', 'alert-go')}</div>` : ''}
  <div class="chips">${quick}${nospicy}</div>
  <div class="divider">—— 不满意？也可以自己挑 ——</div>
  <div class="searchwrap">${icon('search')}<input class="searchbox" id="cook-q" placeholder="搜菜名，如 排骨" value="${esc(Session.cookQuery || '')}" aria-label="搜索菜名"></div>
  <div class="chips">${chips}</div>
  <div class="dishlist" id="dishlist">${cards}</div>
  ${headcount && Session.sel.dishIds.length ? `<div class="selbar">
    <div class="selchips">${selChips || '<small class="mut">从上面选，或直接用 AI 菜单</small>'}</div>
    <button class="btn primary" data-act="open-confirm">看热量和缺啥（${Session.sel.dishIds.length}道菜·${headcount}人）→</button>
  </div>` : ''}`;
}

// 手动挑菜列表：预设菜谱 + AI 创作的菜，支持搜索/分类/忌口过滤
export function dishListHTML(equivalents, pantry, expSet) {
  const fam = buildFamilyFilter(Session.sel.memberIds);
  const q = (Session.cookQuery || '').trim();
  const dishes = allDishes().filter(d =>
    (Session.cookCat === '全部' || d.cat === Session.cookCat) && (!fam.noSpicy || !d.spicy) &&
    !dishHitsDislikes(d, fam.dislikes) && (!q || d.name.includes(q)));
  const portion = Session.sel.portion || 1;
  // 先一次性算好缺货/临期，避免排序与渲染重复扫描
  const decorated = dishes.map(d => ({ d, miss: dishMissing(d, equivalents, pantry, portion), exp: dishUses(d, expSet) }));
  decorated.sort((a, b) => (a.exp ? 0 : 1) - (b.exp ? 0 : 1) || a.miss - b.miss);
  const cards = decorated.map(({ d, miss, exp }) => {
    const sel = Session.sel.dishIds.includes(d.id);
    const badges = (d.source === 'ai' ? '<span class="badge fresh">🤖AI创作</span>' : '') +
      (exp ? '<span class="badge fresh">❄️ 清冰箱</span>' : '') +
      (miss === 0 ? '<span class="badge ok">✅ 存粮够</span>' : `<span class="badge warn">🛒 缺${miss}样</span>`);
    return `<div class="dish ${sel ? 'on' : ''}" data-act="toggle-dish" data-arg="${esc(d.id)}">
      <div class="dish-h"><span class="de">${esc(d.emoji)}</span><b>${esc(d.name)}</b><span class="badges">${badges}</span></div>
      <div class="dish-m"><span>${d.kcal} kcal/人</span><span>⏱${d.time}分钟</span><span>外食约${fmtMoney(d.takeout)}/人</span>
        <button class="mini" data-act="dish-detail" data-arg="${esc(d.id)}" aria-label="查看${esc(d.name)}的详情">详情</button></div>
    </div>`;
  }).join('');
  return cards || `<div class="empty">${icon('search', 'empty-ic')} <b>没有匹配的菜</b><br>换个关键词试试
    ${q ? '<button class="btn ghost" data-act="clear-cook-query">清除搜索</button>' : ''}</div>`;
}
