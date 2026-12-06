/* 核心逻辑自动化测试（ESM，node 直跑）：node test/run.mjs
 * 覆盖：数据迁移/用量缺货打分/健康目标/忌口/菜品校验/周计划/CookJob/消毒/缓存形状
 */
import assert from 'node:assert';

// ---------- 浏览器环境 shim（必须在 import 业务模块前设置）----------
const storage = Object.create(null);
globalThis.localStorage = {
  getItem: k => (k in storage ? storage[k] : null),
  setItem: (k, v) => { storage[k] = String(v); },
  removeItem: k => { delete storage[k]; },
};
globalThis.document = {
  getElementById: () => null,
  querySelector: () => null,
  querySelectorAll: () => [],
  addEventListener: () => {},
  createElement: () => ({
    getContext: () => ({ drawImage() {}, fillRect() {}, toDataURL() { return ''; } }),
    style: {},
  }),
  body: { innerHTML: '' },
};
Object.defineProperty(globalThis, 'navigator', { value: {}, configurable: true });
globalThis.addEventListener = () => {};
globalThis.window = globalThis;
globalThis.speechSynthesis = { cancel() {}, speak() {} };
globalThis.SpeechSynthesisUtterance = function (t) { this.text = t; };
globalThis.fetch = () => Promise.reject(new Error('no network in tests'));

// ---------- 加载业务模块 ----------
const { Store, daysTo, expiringNames, allDishes } = await import('../js/store.js');
const { Session } = await import('../js/session.js');
const {
  INGREDIENTS, DISHES, DISH_BY_ID, GOAL_TEMPLATES, estimateMeal, MOCK_ORDERS,
} = await import('../js/data.js');
// 模块内未解析的标识符会回退到 globalThis，这里补上绑定以便测试真实函数。
const { esc, fmtMoney, fmtQty, monthKey, calendarParts } = await import('../js/utils.js');
const { buildFamilyFilter, memberPlateHTML, menuTemplates, selHeadcount, selEquivalents, filterByGoals } = await import('../js/family.js');
const { usagePerDay, tasteProfileTop, weekShoppingList, failedMeals, dishMissing } = await import('../js/analysis.js');
const {
  scoreMenu, recommendMenu, recommendCore, planWeekRules, swapRecDish, buildRecCtx,
} = await import('../js/rec.js');
const { AI } = await import('../js/ai.js');
const { ROBOT, dispatchResult } = await import('../js/robot.js');
const Market = await import('../js/market.js');
const Entitle = await import('../js/entitle.js');
const SyncPolicy = await import('../js/sync-policy.js');
const { Sync, onBrowserOffline } = await import('../js/sync.js');
const { Api } = await import('../js/api.js');
const ShareCard = await import('../js/sharecard.js');
const Onboarding = await import('../js/onboarding.js');
const { icon, ICON_NAMES } = await import('../js/icons.js');
const { importPurchased, importRecognized, finishMeal } = await import('../js/actions.js');
const { vAuth } = await import('../js/views/auth.js');
const { manualExpiryValue } = await import('../js/views/sheets.js');
const { loginAccount } = await import('../js/account.js');

const CATS_LOCAL = ['荤菜', '素菜', '汤', '主食'];

// ---------- 断言工具 ----------
let pass = 0, fail = 0;
function ok(cond, name) {
  if (cond) { pass++; console.log('  ✅ ' + name); }
  else { fail++; console.log('  ❌ ' + name); }
}
const eq = (a, b, name) => ok(a === b, `${name}（${a} === ${b}）`);
const section = name => console.log('\n▶ ' + name);

// ---------- 初始化 ----------
section('数据初始化与迁移');
Store.init();
Session.sel.memberIds = Store.state.members.map(m => m.id);
eq(Store.state.__v, 6, '数据版本 v6');
ok(Store.state.members.length >= 2, '默认成员存在');
ok(Object.keys(Store.state.pantry).length > 0, '存粮已播种');

// 迁移不丢数据：伪造 v3 旧数据（未来升级也不能清库）
storage['ai_kitchen_v1'] = JSON.stringify({
  __v: 3,
  pantry: { 土豆: { qty: 500, expiry: '2026-12-31' } },
  meals: [{ id: 'mX', ts: '2026-11-01T10:00:00.000Z', dishes: ['d01'], names: ['西红柿炒鸡蛋'], people: 2, homeCost: 10, takeout: 20, saved: 10 }],
  orders: [],
  settings: { kcalGoal: 2200, provider: 'demo' },
});
Store.init();
eq(Store.state.__v, 6, '旧数据升到 v6');
eq(Store.state.pantry['土豆'].qty, 500, '迁移后存粮保留');
eq(Store.state.meals.length, 1, '迁移后账单保留');
eq(Store.state.settings.kcalGoal, 2200, '迁移后设置保留');
ok(Array.isArray(Store.state.members) && Store.state.members.length >= 2, '缺成员时补齐默认成员');

// 损坏数据：备份原串再播种
storage['ai_kitchen_v1'] = '{broken json';
Store.init();
ok(storage['ai_kitchen_broken_backup'] === '{broken json', '损坏数据已备份');
eq(Store.state.__v, 6, '损坏后重新播种');

// 恢复演示数据供后续测试
Store.reset();
Session.sel.memberIds = Store.state.members.map(m => m.id);

// ---------- estimateMeal ----------
section('estimateMeal 用量/缺货/成本');
let est = estimateMeal(['d02'], 2, Store.state.pantry, 1);
eq(est.need['猪里脊'], 240, '用量 = 人份×菜谱量');
ok(est.macro.p > 0 && est.kcal > 0, '热量与蛋白已汇总');
eq(estimateMeal(['d02'], 1.6, Store.state.pantry, 1).need['猪里脊'], 192, '当量人数缩放');
eq(estimateMeal(['d02'], 2, Store.state.pantry, 1.25).need['猪里脊'], 300, '份量缩放');
est = estimateMeal(['d04'], 1, {}, 1);
ok(est.missing['豆腐'] >= INGREDIENTS['豆腐'].minBuy, '缺货按 minBuy 起售量取整');
ok(estimateMeal(['ghost', 'd01'], 1, {}).kcal > 0, '未知菜 id 防御不崩');

// ---------- 打分与健康目标 ----------
section('scoreMenu 健康目标与口味');
Store.state.members[0].goal = 'slim';
Store.state.members[1].goal = 'sugar';
Store.save();
const ctxHealth = buildRecCtx(2, 1, 2);
ok(ctxHealth.goals.has('slim') && ctxHealth.goals.has('sugar'), 'goals 集合来自成员画像');
const scoreSugarFree = scoreMenu(['d11', 'd05'], 2, ctxHealth);
const scoreWithSugar = scoreMenu(['d16', 'd10'], 2, ctxHealth);
ok(scoreSugarFree > scoreWithSugar, `减脂+控糖：无糖菜单(${scoreSugarFree}) 优于含糖菜单(${scoreWithSugar})`);
// 口味学习：给一道菜累计 3 次非演示记录 → 先验分应提高
Store.state.members.forEach(m => { m.goal = 'balanced'; });
Store.state.meals = [];
for (let i = 0; i < 3; i++) {
  Store.state.meals.push({ id: 'mt' + i, ts: new Date(Date.now() - (20 + i) * 86400000).toISOString(), dishes: ['d02'], names: ['青椒肉丝'], people: 2, homeCost: 1, takeout: 2, saved: 1 });
}
Store.save();
const ctxTaste = buildRecCtx(2, 1, 2);
ok((ctxTaste.cookedCount['d02'] || 0) === 3, '口味画像统计常做次数');

// ---------- 家庭过滤 ----------
section('家庭过滤与当量');
const fam = buildFamilyFilter(['mem1', 'mem2']);
ok(fam.members.length === 2, 'buildFamilyFilter 返回所选成员');
Store.state.members[1].dislikes = ['虾'];
ok(buildFamilyFilter(['mem2']).dislikes.has('虾'), '忌口并集进入过滤');
Store.state.members[1].noSpicy = true;
ok(buildFamilyFilter(['mem2']).noSpicy, '不吃辣合并');
Store.state.members[1].noSpicy = false;
Store.state.members[1].dislikes = [];
Store.save();
eq(selHeadcount(), Session.sel.memberIds.length + Session.sel.guests, '人头数口径');

// ---------- 菜品校验 ----------
section('normalizeDish 校验与消毒');
const good = AI.normalizeDish({
  name: '测试菜', cat: '荤菜', method: '炒', proteinType: '虾',
  ingredients: [{ name: '虾', qty: 100, unit: 'g' }, { name: '蒜', qty: 2, unit: '个' }],
  steps: ['a', 'b'],
  robot: [{ action: 'stir', duration_s: 30 }, { action: 'laser', item: 'x' }],
});
ok(good && good.ing.length === 2, '合法食材保留');
eq(good.robotSteps.length, 1, '非法 robot 动作被过滤');
ok(!AI.normalizeDish({ name: '坏菜', ingredients: [{ name: '神秘食材', qty: 1, unit: 'g' }, { name: '外星菜', qty: 1, unit: 'g' }] }), '未知食材菜被拒绝');
ok(!AI.normalizeDish({ name: '少料菜', ingredients: [{ name: '虾', qty: 1, unit: 'g' }] }), '少于2种已知食材被拒绝');
const dirty = AI.normalizeDish({
  name: '<img src=x onerror=1>', ingredients: [{ name: '虾', qty: 1, unit: 'g' }, { name: '葱', qty: 1, unit: '个' }],
  steps: ['<script>x</script>'], robot: [{ action: 'add', with: ['</pre><img src=x onerror=1>', 'a'], items: ['<b>x</b>'] }],
});
ok(dirty && !/[<>"]/.test(dirty.name) && !/[<>]/.test(dirty.steps[0]), '菜名/步骤剥离尖括号');
ok(dirty && JSON.stringify(dirty.robotSteps).indexOf('<') === -1, 'with/items 白名单清洗');

// ---------- 消毒函数 ----------
section('HTML 转义');
eq(esc('<img src=x onerror=1>'), '&lt;img src=x onerror=1&gt;', '尖括号转义');
eq(esc('a"b\'c&d'), 'a&quot;b&#39;c&amp;d', '引号与 & 转义');
ok(!esc('<script>').includes('<'), 'script 标签被转义');

// ---------- 周采购形状（审计 #8）----------
section('周采购单形状');
Session.sel.memberIds = Store.state.members.map(m => m.id);
Store.state.weekPlan = planWeekRules(2, 2, 1, Session.sel.memberIds);
Store.state.weekPlan.startDate = Store.today();
Store.save();
const shop = weekShoppingList();
ok(Object.values(shop.missing).every(q => Number.isFinite(q) && q > 0), 'missing 全部是数字');
ok(Object.values(shop.prices).every(p => Number.isFinite(p)), 'prices 全部是数字');
ok(Number.isFinite(shop.buyCost), '合计金额是数字');
ok(failedMeals().length === 0, '规则周计划没有失败餐');

// ---------- 周计划 ----------
section('规则周计划');
const plan = planWeekRules(2, 2, 1, ['mem1', 'mem2']);
eq(plan.days.length, 7, '7 天');
const slots = plan.days.flatMap(d => Object.values(d.meals));
eq(slots.length, 14, '14 餐槽位');
ok(slots.every(s => s.source === 'rules'), '全部规则来源');
const cnt = {};
slots.flatMap(s => s.dishIds).forEach(id => { cnt[id] = (cnt[id] || 0) + 1; });
const maxRep = Math.max(...Object.values(cnt));
ok(maxRep <= 3, `同菜一周最多 3 次（实际 ${maxRep}）`);

// ---------- 推荐引擎 ----------
section('推荐引擎');
for (let p = 1; p <= 6; p++) {
  const tpl = menuTemplates(p);
  ok(tpl.length > 0 && tpl.every(t => t.every(c => CATS_LOCAL.includes(c))), `${p} 人菜单结构合法`);
}
const rec = recommendMenu(2, [], 2);
ok(rec.menu && rec.ids.length >= 2, '规则推荐返回菜单');
const before = rec.ids.slice();
Session.rec = rec;
const idx = 0;
const oldCat = DISH_BY_ID[before[idx]].cat;
swapRecDish(idx);
ok(Session.rec.ids.length === before.length, '换一道后菜数不变');
ok(DISH_BY_ID[Session.rec.ids[idx]] && DISH_BY_ID[Session.rec.ids[idx]].cat === oldCat, '换一道保持品类');
ok(new Set(Session.rec.ids).size === Session.rec.ids.length, '换一道后菜不重复');

// ---------- CookJob ----------
section('CookJob 工单');
const job = ROBOT.buildJob(['d02', 'd01'], 2);
eq(job.protocol, 'CookJob', '协议名');
ok(job.menu.every(m => m.mode === 'robot'), '有结构化步骤的菜标 robot');
ok(job.timeline.length > 0 && job.expected_duration_s > 0, '时间线与总时长');
ok(job.prep.some(p => p.staple === false), '备料清单含主料');

// ---------- 工具函数 ----------
section('工具函数');
eq(fmtMoney(12.34), '¥12.3', '金额格式');
eq(fmtQty(1200, 'g'), '1.2kg', '克转千克');
eq(fmtQty(2, '个'), '2个', '个数格式');
ok(daysTo(Store.today(3)) === 3, 'daysTo 计算');
ok(expiringNames(3).length >= 0, '临期食材可计算');
ok(allDishes().length >= DISHES.length, '全部菜品含预设');
ok(icon('house').includes('<svg') && icon('house').includes('aria-hidden="true"'), '图标输出为装饰性 SVG');
ok(ICON_NAMES.length >= 50 && ICON_NAMES.includes('chef-hat'), '图标库覆盖核心功能');
const mTheme = Store.migrate({ __v: 6, pantry: {}, meals: [], members: [], settings: {} });
eq(mTheme.settings.theme, 'auto', '旧数据补齐外观默认值');

// ---------- 规则引擎边界 ----------
section('规则引擎边界（人数与全忌口）');
Session.sel.guests = 0;
Session.sel.memberIds = Store.state.members.map(m => m.id);
[1, 3, 4, 6].forEach(n => {
  const r = recommendMenu(n, [], n);
  ok(r.menu === true, `${n} 人推荐返回 menu:true`);
  ok(Array.isArray(r.ids) && r.ids.length > 0, `${n} 人推荐菜品非空`);
});
const DISLIKE_ALL = ['虾', '鲈鱼', '猪肉', '牛肉', '羊肉卷', '鸡肉', '鸡腿', '鸡翅', '鸡蛋', '豆腐', '香菇', '金针菇'];
const savedDislikes = Store.state.members.map(m => ({ id: m.id, dislikes: (m.dislikes || []).slice() }));
Store.state.members.forEach(m => { m.dislikes = DISLIKE_ALL.slice(); });
Store.save();
let dislikeRec = null, dislikeThrew = false;
try { dislikeRec = recommendMenu(2, [], 2); } catch (e) { dislikeThrew = true; }
ok(!dislikeThrew, '全成员全忌口时 recommendMenu 不抛错');
ok(dislikeRec && Array.isArray(dislikeRec.ids), '全忌口时返回结构完整（可为空菜单）');
ok(!dislikeRec || !dislikeRec.menu || dislikeRec.ids.every(id =>
  !DISH_BY_ID[id].ing.some(([n]) => DISLIKE_ALL.includes(n))), '全忌口时菜单不含忌口食材');
savedDislikes.forEach(s => {
  const m = Store.state.members.find(x => x.id === s.id);
  if (m) m.dislikes = s.dislikes;
});
Store.save();

// ---------- 控糖硬过滤 ----------
section('控糖硬过滤');
const savedGoals = Store.state.members.map(m => ({ id: m.id, goal: m.goal }));
Store.state.members.forEach(m => { m.goal = 'sugar'; });
Store.save();
const sugarRec = recommendMenu(2, [], 2);
ok(sugarRec.menu === true && sugarRec.ids.length > 0, '控糖家庭仍能返回菜单');
sugarRec.ids.forEach(id => {
  const d = DISH_BY_ID[id];
  ok(d && !d.ing.some(([n]) => n === '糖' || n === '可乐'), `控糖菜单不含糖/可乐食材：${d ? d.name : id}`);
});
savedGoals.forEach(s => {
  const m = Store.state.members.find(x => x.id === s.id);
  if (m) m.goal = s.goal;
});
Store.save();

// ---------- 当量边界 ----------
section('当量人数边界');
const savedFactors = Store.state.members.map(m => ({ id: m.id, f: m.kcalFactor }));
const prevGuests = Session.sel.guests;
Session.sel.memberIds = Store.state.members.map(m => m.id);
Store.state.members.forEach(m => { m.kcalFactor = 0.01; });
const eqMin = selEquivalents();
ok(eqMin >= 0.5, `极小饭量当量不低于 0.5（${eqMin}）`);
eq(eqMin, 0.5, '极小饭量当量取下限 0.5');
Store.state.members.forEach((m, i) => { m.kcalFactor = i === 0 ? 1.2 : 0.9; });
Session.sel.guests = 6;
const factorSum = Store.state.members.reduce((s, m) => s + m.kcalFactor, 0);
eq(selEquivalents(), Math.round((factorSum + 6) * 10) / 10, '访客 6 人当量 = 成员系数和 + 6');
savedFactors.forEach(s => {
  const m = Store.state.members.find(x => x.id === s.id);
  if (m) m.kcalFactor = s.f;
});
Session.sel.guests = prevGuests;
Store.save();

// ---------- 周计划失败重试 ----------
section('周计划失败餐与重排');
const wpBackup = Store.state.weekPlan;
const wp = planWeekRules(2, 2, 1, Session.sel.memberIds);
wp.days.forEach(day => Object.values(day.meals).forEach(slot => {
  slot.dishIds = ['d02']; slot.source = 'rules';
}));
wp.days[2].meals.lunch = { dishIds: [], source: 'failed', status: 'planned' };
Store.state.weekPlan = wp;
const failed1 = failedMeals();
ok(failed1.length === 1, `failedMeals 只返回失败项（${failed1.length}）`);
ok(failed1[0] && failed1[0].di === 2 && failed1[0].meal === 'lunch', '失败项定位到第 3 天午餐');
wp.days.forEach(day => Object.values(day.meals).forEach(slot => {
  slot.dishIds = ['d02']; slot.source = 'rules';
}));
eq(failedMeals().length, 0, '全部餐次有菜后 failedMeals 为空');
eq(wp.days[2].meals.lunch.source, 'rules', '重排后失败标记被清除');
Store.state.weekPlan = wpBackup;

// ---------- 库存安全 ----------
section('存粮写入安全');
Store.addIngredient('__proto__', 1, '2026-12-01');
ok(typeof Store.state.pantry.__proto__ !== 'number', '__proto__ 未写入存粮');
ok(({}).qty === undefined, '原型未被污染');
const longName = 'x'.repeat(30);
Store.addIngredient(longName, 1, '2026-12-01');
ok(Store.state.pantry[longName] === undefined, '超长食材名被拒绝');
Store.addIngredient('测试食材', NaN, '2026-12-01');
ok(Store.state.pantry['测试食材'] === undefined, 'NaN 数量被拒绝');
Store.setIngredient('__proto__', 3, '2026-12-01');
ok(typeof Store.state.pantry.__proto__ !== 'number' && ({}).qty === undefined, 'setIngredient 拒绝原型键');
Store.setIngredient('土豆', 100, '2026-12-31');
Store.addIngredient('土豆', 50, '2027-01-01', true);
eq(Store.state.pantry['土豆'].qty, 150, '补货后数量累加');
eq(Store.state.pantry['土豆'].expiry, '2027-01-01', 'refreshExpiry=true 刷新生效期');
Store.addIngredient('土豆', 20, '2027-02-02', false);
eq(Store.state.pantry['土豆'].qty, 170, '不刷新时数量仍累加');
eq(Store.state.pantry['土豆'].expiry, '2027-01-01', 'refreshExpiry=false 保留旧效期');
Store.setIngredient('土豆', 800, Store.today(25));

// ---------- 迁移修复损坏数据 ----------
section('迁移修复损坏存粮');
storage['ai_kitchen_v1'] = JSON.stringify({
  __v: 4,
  pantry: {
    '土豆': { qty: NaN, expiry: 'bad' },
    '黄瓜': { qty: '400[object Object]', expiry: '2026-12-01' },
  },
  meals: [], members: [], settings: {},
});
Store.init();
eq(Store.state.__v, 6, '损坏存粮数据升到 v6');
const repairedNames = Object.keys(Store.state.pantry);
eq(repairedNames.length, 2, '损坏存粮两项都保留');
repairedNames.forEach(n => {
  ok(Number.isFinite(Store.state.pantry[n].qty), `${n} qty 修复为有限数字`);
});
repairedNames.forEach(n => {
  ok(/^\d{4}-\d{2}-\d{2}$/.test(Store.state.pantry[n].expiry), `${n} expiry 修复为 YYYY-MM-DD`);
});
ok(Array.isArray(Store.state.members) && Store.state.members.length >= 2, '空成员列表补齐默认成员');
Store.reset();
Session.sel.memberIds = Store.state.members.map(m => m.id);
Session.sel.guests = 0;

// ---------- AI 文本 ----------
section('AI 文本与清洗');
const mem1 = Store.state.members.find(m => m.id === 'mem1');
const mem1Goal = mem1.goal;
mem1.goal = 'slim';
ok(AI.familyLine(buildFamilyFilter(['mem1'])).includes('目标：减脂'), '家庭画像包含「目标：减脂」');
mem1.goal = mem1Goal;
const cleanList = AI.sanitizeList(['<b>x</b>', 3, ['a', 'b']]);
ok(JSON.stringify(cleanList).indexOf('<') === -1, 'sanitizeList 结果不含尖括号');
ok(Array.isArray(cleanList[2]) && cleanList[2][0] === 'a' && cleanList[2][1] === 'b', 'sanitizeList 保留嵌套数组结构');
Store.save();

// ---------- CookJob 当量 ----------
section('CookJob 当量缩放');
const jobEq = ROBOT.buildJob(['d02'], 1.6);
eq(jobEq.servings, 1.6, '工单 servings 等于当量');
const prepPork = jobEq.prep.find(p => p.name === '猪里脊');
ok(prepPork && Math.abs(prepPork.qty - 192) <= 0.2, `里脊备料约 192g（实际 ${prepPork ? prepPork.qty : '缺失'}）`);
ok(jobEq.prep.every(p => Number.isFinite(p.qty) && p.qty > 0), '备料数量全部为正数');

// ---------- 缓存正确性 ----------
section('派生存量缓存');
const usage1 = usagePerDay(14);
const usage2 = usagePerDay(14);
ok(usage1 === usage2, '连续两次 usagePerDay 返回同一对象引用');
Store.save();
const usage3 = usagePerDay(14);
ok(usage3 !== usage1, 'Store.save 后缓存版本失效返回新对象');
ok(Number.isFinite(usage3['猪里脊'] || 0), '新缓存内容结构有效');

// ---------- 回归锁：本轮修复 ----------
section('回归锁：本轮修复');
Session.sel.memberIds = ['mem1'];
Store.state.members[0].name = '<img src=x onerror=1>';
const plate = memberPlateHTML({ kcal: 500 });
ok(plate.indexOf('<img') === -1 && plate.indexOf('&lt;img') >= 0, '成员名在餐盘里被转义');
Store.state.members[0].name = '我';

const pantryFull = { 猪里脊: { qty: 200, expiry: Store.today(5) }, 青椒: { qty: 300, expiry: Store.today(5) } };
const dish = { ing: [['猪里脊', 120, 'g'], ['青椒', 100, 'g']] };
eq(dishMissing(dish, 1, pantryFull, 1), 0, '标准份：库存够');
eq(dishMissing(dish, 2, pantryFull, 1), 1, '两人份：里脊不够');
eq(dishMissing(dish, 1, pantryFull, 1.7), 1, '加量份：里脊不够（份量参与缺货）');

Store.state.members[1].goal = 'sugar';
const kept = filterByGoals(['d16', 'd05'], DISH_BY_ID, ['mem2']);
ok(!kept.includes('d16'), '控糖过滤剔除含糖菜');
ok(kept.includes('d05'), '非含糖菜保留');
Store.state.members[1].goal = 'balanced';

let strictThrew = false;
try { await AI.recognize('data:image/jpeg;base64,AA==', {}, { noMockFallback: true }); }
catch (e) { strictThrew = true; }
ok(strictThrew, '无 AI 时快速模式识别硬失败');

const vBefore = Session.dataVersion;
Store.batch(() => { Store.deduct('盐', 1); Store.deduct('糖', 1); Store.deduct('醋', 1); });
eq(Session.dataVersion, vBefore + 1, '批量操作只触发一次保存');

const bad = AI.enrich('测试', -5, 2, 99999, 'g');
ok(bad.qty > 0 && bad.shelf <= 730, '非法数量/保鲜期被钳制');


// ---------- 账号（邮箱注册，免费开放） ----------
section('账号与免费模式');
Entitle.logout();
Store.state.members = [{ id: 'a', name: '我', emoji: '🧑', kcalFactor: 1, noSpicy: false, dislikes: [], goal: 'balanced' }];
Store.save();
eq(Entitle.accountStatus().status, 'guest', '未注册 = 游客');
ok(Entitle.FREE_MODE === true, '当前为免费开放模式');
ok(Entitle.check('aiPlan').ok, '免费期：游客也可用 AI 排菜');
ok(Entitle.check('weekAI').ok, '免费期：周 AI 可用');
ok(Entitle.check('healthGoals').ok, '免费期：健康目标可用');

// 邮箱校验
ok(!Entitle.validEmail('abc'), '无效邮箱被拒绝');
ok(Entitle.validEmail('a@b.co'), '有效邮箱通过');
let r = Entitle.register('bad-email', '123456');
ok(!r.ok, '注册拒绝非法邮箱');
r = Entitle.register('me@example.com', '123');
ok(!r.ok && /6/.test(r.msg), '注册拒绝过短密码');

// 注册成功
r = Entitle.register('Me@Example.com', 'secret123');
ok(r.ok, '邮箱注册成功');
eq(Store.state.account.email, 'me@example.com', '邮箱统一小写存储');
eq(Entitle.accountStatus().status, 'free', '注册后状态 = 免费版');
eq(Entitle.accountStatus().label, '免费版', '状态标签为免费版');
const bookEntry = Store.state.accounts[Store.state.account.email];
ok(!!bookEntry && !!bookEntry.pwdHash && bookEntry.pwdHash !== 'secret123', '密码以哈希存在账号簿（非明文）');

// 免费期不限次
let used = 0;
for (let i = 0; i < 50; i++) if (Entitle.consume('aiPlan')) used++;
eq(used, 50, '免费期 AI 排菜不限次');
ok(Entitle.consume('weekAI') && Entitle.consume('weekAI'), '免费期周 AI 不限次');

// 成员上限仍有合理上限 8
Store.state.members = Array.from({ length: 8 }, (_, i) => ({ id: 'm' + i, name: '成员' + i, emoji: '🧑', kcalFactor: 1, noSpicy: false, dislikes: [], goal: 'balanced' }));
ok(!Entitle.check('extraMembers').ok, '免费期成员上限 8（防止误建）');

// 登录校验
ok(!Entitle.login('me@example.com', 'wrongpwd').ok, '密码错误无法登录');
ok(Entitle.login('ME@example.com', 'secret123').ok, '邮箱大小写不敏感，正确密码可登录');
ok(!Entitle.login('other@example.com', 'secret123').ok, '未注册邮箱无法登录');
ok(!Entitle.register('me@example.com', 'another123').ok, '同一邮箱不能重复注册');

// 打码与退出
ok(Entitle.maskEmail('me@example.com').indexOf('***') >= 0, '邮箱打码显示');
Entitle.logout();
eq(Entitle.accountStatus().status, 'guest', '退出登录回到游客');
ok(Entitle.login('me@example.com', 'secret123').ok, '退出后可用原邮箱密码登录');
ok(Store.state.account && Store.state.account.email === 'me@example.com', '登录后恢复会话');
ok(!Entitle.login('me@example.com', 'badpass').ok, '登录后错误密码仍被拒绝');
Entitle.logout();
ok(Entitle.check('aiPlan').ok, '免费期退出后仍可用（游客体验）');


// ---------- 同步决策（纯函数） ----------
section('云同步决策');
ok(SyncPolicy.decideDirection({ rev: 0, updatedAt: 0, data: null }, 123) === 'push', '云端为空 → 上传本机');
ok(SyncPolicy.decideDirection({ rev: 3, updatedAt: 5000, data: { a: 1 } }, 0) === 'pull', '本机无数据 → 拉取云端');
ok(SyncPolicy.decideDirection({ rev: 3, updatedAt: 9000, data: { a: 1 } }, 5000) === 'pull', '云端更新 → 拉取云端');
ok(SyncPolicy.decideDirection({ rev: 3, updatedAt: 1000, data: { a: 1 } }, 5000) === 'push', '本机更新 → 上传本机');
ok(SyncPolicy.decideDirection({ rev: 3, updatedAt: 5000, data: { a: 1 } }, 5000) === 'pull', '时间相同 → 以云端为准');
ok(SyncPolicy.conflictAction('cloud') === 'pull' && SyncPolicy.conflictAction('local') === 'push', '冲突选择映射正确');
ok(SyncPolicy.syncLabel('synced') === '已同步' && SyncPolicy.syncLabel('offline').includes('离线'), '同步状态文案');
ok(SyncPolicy.shouldAutoPush('offline', false) === true, '离线恢复后可以补传');
ok(SyncPolicy.shouldAutoPush('error', true) === false, '409 还没选择时不自动上传');
ok(SyncPolicy.shouldAutoPush('syncing', false) === false, '上一包还在飞时不重复上传');
Api.setToken('offline-probe');
Session.sync = { status: 'synced', rev: 1, updatedAt: 1, error: '' };
onBrowserOffline();
eq(Session.sync.status, 'offline', '登录后断网立刻变成离线，不用等下一次保存失败');
Session.sync.status = 'error';
Sync._conflict = { rev: 2 };
onBrowserOffline();
eq(Session.sync.status, 'error', '409 还没选择时，断网不把状态改掉');
Sync._conflict = null;
Api.clearToken();
Session.sync.status = 'synced';
onBrowserOffline();
eq(Session.sync.status, 'synced', '未登录时断网不改云同步状态');
eq(SyncPolicy.syncLabel('error'), '待你选择', '冲突还没选时不叫同步失败');


// ---------- 周计划延续 / 示例清除 / 库存回补 ----------
section('周计划与库存一致性');
Store.state.weekPlan = {
  createdAt: new Date().toISOString(), startDate: Store.today(-2), source: 'rules',
  headcount: 2, equivalents: 2, portion: 1, purchased: true,
  days: Array.from({ length: 5 }, (_, i) => ({
    date: Store.today(i - 2),
    meals: { lunch: { dishIds: ['d01'], source: 'rules', status: Store.today(i - 2) === Store.today() ? 'done' : 'planned' }, dinner: { dishIds: [], source: 'rules', status: 'planned' } },
  })),
};
Store.save();
const rolled = Store.rollWeekPlan();
eq(rolled.days.length, 7, '延续后正好 7 天');
eq(rolled.days[0].date, Store.today(), '第一天是今天');
eq(rolled.days[6].date, Store.today(6), '最后一天是今天+6');
ok(rolled.days.every(d => d.date >= Store.today()), '不保留过去的日期');
eq(rolled.days[0].meals.lunch.status, 'done', '今天的已做状态被保留');
eq(rolled.startDate, Store.today(), 'startDate 更新');
eq(rolled.purchased, false, '延续后采购状态重置');

// 示例数据清除：只删 demo，保留账号与真实数据
Store.reset();
Store.state.account = { email: 'keep@example.com', cloud: true };
Store.state.pantry['我的真实食材'] = { qty: 100, expiry: Store.today(5) };
Store.save();
const hadDemo = Store.state.meals.filter(m => m.demo).length;
ok(hadDemo > 0, '种子账单带 demo 标记');
const removed = Store.clearDemo();
ok(removed.meals === hadDemo, '示例账单被清除');
eq(Store.state.meals.length, 0, '真实账单保留（此处为 0）');
ok(!!Store.state.account, '清示例不影响账号');
ok(!!Store.state.pantry['我的真实食材'], '真实食材保留');
ok(!Object.values(Store.state.pantry).some(p => p.demo), '示例存粮被清除');

// 删除记账回补库存
Store.state.pantry['回补测试'] = { qty: 100, expiry: Store.today(5) };
Store.save();
Store.batch(() => { Store.deduct('回补测试', 40); });
eq(Store.state.pantry['回补测试'].qty, 60, '扣减后剩 60');
Store.restoreUsed([{ name: '回补测试', qty: 40, expiry: Store.today(5) }]);
eq(Store.state.pantry['回补测试'].qty, 100, '删除记账后回补到 100');


// ---------- 周采购只算未来未做的餐 ----------
section('周采购口径');
Store.state.pantry = Object.create(null);
Store.state.weekPlan = {
  createdAt: new Date().toISOString(), startDate: Store.today(), source: 'rules',
  headcount: 2, equivalents: 2, portion: 1, purchased: false,
  days: [
    { date: Store.today(-1), meals: { lunch: { dishIds: ['d01'], source: 'rules', status: 'planned' }, dinner: { dishIds: ['d01'], source: 'rules', status: 'planned' } } },
    { date: Store.today(), meals: { lunch: { dishIds: ['d01'], source: 'rules', status: 'done' }, dinner: { dishIds: ['d01'], source: 'rules', status: 'skipped' } } },
    { date: Store.today(1), meals: { lunch: { dishIds: ['d01'], source: 'rules', status: 'planned' }, dinner: { dishIds: [], source: 'rules', status: 'planned' } } },
  ],
};
Store.save();
const shop2 = weekShoppingList();
// 只有今天+1 的午餐需要采购：西红柿 2个×2当量=4
ok(!shop2.need['西红柿'] || Math.abs(shop2.need['西红柿'] - 4) < 0.01, `只统计未来未做餐（西红柿 ${shop2.need['西红柿']}）`);
ok((shop2.need['鸡蛋'] || 0) > 0 && Math.abs(shop2.need['鸡蛋'] - 6) < 0.01, '用量按当量 2 计');


// ---------- 导入文件校验 ----------
section('导入备份校验');
ok(!Store.validateBackup(null).ok, '拒绝 null');
ok(!Store.validateBackup([1, 2]).ok, '拒绝数组');
ok(!Store.validateBackup({ pantry: {} }).ok, '拒绝缺版本号');
ok(!Store.validateBackup({ __v: 6, meals: {} }).ok, '拒绝 meals 非数组');
const vb = Store.validateBackup({ __v: 6, pantry: { 土豆: { qty: 1, expiry: '2026-12-01' } }, meals: [{ id: 'x' }], members: [] });
ok(vb.ok && vb.summary.pantry === 1 && vb.summary.meals === 1, '合法备份返回摘要');


// ---------- 迁移边界（曾会崩溃） ----------
section('迁移健壮性');
const mNull = Store.migrate(null);
ok(mNull && typeof mNull === 'object' && mNull.pantry && Array.isArray(mNull.meals), 'migrate(null) 返回可用状态');
const mArr = Store.migrate([1, 2, 3]);
ok(mArr && typeof mArr === 'object' && !Array.isArray(mArr) && mArr.pantry, 'migrate(数组) 不崩溃');
const mBad = Store.migrate({ __v: 'x', pantry: 'oops', meals: 'oops', members: 'oops' });
ok(mBad && typeof mBad.pantry === 'object' && Array.isArray(mBad.meals) && Array.isArray(mBad.members), '字段类型错误被兜底');
ok(Store.validateBackup(Store.state).ok, '当前状态本身是合法备份');


// ---------- 分享卡数据 ----------
section('分享卡数据');
Store.reset();
Session.sel.memberIds = Store.state.members.map(m => m.id);
Session.sel.dishIds = ['d01', 'd02'];
Session.rec = { menu: true, source: 'rules', ids: ['d01', 'd02'], people: 2, equivalents: 2, est: estimateMeal(['d01', 'd02'], 2, Store.state.pantry, 1), reasons: [], ctx: null, seen: [], dirty: false };
const cardTonight = ShareCard.buildCardData('tonight');
ok(cardTonight.items.length === 2, '今晚卡包含两道菜');
ok(/¥|kcal/.test(cardTonight.highlight ? cardTonight.highlight.value : ''), '今晚卡有省下/热量高亮');
ok(!!cardTonight.dateStr, '今晚卡带日期');

// 月份卡：只算真实账单
Store.state.meals = [
  { id: 'r1', ts: new Date().toISOString(), dishes: ['d01'], names: ['西红柿炒鸡蛋'], people: 2, homeCost: 20, takeout: 40, saved: 20 },
  { id: 'd1', ts: new Date().toISOString(), dishes: ['d02'], names: ['青椒肉丝'], people: 2, homeCost: 30, takeout: 60, saved: 30, demo: true },
];
const cardMonth = ShareCard.buildCardData('month');
ok(cardMonth.demo !== true, '有真实账单时不标记为演示');
ok(cardMonth.items.some(i => String(i.right).includes('40')), '只统计真实账单的外食参考（不含 demo 的 60）');

Store.state.meals = Store.state.meals.filter(m => m.demo);
const cardDemo = ShareCard.buildCardData('month');
ok(cardDemo.demo === true, '全是演示账单时标记 demo');

// 周卡
Store.state.weekPlan = planWeekRules(2, 2, 1, Store.state.members.map(m => m.id));
const cardWeek = ShareCard.buildCardData('week');
ok(cardWeek.items.length > 0 && cardWeek.items.length <= 14, '周卡最多 14 行');
ok(/¥/.test(cardWeek.highlight.value), '周卡带采购金额');


// ---------- 引导提示 ----------
section('新手引导');
Store.state.onboarding = {};
ok(Onboarding.showTip('cook').includes('dismiss-tip'), '未读时返回提示条');
ok(Onboarding.showTip('cook').includes('tip-x'), '提示条带关闭按钮');
Onboarding.dismissTip('cook');
eq(Store.state.onboarding.cook, true, '关闭后写入已读状态');
eq(Onboarding.showTip('cook'), '', '已读后不再出现');
eq(Onboarding.showTip('unknown'), '', '未知页面不显示');
Onboarding.resetTips();
ok(Onboarding.showTip('cook').length > 0, '重置后可重新显示');
ok(Onboarding.TIP_DEFS.confirm && Onboarding.TIP_DEFS.week && Onboarding.TIP_DEFS.records, '四页文案均在');

// ---------- v1 纯函数：商超跳转 / 支付门禁 / 机器人结果 ----------
section('购物清单与权益');
const jump = Market.buildMarketJump('小象超市', [{ name: '西红柿', qty: 2, unit: '个' }], null);
ok(jump.officialApi === false && jump.configured === false && jump.h5 === '', '未配置时不生成跳转地址');
ok(jump.disclaimer.includes('没有公开'), '说明没有官方下单接口');
const jumped = Market.buildMarketJump('盒马', [{ name: '鸡蛋', qty: 6, unit: '个' }], {
  channels: [{ id: 'hema', h5: 'https://search.example/q={q}', miniProgramAppId: '', miniProgramPath: '' }],
});
ok(jumped.h5.startsWith('https://search.example/q=') && jumped.officialApi === false, '配置了模板才会替换搜索词');
const badJump = Market.buildMarketJump('小象超市', [{ name: '鸡蛋', qty: 1, unit: '个' }], {
  channels: [{ id: 'xiaoxiang', h5: 'javascript:alert(1)', miniProgramAppId: 'wx123', miniProgramPath: 'javascript:alert(1)' }],
});
ok(badJump.h5 === '' && badJump.configured === false && !badJump.miniProgram, '非网页地址不会当成搜索跳转');
const parsed = Market.parseOrderText('西红柿 2\n鸡蛋 6');
ok(parsed.ok && parsed.accepted.length === 2, '文本清单能解析');
const badOrder = Market.parseOrderText('{"items":[{"name":"<script>","qty":1}]}');
ok(!badOrder.ok || badOrder.accepted.length === 0, '非法食材名不会入库');
const cookJob = ROBOT.buildJob(['d01'], 2);
ok(cookJob.safety.requires_human_confirm === true, '工单默认要求人工确认');
eq(dispatchResult({ delivered: false, error: '未配置' }).delivered, false, '未送达不能说已下发');
ok(dispatchResult({ delivered: false, needsConfirm: true }).text.includes('没有收到') || dispatchResult({ delivered: false, needsConfirm: true, error: '设备还没有收到工单' }).delivered === false, '确认前结果不是已送达');
ok(!Entitle.activate('yearly').ok, '本地不能直接开通会员');
const payOff = Entitle.describePayment({ configured: false, reason: '缺少 ALIPAY_APP_ID' }, false);
ok(payOff.canCharge === false && payOff.text.includes('ALIPAY_APP_ID'), '关闭免费模式且没密钥时说明原因');
const payOn = Entitle.describePayment({ configured: true, sandbox: true }, false);
ok(payOn.canCharge === true && payOn.mode === 'alipay', '密钥齐全才允许去支付');
ok(Entitle.describePayment({ configured: true, sandbox: true }).canCharge === false, '默认免费模式不发起扣款');
ok(!Entitle.paidDecision('guest', 'aiPlan', { aiPlan: 0 }, 1).ok, '关闭免费后游客不能排菜');
ok(Entitle.paidDecision('member', 'weekAI', { weekAI: 3 }, 2).ok, '会员不受周配额限制');
ok(!Entitle.paidDecision('expired', 'healthGoals', {}, 1).ok, '试用结束后健康目标关闭');
Store.state.account = { email: 'pay@example.com', memberUntil: 0, plan: '' };
const applied = Entitle.applyServerEntitlement({ plan: 'monthly', planExpiresAt: Date.now() + 86400000, emailVerified: true });
ok(applied.ok && Store.state.account.plan === 'monthly' && Store.state.account.memberUntil > Date.now(), '服务器到期时间会写进账号');

// ---------- 云端快照不含本机秘密 ----------
section('快照脱敏与入库计数');
Store.state.accounts['keep@example.com'] = { pwdHash: 'localhash', createdAt: 1 };
Store.state.settings.apiKey = 'local-key';
const payload = Store.syncPayload();
ok(payload.accounts === undefined, '同步包不含账号簿');
ok(!payload.settings.apiKey, '同步包不含 apiKey');
ok(payload.pantry, '同步包仍含存粮');
eq(Store.state.settings.apiKey, 'local-key', '生成本地副本时不改本机 Key');
eq(Store.state.accounts['keep@example.com'].pwdHash, 'localhash', '生成本地副本时不改账号簿');
const beforeTomato = Store.state.pantry['西红柿'] ? Store.state.pantry['西红柿'].qty : 0;
const imported = importPurchased([
  { name: '__proto__', qty: 1 },
  { name: '西红柿', qty: 2 },
], '手动导入');
ok(imported.ok && imported.count === 1, '只计入真正写入的食材');
ok(Store.state.pantry['西红柿'].qty >= beforeTomato + 2, '合法食材已入库');
ok(Store.state.orders[0].items.length === 1 && Store.state.orders[0].items[0].name === '西红柿', '导入记录只保留成功项');
ok(!importPurchased([{ name: '__proto__', qty: 4 }], '手动导入').ok, '全部非法时不入库');
const recognized = importRecognized([
  { name: '__proto__', qty: 3, shelf: 4, chosen: true },
  { name: '鸡蛋', qty: 2, shelf: 14, chosen: false },
  { name: '土豆', qty: 1, shelf: 20, chosen: true },
]);
ok(recognized.ok && recognized.count === 1 && recognized.names[0] === '土豆', '识别入库只计入勾选且合法的食材');
ok(!importRecognized([{ name: 'constructor', qty: 1, chosen: true }]).ok, '识别结果全是非法名称时不算成功');
eq(manualExpiryValue('2026-12-31', false, '2027-01-05'), '2026-12-31', '不续期时日期框沿用已有到期日');
eq(manualExpiryValue('2026-12-31', true, '2027-01-05'), '2027-01-05', '勾选续期后日期框用新的估算日');
eq(manualExpiryValue('', false, '2027-01-05'), '2027-01-05', '新食材用估算到期日');
Session.auth = { email: 'a@b.c', password: 'secret', code: '', agreed: true, mode: 'register', err: '请先填写邮箱' };
ok(vAuth().includes('id="auth-agree" checked'), '报错后协议勾选还在');
Session.auth.agreed = false;
ok(!vAuth().includes('id="auth-agree" checked'), '用户取消勾选后不会自动勾上');
Store.replaceState({
  __v: 6,
  pantry: { '鸡蛋': { qty: 2, expiry: '2026-12-01' } },
  meals: [],
  accounts: { 'evil@example.com': { pwdHash: 'fromcloud' } },
  settings: { apiKey: 'stolen', kcalGoal: 1800 },
  account: { email: 'x@y.z', pwdHash: 'nope' },
});
eq(Store.state.accounts['keep@example.com'].pwdHash, 'localhash', '拉取云端后本机账号簿还在');
ok(!Store.state.accounts['evil@example.com'], '云端密码哈希不会落地');
eq(Store.state.settings.apiKey, 'local-key', '云端快照不能覆盖本机 Key');
ok(!Store.state.account.pwdHash, '账号对象上的哈希被去掉');
eq(Store.state.pantry['鸡蛋'].qty, 2, '业务数据仍然被云端快照替换');
const morning = new Date(2026, 11, 6, 7, 30);
eq(monthKey(morning.toISOString()), '2026-12', '早上的账单算在本地月份');
eq(calendarParts(morning.toISOString()).day, 6, '账单日用本地日');
eq(calendarParts(morning.toISOString()).label, '12/06', '账单日期显示本地月日');
eq(monthKey('2026-12-06'), '2026-12', '纯日期字符串保持字面月份');
Store.state.pantry['鸡蛋'] = { qty: 1, expiry: '2026-12-20' };
Store.save();
const newerTab = JSON.parse(storage['ai_kitchen_v1']);
newerTab.updatedAt = Date.now() + 60000;
newerTab.pantry['鸡蛋'] = { qty: 9, expiry: '2026-12-20' };
storage['ai_kitchen_v1'] = JSON.stringify(newerTab);
Store.state.pantry['鸡蛋'].qty = 2;
const yielded = Store.save();
eq(yielded, false, '发现更新的标签数据时这次保存让位');
eq(Store.state.pantry['鸡蛋'].qty, 9, '旧标签不覆盖更新的一份');

section('离线登录与批量回滚');
const stored = JSON.parse(storage['ai_kitchen_v1']);
stored.updatedAt = 1;
storage['ai_kitchen_v1'] = JSON.stringify(stored);
Entitle.register('off@example.com', 'rightpass');
Entitle.logout();
const wrongOffline = await loginAccount('off@example.com', 'wrongpass');
ok(!wrongOffline.ok && wrongOffline.msg === '服务器不可达，本机密码也不正确', '离线时本机密码错误要说明是密码');
const missingOffline = await loginAccount('nobody-off@example.com', 'whatever1');
ok(!missingOffline.ok && missingOffline.msg.includes('没有该账号'), '离线且本机无账号时说明没有登录记录');
const eggBefore = Store.state.pantry['鸡蛋'].qty;
let batchThrew = false;
try {
  Store.batch(() => {
    Store.addIngredient('鸡蛋', 5, '2026-12-31', true);
    throw new Error('boom');
  });
} catch (e) {
  batchThrew = e && e.message === 'boom';
}
ok(batchThrew, '批量写入中途失败会抛出');
eq(Store.state.pantry['鸡蛋'].qty, eggBefore, '失败的批量写入不改库存');
ok(Object.getPrototypeOf(Store.state.pantry) === null, '回滚后存粮仍不用对象原型');

section('库存只回补实际扣掉的量');
const snap = JSON.parse(storage['ai_kitchen_v1']);
snap.updatedAt = 1;
storage['ai_kitchen_v1'] = JSON.stringify(snap);
delete Store.state.pantry['生抽'];
Store.state.pantry['猪里脊'] = { qty: 20, expiry: Store.today(2) };
Session.sel.memberIds = [];
Session.sel.guests = 0;
Session.sel.portion = 1;
Session.sel.dishIds = [];
Session.weekCooking = null;
const mealsBeforeEmpty = Store.state.meals.length;
finishMeal();
eq(Store.state.meals.length, mealsBeforeEmpty, '没有选定菜品时不记账');
Session.sel.dishIds = ['d02'];
finishMeal();
const cooked = Store.state.meals[Store.state.meals.length - 1];
eq(Store.state.pantry['猪里脊'].qty, 0, '库存不足时里脊扣到 0');
const usedPork = cooked.used.find(u => u.name === '猪里脊');
ok(usedPork && Math.abs(usedPork.qty - 20) < 0.001, `记账只写实际扣掉的 20（${usedPork && usedPork.qty}）`);
ok(!cooked.used.some(u => u.name === '生抽'), '没有库存的生抽不会记成扣减');
Store.restoreUsed(cooked.used);
eq(Store.state.pantry['猪里脊'].qty, 20, '删除记账后回到扣减前，不会补成菜谱用量');
ok(!Store.state.pantry['生抽'], '没库存的调料不会在删除记账时被补出来');
Store.deduct('猪里脊', -5);
eq(Store.state.pantry['猪里脊'].qty, 20, '负数扣减不增加库存');
Store.deduct('猪里脊', Number.NaN);
eq(Store.state.pantry['猪里脊'].qty, 20, '非法数量不改库存');
Store.addIngredient('葱', 1, '昨天');
ok(/^\d{4}-\d{2}-\d{2}$/.test(Store.state.pantry['葱'].expiry), '入库日期不合法时改成可用日期');

const diskBeforeNest = storage['ai_kitchen_v1'];
const eggNest = Store.state.pantry['鸡蛋'].qty;
let nestThrew = false;
try {
  Store.batch(() => {
    Store.restoreUsed([{ name: '鸡蛋', qty: 4, expiry: Store.today(4) }]);
    throw new Error('abort');
  });
} catch (e) {
  nestThrew = e && e.message === 'abort';
}
ok(nestThrew, '嵌套批量失败时外层抛出');
eq(Store.state.pantry['鸡蛋'].qty, eggNest, '嵌套回补随外层一起撤销');
ok(storage['ai_kitchen_v1'] === diskBeforeNest, '内层回补没有提前写入本地');

Store.state.meals.push({ id: 'bad-ts', ts: 'not-a-date', dishes: ['d01'], demo: false });
let recStillOk = false;
try {
  const again = recommendMenu(2, [], 2);
  recStillOk = !!(again && again.menu && again.ids.length);
} catch (e) { recStillOk = false; }
ok(recStillOk, '坏时间戳的账单不打断推荐');

// ---------- 汇总 ----------
console.log(`\n========== ${pass} 通过 / ${fail} 失败 ==========`);
process.exit(fail ? 1 : 0);
