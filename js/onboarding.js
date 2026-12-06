/* ===== 轻量引导：每页一条可关闭提示 =====
 * 纯 UI 模块：只产出 HTML 字符串、维护 Store.state.onboarding，
 * 不访问 DOM、不依赖 app.js；关闭后的重渲染由调用方负责。
 */
import { Store } from './store.js';
import { esc } from './utils.js';

export const TIP_DEFS = {
  cook: '点菜卡可加入菜单，AI 菜单不满意可换一批',
  confirm: '缺的食材可以生成购物清单，跳转搜索或在买好后写入存粮',
  week: '每天可单独重排/标在外吃；过期了点「延续到本周」',
  records: '这里统计做饭比下馆子省下的钱；示例账单会标「示例」',
};

const hasTip = key => Object.prototype.hasOwnProperty.call(TIP_DEFS, key);

// onboarding 是后加的字段，老数据里可能不存在：用的时候按需初始化
function ensureOnboarding() {
  const st = Store.state;
  if (!st) return null;
  if (!st.onboarding || typeof st.onboarding !== 'object' || Array.isArray(st.onboarding)) {
    st.onboarding = {};
  }
  return st.onboarding;
}

// 未关闭时返回提示 HTML；已关闭或未知 key 返回空串
export function showTip(key) {
  if (!hasTip(key)) return '';
  const ob = ensureOnboarding();
  if (!ob || ob[key] === true) return '';
  const k = esc(key);
  return `<div class="tip" data-tip="${k}"><span>${esc(TIP_DEFS[key])}</span><button class="tip-x" data-act="dismiss-tip" data-arg="${k}" aria-label="关闭提示">✕</button></div>`;
}

// 记录「已看过」；不在这里 render，由动作层决定刷新方式
export function dismissTip(key) {
  if (!hasTip(key)) return false;
  const ob = ensureOnboarding();
  if (!ob) return false;
  if (ob[key] === true) return true;
  ob[key] = true;
  Store.save();
  return true;
}

// 设置页「重看引导」：清空所有提示的已读状态
export function resetTips() {
  if (!Store.state) return;
  Store.state.onboarding = {};
  Store.save();
}
