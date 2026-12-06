/* ===== 权益与配额：账号状态 → 可用功能 =====
 * FREE_MODE 默认 true：全部功能免费开放。改为 false 后按试用/会员分级，
 * 会员到期时间只认服务器写入的 planExpiresAt（支付宝验签通过之后）。
 * 本地 activate() 不会开通会员。
 */
import { Store } from './store.js';
import { Session } from './session.js';

export const FREE_MODE = true;      // ← 一键开关：true = 现在全免费
export const TRIAL_DAYS = 7;
export const PLANS = {
  monthly: { key: 'monthly', label: '月卡', price: 19, days: 30, note: '支付宝沙箱/正式，支付完成前不开通' },
  yearly: { key: 'yearly', label: '年卡', price: 128, days: 365, note: '相当于 ¥10.7/月' },
};

// 功能说明（付费弹层与设置页共用）
export const FEATURES = {
  aiPlan: {
    label: 'AI 智能排菜', icon: '🤖',
    free: '每天 3 次', trial: '每天 10 次', member: '不限次数',
    desc: '让大模型看你的存粮和口味，现想整份菜单（含换一批/换一道）',
  },
  weekAI: {
    label: 'AI 一周菜单', icon: '📅',
    free: '未解锁', trial: '每天 1 次', member: '不限次数',
    desc: '一次排好 7 天午晚餐，跨餐不重样并汇总采购单',
  },
  healthGoals: {
    label: '健康目标', icon: '🎯',
    free: '未解锁', trial: '可用', member: '可用',
    desc: '为成员设置减脂/增肌/控糖目标，菜单按目标生成',
  },
  extraMembers: {
    label: '多成员画像', icon: '👨‍👩‍👧',
    free: '最多 2 人', trial: '最多 6 人', member: '最多 8 人',
    desc: '每位成员的饭量、忌口、健康目标分别生效',
  },
};

const DAY_MS = 86400000;
const todayKey = () => Store.today();

function acc() { return Store.state.account || null; }

// ---------- 账号状态 ----------
export function accountStatus() {
  const a = acc();
  if (!a || !(a.email || a.phone)) return { status: 'guest', label: '未登录', daysLeft: 0 };
  if (FREE_MODE) return { status: 'free', label: '免费版', daysLeft: 0 };
  if (a.memberUntil && a.memberUntil > Date.now()) {
    return {
      status: 'member', label: '会员', daysLeft: Math.ceil((a.memberUntil - Date.now()) / DAY_MS),
      memberUntil: a.memberUntil, plan: a.plan,
    };
  }
  if (a.trialStartedAt) {
    const left = TRIAL_DAYS - Math.floor((Date.now() - a.trialStartedAt) / DAY_MS);
    if (left > 0) return { status: 'trial', label: `试用中 · 还剩 ${left} 天`, daysLeft: left };
    return { status: 'expired', label: '试用已结束', daysLeft: 0 };
  }
  return { status: 'guest', label: '未登录', daysLeft: 0 };
}

// ---------- 配额 ----------
function usageToday() {
  const u = Store.state.usage;
  if (!u || u.day !== todayKey()) return { day: todayKey(), aiPlan: 0, weekAI: 0 };
  return u;
}
function bumpUsage(key) {
  const u = usageToday();
  Store.state.usage = { day: todayKey(), aiPlan: u.aiPlan || 0, weekAI: u.weekAI || 0 };
  Store.state.usage[key] += 1;
  Store.save();
}

// ---------- 门禁 ----------
// 返回 { ok, reason, limit, used }
export function check(feature) {
  const st = accountStatus();
  if (FREE_MODE) {
    if (feature === 'extraMembers') {
      const used = (Store.state.members || []).length;
      return used < 8 ? { ok: true, limit: 8, used } : { ok: false, reason: 'members', limit: 8, used };
    }
    return { ok: true, free: true };
  }
  return paidDecision(st.status, feature, usageToday(), (Store.state.members || []).length);
}

// 关闭 FREE_MODE 之后的门禁。单独导出，方便不改默认开关也能测到分级。
export function paidDecision(status, feature, usage, memberCount) {
  const usedMembers = memberCount || 0;
  if (feature === 'healthGoals') {
    return status === 'trial' || status === 'member'
      ? { ok: true } : { ok: false, reason: 'health' };
  }
  if (feature === 'extraMembers') {
    const limit = status === 'member' ? 8 : status === 'trial' ? 6 : 2;
    return usedMembers < limit
      ? { ok: true, limit, used: usedMembers }
      : { ok: false, reason: 'members', limit, used: usedMembers };
  }
  if (feature === 'weekAI') {
    if (status === 'member') return { ok: true };
    if (status !== 'trial') return { ok: false, reason: 'plan' };
    const used = (usage && usage.weekAI) || 0;
    return used < 1 ? { ok: true, used } : { ok: false, reason: 'quota', used, limit: 1 };
  }
  if (feature === 'aiPlan') {
    if (status === 'member') return { ok: true };
    const u = (usage && usage.aiPlan) || 0;
    if (status === 'guest') return { ok: false, reason: 'login' };
    const limit = status === 'trial' ? 10 : 3;
    return u < limit ? { ok: true, used: u, limit } : { ok: false, reason: 'quota', used: u, limit };
  }
  return { ok: false, reason: 'unknown' };
}

export function describePayment(serverPay, freeMode = FREE_MODE) {
  if (freeMode) {
    return {
      mode: 'free',
      canCharge: false,
      text: '当前免费开放。把 FREE_MODE 改为 false 后，这里才会走支付宝；商户密钥缺失时创建订单会直接报错，不会变成已支付。',
    };
  }
  if (!serverPay || !serverPay.configured) {
    return {
      mode: 'unavailable',
      canCharge: false,
      text: (serverPay && serverPay.reason) || '支付宝未配置，无法创建订单。',
    };
  }
  return {
    mode: 'alipay',
    canCharge: true,
    text: serverPay.sandbox
      ? '将跳转支付宝沙箱。到账前会员不会开通。'
      : '将跳转支付宝。到账前会员不会开通。',
  };
}

export function applyServerEntitlement(user) {
  const a = Store.state.account;
  if (!a || !user) return { ok: false, msg: '请先登录' };
  Store.state.account = {
    ...a,
    memberUntil: Number(user.planExpiresAt) || 0,
    plan: user.plan || '',
    emailVerified: !!user.emailVerified,
  };
  return { ok: true, memberUntil: Store.state.account.memberUntil };
}

// 通过门禁后消费一次配额（会员不计数）
export function consume(feature) {
  if (FREE_MODE) return check(feature).ok;   // 免费期不限次
  const st = accountStatus();
  if (st.status === 'member') return true;
  const r = check(feature);
  if (!r.ok) return false;
  if (feature === 'aiPlan') bumpUsage('aiPlan');
  if (feature === 'weekAI') bumpUsage('weekAI');
  return true;
}

// ---------- 注册 / 登录 / 开通 / 退出 ----------
// 演示用轻量哈希（不是加密！正式版必须服务端加盐慢哈希）
function hashPwd(pwd) {
  let h = 2166136261;
  const s = 'aik:' + String(pwd);
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36);
}

export function validEmail(v) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(String(v || '').trim());
}

// 账号簿：邮箱 -> { pwdHash, createdAt }（仅本机，演示用）
function accounts() {
  if (!Store.state.accounts || typeof Store.state.accounts !== 'object') {
    Store.state.accounts = Object.create(null);
  }
  return Store.state.accounts;
}

export function register(email, password) {
  const mail = String(email || '').trim().toLowerCase();
  if (!validEmail(mail)) return { ok: false, msg: '请输入有效邮箱' };
  if (String(password || '').length < 6) return { ok: false, msg: '密码至少 6 位' };
  const book = accounts();
  if (book[mail]) return { ok: false, msg: '该邮箱已注册，请直接登录' };
  book[mail] = { pwdHash: hashPwd(password), createdAt: Date.now() };
  Store.state.account = {
    email: mail,
    createdAt: Date.now(),
    trialStartedAt: Date.now(),     // 保留字段：未来开启付费时直接用
    memberUntil: 0,
    plan: '',
  };
  Store.state.usage = { day: todayKey(), aiPlan: 0, weekAI: 0 };
  Store.save();
  return { ok: true };
}

export function login(email, password) {
  const mail = String(email || '').trim().toLowerCase();
  if (!validEmail(mail)) return { ok: false, msg: '请输入有效邮箱' };
  const rec = accounts()[mail];
  if (!rec) return { ok: false, msg: '该邮箱还没有注册，请先注册' };
  if (rec.pwdHash !== hashPwd(password)) return { ok: false, msg: '密码不正确' };
  Store.state.account = {
    email: mail,
    createdAt: rec.createdAt,
    trialStartedAt: rec.createdAt,
    memberUntil: 0,
    plan: '',
  };
  Store.save();
  return { ok: true };
}

export function activate() {
  return { ok: false, msg: '不能在本地直接开通。请通过支付宝完成支付，验签通过后由服务器写入会员期限。' };
}

export function logout() {
  Store.state.account = null;
  Store.save();
  Session.chatLog = [];
}

// 演示：剩余试用天数文案
// 邮箱打码：ab***@qq.com
export function maskEmail(email) {
  const e = String(email || '');
  const [name, domain] = e.split('@');
  if (!domain) return e;
  const head = name.slice(0, Math.min(2, name.length));
  return `${head}***@${domain}`;
}

export function statusLine() {
  const st = accountStatus();
  if (st.status === 'guest') return '未登录 · 注册后数据可按邮箱找回（演示）';
  const a = acc() || {};
  if (a.email) {
    if (st.status === 'member') {
      const d = new Date(st.memberUntil);
      return `${maskEmail(a.email)} · 会员至 ${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()}`;
    }
    return `${maskEmail(a.email)} · ${st.label}${a.cloud === false ? ' · 仅本机' : ''}`;
  }
  return `${a.phone ? '尾号 ' + a.phone.slice(-4) : ''} · ${st.label}`;
}
