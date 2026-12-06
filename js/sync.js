/* ===== 云同步：拉取 / 防抖推送 / 离线队列 / 409 冲突选择 =====
 * 本地优先：所有功能离线可用；登录后与云端双向同步整包快照。
 */
import { Api, ApiError } from './api.js';
import { Store } from './store.js';
import { Session } from './session.js';
import { render, toast, sheet, closeSheet } from './ui.js';
import { esc } from './utils.js';
import { decideDirection, shouldAutoPush } from './sync-policy.js';

const PUSH_DELAY = 1200;

export const Sync = {
  rev: 0,
  updatedAt: 0,
  _timer: null,
  _pushing: false,
  _dirty: false,
  _conflict: null,

  get status() { return Session.sync ? Session.sync.status : 'local'; },

  setStatus(status, error = '') {
    if (!Session.sync) Session.sync = { status: 'local', rev: 0, updatedAt: 0, error: '' };
    const changed = Session.sync.status !== status || (error && Session.sync.error !== error);
    Session.sync.status = status;
    Session.sync.error = error;
    Session.sync.rev = this.rev;
    Session.sync.updatedAt = this.updatedAt;
    if (changed) render();
  },

  reset() {
    this.rev = 0;
    this.updatedAt = 0;
    this._conflict = null;
    this._dirty = false;
    if (Session.sync) { Session.sync.status = 'local'; Session.sync.rev = 0; Session.sync.error = ''; }
  },

  // 登录后/启动时调用：拉云端 → 决定方向
  async init() {
    if (!Api.loggedIn) { this.setStatus('local'); return; }
    this.setStatus('syncing');
    try {
      const server = await Api.pull();
      this.rev = server.rev || 0;
      this.updatedAt = server.updatedAt || 0;
      const dir = decideDirection(server, Store.state.updatedAt || 0);

      if (dir === 'pull') {
        Store.replaceState(server.data);
        Session.rec = { menu: false, ids: [], reasons: [], est: null, ctx: null, seen: [], people: 0, equivalents: 0, dirty: true, aiPending: false };
        Session.sel.dishIds = [];
        Session.lastMeal = null;
        this.setStatus('synced');
        toast('已从云端恢复数据 ☁️');
      } else {
        await this.pushNow(this.rev);
      }
    } catch (e) {
      this._handleError(e);
    }
  },

  // 本地每次保存后调用（防抖）
  schedulePush() {
    if (!Api.loggedIn) { this.setStatus('local'); return; }
    clearTimeout(this._timer);
    this._timer = setTimeout(() => { this.pushNow(this.rev); }, PUSH_DELAY);
  },

  async pushNow(baseRev) {
    if (!Api.loggedIn) return;
    if (this._pushing) { this._dirty = true; return; }   // 合并并发写
    this._pushing = true;
    this._dirty = false;
    this.setStatus('syncing');
    try {
      const r = await Api.push(Store.syncPayload(), baseRev);
      this.rev = r.rev || this.rev + 1;
      this.updatedAt = r.updatedAt || Date.now();
      this.setStatus('synced');
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) {
        this._conflict = e.payload;
        this.setStatus('error', '云端有更新');
        this._showConflict();
      } else if (e instanceof ApiError && e.status === 401) {
        Api.clearToken();
        this.reset();
        toast('登录已过期，请重新登录');
        render();
      } else {
        this.setStatus('offline', e.message || '网络不可用');
      }
    } finally {
      this._pushing = false;
      if (this._dirty) this.schedulePush();
    }
  },

  _showConflict() {
    const c = this._conflict || {};
    const at = c.updatedAt ? new Date(c.updatedAt).toLocaleString() : '未知时间';
    sheet(`
      <h3>云端有更新的数据</h3>
      <small class="hint">云端更新于 ${esc(at)}。请选择保留哪一份（不会自动覆盖）。</small>
      <div class="btnrow" style="margin-top:14px">
        <button class="btn ghost" data-act="sync-keep-local">保留本机</button>
        <button class="btn primary" data-act="sync-keep-cloud">用云端的</button>
      </div>`);
  },

  // 用户选择：用云端覆盖本机
  keepCloud() {
    const c = this._conflict;
    this._conflict = null;
    closeSheet();
    if (!c || !c.data) { this.init(); return; }
    this.rev = c.rev || 0;
    this.updatedAt = c.updatedAt || 0;
    Store.replaceState(c.data);
    Session.rec = { menu: false, ids: [], reasons: [], est: null, ctx: null, seen: [], people: 0, equivalents: 0, dirty: true, aiPending: false };
    Session.sel.dishIds = [];
    Session.lastMeal = null;
    this.setStatus('synced');
    toast('已采用云端数据 ☁️');
  },

  // 用户选择：用本机强制覆盖云端
  async keepLocal() {
    const c = this._conflict;
    this._conflict = null;
    closeSheet();
    await this.pushNow(c ? c.rev : this.rev);
  },

  _handleError(e) {
    if (e instanceof ApiError && e.status === 401) {
      Api.clearToken();
      this.reset();
      toast('登录已过期，请重新登录');
      return;
    }
    this.setStatus('offline', e.message || '网络不可用');
  },

  // 手动「立即同步」
  async syncNow() {
    if (!Api.loggedIn) { toast('请先登录云端账号'); return; }
    if (this._conflict) { this._showConflict(); return; }
    await this.pushNow(this.rev);
    if (this.status === 'synced') toast('已同步 ✅');
  },
};

// 断网立刻改状态。等下一次保存失败才改的话，设置页会继续显示「已同步」。
export function onBrowserOffline() {
  if (!Api.loggedIn || Sync._conflict) return;
  Sync.setStatus('offline');
}

// 网络恢复后自动补传。冲突还没选时不替用户上传。
export function onBrowserOnline() {
  if (Api.loggedIn && shouldAutoPush(Sync.status, !!Sync._conflict)) Sync.pushNow(Sync.rev);
}

window.addEventListener('offline', onBrowserOffline);
window.addEventListener('online', onBrowserOnline);
