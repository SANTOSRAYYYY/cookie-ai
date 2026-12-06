/* ===== 纯工具函数（无任何依赖，可被所有层引用）===== */

// HTML 转义：所有外部字符串（AI 输出 / 用户输入）进 DOM 前必须过一遍
export function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, c => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
  ));
}

export function fmtMoney(n) {
  const num = Number(n);
  const v = Math.round((Number.isFinite(num) ? num : 0) * 10) / 10;
  return '¥' + (Number.isInteger(v) ? v : v.toFixed(1));
}

export function fmtQty(q, u) {
  const n = Number(q);
  if (!Number.isFinite(n)) return '0' + (u || '');
  q = n;
  if (u === 'g') return q >= 1000 ? Math.round(q / 100) / 10 + 'kg' : Math.round(q) + 'g';
  if (u === 'ml') return q >= 1000 ? Math.round(q / 100) / 10 + 'L' : Math.round(q) + 'ml';
  return Math.round(q * 10) / 10 + u;
}

// 账单日历。纯日期 YYYY-MM-DD 按字面用（存粮到期日、周计划）。
// 带时间的 ISO 字符串按本机时区换算，避免早上做饭被算进 UTC 的前一天。
export function calendarParts(ts) {
  const s = String(ts || '');
  const dateOnly = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (dateOnly) {
    return {
      month: `${dateOnly[1]}-${dateOnly[2]}`,
      day: Number(dateOnly[3]),
      label: `${dateOnly[2]}/${dateOnly[3]}`,
    };
  }
  const d = new Date(s);
  if (Number.isNaN(d.getTime())) {
    return { month: s.slice(0, 7), day: Number(s.slice(8, 10)) || 0, label: s.slice(5, 10).replace('-', '/') };
  }
  const p = n => String(n).padStart(2, '0');
  return {
    month: `${d.getFullYear()}-${p(d.getMonth() + 1)}`,
    day: d.getDate(),
    label: `${p(d.getMonth() + 1)}/${p(d.getDate())}`,
  };
}

export function monthKey(ts) { return calendarParts(ts).month; }

// 只接受 http(s)。javascript: 和相对地址都不能拿去 window.open / location。
export function httpUrl(value) {
  const raw = String(value || '').trim();
  if (!/^https?:\/\//i.test(raw)) return '';
  try {
    const u = new URL(raw);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
    if (u.username || u.password) return '';
    return u.href;
  } catch (e) {
    return '';
  }
}

export function delay(ms) { return new Promise(r => setTimeout(r, ms)); }
