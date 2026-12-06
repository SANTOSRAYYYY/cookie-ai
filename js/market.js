/* ===== 购物清单与商超跳转（纯函数）=====
 * 小象超市、盒马没有公开的第三方下单 API。
 * 这里只生成清单，并在运营者配置了地址时做搜索跳转。
 */
import { INGREDIENTS } from './data.js';
import { httpUrl } from './utils.js';

const CHANNELS = {
  '小象超市': { id: 'xiaoxiang', name: '小象超市' },
  '盒马': { id: 'hema', name: '盒马' },
};

const DISCLAIMER = '小象超市和盒马没有公开的第三方下单接口。这里只生成购物清单；配置了地址时才会打开搜索页，不会替你下单。';

function fill(template, q) {
  return String(template || '').split('{q}').join(q);
}

function plainPath(value) {
  const raw = String(value || '').trim();
  if (!raw || /[\r\n]/.test(raw) || /^(javascript|data):/i.test(raw)) return '';
  return raw.slice(0, 300);
}

export function buildMarketJump(platform, items, remote) {
  const ch = CHANNELS[platform] || CHANNELS['小象超市'];
  const channels = remote && Array.isArray(remote.channels) ? remote.channels : [];
  const remoteCh = channels.find(c => c && c.id === ch.id) || null;
  const list = Array.isArray(items) ? items : [];
  const keywords = list.map(i => i && i.name).filter(Boolean).join(' ');
  const q = encodeURIComponent(keywords);
  const text = list.map(i => `${i.name} ${i.qty}${i.unit || ''}`).join('\n');
  const h5 = httpUrl(remoteCh && remoteCh.h5 ? fill(remoteCh.h5, q) : '');
  const appId = remoteCh && remoteCh.miniProgramAppId ? String(remoteCh.miniProgramAppId).trim().slice(0, 64) : '';
  const path = plainPath(remoteCh && remoteCh.miniProgramPath && appId ? fill(remoteCh.miniProgramPath, q) : '');
  return {
    platform: ch.name,
    kind: 'search-jump',
    officialApi: false,
    disclaimer: DISCLAIMER,
    keywords,
    text,
    h5,
    miniProgram: path ? { appId, path } : null,
    configured: !!(h5 || path),
  };
}

export function normalizeImportItems(rawItems) {
  const accepted = [];
  const skipped = [];
  (Array.isArray(rawItems) ? rawItems : []).forEach(it => {
    const name = String((it && (it.name || it[0])) || '').trim();
    const qty = Number(it && (it.qty != null ? it.qty : it[1]));
    if (!name || name.length > 20 || /[<>]/.test(name) || ['__proto__', 'constructor', 'prototype'].includes(name)) {
      skipped.push({ name, reason: '名称无效' });
      return;
    }
    if (!Number.isFinite(qty) || qty <= 0 || qty > 100000) {
      skipped.push({ name, reason: '数量无效' });
      return;
    }
    const info = INGREDIENTS[name];
    accepted.push({
      name,
      qty,
      unit: (info && info.unit) || (it && it.unit) || 'g',
      shelf: (info && info.shelf) || 7,
      known: !!info,
    });
  });
  return { accepted, skipped };
}

export function parseOrderText(text) {
  const raw = String(text || '').trim();
  if (!raw) return { ok: false, msg: '内容为空', accepted: [], skipped: [] };
  let items = [];
  let platform = '';
  if (raw[0] === '{' || raw[0] === '[') {
    let data;
    try { data = JSON.parse(raw); } catch (e) {
      return { ok: false, msg: 'JSON 无法解析', accepted: [], skipped: [] };
    }
    const rows = Array.isArray(data) ? data : (data && data.items);
    if (!Array.isArray(rows)) return { ok: false, msg: 'JSON 里没有 items', accepted: [], skipped: [] };
    platform = !Array.isArray(data) && data.platform ? String(data.platform).slice(0, 20) : '';
    items = rows;
  } else {
    raw.split(/\n+/).forEach(line => {
      const m = line.trim().match(/^([^\d,，\s]+)[,，\s]+(\d+(?:\.\d+)?)/);
      if (m) items.push({ name: m[1], qty: Number(m[2]) });
    });
    if (!items.length) return { ok: false, msg: '没有识别到「食材 数量」', accepted: [], skipped: [] };
  }
  const norm = normalizeImportItems(items);
  if (!norm.accepted.length) return { ok: false, msg: '没有可入库的食材', ...norm, platform };
  return { ok: true, platform, ...norm };
}
