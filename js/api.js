/* ===== 后端 API 封装（账号 + 数据快照）=====
 * 所有请求同源，带 Bearer token（存 localStorage）。失败抛 ApiError（含 status）。
 */
const TOKEN_KEY = 'ai_kitchen_token';

export class ApiError extends Error {
  constructor(status, message, payload) {
    super(message || `HTTP ${status}`);
    this.status = status;
    this.payload = payload || null;
    this.isNetwork = status === 0;
  }
}

function readToken() {
  try { return localStorage.getItem(TOKEN_KEY) || ''; } catch (e) { return ''; }
}

export const Api = {
  get token() { return readToken(); },
  setToken(t) {
    try {
      if (t) localStorage.setItem(TOKEN_KEY, t);
      else localStorage.removeItem(TOKEN_KEY);
    } catch (e) { /* 忽略 */ }
  },
  clearToken() { this.setToken(''); },
  get loggedIn() { return !!readToken(); },

  async request(method, path, body, timeoutMs = 15000) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    const headers = { 'Content-Type': 'application/json' };
    const t = readToken();
    if (t) headers.Authorization = `Bearer ${t}`;
    let res;
    try {
      res = await fetch(path, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: ctrl.signal,
      });
    } catch (e) {
      throw new ApiError(0, '网络不可用，请检查连接');
    } finally {
      clearTimeout(timer);
    }
    let payload = null;
    try { payload = await res.json(); } catch (e) { /* 非 JSON */ }
    if (!res.ok) {
      const msg = (payload && payload.error) || `请求失败（${res.status}）`;
      throw new ApiError(res.status, msg, payload);
    }
    return payload;
  },

  register(email, password, code, device) {
    return this.request('POST', '/api/auth/register', { email, password, code, device });
  },
  login(email, password, device) { return this.request('POST', '/api/auth/login', { email, password, device }); },
  sendCode(email, purpose) { return this.request('POST', '/api/auth/send-code', { email, purpose }); },
  resetPassword(email, code, password) { return this.request('POST', '/api/auth/reset', { email, code, password }); },
  logout() { return this.request('POST', '/api/auth/logout', {}).catch(() => null); },
  me() { return this.request('GET', '/api/auth/me'); },
  sessions() { return this.request('GET', '/api/auth/sessions'); },
  revokeSession(sessionId) { return this.request('POST', '/api/auth/sessions/revoke', { sessionId }); },
  revokeOtherSessions() { return this.request('POST', '/api/auth/sessions/revoke-others', {}); },
  pull() { return this.request('GET', '/api/data'); },
  push(data, baseRev) { return this.request('PUT', '/api/data', { data, baseRev }); },
  publicConfig() { return this.request('GET', '/api/config/public'); },
  oauthStart(provider) { return this.request('GET', '/api/auth/oauth/' + encodeURIComponent(provider) + '/start'); },
  pushSubscribe(subscription) { return this.request('POST', '/api/push/subscribe', subscription); },
  pushUnsubscribe(endpoint) { return this.request('POST', '/api/push/unsubscribe', { endpoint }); },
  createAlipayOrder(plan) { return this.request('POST', '/api/pay/alipay/create', { plan }); },
  payOrder(id) { return this.request('GET', '/api/pay/orders/' + encodeURIComponent(id)); },
  robotPreview(job) { return this.request('POST', '/api/robot/preview', { job }); },
  robotDispatch(job, confirmed) { return this.request('POST', '/api/robot/dispatch', { job, confirmed: confirmed === true }); },
  robotConfirm(jobId) { return this.request('POST', '/api/robot/confirm', { job_id: jobId }); },
  robotAbort(jobId) { return this.request('POST', '/api/robot/abort', { job_id: jobId }); },
};
