/* ===== 视图：各类底部弹层（存粮编辑 / 手动添加 / 订单导入）===== */
import { INGREDIENTS, MOCK_ORDERS, guessShelf } from '../data.js';
import { Store, daysTo } from '../store.js';
import { Session } from '../session.js';
import { esc, fmtQty } from '../utils.js';
import { sheet } from '../ui.js';
import { icon } from '../icons.js';

export function pantryEditSheet(name) {
  Session.editName = name;
  const p = Store.state.pantry[name];
  if (!p) return;
  const info = INGREDIENTS[name] || { emoji: '🥘', unit: 'g' };
  const unit = p.unit || info.unit || 'g';
  sheet(`
    <h3>${esc(info.emoji)} ${esc(name)}</h3>
    <label for="pe-qty">库存数量（${esc(unit)}）</label>
    <div class="stepper"><button data-act="pe-minus" aria-label="减少">${icon('minus')}</button><input id="pe-qty" type="number" inputmode="decimal" value="${p.qty}"><button data-act="pe-plus" aria-label="增加">${icon('plus')}</button></div>
    <label for="pe-exp">到期日</label><input id="pe-exp" type="date" value="${esc(p.expiry)}">
    <div class="btnrow">
      <button class="btn danger" data-act="pe-del" data-arg="${esc(name)}" aria-label="删除${esc(name)}">${icon('trash-2')} 删除</button>
      <button class="btn primary" data-act="pe-save" data-arg="${esc(name)}" aria-label="保存${esc(name)}的库存与到期日">${icon('check')} 保存</button>
    </div>`);
}

export function stepQty(dir) {
  const inp = document.getElementById('pe-qty');
  if (!inp) return;
  const p = Store.state.pantry[Session.editName];
  const info = INGREDIENTS[Session.editName] || {};
  const unit = (p && p.unit) || info.unit || 'g';
  const step = unit === 'g' || unit === 'ml' ? 100 : 1;
  inp.value = Math.max(0, (parseFloat(inp.value) || 0) + dir * step);
}

// 已有存粮且不续期时，日期框显示原来的到期日，避免和提示不一致。
export function manualExpiryValue(existingExpiry, refresh, estimate) {
  if (existingExpiry && !refresh) return existingExpiry;
  return estimate || '';
}

export function manualAddSheet() {
  const opts = Object.keys(INGREDIENTS).map(n => `<option value="${esc(n)}">`).join('');
  const unitOpts = ['g', 'ml', '个', '根', '包', '瓶']
    .map(u => `<option value="${u}">${u}</option>`).join('');
  sheet(`
    <h3>${icon('plus')} 添加食材</h3>
    <label for="ma-name">名称</label><input id="ma-name" list="ing-list" placeholder="输入或选择，如 土豆" maxlength="20">
    <datalist id="ing-list">${opts}</datalist>
    <div class="row2">
      <div><label for="ma-qty">数量</label><input id="ma-qty" type="number" inputmode="decimal" placeholder="如 500"></div>
      <div><label for="ma-unit">单位</label><select id="ma-unit">${unitOpts}</select></div>
    </div>
    <label for="ma-exp">到期日（已按食材自动估算，可改）</label><input id="ma-exp" type="date" value="${Store.today(7)}">
    <div id="ma-existing" hidden>
      <small class="hint" id="ma-existing-text"></small>
      <label class="checkline"><input type="checkbox" id="ma-refresh-exp"> 按新日期续期（覆盖已有到期日）</label>
    </div>
    <button class="btn primary" data-act="ma-save" style="margin-top:12px">${icon('check')} 入库</button>`);

  // 名称联动：目录食材锁定目录单位；已在存粮里的食材显示旧库存/旧到期日
  const nameInp = document.getElementById('ma-name');
  const unitSel = document.getElementById('ma-unit');
  const existingBox = document.getElementById('ma-existing');
  const existingText = document.getElementById('ma-existing-text');
  const refreshBox = document.getElementById('ma-refresh-exp');
  if (!nameInp || !unitSel || !existingBox || !existingText || !refreshBox) return;

  const sync = () => {
    const n = nameInp.value.trim();
    const info = INGREDIENTS[n];
    const p = Store.state.pantry[n];
    if (info) {
      unitSel.value = info.unit;
      unitSel.disabled = true;
    } else {
      unitSel.disabled = false;
      if (p && p.unit && [...unitSel.options].some(o => o.value === p.unit)) unitSel.value = p.unit;
    }
    if (p) {
      const unit = p.unit || (info && info.unit) || 'g';
      const d = daysTo(p.expiry);
      existingText.textContent = `已有 ${fmtQty(p.qty, unit)} · 到期 ${p.expiry}${d <= 0 ? '（已过期）' : ''}`;
      refreshBox.checked = Number(p.qty) <= 0.001 || d <= 0;
      existingBox.hidden = false;
    } else {
      refreshBox.checked = false;
      existingBox.hidden = true;
    }
    const expInp = document.getElementById('ma-exp');
    if (expInp) {
      expInp.value = manualExpiryValue(p && p.expiry, refreshBox.checked, Store.today((info && info.shelf) || 7));
    }
  };
  nameInp.addEventListener('input', sync);
  nameInp.addEventListener('change', sync);
  refreshBox.addEventListener('change', () => {
    const n = nameInp.value.trim();
    const info = INGREDIENTS[n];
    const p = Store.state.pantry[n];
    const expInp = document.getElementById('ma-exp');
    if (expInp) expInp.value = manualExpiryValue(p && p.expiry, refreshBox.checked, Store.today((info && info.shelf) || 7));
  });
  sync();
}

export function importSheet() {
  const rows = MOCK_ORDERS.map((o, i) => `
    <div class="card im">
      <div class="row"><b>${esc(o.platform)} · ${esc(o.date)}</b></div>
      ${o.items.map(([n, q]) => {
        const info = INGREDIENTS[n] || { emoji: '🥘', unit: '' };
        return `<div class="irow"><span>${esc(info.emoji)} ${esc(n)}</span><small class="mut">${q}${esc(info.unit)}</small></div>`;
      }).join('')}
      <button class="btn ghost" data-act="do-import-order" data-arg="${i}">${icon('download')} 导入这份示例</button>
    </div>`).join('');
  sheet(`<h3>${icon('shopping-cart')} 把买过的食材写入存粮</h3>
    <small class="hint">不是从小象或盒马拉取订单。把小票或清单粘贴进来，或使用下面的示例。</small>
    <label for="import-paste">清单文本或 JSON</label>
    <textarea id="import-paste" placeholder="西红柿 2&#10;鸡蛋 6"></textarea>
    <button class="btn primary" data-act="import-pasted">写入存粮</button>
    ${rows}`);
}

export { guessShelf };
