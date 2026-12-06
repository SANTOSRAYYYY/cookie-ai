/* ===== 账号（云端优先，离线降级本地）=====
 * 注册/登录先走服务器；服务器不可达时退回本机账号（明确提示「仅本机」）。
 * 登录成功后立即初始化同步：云端为空→上传本机；云端更新→拉取。
 */
import { Api, ApiError } from './api.js';
import { Store } from './store.js';
import { Sync } from './sync.js';
import {
  validEmail, register as localRegister, login as localLogin, logout as localLogout,
} from './entitle.js';

// 只写账号字段并静默落盘：不触发上传、不修改 updatedAt
// （否则登录瞬间会用「本机空数据」覆盖云端，导致换设备丢数据）
function deviceLabel() {
  try { return String(navigator.userAgent || 'web').replace(/\s+/g, ' ').slice(0, 80); }
  catch (e) { return 'web'; }
}

function applyAccount(user, cloud) {
  Store.state.account = {
    email: user.email,
    cloud: !!cloud,
    createdAt: user.createdAt || Date.now(),
    trialStartedAt: user.createdAt || Date.now(),
    memberUntil: Number(user.planExpiresAt) || 0,
    plan: user.plan || '',
    emailVerified: !!user.emailVerified,
  };
  Store.state.seenWelcome = true;
  const prev = Store._suppressSync;
  Store._suppressSync = true;
  try { Store.persist(); } finally { Store._suppressSync = prev; }
}

function netFail(e) {
  return e instanceof ApiError && e.status === 0;
}

export async function registerAccount(email, password, code) {
  const mail = String(email || '').trim().toLowerCase();
  if (!validEmail(mail)) return { ok: false, msg: '请输入有效邮箱' };
  if (String(password || '').length < 6) return { ok: false, msg: '密码至少 6 位' };
  if (!/^\d{6}$/.test(String(code || '').trim())) return { ok: false, msg: '请填写 6 位邮箱验证码' };

  try {
    const r = await Api.register(mail, password, String(code).trim(), deviceLabel());
    Api.setToken(r.token);
    applyAccount(r.user, true);
    await Sync.init();
    return { ok: true, cloud: true };
  } catch (e) {
    if (netFail(e)) {
      const local = localRegister(mail, password);   // 服务器不可达 → 本地账号
      if (!local.ok) return local;
      applyAccount({ email: mail, createdAt: Date.now() }, false);
      return { ok: true, cloud: false, offline: true, msg: '服务器不可达，已创建本机账号（仅本机）' };
    }
    return { ok: false, msg: e.message || '注册失败' };
  }
}

export async function loginAccount(email, password) {
  const mail = String(email || '').trim().toLowerCase();
  if (!validEmail(mail)) return { ok: false, msg: '请输入有效邮箱' };

  try {
    const r = await Api.login(mail, password, deviceLabel());
    Api.setToken(r.token);
    applyAccount(r.user, true);
    await Sync.init();
    return { ok: true, cloud: true };
  } catch (e) {
    if (netFail(e)) {
      const local = localLogin(mail, password);
      if (!local.ok) {
        return {
          ok: false,
          msg: local.msg === '密码不正确'
            ? '服务器不可达，本机密码也不正确'
            : '无法连接服务器，且本机没有该账号的登录记录',
        };
      }
      const createdAt = (Store.state.account && Store.state.account.createdAt) || Date.now();
      applyAccount({ email: mail, createdAt }, false);
      return { ok: true, cloud: false, offline: true, msg: '服务器不可达，已用本机账号登录' };
    }
    if (e.status === 401) return { ok: false, msg: '邮箱或密码不正确' };
    return { ok: false, msg: e.message || '登录失败' };
  }
}

export async function logoutAccount() {
  await Api.logout();
  Api.clearToken();
  Sync.reset();
  localLogout();
}

// 本地账号 → 开启云同步（= 用同邮箱登录云端，随后按时间戳合并）
export async function resetAccountPassword(email, code, password) {
  const mail = String(email || '').trim().toLowerCase();
  if (!validEmail(mail)) return { ok: false, msg: '请输入有效邮箱' };
  if (!/^\d{6}$/.test(String(code || '').trim())) return { ok: false, msg: '请填写 6 位邮箱验证码' };
  if (String(password || '').length < 6) return { ok: false, msg: '密码至少 6 位' };
  try {
    await Api.resetPassword(mail, String(code).trim(), password);
    return { ok: true, msg: '密码已重置，请用新密码登录' };
  } catch (e) {
    if (netFail(e)) return { ok: false, msg: '服务器不可达，无法重置密码' };
    return { ok: false, msg: e.message || '重置失败' };
  }
}

export async function bindCloud(email, password) {
  return loginAccount(email, password);
}
