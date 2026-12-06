/* ===== 状态与持久化：存粮 / 做饭账单 / 订单 / 设置 =====
 * 迁移铁律：只有在「本地完全没有数据」时才 seed 演示数据；
 * 有旧版本数据时逐字段补齐，绝不因为版本号不同就清空用户数据。
 */
import {
  INGREDIENTS, DISHES, DISH_BY_ID, SEED_PANTRY, DEFAULT_MEMBERS,
  mulberry32, pickDishes, makeMeal,
} from './data.js';
import { Session } from './session.js';
import { toast } from './ui.js';

const SCHEMA_VERSION = 6;
const KEY = 'ai_kitchen_v1';
const BROKEN_BACKUP_KEY = 'ai_kitchen_broken_backup';

function cloneState(st) {
  const next = typeof structuredClone === 'function'
    ? structuredClone(st)
    : JSON.parse(JSON.stringify(st));
  if (next && next.pantry && Object.getPrototypeOf(next.pantry) !== null) {
    next.pantry = Object.assign(Object.create(null), next.pantry);
  }
  if (next && next.accounts && Object.getPrototypeOf(next.accounts) !== null) {
    next.accounts = Object.assign(Object.create(null), next.accounts);
  }
  return next;
}

export const Store = {
  KEY,
  state: null,

  init() {
    let raw = null;
    try { raw = localStorage.getItem(KEY); } catch (e) { /* 隐私模式等 */ }

    if (!raw) {
      this.seed();
      return this.state;
    }

    let parsed = null;
    try { parsed = JSON.parse(raw); } catch (e) {
      // 数据损坏：先备份原串，再播种，避免用户数据无声消失
      try { localStorage.setItem(BROKEN_BACKUP_KEY, raw); } catch (_) { /* 忽略 */ }
      this.seed();
      return this.state;
    }

    this.state = this.migrate(parsed);
    this.persist();
    return this.state;
  },

  // 逐字段补齐（版本 1..5 都能安全升上来）
  migrate(st) {
    if (!st || typeof st !== 'object' || Array.isArray(st)) {
      this.seed();
      return this.state;
    }

    st.__v = Number(st.__v) || 1;

    if (!st.pantry || typeof st.pantry !== 'object') st.pantry = Object.create(null);
    else st.pantry = Object.assign(Object.create(null), st.pantry);
    if (!Array.isArray(st.meals)) st.meals = [];
    if (!Array.isArray(st.orders)) st.orders = [];
    if (!Array.isArray(st.aiDishes)) st.aiDishes = [];
    if (!Array.isArray(st.members) || !st.members.length) st.members = DEFAULT_MEMBERS();
    if (!st.settings || typeof st.settings !== 'object') st.settings = {};

    // 设置项默认值（新增开关不覆盖已有值）
    st.settings = Object.assign({
      kcalGoal: 2000, provider: 'demo', apiKey: '', model: '', theme: 'auto',
    }, st.settings);

    // v4 → v5：成员健康目标；周计划起始日
    st.members.forEach(m => { if (!m.goal) m.goal = 'balanced'; });
    if (!('weekPlan' in st)) st.weekPlan = null;
    // v5 → v6：账号与配额（老用户视为游客，注册后自动开始试用）
    if (!('account' in st)) st.account = null;
    if (!st.accounts || typeof st.accounts !== 'object') st.accounts = Object.create(null);
    // 兼容早期「账号即会话」的数据：把已登录账号补进账号簿
    if (st.account && st.account.email && st.account.pwdHash && !st.accounts[st.account.email]) {
      st.accounts[st.account.email] = { pwdHash: st.account.pwdHash, createdAt: st.account.createdAt || Date.now() };
    }
    if (!st.usage || typeof st.usage !== 'object') st.usage = { day: this.today(), aiPlan: 0, weekAI: 0 };
    if (st.weekPlan && !st.weekPlan.startDate) {
      const firstDay = st.weekPlan.days && st.weekPlan.days[0];
      st.weekPlan.startDate = (firstDay && firstDay.date) || this.today();
    }

    // 修复历史损坏：旧版本的周采购 bug 曾把 {qty,price} 对象写进存粮（导致 NaN）
    Object.keys(st.pantry).forEach(n => {
      const it = st.pantry[n];
      if (!it || typeof it !== 'object') { delete st.pantry[n]; return; }
      const q = Number(it.qty);
      it.qty = Number.isFinite(q) && q >= 0 ? q : 0;
      if (typeof it.expiry !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(it.expiry)) {
        it.expiry = this.today(7);
      }
    });

    // 记账结构兼容：早期记录可能缺 equivalents / saved
    st.meals.forEach(m => {
      if (!m.dishes) m.dishes = [];
      if (!m.names) m.names = [];
      if (!Number.isFinite(m.homeCost)) m.homeCost = 0;
      if (!Number.isFinite(m.takeout)) m.takeout = 0;
      if (!Number.isFinite(m.saved)) m.saved = Math.max(0, m.takeout - m.homeCost);
    });

    if (!Number.isFinite(st.updatedAt)) st.updatedAt = 0;
    if (typeof st.demoSeed !== 'boolean') st.demoSeed = false;   // 云端/导入数据默认不是示例
    st.__v = SCHEMA_VERSION;
    return st;
  },

  // ---------- 持久化 ----------
  save() {
    if (this._batching) { this._dirty = true; return true; }   // 事务中：只标脏，结尾统一落盘
    this.state.updatedAt = Date.now();                         // 本地最后修改时间（同步冲突判定用）
    const ok = this.persist();
    if (Session.rec) Session.rec.dirty = true;    // 数据变化 → 推荐需重算
    Session.dataVersion += 1;                      // 缓存失效
    return ok;
  },

  // 校验导入的备份文件；返回 {ok, msg, summary}
  validateBackup(obj) {
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return { ok: false, msg: '不是有效的备份文件' };
    if (!Number.isFinite(Number(obj.__v))) return { ok: false, msg: '缺少数据版本号，可能不是 AI小灶 的备份' };
    if (obj.pantry && typeof obj.pantry !== 'object') return { ok: false, msg: '存粮数据格式错误' };
    if (obj.meals && !Array.isArray(obj.meals)) return { ok: false, msg: '账单数据格式错误' };
    return {
      ok: true,
      summary: {
        meals: Array.isArray(obj.meals) ? obj.meals.length : 0,
        pantry: obj.pantry ? Object.keys(obj.pantry).length : 0,
        members: Array.isArray(obj.members) ? obj.members.length : 0,
        version: Number(obj.__v),
      },
    };
  },

  // 上传云端的副本：去掉本机密码簿和模型 Key。本机 localStorage 仍保留它们。
  syncPayload() {
    let data;
    try { data = JSON.parse(JSON.stringify(this.state)); }
    catch (e) { return {}; }
    delete data.accounts;
    if (data.account && typeof data.account === 'object') delete data.account.pwdHash;
    if (data.settings && typeof data.settings === 'object') delete data.settings.apiKey;
    return data;
  },

  // 用云端/导入数据整体替换本机状态（不触发回传，避免同步回环）
  // 远端快照里的密码哈希和 Key 一律丢掉，本机这两项保持不动。
  replaceState(next) {
    const prevAccounts = this.state && this.state.accounts;
    const prevKey = this.state && this.state.settings && this.state.settings.apiKey;
    let incoming = next;
    if (next && typeof next === 'object') {
      try { incoming = JSON.parse(JSON.stringify(next)); }
      catch (e) { incoming = next; }
      if (incoming && typeof incoming === 'object') {
        delete incoming.accounts;
        if (incoming.account && typeof incoming.account === 'object') delete incoming.account.pwdHash;
        if (incoming.settings && typeof incoming.settings === 'object') delete incoming.settings.apiKey;
      }
    }
    this.state = this.migrate(incoming);
    if (prevAccounts && this.state) this.state.accounts = prevAccounts;
    if (prevKey && this.state && this.state.settings) this.state.settings.apiKey = prevKey;
    // 替换后通过钩子重建派生索引（AI 菜注册等）并清理界面缓存
    if (typeof this.onReplace === 'function') this.onReplace();
    this._suppressSync = true;
    try { this.persist({ force: true }); } finally { this._suppressSync = false; }
    Session.dataVersion += 1;
    if (Session.rec) Session.rec.dirty = true;
    return this.state;
  },

  // 批量修改（扣库存/入库多件）只落盘一次。中途抛错就回到进入前的状态，不留下半成品。
  // 已经在批量里时直接执行，避免内层提前落盘、外层失败后磁盘和内存对不上。
  batch(fn) {
    if (this._batching) {
      fn();
      return true;
    }
    const snapshot = cloneState(this.state);
    this._batching = true;
    try {
      fn();
    } catch (err) {
      this.state = snapshot;
      throw err;
    } finally {
      this._batching = false;
    }
    this._dirty = false;
    return this.save();
  },

  persist(opts) {
    const force = opts && opts.force;
    try {
      // 另一个标签已经写入更新的快照时，这次保存让位，避免旧标签把新数据盖掉
      if (!force) {
        const raw = localStorage.getItem(KEY);
        if (raw) {
          const cur = JSON.parse(raw);
          const theirs = Number(cur && cur.updatedAt) || 0;
          const mine = Number(this.state && this.state.updatedAt) || 0;
          if (cur && typeof cur === 'object' && !Array.isArray(cur) && theirs > mine) {
            this.state = this.migrate(cur);
            toast('另一个标签刚保存了更新的数据，这次修改已让位。');
            return false;
          }
        }
      }
      this.prune();
      localStorage.setItem(KEY, JSON.stringify(this.state));
      if (!this._suppressSync && typeof this.onPersist === 'function') this.onPersist();
      return true;
    } catch (e) {
      // 配额溢出：提示用户导出并清理，而不是静默失败
      toast('本地存储空间不足，本次修改可能未保存。请在「我的 → 导出数据」备份后重置。');
      return false;
    }
  },

  // 控制体积：账单保留 730 天；AI 菜最多 120 道（在用/历史用过的除外）
  prune() {
    const st = this.state;
    if (!st) return;
    const cutoff = Date.now() - 730 * 86400000;
    if (Array.isArray(st.meals) && st.meals.length > 200) {
      st.meals = st.meals.filter(m => new Date(m.ts).getTime() >= cutoff);
    }
    if (Array.isArray(st.aiDishes) && st.aiDishes.length > 120) {
      const keepIds = new Set();
      (st.meals || []).forEach(m => (m.dishes || []).forEach(id => keepIds.add(id)));
      (st.weekPlan && st.weekPlan.days || []).forEach(day =>
        Object.values(day.meals || {}).forEach(s => (s.dishIds || []).forEach(id => keepIds.add(id))));
      const sorted = st.aiDishes.slice().sort((a, b) => (b.created || 0) - (a.created || 0));
      const kept = sorted.filter((d, i) => i < 120 || keepIds.has(d.id));
      st.aiDishes = kept;
    }
  },

  // ---------- 日期工具 ----------
  today(offsetDays = 0) {
    const d = new Date();
    d.setDate(d.getDate() + offsetDays);
    const p = n => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  },
  monthDay(dayOfMonth) {   // 本月某天（正午，避免时区偏移）
    const n = new Date();
    return new Date(n.getFullYear(), n.getMonth(), dayOfMonth, 12).toISOString();
  },

  // 把过期计划滚动到「今天起的 7 天」：保留今天及以后的餐，补空天
  rollWeekPlan() {
    const p = this.state.weekPlan;
    if (!p || !Array.isArray(p.days)) return null;
    const byDate = {};
    p.days.forEach(d => { if (d.date >= this.today()) byDate[d.date] = d.meals || {}; });
    p.days = Array.from({ length: 7 }, (_, i) => {
      const date = this.today(i);
      return { date, meals: byDate[date] || {} };
    });
    p.startDate = this.today();
    p.purchased = false;
    this.save();
    return p;
  },

  // 周计划是否已过期（今天晚于计划最后一天）
  weekPlanExpired() {
    const p = this.state && this.state.weekPlan;
    if (!p || !p.days || !p.days.length) return false;
    const last = p.days[p.days.length - 1].date;
    return this.today() > last;
  },

  // ---------- 演示数据（仅在无本地数据时调用）----------
  seed() {
    // 清掉内存里残留的 AI 菜索引（AI 菜不进种子数据）
    Object.keys(DISH_BY_ID).filter(id => String(id).startsWith('ai')).forEach(id => delete DISH_BY_ID[id]);
    const rng = mulberry32(20261122);
    const pantry = Object.create(null);
    SEED_PANTRY.forEach(([name, qty, expDays]) => {
      pantry[name] = { qty, expiry: this.today(expDays), demo: true };   // 示例存粮
    });
    // 本月 1 号到昨天：随机生成做饭账单，让省钱页一打开就有数据
    const meals = [];
    const todayDate = new Date().getDate();
    for (let d = 1; d <= todayDate - 1; d++) {
      const r = rng();
      const count = r < 0.3 ? 0 : r < 0.8 ? 1 : 2;
      for (let m = 0; m < count; m++) {
        const people = 2 + Math.floor(rng() * 2);      // 2~3 人
        const nDish = 2 + Math.floor(rng() * 2);       // 2~3 菜
        meals.push(makeMeal(this.monthDay(d), pickDishes(rng, nDish), people));
      }
    }
    this.state = {
      __v: SCHEMA_VERSION,
      pantry,
      meals,
      orders: [],
      aiDishes: [],
      members: DEFAULT_MEMBERS(),
      weekPlan: null,
      demoSeed: true,          // 本机是示例数据开局（清空/首次真实记账后置 false）
      account: null,
      accounts: Object.create(null),
      usage: { day: this.today(), aiPlan: 0, weekAI: 0 },
      settings: { kcalGoal: 2000 },
    };
    this.persist();
    return this.state;
  },

  reset() {
    try { localStorage.removeItem(KEY); } catch (e) { /* 忽略 */ }
    this.seed();
    Session.dataVersion += 1;
    if (Session.rec) Session.rec.dirty = true;
  },

  // 仅清空示例数据：删除 demo 账单与 demo 存粮，保留账号/真实数据
  clearDemo() {
    const st = this.state;
    const beforeMeals = (st.meals || []).length;
    st.meals = (st.meals || []).filter(m => !m.demo);
    Object.keys(st.pantry).forEach(n => {
      if (st.pantry[n] && st.pantry[n].demo) delete st.pantry[n];
    });
    st.demoSeed = false;
    this.save();
    return { meals: beforeMeals - st.meals.length };
  },

  // ---------- 存粮操作 ----------
  // 拒绝原型污染键与超长名称（食材名来自用户输入/AI 识别）
  validName(name) {
    const n = String(name == null ? '' : name).trim();
    if (!n || n.length > 20) return null;
    if (['__proto__', 'constructor', 'prototype'].includes(n)) return null;
    return n;
  },
  addIngredient(name, qty, expiry, refreshExpiry = false) {
    const n = this.validName(name);
    if (!n || !Number.isFinite(qty) || qty <= 0) return false;
    const p = this.state.pantry;
    const exp = dateOr(expiry, this.today(7));
    if (p[n]) {
      p[n].qty += qty;                     // 已有则累加
      delete p[n].demo;                    // 用户补过货 → 不再是纯示例数据
      if (refreshExpiry) p[n].expiry = exp;   // 补货时刷新到期日
    } else {
      p[n] = { qty, expiry: exp };
    }
    this.save();
    return true;
  },
  setIngredient(name, qty, expiry) {
    const n = this.validName(name);
    if (!n || !Number.isFinite(qty) || qty < 0) return false;
    this.state.pantry[n] = { qty, expiry: dateOr(expiry, this.today(7)) };
    this.save();
    return true;
  },
  removeIngredient(name) {
    delete this.state.pantry[name];
    this.save();
  },
  // 删除记账时按快照回补库存
  restoreUsed(list) {
    if (!Array.isArray(list) || !list.length) return;
    this.batch(() => {
      list.forEach(({ name, qty, expiry }) => {
        const n = this.validName(name);
        if (!n || !Number.isFinite(qty) || qty <= 0) return;
        const p = this.state.pantry[n];
        const exp = dateOr(expiry, '');
        if (!p) this.state.pantry[n] = { qty, expiry: exp || this.today(7) };
        else { p.qty += qty; if (exp) p.expiry = exp; }
      });
    });
  },

  // 返回实际扣掉的数量。库存不足只扣到 0；负数、NaN 或缺货返回 0，不把库存改成 NaN 或倒加。
  deduct(name, qty) {
    const it = this.state.pantry[name];
    if (!it || !Number.isFinite(qty) || qty <= 0) return 0;
    const before = Number(it.qty);
    const have = Number.isFinite(before) && before > 0 ? before : 0;
    const take = Math.min(have, qty);
    it.qty = have - take;
    this.save();
    return take;
  },
};

function dateOr(expiry, fallback) {
  return typeof expiry === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(expiry) ? expiry : fallback;
}

// ---------- 依赖 Store 的派生工具（放这里避免 data ↔ store 循环引用）----------
export function daysTo(dateStr) {
  return Math.round((new Date(dateStr + 'T12:00:00') - new Date(Store.today() + 'T12:00:00')) / 86400000);
}

export function expiringNames(days = 3) {
  return Object.entries(Store.state.pantry)
    .filter(([n, p]) => !(INGREDIENTS[n] && INGREDIENTS[n].staple) && p.qty > 0.001 && daysTo(p.expiry) <= days)
    .map(([n]) => n);
}

// 全部可用菜品 = 预设菜谱 + 大模型创作的菜（已注册的）
export function allDishes() {
  const ai = (Store.state && Store.state.aiDishes) || [];
  return DISHES.concat(ai);
}
