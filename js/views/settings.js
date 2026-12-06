/* ===== 视图：我的 / 设置 + 家庭成员编辑弹层 ===== */
import {
  INGREDIENTS, MEMBER_TEMPLATES, DISLIKE_TAGS, GOAL_TEMPLATES,
} from '../data.js';
import { Store } from '../store.js';
import { Session } from '../session.js';
import { calendarParts, esc, fmtMoney } from '../utils.js';
import { sheet } from '../ui.js';
import { AI } from '../ai.js';
import { accountStatus, statusLine, check, describePayment } from '../entitle.js';
import { Sync } from '../sync.js';
import { syncLabel } from '../sync-policy.js';
import { icon } from '../icons.js';

function pushHint() {
  const push = Session.publicConfig && Session.publicConfig.push;
  if (!Session.publicConfig) return '还没连上服务器，无法确认 Web Push。应用打开时仍可用本机提醒。';
  if (push && push.enabled) return 'Web Push 已配置。开启后，即使 PWA 关着，到点也能收到晚饭提醒。';
  return (push && push.reason) || 'Web Push 未启用。';
}

function robotHint() {
  const robot = Session.publicConfig && Session.publicConfig.robot;
  if (!Session.publicConfig) return '还没连上服务器。';
  if (robot && robot.configured) return `已配置 ${robot.mode} 适配，确认后才会把工单发给设备。`;
  return (robot && robot.reason) || '未配置炒菜机器人。';
}

export function vSettings() {
  const s = Store.state.settings;
  const orders = (Store.state.orders || []).slice(0, 5);
  return `
  <div class="top"><h1>${icon('settings', 'h-ic')} 我的</h1></div>
  <div class="card">
    <div class="card-head"><span class="card-ic soft">${icon('cloud')}</span><b>我的账号</b><span class="badge ${accountStatus().status === 'guest' ? 'soft' : 'ok'}">${esc(accountStatus().label)}</span></div>
    <small class="mut" style="display:block;margin-top:4px">${esc(statusLine())}</small>
    ${accountStatus().status === 'guest' ? '' : `
      <div class="irow" style="margin-top:8px">
        <span>云同步</span>
        <span class="chip ${Sync.status === 'synced' ? 'ok' : (Sync.status === 'offline' || Sync.status === 'error') ? 'warn' : 'soft'}">${esc(syncLabel(Sync.status))}</span>
        ${Store.state.account && Store.state.account.cloud !== false
          ? '<button class="mini" data-act="sync-now" aria-label="立即同步">立即同步</button>'
          : '<button class="mini mini-pri" data-act="cloud-bind" aria-label="开启云同步">开启云同步</button>'}
      </div>`}
    <div class="btnrow">
      ${accountStatus().status === 'guest'
        ? '<button class="btn primary" data-act="tab" data-arg="auth">邮箱注册 / 登录</button>'
        : '<button class="btn ghost" data-act="auth-logout">退出登录</button>'}
    </div>
    <small class="hint">${Store.state.account && Store.state.account.cloud === false
      ? '当前是本机账号：数据只在这台设备。点「开启云同步」后可用同邮箱密码登录云端，本机数据会自动上传。'
      : '登录后数据自动同步到云端，换设备登录同一邮箱即可恢复。当前为免费开放阶段，功能无次数限制。'}</small>
  </div>

  <div class="card">
    <div class="card-head"><span class="card-ic soft">${icon((Store.state.settings.theme || 'auto') === 'dark' ? 'moon' : (Store.state.settings.theme === 'light' ? 'sun' : 'monitor'))}</span><b>外观</b><small class="mut">默认跟随系统</small></div>
    <div class="seg" role="group" aria-label="外观主题">
      ${[['auto', '跟随系统', 'monitor'], ['light', '浅色', 'sun'], ['dark', '深色', 'moon']].map(([k, label, ic]) =>
        `<button class="segbtn ${(Store.state.settings.theme || 'auto') === k ? 'on' : ''}" data-act="set-theme" data-arg="${k}" aria-pressed="${(Store.state.settings.theme || 'auto') === k ? 'true' : 'false'}">${icon(ic)}${label}</button>`).join('')}
    </div>
  </div>
  <div class="card">
    <b class="inline-ic">${icon('bot')} AI 服务</b>
    <small class="mut" style="display:block;margin-top:6px">模型由 AI小灶 统一提供，无需配置。${AI.proxyReady ? '服务已就绪 ✅' : '当前未连接 AI 服务，会先用本地规则引擎。'}</small>
    <small class="hint">识别与排菜均由平台在服务端完成，你的照片与数据不会用于训练。</small>
  </div>
  <div class="card">
    <div class="row"><b class="inline-ic">${icon('users')} 家庭成员</b><small class="mut">做饭页勾选后生效</small></div>
    ${(Store.state.members || []).map(m => {
      const bits = [`×${m.kcalFactor}`];
      const g = GOAL_TEMPLATES[m.goal || 'balanced'];
      if (g && m.goal !== 'balanced') bits.push(g.emoji + g.label);
      if (m.noSpicy) bits.push('不吃辣');
      if ((m.dislikes || []).length) bits.push(`忌口：${m.dislikes.map(esc).join('、')}`);
      return `<div class="irow"><span>${esc(m.emoji)} ${esc(m.name)}</span><small class="mut">${bits.join(' · ')}</small>
        <button class="mini" data-act="member-edit" data-arg="${esc(m.id)}" aria-label="编辑成员 ${esc(m.name)}">编辑</button></div>`;
    }).join('')}
    <button class="btn ghost" data-act="member-edit" data-arg="" style="margin-top:10px">${icon('plus')} 添加成员</button>
    <small class="hint">成员的饭量系数会折算成「当量人数」，影响食材用量与热量；忌口、不吃的辣和健康目标会自动影响推荐</small>
  </div>
  <div class="card">
    <b class="inline-ic">${icon('flame')} 热量目标</b>
    <div class="row"><small class="mut">每人每日参考摄入（kcal），推荐与营养卡都会跟随</small></div>
    <div class="stepper"><button data-act="kcal-minus" aria-label="减少热量目标">${icon('minus')}</button><b id="set-kcal-v">${s.kcalGoal}</b><button data-act="kcal-plus" aria-label="增加热量目标">${icon('plus')}</button></div>
  </div>
  ${orders.length ? `<div class="card">
    <div class="row"><b class="inline-ic">${icon('shopping-cart')} 最近的清单</b><small class="mut">本地</small></div>
    ${orders.map(o => `<div class="irow"><span>${o.platform === '盒马' ? '🦛' : '🐘'} ${esc(o.platform)}</span><small class="mut">${esc(calendarParts(o.ts).label)} · ${o.source === 'user-import' ? '已导入' : '本地记录'}</small><b>${o.total ? fmtMoney(o.total) : ''}</b></div>`).join('')}
  </div>` : ''}
  <div class="card">
    <div class="row"><b class="inline-ic">${icon('clock')} 做饭提醒</b>
      <button class="fchip ${Store.state.settings.reminder ? 'on' : ''}" data-act="toggle-reminder">${Store.state.settings.reminder ? '已开启 17:30' : '开启'}</button>
    </div>
    <small class="hint">${pushHint()}</small>
    ${(Session.publicConfig && Session.publicConfig.push && Session.publicConfig.push.enabled)
      ? '<button class="btn ghost" data-act="push-enable" style="margin-top:8px">开启关闭后也能收到的提醒</button>' : ''}
  </div>
  ${accountStatus().status === 'guest' ? '' : `<div class="card">
    <b class="inline-ic">${icon('monitor')} 登录设备</b>
    <small class="hint">可以查看还在登录的设备，并让其他设备退出。</small>
    <button class="btn ghost" data-act="sessions-open" style="margin-top:8px">管理登录设备</button>
  </div>`}
  <div class="card">
    <b class="inline-ic">${icon('wallet')} 会员与支付宝</b>
    <small class="hint">${esc(describePayment(Session.publicConfig && Session.publicConfig.pay && Session.publicConfig.pay.alipay).text)}</small>
  </div>
  <div class="card">
    <b class="inline-ic">${icon('bot')} 炒菜机器人</b>
    <small class="hint">${esc(robotHint())} 工单预览不需要设备。开火前要确认，也可以中止。</small>
  </div>
  <div class="card">
    <b class="inline-ic">${icon('download')} 安装到桌面</b>
    <small class="hint">装到主屏后可像 App 一样全屏打开，断网也能看存粮与周菜单。</small>
    <button class="btn primary" data-act="install-app" style="margin-top:10px">${Session.installPrompt ? '添加到主屏幕' : '查看安装方式'}</button>
  </div>
  <div class="card">
    <b class="inline-ic">${icon('package')} 数据</b>
    <div class="btnrow">
      <button class="btn ghost" data-act="export-data">${icon('download')} 导出备份</button>
      <button class="btn ghost" data-act="import-data">${icon('inbox')} 导入备份</button>
    </div>
    <button class="btn danger" data-act="open-reset" style="margin-top:10px" title="重置全部数据：会退出登录并清空所有数据">${icon('trash-2')} 重置全部数据</button>
    <button class="btn ghost" data-act="clear-demo" style="margin-top:10px">清空示例数据（保留账号）</button>
    <small class="hint">只删除带「示例」标记的存粮与账单，账号、真实记账、周计划和设置都会保留。</small>
    <small class="hint">游客或离线时，存粮与账单保存在本机；登录后自动同步到服务端（按账号隔离）。云端快照和导出的 JSON 都不含本机密码哈希或模型 Key。</small>
    <small class="hint">注意：「重置全部数据」会退出登录并清空本机数据（存粮、账单、周计划、账号与配额），不可恢复；云端快照不会自动删除。</small>
  </div>
  <div class="card">
    <b class="inline-ic">${icon('sparkles')} 新手引导</b>
    <small class="hint">每页的小提示关掉后不再出现；想再看一遍随时点这里。</small>
    <button class="btn ghost" data-act="reset-tips" style="margin-top:10px">重看引导</button>
  </div>
  <div class="card">
    <b class="inline-ic">${icon('info')} 关于 AI小灶</b>
    <small class="hint" style="line-height:1.8">v1.0.5 · 做完的菜只按实际扣掉的库存记账，删掉记录时按这份账回补。邮箱验证码、多设备会话、Web Push、支付宝沙箱和 CookJob 适配都按配置启用。没配密钥时会说明原因，不会假装已经发信、付款或连上设备。购物清单可跳转搜索，买完后手动写入存粮。</small>
  </div>`;
}

// ---------- 家庭成员编辑 ----------
export function memberEditSheet(id) {
  const m = id ? (Store.state.members || []).find(x => x.id === id) : null;
  Session.meEditId = m ? m.id : null;
  Session.meDraft = m ? JSON.parse(JSON.stringify(m))
    : { id: 'mem' + Date.now().toString(36), name: '', emoji: '🧑', kcalFactor: 1.0, noSpicy: false, dislikes: [], goal: 'balanced' };
  renderMemberSheet();
}

export function renderMemberSheet() {
  const d = Session.meDraft;
  const tmplBtns = MEMBER_TEMPLATES.map(t =>
    `<button class="fchip ${d.kcalFactor === t.kcalFactor ? 'on' : ''}" data-act="me-tmpl" data-arg="${t.key}">${t.emoji}${t.label}</button>`).join('');
  const goalLocked = !check('healthGoals').ok;
  const goalBtns = Object.entries(GOAL_TEMPLATES).map(([k, g]) => {
    const locked = goalLocked && k !== 'balanced';
    return `<button class="fchip ${(d.goal || 'balanced') === k ? 'on' : ''} ${locked ? 'locked' : ''}" data-act="${locked ? 'open-paywall' : 'me-goal'}" data-arg="${locked ? 'healthGoals' : k}">${g.emoji}${g.label}${locked ? ' 🔒' : ''}</button>`;
  }).join('');
  const emojiBtns = ['🧑', '👨', '👩', '👵', '👴', '🧒', '🏃', '💪'].map(e =>
    `<button class="fchip ${d.emoji === e ? 'on' : ''}" data-act="me-emoji" data-arg="${e}" aria-label="选择形象 ${e}">${e}</button>`).join('');
  const tagBtns = DISLIKE_TAGS.map(t => {
    const on = t.items.length && t.items.every(i => d.dislikes.includes(i));
    return `<button class="fchip ${on ? 'on' : ''}" data-act="me-tag" data-arg="${t.label}">${t.label}</button>`;
  }).join('');
  const custom = d.dislikes.filter(n => !DISLIKE_TAGS.some(t => t.items.includes(n)));
  sheet(`
    <h3>${esc(d.emoji)} ${esc(d.name || '新成员')}</h3>
    <label for="me-name">称呼</label><input id="me-name" value="${esc(d.name)}" placeholder="如 妈妈">
    <div class="fieldcap">形象</div><div class="chips" role="group" aria-label="形象" style="margin:6px 0">${emojiBtns}</div>
    <div class="fieldcap">类型（决定饭量系数）</div><div class="chips" role="group" aria-label="成员类型" style="margin:6px 0">${tmplBtns}</div>
    <div class="fieldcap">健康目标（影响菜单推荐）</div><div class="chips" role="group" aria-label="健康目标" style="margin:6px 0">${goalBtns}</div>
    ${goalLocked ? '<small class="hint">🔒 健康目标为试用/会员功能，开通后可设置减脂/增肌/控糖</small>' : ''}
    <div class="row" style="margin-top:10px"><small class="mut">能不能吃辣</small>
      <button class="fchip ${d.noSpicy ? 'on' : ''}" data-act="me-spicy">${d.noSpicy ? '🚫 不吃辣' : '可以吃辣'}</button></div>
    <div class="fieldcap">忌口（点标签或输入食材名）</div>
    <div class="chips" role="group" aria-label="忌口标签" style="margin:6px 0">${tagBtns}</div>
    <label for="me-custom">其他忌口食材</label>
    <div class="row2"><input id="me-custom" list="ing-list2" placeholder="如 香菜">
      <button class="btn ghost" style="width:auto;padding:8px 12px;margin:0" data-act="me-add-custom">添加</button></div>
    <datalist id="ing-list2">${Object.keys(INGREDIENTS).map(n => `<option value="${esc(n)}">`).join('')}</datalist>
    ${custom.length ? `<small class="hint">自定义忌口：${custom.map(esc).join('、')}</small>` : ''}
    <div class="btnrow">
      ${Session.meEditId ? '<button class="btn danger" data-act="me-del">删除</button>' : ''}
      <button class="btn ghost" data-act="close-sheet">取消</button>
      <button class="btn primary" data-act="me-save">保存</button>
    </div>`);
}
