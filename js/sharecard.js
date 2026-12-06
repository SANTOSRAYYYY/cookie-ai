/* ===== 分享图片：数据构建 / Canvas 绘制 / 分享下载 / 预览弹层 =====
 * 设计约定：
 * - buildCardData 只读 Store/Session，绝不触碰 DOM，方便 node 单测；
 * - renderCard 只用 Canvas 2D API，不引入第三方库；输出 750×1000（375×500 的 2x）；
 * - shareCard 优先系统分享（文件），不支持时回退成图片下载；
 * - openSharePreview 复用 ui.js 的 sheet，按钮通过 data-act 交给 app.js 动作表。
 *
 * 文案口径：
 * - month 卡的统计只算真实账单（!m.demo）；若本月账单全是演示数据，
 *   数值保持为零并用 demo:true 标记，调用方可据此加「演示」badge 或引导记账。
 * - tonight 卡优先用 Session.rec.est，其次按 estimateMeal 现算；算不出时省略 highlight。
 */
import { DISH_BY_ID, estimateMeal } from './data.js';
import { Store } from './store.js';
import { Session } from './session.js';
import { esc, fmtMoney, monthKey } from './utils.js';
import { sheet, closeSheet, toast } from './ui.js';
import { weekShoppingList } from './analysis.js';

// ---------- 常量 ----------
const CARD_W = 750;
const CARD_H = 1000;
const BRAND = 'AI小灶 · 做饭管家';
const APP_ADDR = '127.0.0.1:8767';
const MAX_ITEM_ROWS = 8;
const FONT_STACK = '-apple-system, "PingFang SC", "Microsoft YaHei", "Segoe UI Emoji", "Apple Color Emoji", "Noto Color Emoji", sans-serif';

// 预览弹层当前展示的卡片（saveCurrentCard / shareCurrentCard 使用）
let currentCard = { kind: 'month', opts: {} };

// ---------- 小工具 ----------
const pad2 = n => String(n).padStart(2, '0');

function cnDate(d = new Date()) {
  return `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日`;
}

function fileStamp(d = new Date()) {
  return `${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}`;
}

function round1(n) {
  const v = Number(n);
  return Math.round((Number.isFinite(v) ? v : 0) * 10) / 10;
}

function safeNumber(v, fallback = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function asArray(v) {
  return Array.isArray(v) ? v : [];
}

function firstPositive(...values) {
  for (const v of values) {
    const n = Number(v);
    if (Number.isFinite(n) && n > 0) return n;
  }
  return 0;
}

function sameIds(a, b) {
  const x = asArray(a);
  const y = asArray(b);
  return x.length === y.length && x.every((id, i) => id === y[i]);
}

function formatMonthDay(dateStr) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateStr || ''));
  if (!m) return '';
  return `${Number(m[2])}月${Number(m[3])}日`;
}

function weekRange(first, last) {
  const a = formatMonthDay(first);
  const b = formatMonthDay(last);
  if (!a && !b) return cnDate();
  if (!b || first === last) return a || b;
  const sameYear = String(first).slice(0, 4) === String(last).slice(0, 4);
  if (sameYear) return `${a} - ${b}`;
  return `${cnDate(new Date(`${first}T12:00:00`))} - ${cnDate(new Date(`${last}T12:00:00`))}`;
}

function normalize(data) {
  const src = data && typeof data === 'object' ? data : {};
  const hl = src.highlight && typeof src.highlight === 'object'
    ? { label: String(src.highlight.label || ''), value: String(src.highlight.value || '') }
    : null;
  return {
    title: String(src.title || 'AI小灶'),
    subtitle: String(src.subtitle || ''),
    items: asArray(src.items).map(it => ({
      left: String(it && it.left != null ? it.left : ''),
      right: String(it && it.right != null ? it.right : ''),
    })),
    highlight: hl,
    footNote: String(src.footNote || ''),
    dateStr: String(src.dateStr || cnDate()),
  };
}

// ---------- 1. 纯数据构建 ----------
export function buildCardData(kind, opts = {}) {
  if (kind === 'tonight') return buildTonight(opts);
  if (kind === 'week') return buildWeek();
  return buildMonth(opts);
}

function buildTonight(opts) {
  const st = Store.state || {};
  const sel = Session.sel || {};
  let ids = asArray(opts.dishIds || opts.ids || sel.dishIds).filter(id => DISH_BY_ID[id]);
  // 庆祝页场景没有 sel.dishIds，用刚记完账的那顿饭兜底
  if (!ids.length && Session.lastMeal) {
    ids = asArray(Session.lastMeal.dishes).filter(id => DISH_BY_ID[id]);
  }

  const people = firstPositive(
    opts.headcount, opts.people, sel.people,
    Session.rec && Session.rec.people, asArray(st.members).length,
  ) || 2;
  const portion = firstPositive(opts.portion, sel.portion) || 1;
  const equivalents = firstPositive(
    opts.equivalents, Session.rec && Session.rec.equivalents, people,
  ) || people;

  let est = opts.est || null;
  if (!est && ids.length && Session.rec && Session.rec.est && sameIds(Session.rec.ids, ids)) {
    est = Session.rec.est;
  }
  if (!est && ids.length) {
    try {
      est = estimateMeal(ids, equivalents, st.pantry || {}, portion);
    } catch (e) {
      est = null;   // 估算失败：省略省钱高亮，卡片其余部分照常
    }
  }

  const kcal = est
    ? Math.round(safeNumber(est.kcal, 0) * portion)
    : ids.reduce((s, id) => s + safeNumber(DISH_BY_ID[id].kcal, 0), 0);
  const items = ids.map(id => {
    const d = DISH_BY_ID[id];
    return {
      left: `${d.emoji || '🍽'} ${d.name}`,
      right: `${safeNumber(d.kcal, 0)} kcal · ${safeNumber(d.time, 0)} 分钟`,
    };
  });
  const maxTime = ids.reduce((m, id) => Math.max(m, safeNumber(DISH_BY_ID[id].time, 0)), 0);

  return {
    title: '今晚吃什么',
    subtitle: ids.length ? `${people}人 · ${kcal} kcal/人份` : `${people}人 · 还没选菜`,
    items,
    highlight: est ? { label: '预计省下', value: fmtMoney(Math.max(0, safeNumber(est.saved, 0))) } : null,
    footNote: ids.length
      ? `🔥 ${ids.length} 道菜 · 最快 ${maxTime} 分钟上桌`
      : '去「做饭」页选几道菜，今晚就有着落',
    dateStr: cnDate(),
  };
}

function buildMonth(opts) {
  const st = Store.state || {};
  const today = Store.today();
  const mk = /^\d{4}-(0[1-9]|1[0-2])$/.test(String(opts.month || '')) ? String(opts.month) : monthKey(today);
  const all = asArray(st.meals).filter(m => m && monthKey(m.ts) === mk);
  const real = all.filter(m => !m.demo);
  const demo = all.length > 0 && real.length === 0;
  // 铁律：演示账单（demo:true）绝不混入真实战绩；全演示时零值 + demo 标
  const base = real;

  const count = base.length;
  const homeCost = round1(base.reduce((s, m) => s + safeNumber(m.homeCost), 0));
  const takeout = round1(base.reduce((s, m) => s + safeNumber(m.takeout), 0));
  const saved = Math.max(0, round1(takeout - homeCost));

  const [y, m] = mk.split('-').map(Number);
  const isCurrent = mk === monthKey(today);
  const elapsed = firstPositive(opts.days)
    || (isCurrent ? new Date().getDate() : new Date(y, m, 0).getDate());
  const avg = round1(saved / Math.max(1, elapsed));
  const annual = round1(saved * 365 / Math.max(1, elapsed));
  const monthLabel = `${y}年${m}月`;

  return {
    title: '本月做饭战绩',
    subtitle: `${monthLabel} · ${count ? `${count} 次开火` : '还没有开火记录'}`,
    items: [
      { left: '做饭次数', right: `${count} 次` },
      { left: '食材花费', right: fmtMoney(homeCost) },
      { left: '下馆子参考', right: fmtMoney(takeout) },
      { left: '日均省下', right: fmtMoney(avg) },
    ],
    highlight: { label: '本月已省', value: fmtMoney(saved) },
    footNote: demo
      ? '演示数据 · 记下第一顿饭后自动换成真实战绩'
      : count ? `按这个节奏，一年约省 ${fmtMoney(annual)}` : '记录每一顿，省下的都是自己的',
    dateStr: cnDate(),
    demo,
  };
}

function buildWeek() {
  const st = Store.state || {};
  const plan = st.weekPlan || null;
  const days = asArray(plan && plan.days).slice(0, 7);
  const items = [];

  days.forEach(day => {
    const date = day && day.date ? String(day.date) : '';
    const parsed = date ? new Date(`${date}T12:00:00`) : null;
    const weekday = parsed && !Number.isNaN(parsed.getTime()) ? '日一二三四五六'[parsed.getDay()] : '·';
    ['lunch', 'dinner'].forEach(meal => {
      const slot = (day && day.meals && day.meals[meal]) || {};
      const names = asArray(slot.dishIds)
        .map(id => (DISH_BY_ID[id] || {}).name)
        .filter(Boolean);
      const right = names.length
        ? names.join('、')
        : slot.status === 'skipped' ? '在外吃' : '—';
      items.push({
        left: `周${weekday} ${meal === 'lunch' ? '午餐' : '晚餐'}`,
        right,
      });
    });
  });

  let buyCost = 0;
  if (plan) {
    try {
      buyCost = safeNumber(weekShoppingList().buyCost, 0);
    } catch (e) {
      buyCost = 0;
    }
  }

  const first = days.length ? String(days[0].date) : Store.today();
  const last = days.length ? String(days[days.length - 1].date) : Store.today(6);
  const headcount = firstPositive(plan && plan.headcount, asArray(st.members).length) || 2;

  return {
    title: '本周菜单',
    subtitle: plan ? `${headcount}人 · 7天 × 午晚` : '还没有排本周菜单',
    items,
    highlight: { label: '本周采购', value: fmtMoney(buyCost) },
    footNote: plan ? '🛒 按本周采购单估算 · 已减库存' : '去「本周菜单」排一周，采购一次吃七天',
    dateStr: weekRange(first, last),
  };
}

// ---------- 2. Canvas 绘制 ----------
function roundRectPath(ctx, x, y, w, h, radii) {
  const list = Array.isArray(radii) ? radii : [radii, radii, radii, radii];
  const [tl, tr, br, bl] = list.map(v => Math.max(0, Math.min(safeNumber(v, 0), w / 2, h / 2)));
  ctx.beginPath();
  ctx.moveTo(x + tl, y);
  ctx.lineTo(x + w - tr, y);
  ctx.arcTo(x + w, y, x + w, y + tr, tr);
  ctx.lineTo(x + w, y + h - br);
  ctx.arcTo(x + w, y + h, x + w - br, y + h, br);
  ctx.lineTo(x + bl, y + h);
  ctx.arcTo(x, y + h, x, y + h - bl, bl);
  ctx.lineTo(x, y + tl);
  ctx.arcTo(x, y, x + tl, y, tl);
  ctx.closePath();
}

function setFont(ctx, size, weight = 400) {
  ctx.font = `${weight} ${size}px ${FONT_STACK}`;
}

// 单行截断：超出宽度时按码点裁剪并补「…」，避免把 emoji 的代理对切坏
function fitText(ctx, text, maxWidth) {
  const s = String(text == null ? '' : text);
  if (!(maxWidth > 0)) return '';
  if (ctx.measureText(s).width <= maxWidth) return s;
  const chars = Array.from(s);
  const ellipsis = '…';
  const ellipsisW = ctx.measureText(ellipsis).width;
  if (ellipsisW > maxWidth) return '';
  while (chars.length && ctx.measureText(chars.join('')).width + ellipsisW > maxWidth) chars.pop();
  return chars.join('') + ellipsis;
}

export function renderCard(data) {
  const card = normalize(data);
  const canvas = document.createElement('canvas');
  canvas.width = CARD_W;
  canvas.height = CARD_H;
  const ctx = canvas.getContext('2d');
  if (!ctx) return canvas;

  // ---------- 画布底色 + 白色圆角卡片 ----------
  ctx.fillStyle = '#f6f2ea';
  ctx.fillRect(0, 0, CARD_W, CARD_H);

  const x = 30;
  const y = 24;
  const w = CARD_W - 60;
  const h = CARD_H - 48;
  const radius = 42;
  const headerH = 248;

  ctx.save();
  ctx.shadowColor = 'rgba(15, 60, 40, 0.16)';
  ctx.shadowBlur = 28;
  ctx.shadowOffsetY = 10;
  roundRectPath(ctx, x, y, w, h, radius);
  ctx.fillStyle = '#ffffff';
  ctx.fill();
  ctx.restore();

  // ---------- 绿色渐变头部（受卡片圆角裁剪）----------
  ctx.save();
  roundRectPath(ctx, x, y, w, h, radius);
  ctx.clip();

  const headerGrad = ctx.createLinearGradient(x, y, x + w, y + headerH);
  headerGrad.addColorStop(0, '#0f4d32');
  headerGrad.addColorStop(1, '#2b8a5c');
  ctx.fillStyle = headerGrad;
  ctx.fillRect(x, y, w, headerH);

  // 头部装饰圆：低透明度，给纯色渐变一点层次
  ctx.fillStyle = 'rgba(255,255,255,0.07)';
  ctx.beginPath(); ctx.arc(x + w - 60, y + 34, 118, 0, Math.PI * 2); ctx.fill();
  ctx.beginPath(); ctx.arc(x + w - 6, y + 168, 72, 0, Math.PI * 2); ctx.fill();
  ctx.beginPath(); ctx.arc(x + 26, y + 238, 84, 0, Math.PI * 2); ctx.fill();

  const padX = 48;
  const innerLeft = x + 52;
  const innerRight = x + w - 52;
  const innerW = innerRight - innerLeft;
  const centerX = x + w / 2;

  setFont(ctx, 25, 600);
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = 'rgba(255,255,255,0.92)';
  ctx.fillText(fitText(ctx, `🍳  ${BRAND}`, innerW), x + padX, y + 64);

  setFont(ctx, 56, 700);
  ctx.fillStyle = '#ffffff';
  ctx.fillText(fitText(ctx, card.title, innerW), x + padX, y + 156);

  setFont(ctx, 27, 400);
  ctx.fillStyle = 'rgba(255,255,255,0.88)';
  ctx.fillText(fitText(ctx, card.subtitle, innerW), x + padX, y + 212);

  ctx.restore();

  // ---------- 内容列表 ----------
  const itemsTop = y + headerH + 42;
  const itemsBottom = 748;
  let rows = card.items;
  if (rows.length > MAX_ITEM_ROWS) {
    const remain = rows.length - (MAX_ITEM_ROWS - 1);
    rows = rows.slice(0, MAX_ITEM_ROWS - 1).concat([{ left: '…', right: `还有 ${remain} 项` }]);
  }

  ctx.textBaseline = 'middle';
  if (!rows.length) {
    setFont(ctx, 26, 400);
    ctx.textAlign = 'center';
    ctx.fillStyle = '#8a958c';
    ctx.fillText('还没有可分享的数据', centerX, itemsTop + 110);
  } else {
    const avail = itemsBottom - itemsTop;
    const rowH = Math.min(74, Math.max(40, Math.floor(avail / rows.length)));
    const startY = itemsTop + Math.max(0, Math.floor((avail - rowH * rows.length) / 2));

    rows.forEach((item, i) => {
      const top = startY + i * rowH;
      const mid = top + rowH / 2;

      setFont(ctx, 28, 600);
      const leftText = fitText(ctx, item.left, innerW * 0.52);
      const leftW = Math.min(ctx.measureText(leftText).width, innerW * 0.52);
      ctx.textAlign = 'left';
      ctx.fillStyle = '#1e2a23';
      ctx.fillText(leftText, innerLeft, mid);

      setFont(ctx, 24, 400);
      const rightMax = Math.max(0, innerW - leftW - 32);
      const rightText = fitText(ctx, item.right, rightMax);
      ctx.textAlign = 'right';
      ctx.fillStyle = '#626f66';
      ctx.fillText(rightText, innerRight, mid);

      if (i < rows.length - 1) {
        ctx.strokeStyle = '#e8e0d2';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(innerLeft, top + rowH);
        ctx.lineTo(innerRight, top + rowH);
        ctx.stroke();
      }
    });
  }

  // ---------- 底部高亮块 ----------
  if (card.highlight && (card.highlight.label || card.highlight.value)) {
    const hlX = innerLeft;
    const hlY = 762;
    const hlW = innerW;
    const hlH = 106;

    const hlGrad = ctx.createLinearGradient(hlX, hlY, hlX + hlW, hlY + hlH);
    hlGrad.addColorStop(0, '#1f7049');
    hlGrad.addColorStop(1, '#2b8a5c');
    ctx.save();
    ctx.shadowColor = 'rgba(13, 148, 136, 0.22)';
    ctx.shadowBlur = 18;
    ctx.shadowOffsetY = 6;
    roundRectPath(ctx, hlX, hlY, hlW, hlH, 26);
    ctx.fillStyle = hlGrad;
    ctx.fill();
    ctx.restore();

    ctx.textBaseline = 'middle';
    setFont(ctx, 24, 500);
    ctx.textAlign = 'left';
    ctx.fillStyle = 'rgba(255,255,255,0.85)';
    ctx.fillText(fitText(ctx, card.highlight.label, hlW * 0.42), hlX + 30, hlY + hlH / 2);

    setFont(ctx, 42, 700);
    ctx.textAlign = 'right';
    ctx.fillStyle = '#ffffff';
    ctx.fillText(fitText(ctx, card.highlight.value, hlW * 0.5), hlX + hlW - 30, hlY + hlH / 2 - 2);
  }

  // ---------- 脚注 + 日期 / 应用地址 ----------
  setFont(ctx, 22, 400);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = '#626f66';
  ctx.fillText(fitText(ctx, card.footNote, innerW), centerX, 912);

  ctx.strokeStyle = '#e8e0d2';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(innerLeft, 936);
  ctx.lineTo(innerRight, 936);
  ctx.stroke();

  setFont(ctx, 20, 400);
  ctx.textAlign = 'left';
  ctx.fillStyle = '#8a958c';
  ctx.fillText(fitText(ctx, card.dateStr, innerW * 0.55), innerLeft, 960);

  ctx.textAlign = 'right';
  ctx.fillStyle = '#125c3a';
  ctx.fillText(APP_ADDR, innerRight, 960);

  return canvas;
}

// ---------- 3. 分享 / 下载 ----------
function canvasToBlob(canvas) {
  return new Promise(resolve => {
    if (typeof canvas.toBlob !== 'function') { resolve(null); return; }
    try {
      canvas.toBlob(blob => resolve(blob || null), 'image/png');
    } catch (e) {
      resolve(null);
    }
  });
}

function canShareFiles() {
  if (typeof navigator === 'undefined' || typeof navigator.share !== 'function') return false;
  if (typeof File !== 'function' || typeof Blob !== 'function') return false;
  try {
    const probe = new File([new Blob(['x'], { type: 'image/png' })], 'aik-card.png', { type: 'image/png' });
    if (typeof navigator.canShare === 'function') return !!navigator.canShare({ files: [probe] });
    return true;
  } catch (e) {
    return false;
  }
}

function triggerDownload(blob, filename, canvas) {
  let url = '';
  let revoke = false;
  try {
    if (blob && typeof URL !== 'undefined' && URL.createObjectURL) {
      url = URL.createObjectURL(blob);
      revoke = true;
    } else if (canvas) {
      url = canvas.toDataURL('image/png');
    }
  } catch (e) {
    url = '';
  }
  if (!url) return false;

  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
  if (revoke) {
    setTimeout(() => { try { URL.revokeObjectURL(url); } catch (e) { /* 忽略 */ } }, 1500);
  }
  return true;
}

function cardFileName(kind) {
  return `ai小灶-${kind}-${fileStamp()}.png`;
}

export async function shareCard(kind, opts = {}) {
  try {
    const data = buildCardData(kind, opts);
    const canvas = renderCard(data);
    const blob = await canvasToBlob(canvas);
    const title = data.title || BRAND;

    if (blob && canShareFiles()) {
      const file = new File([blob], 'aik-card.png', { type: 'image/png' });
      try {
        await navigator.share({ files: [file], title });
        return { ok: true, mode: 'share' };
      } catch (e) {
        // 用户取消：不算失败，也不再触发下载
        if (e && e.name === 'AbortError') return { ok: false, mode: 'share' };
        // 支持度判断出错等：继续走下载回退
      }
    }

    const ok = triggerDownload(blob, cardFileName(kind), canvas);
    return { ok, mode: ok ? 'download' : 'none' };
  } catch (e) {
    toast('生成分享图失败');
    return { ok: false, mode: 'none' };
  }
}

// ---------- 4. 预览弹层 ----------
export function openSharePreview(kind, opts = {}) {
  try {
    const data = buildCardData(kind, opts);
    const canvas = renderCard(data);
    const url = canvas.toDataURL('image/png');
    currentCard = { kind, opts };

    sheet(`<h3>${esc(data.title)}</h3>
      <small class="hint">长按图片也可保存 · 图片为 750×1000 高清版</small>
      <div class="share-preview"><img src="${url}" alt="${esc(data.title)}分享卡片预览"></div>
      <div class="btnrow">
        <button class="btn primary" data-act="sharecard-save">💾 保存图片</button>
        <button class="btn ghost" data-act="sharecard-share">📤 分享到…</button>
      </div>
      <button class="btn ghost" data-act="close-sheet">关闭</button>`);
  } catch (e) {
    toast('生成分享图失败');
  }
}

// 供 app.js 动作表调用：保存当前预览的卡片
export async function saveCurrentCard() {
  const { kind, opts } = currentCard;
  try {
    const data = buildCardData(kind, opts);
    const canvas = renderCard(data);
    const blob = await canvasToBlob(canvas);
    const ok = triggerDownload(blob, cardFileName(kind), canvas);
    if (ok) toast('图片已保存');
    return { ok, mode: ok ? 'download' : 'none' };
  } catch (e) {
    toast('生成分享图失败');
    return { ok: false, mode: 'none' };
  }
}

// 供 app.js 动作表调用：「分享到…」按钮，复用 shareCard
export async function shareCurrentCard() {
  const { kind, opts } = currentCard;
  const res = await shareCard(kind, opts);
  if (res.ok) closeSheet();
  return res;
}
