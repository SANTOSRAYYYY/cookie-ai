/* ===== AI 模块：食材识别 + 大模型排菜 =====
 * 只走本机 /api/chat。Key 与模型在服务端（apikey.txt / AI_PROVIDER），浏览器不保存、也不直连厂商。
 * 代理不可用时降级到 rec.js 的本地规则引擎，界面会标明当前模式。
 *  1) recognize：看图识别食材，同时按食材外观估算还能放几天（shelf_days）
 *  2) planMenu：把「存粮 + 历史菜单 + 偏好」交给大模型排今晚菜单，
 *     直接生成菜品（含每道菜的结构化烹饪步骤 = CookJob 词表），菜单不再局限于预设菜谱。
 */
import {
  INGREDIENTS, DEFAULT_SHELF, CATS, DISHES, DISH_BY_ID, RECOGNITION_SCENES,
  GOAL_TEMPLATES, estimateMeal,
} from './data.js';
import { Store, daysTo } from './store.js';
import { Session } from './session.js';
import { fmtQty, esc } from './utils.js';
import { buildFamilyFilter, selEquivalents, menuTemplates } from './family.js';
import { buildRecCtx, menuReasons, daysAgo, LUNCH_TEMPLATES } from './rec.js';
import { render, toast } from './ui.js';

const AI = {
  sceneIdx: 0,
  proxyReady: false,   // server.py 的 apikey.txt 是否已配置厂商 Key

  // 模型由平台统一提供（服务端 apikey.txt + 预设模型），用户无需也不能配置
  hasAI() {
    return !!this.proxyReady;
  },

  // 启动/保存设置后探测服务端 Key 状态（就绪后让推荐重算为真实 AI 菜单）
  refreshProxyStatus() {
    fetch('/api/status').then(r => r.json())
      .then(j => {
        const now = !!(j && j.ready);
        const became = now && !this.proxyReady;
        this.proxyReady = now;
        if (became) Session.rec.dirty = true;   // 服务端刚配好 Key → 让推荐重算
        render();
      })
      .catch(() => { this.proxyReady = false; });
  },

  // ---------- 底层：只请求本机代理（150s 超时，给推理模型留足思考时间）----------
  async chat(st, messages, useVision) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 150000);
    try {
      // 只走本地代理：Key 与模型都在服务端，浏览器不接触
      const res = await fetch('/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ messages, temperature: 0.8, max_tokens: 12000 }),
        signal: ctrl.signal,
      });
      if (!res.ok) {
        let detail = '';
        try { const j = await res.json(); detail = j.error || ''; } catch (e) { /* 保留空 */ }
        throw new Error(`HTTP ${res.status}${detail ? '：' + detail : ''}`);
      }
      const data = await res.json();
      return ((data.choices && data.choices[0] && data.choices[0].message.content) || '').trim();
    } finally {
      clearTimeout(timer);
    }
  },

  // 容错解析：剥掉 markdown 围栏、容忍尾逗号
  extractJSON(text) {
    const cleaned = String(text).replace(/```(?:json)?/gi, '');
    const m = cleaned.match(/[[{][\s\S]*[\]}]/);
    if (!m) throw new Error('未解析到 JSON');
    return JSON.parse(m[0].replace(/,\s*([}\]])/g, '$1'));
  },

  // ================= 一、食材识别 =================
  // opts.noMockFallback=true：在线失败时直接抛错（快速模式不能让假食材进库存）
  async recognize(dataURL, meta, opts = {}) {
    if (this.hasAI()) {
      try { return await this.recognizeReal(dataURL); }
      catch (e) {
        console.warn('在线识别失败：', e);
        if (opts.noMockFallback) throw e;
        toast('在线识别失败，已用演示模式');
      }
    }
    if (opts.noMockFallback) throw new Error('AI 识别暂不可用，请稍后重试');
    return this.mock(meta);
  },

  // 识别 + 按外观估算保鲜期（shelf_days）
  async recognizeReal(dataURL) {
    const prompt =
      '你是厨房食材识别助手。识别图中所有食材，并结合新鲜程度估算还能存放几天。' +
      '只输出 JSON 数组，不要任何其他文字：' +
      '[{"name":"食材中文名(尽量常见)","qty":估计数量,"unit":"个|根|g","shelf_days":还能存放的天数,"confidence":0到1}]。' +
      '数量规则：个/根/条类给出个数，散装食材给出克数；shelf_days 按外观新鲜度判断。';
    const text = await this.chat(Store.state.settings, [{ role:'user', content: [
      { type:'text', text: prompt },
      { type:'image_url', image_url: { url: dataURL } },
    ]}], true);
    const arr = this.extractJSON(text);
    return (Array.isArray(arr) ? arr : []).map(x =>
      this.enrich(x.name, Number(x.qty) || 300, Number(x.confidence) || 0.8, Number(x.shelf_days) || undefined, x.unit));
  },

  // 演示识别：对图片信息做稳定哈希 → 固定选一个场景
  mock(meta = {}) {
    let h = 0;
    const s = `${meta.size || 0}-${meta.name || ''}`;
    for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
    const scene = RECOGNITION_SCENES[h % RECOGNITION_SCENES.length];
    return scene.items.map(([name, qty, conf], i) =>
      this.enrich(name, qty, conf, undefined, undefined, h + i));
  },

  // “试试示例照片”按钮：轮换场景
  demoScene() {
    const scene = RECOGNITION_SCENES[this.sceneIdx++ % RECOGNITION_SCENES.length];
    return scene.items.map(([name, qty, conf]) => this.enrich(name, qty, conf));
  },

  // 把识别结果补全为完整条目：emoji/分类/单位/估算保鲜期
  enrich(name, qty, conf = 0.9, shelfDays, unit, seed) {
    const clean = String(name || '').replace(/[<>&"']/g, '').trim().slice(0, 20);
    const info = INGREDIENTS[clean] || { emoji:'🥘', cat:'其他', unit:'g', price:0.03, minBuy:300, shelf: undefined };
    let shelf = shelfDays || info.shelf || DEFAULT_SHELF[info.cat] || 7;
    if (seed !== undefined) shelf += (seed % 3) - 1;   // 演示模式给保鲜期一点自然浮动
    shelf = Math.min(730, Math.max(1, Math.round(shelf) || 7));
    const q = Number(qty);
    const qtySafe = Number.isFinite(q) && q > 0 ? Math.min(10000, q) : 300;
    return { name: clean, emoji: info.emoji, cat: info.cat,
      unit: (unit && /^[个根条gml包瓶L]{1,2}$/.test(unit)) ? unit : info.unit,
      qty: qtySafe, shelf, conf: Math.min(1, Math.max(0, Number(conf) || 0)) };
  },

  // ================= 二、大模型排菜（真 AI 想菜单）=================
  // 返回与 rec.js 同构的推荐对象；失败抛错由调用方降级到规则引擎
  async planMenu(headcount, opts = {}) {
    const st = Store.state;
    const settings = st.settings || {};
    const pantry = st.pantry;
    const equivalents = opts.equivalents || selEquivalents();
    const fam = buildFamilyFilter(opts.memberIds || Session.sel.memberIds);
    const familyLine = this.familyLine(fam);
    // —— 组装上下文 ——
    const stockLines = Object.entries(pantry)
      .filter(([n]) => INGREDIENTS[n] && !INGREDIENTS[n].staple)
      .map(([n, p]) => {
        const info = INGREDIENTS[n];
        const d = daysTo(p.expiry);
        return `${n}（${fmtQty(p.qty, info.unit)}${d <= 3 ? '，⚠️' + d + '天后过期，优先用' : ''}）`;
      }).join('、');
    const catalog = Object.entries(INGREDIENTS)
      .filter(([n, i]) => !i.staple)
      .map(([n, i]) => `${n}(${i.unit})`).join('、');
    const staples = Object.keys(INGREDIENTS).filter(n => INGREDIENTS[n].staple).join('、');
    // 最近吃过的菜（避免重复）
    const recent = st.meals.slice(-12).reverse().map(m => {
      const d = daysAgo(m.ts);
      return d <= 7 ? `${m.names.join('+')}（${d === 0 ? '今天' : d + '天前'}）` : null;
    }).filter(Boolean).slice(0, 8).join('；') || '暂无';

    const structure = menuTemplates(headcount)
      .map(t => `[${t.join('+')}]`).join(' 或 ');
    const goalLines = [];                                   // 成员健康目标 → 给大模型的健康指令
    if (fam.goals.has('slim')) goalLines.push('有减脂成员：多高蛋白菜（鸡胸/虾/蛋/豆腐），少油少糖，避免油炸和淀粉类');
    if (fam.goals.has('muscle')) goalLines.push('有增肌成员：每餐必有高蛋白主菜');
    if (fam.goals.has('sugar')) goalLines.push('有控糖成员：低碳水，不要放糖，主食减量');
    const prefs = [
      fam.noSpicy ? '所有菜不能辣' : (settings.noSpicy ? '所有菜不能辣' : '辣度随意'),
      settings.quickMode ? '总烹饪时长尽量控制在25分钟内' : '时长不限',
      ...goalLines,
      `每人本餐热量控制在600~800 kcal`,
    ].join('；');
    const avoid = (opts.avoidNames || []).length
      ? `\n另外这几道刚展示过，用户不想再要，避开：${opts.avoidNames.join('、')}` : '';

    const now = new Date();
    const weekday = ['周日','周一','周二','周三','周四','周五','周六'][now.getDay()];
    const season = [3,4,5].includes(now.getMonth()) ? '春' : [6,7,8].includes(now.getMonth()) ? '夏' : [9,10,11].includes(now.getMonth()) ? '秋' : '冬';
    const prompt =
`你是家庭晚餐规划师，为用户安排今晚的菜单。

【今天】${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')} ${weekday}（${season}季，${season === '冬' || season === '秋' ? '可多安排炖煮类热菜' : '可多安排清爽凉拌/清淡菜'}）
【人数】${headcount}人（家庭当量 ${equivalents} 人份；用量我们本地会按当量折算，你按1人份给即可）
【家庭成员】${familyLine}
${fam.dislikes.size ? `【忌口食材（任何菜都不能出现）】${[...fam.dislikes].join('、')}\n` : ''}【偏好】${prefs}
【冰箱存量】${stockLines || '空'}
【最近吃过的菜，避免重复】${recent}${avoid}
【可用食材目录（食材名必须一字不差地用它，单位也照括号里用）】${catalog}
【家里常备调料（可自由使用，不用出现在采购建议里）】${staples}

要求：
1. 优先消耗临期食材；用现有存粮能做的组合优先，需要补的食材越少越好
2. 菜品搭配要有变化：主蛋白种类和烹饪方式尽量不同，别全是炒猪肉
3. 用量按1人份给出；steps 是给家庭用户看的口语步骤；robot 是给炒菜机器人的结构化步骤（用词表里的 action）
4. takeout 为这道菜在餐馆的人均参考价（元）

robot 动作词表：add(投料,带item/amount)、heat(烧热,带power/duration_s)、stir(翻炒,带power/duration_s)、
simmer(焖煮,带power/duration_s)、blanch(焯水,带duration_s)、pan_fry(煎,带power/duration_s)、
reduce(收汁,带power/duration_s)、season(调味,带items:[["盐","2g"]])、remove_to(盛出,带item/to)、
marinate(腌制,带with)、plate(装盘)

只输出 JSON，不要任何其他文字：
{"dishes":[{"name":"菜名","emoji":"一个相关emoji","cat":"荤菜|素菜|汤|主食","method":"炒|炖|蒸|煮|拌|烧|煎|焯",
"proteinType":"猪肉|牛肉|羊肉|鸡肉|鱼|虾|蛋|豆腐|素","spicy":false,"time_min":20,"kcal":350,"protein":25,"carb":20,"fat":18,
"takeout":28,"ingredients":[{"name":"食材名","qty":150,"unit":"g"}],
"steps":["步骤1","步骤2","步骤3"],"robot":[{"action":"add","item":"食用油","amount":"15ml"},{"action":"heat","power":"high","duration_s":15}]}],
"reasons":["推荐理由1(如清冰箱/荤素搭配/热量适中)","理由2","理由3"]}`;

    const text = await this.chat(settings, [{ role:'user', content: prompt }], false);
    const data = this.extractJSON(text);
    const dishes = (data.dishes || []).map(r => this.normalizeDish(r)).filter(Boolean);
    if (!dishes.length) throw new Error('大模型没有返回有效菜品');

    const ids = this.registerDishes(dishes);
    const portion = Session.sel.portion || 1;
    const ctx = buildRecCtx(headcount, portion, equivalents);
    const est = estimateMeal(ids, equivalents, pantry, portion);
    const reasons = (Array.isArray(data.reasons) && data.reasons.length)
      ? data.reasons.slice(0, 4).map(r => esc(String(r)).slice(0, 60))
      : menuReasons(ids, headcount, est, ctx).map(r => esc(String(r)));
    return { menu: true, source: 'ai', ids, people: headcount, equivalents, est, reasons, ctx,
      seen: opts.seen || [], dirty: false };
  },

  // 家庭成员画像拼成一句话（prompt 与 UI 共用）
  familyLine(fam) {
    return (fam.members || []).map(m => {
      const bits = [];
      if (m.kcalFactor && m.kcalFactor !== 1) bits.push(`饭量系数${m.kcalFactor}`);
      if (m.noSpicy) bits.push('不吃辣');
      if (m.goal && m.goal !== 'balanced' && GOAL_TEMPLATES[m.goal]) bits.push('目标：' + GOAL_TEMPLATES[m.goal].label);
      if ((m.dislikes || []).length) bits.push(`忌口：${m.dislikes.join('、')}`);
      return `${m.emoji}${m.name}${bits.length ? '（' + bits.join('，') + '）' : ''}`;
    }).join('、') || '未设置';
  },

  // ================= 三、周计划：排某一天的午晚两餐 =================
  // 一天一次调用（7 天共 7 次）；返回 { lunch:[ids], dinner:[ids] }，失败抛错由调用方标记该天可重排
  async planWeekDay(dayIdx, opts = {}) {
    const headcount = opts.headcount || 2;
    const equivalents = opts.equivalents || headcount;
    const st = Store.state;
    const settings = st.settings || {};
    const pantry = st.pantry;
    const fam = buildFamilyFilter(opts.memberIds || []);
    const familyLine = this.familyLine(fam);

    const stockLines = Object.entries(pantry)
      .filter(([n]) => INGREDIENTS[n] && !INGREDIENTS[n].staple)
      .map(([n, p]) => {
        const info = INGREDIENTS[n];
        const d = daysTo(p.expiry);
        return `${n}（${fmtQty(p.qty, info.unit)}${d <= 3 ? '，⚠️' + d + '天后过期，优先用' : ''}）`;
      }).join('、');
    const catalog = Object.entries(INGREDIENTS)
      .filter(([n, i]) => !i.staple)
      .map(([n, i]) => `${n}(${i.unit})`).join('、');
    const staples = Object.keys(INGREDIENTS).filter(n => INGREDIENTS[n].staple).join('、');
    const recent = st.meals.slice(-12).reverse().map(m => {
      const d = daysAgo(m.ts);
      return d <= 7 ? `${m.names.join('+')}（${d === 0 ? '今天' : d + '天前'}）` : null;
    }).filter(Boolean).slice(0, 8).join('；') || '暂无';

    const date = opts.date || Store.today(dayIdx);
    const weekDay = '周' + '日一二三四五六'[new Date(date + 'T12:00:00').getDay()];
    const now = new Date();
    const season = [3,4,5].includes(now.getMonth()) ? '春' : [6,7,8].includes(now.getMonth()) ? '夏' : [9,10,11].includes(now.getMonth()) ? '秋' : '冬';
    const structure = `午餐从这些轻结构里选：${LUNCH_TEMPLATES.map(t => `[${t.join('+')}]`).join(' 或 ')}；晚餐结构：${menuTemplates(headcount).map(t => `[${t.join('+')}]`).join(' 或 ')}`;
    const planned = (opts.plannedNames || []).slice(0, 40).join('；') || '暂无（这是本周第一餐）';
    const avoid = (opts.avoidNames || []).length
      ? `\n另外这几道刚展示过，避开：${opts.avoidNames.join('、')}` : '';
    const goalLines = [];                                   // 成员健康目标 → 给大模型的健康指令
    if (fam.goals.has('slim')) goalLines.push('有减脂成员：多高蛋白菜（鸡胸/虾/蛋/豆腐），少油少糖，避免油炸和淀粉类');
    if (fam.goals.has('muscle')) goalLines.push('有增肌成员：每餐必有高蛋白主菜');
    if (fam.goals.has('sugar')) goalLines.push('有控糖成员：低碳水，不要放糖，主食减量');
    const prefs = [
      fam.noSpicy ? '所有菜不能辣' : (settings.noSpicy ? '所有菜不能辣' : '辣度随意'),
      settings.quickMode ? '烹饪时长尽量控制在25分钟内' : '时长不限',
      ...goalLines,
      `每标准人份午餐 400~550 kcal、晚餐 600~800 kcal`,
    ].join('；');

    const prompt =
`你是家庭膳食规划师，正在排一周菜单。请安排其中的某一天（午餐+晚餐两餐）。

【这餐】${date} ${weekDay}，从今天算第 ${dayIdx + 1} 天（${season}季，${season === '冬' || season === '秋' ? '可多安排炖煮类热菜' : '可多安排清爽凉拌/清淡菜'}）
【人数】${headcount}人（家庭当量 ${equivalents} 人份；用量我们本地会按当量折算，你按1人份给即可）
【家庭成员】${familyLine}
${fam.dislikes.size ? `【忌口食材（任何菜都不能出现）】${[...fam.dislikes].join('、')}\n` : ''}【结构】${structure}
【偏好】${prefs}
【冰箱存量】${stockLines || '空'}
【最近吃过的菜，避免重复】${recent}
【本周已排的其他餐，避免重复（主蛋白与烹饪方式也尽量错开）】${planned}${avoid}
【可用食材目录（食材名必须一字不差地用它，单位也照括号里用）】${catalog}
【家里常备调料（可自由使用）】${staples}

要求：
1. 午餐简单快捷，晚餐稍丰盛；同一伙食天内（该天午+晚）也不重样
2. 优先消耗临期食材；本周采购总负担越小越好（跨餐复用食材是加分项）
3. 用量按1人份；steps 给家庭用户的口语步骤；robot 给炒菜机器人的结构化步骤（用词表 action）
4. takeout 为这道菜餐馆人均参考价（元）

robot 动作词表：add(投料,带item/amount)、heat(烧热,带power/duration_s)、stir(翻炒,带power/duration_s)、
simmer(焖煮,带power/duration_s)、blanch(焯水,带duration_s)、pan_fry(煎,带power/duration_s)、
reduce(收汁,带power/duration_s)、season(调味,带items:[["盐","2g"]])、remove_to(盛出,带item/to)、
marinate(腌制,带with)、plate(装盘)

只输出 JSON，不要任何其他文字：
{"lunch":{"dishes":[dish...]},"dinner":{"dishes":[dish...]}}
dish 格式：{"name":"菜名","emoji":"emoji","cat":"荤菜|素菜|汤|主食","method":"炒|炖|蒸|煮|拌|烧|煎|焯",
"proteinType":"猪肉|牛肉|羊肉|鸡肉|鱼|虾|蛋|豆腐|素","spicy":false,"time_min":20,"kcal":350,"protein":25,"carb":20,"fat":18,
"takeout":28,"ingredients":[{"name":"食材名","qty":150,"unit":"g"}],
"steps":["步骤"],"robot":[{"action":"add","item":"食用油","amount":"15ml"}]}`;

    const text = await this.chat(settings, [{ role: 'user', content: prompt }], false);
    const data = this.extractJSON(text);
    const out = {};
    ['lunch', 'dinner'].forEach(meal => {
      const raw = (data && data[meal] && data[meal].dishes) || [];
      const dishes = raw.map(x => this.normalizeDish(x)).filter(Boolean);
      if (!dishes.length) throw new Error(`${meal} 没有返回有效菜品`);
      out[meal] = this.registerDishes(dishes);
    });
    return out;   // { lunch:[ids], dinner:[ids] }
  },

  // ================= 四、AI 助手：基于事实的自由问答 =================
  async chatAsk(question, history = []) {
    const st = Store.state;
    const fam = this.familyLine(buildFamilyFilter(Session.sel.memberIds));
    const stock = Object.entries(st.pantry)
      .filter(([n, p]) => p.qty > 0.001 && INGREDIENTS[n] && !INGREDIENTS[n].staple)
      .map(([n, p]) => `${n} ${fmtQty(p.qty, INGREDIENTS[n].unit)}（${daysTo(p.expiry)}天后过期）`).join('、') || '空';
    const recent = st.meals.slice(-5).reverse().map(m => m.names.join('+')).join('；') || '暂无';
    const wp = st.weekPlan;
    const weekLine = wp && wp.days
      ? wp.days.slice(0, 3).map(d => `${d.date.slice(5)} ` + Object.entries(d.meals || {}).map(([m, x]) => (x.dishIds || []).map(id => (DISH_BY_ID[id] || {}).name).filter(Boolean).join('+')).filter(Boolean).join('/')).filter(Boolean).join('；')
      : '';
    const tonight = (Session.rec && Session.rec.menu && Session.rec.ids)
      ? Session.rec.ids.map(id => (DISH_BY_ID[id] || {}).name).filter(Boolean).join('、') : '未排';
    const prompt =
`你是AI小灶的家庭厨房助手。只基于以下事实回答用户问题，简洁口语化（200字内），不要编造事实；如果事实不足以回答，如实说明。

【家庭成员】${fam}
【冰箱存量】${stock}
【今晚菜单】${tonight}
【最近做过】${recent}
【本周已排】${weekLine || '未排'}
${Array.isArray(history) && history.length ? '【最近对话】\n' + history.slice(-6).map(m => (m.role === 'user' ? '用户：' : '你：') + m.text).join('\n') + '\n' : ''}【用户问题】${question}`;
    return this.chat(st.settings, [{ role: 'user', content: prompt }], false);
  },

  // 大模型返回的菜 → 本地菜品 schema（可进 CookJob、可记账、可参与后续推荐）
  // LLM 输出视为外部输入：所有会进 HTML 的字符串先消毒
  normalizeDish(r) {
    if (!r || !r.name || !Array.isArray(r.ingredients)) return null;
    const strip = s => String(s == null ? '' : s)
      .replace(/[\u0000-\u001f\u007f]/g, '')
      .replace(/[<>&"'`]/g, '')
      .replace(/javascript:/gi, '');
    const name = strip(r.name).trim().slice(0, 20);
    if (!name) return null;
    const cat = CATS.includes(r.cat) ? r.cat : '素菜';
    // 食材名必须能对上库存系统（一字不差），对不上的丢弃
    const ing = r.ingredients
      .map(x => (INGREDIENTS[x && x.name] ? [x.name, Math.max(0.1, Number(x.qty) || 1),
        INGREDIENTS[x.name].unit] : null))
      .filter(Boolean);
    if (ing.length < 2) return null;                     // 至少两种已知食材才可信
    const robotActions = new Set(['add','heat','stir','simmer','blanch','pan_fry','reduce','season','remove_to','marinate','plate']);
    const robotSteps = (Array.isArray(r.robot) ? r.robot : [])
      .filter(s => s && robotActions.has(s.action))
      .map(s => ({ action: s.action, item: strip(s.item), amount: strip(s.amount), power: strip(s.power),
        duration_s: Number(s.duration_s) || undefined,
        with: this.sanitizeList(s.with), items: this.sanitizeList(s.items),
        note: strip(s.note), to: strip(s.to) }));
    const num = (v, d) => (Number.isFinite(Number(v)) ? Number(v) : d);
    return {
      id: 'ai' + Math.abs([...name].reduce((a, c) => a * 31 + c.charCodeAt(0), 7)).toString(36),
      name, emoji: strip(r.emoji || '🥘').slice(0, 3),
      cat, method: strip(r.method || '炒').slice(0, 6), proteinType: strip(r.proteinType || '素').slice(0, 6),
      spicy: !!r.spicy, time: Math.min(120, Math.max(5, num(r.time_min, 20))),
      kcal: Math.min(1200, Math.max(40, num(r.kcal, 300))),
      protein: num(r.protein, 15), carb: num(r.carb, 20), fat: num(r.fat, 15),
      takeout: Math.min(150, Math.max(6, num(r.takeout, 25))),
      source: 'ai', created: Date.now(),
      ing, steps: (Array.isArray(r.steps) ? r.steps : ['按大模型方案烹饪']).map(s => strip(s).slice(0, 120)),
      ...(robotSteps.length ? { robotSteps } : {}),
    };
  },

  // AI 菜动态注册：按名字去重（同名复用旧 id），持久化，并入菜品索引
  registerDishes(dishes) {
    const st = Store.state;
    if (!Array.isArray(st.aiDishes)) st.aiDishes = [];
    const ids = [];
    dishes.forEach(nd => {
      const existed = st.aiDishes.find(d => d.name === nd.name) ||
        DISHES.find(d => d.name === nd.name);
      if (existed) { ids.push(existed.id); return; }
      st.aiDishes.push(nd);
      DISH_BY_ID[nd.id] = nd;
      ids.push(nd.id);
    });
    if (st.aiDishes.length > 120) {                      // 只留最近 120 道，控制体积（在用/计划引用的不淘汰）
      const dropped = st.aiDishes.slice(0, st.aiDishes.length - 120).map(d => d.id);
      st.aiDishes = st.aiDishes.slice(-120);
      // 正被当前菜单/做饭计划使用的菜不淘汰
      const inUse = new Set([
        ...(Session.sel.dishIds || []),
        ...((Session.rec && Session.rec.ids) || []),
        ...(((st.weekPlan && st.weekPlan.days) || []).flatMap(day =>
          Object.values(day.meals || {}).flatMap(slot => slot.dishIds || []))),
      ]);
      dropped.forEach(id => {
        if (!inUse.has(id) && !st.meals.some(m => (m.dishes || []).includes(id))) delete DISH_BY_ID[id];
      });
    }
    Store.save();
    return ids;
  },

  // 机器人步骤里的 with/items 结构由大模型决定，做白名单清洗（数组/字符串/数字）
  sanitizeList(v) {
    if (!Array.isArray(v)) return undefined;
    const out = v.slice(0, 8).map(x => (
      Array.isArray(x) ? x.slice(0, 2).map(y => String(y).replace(/[<>&"']/g, '').slice(0, 20))
        : String(x).replace(/[<>&"']/g, '').slice(0, 20)
    ));
    return out.filter(Boolean);
  },

  registerStoredDishes() {
    (Store.state.aiDishes || []).forEach(d => { DISH_BY_ID[d.id] = d; });
  },

  // ================= 三、图片压缩 =================
  compress(file) {
    return new Promise((resolve, reject) => {
      if (!file || !String(file.type || '').startsWith('image/')) {
        reject(new Error('请选择图片文件')); return;
      }
      if (file.size > 15 * 1024 * 1024) {
        reject(new Error('图片太大（上限 15MB）')); return;
      }
      const url = URL.createObjectURL(file);
      const img = new Image();
      const done = (fn, val) => { URL.revokeObjectURL(url); fn(val); };
      img.onload = () => {
        try {
          const scale = Math.min(1, 768 / Math.max(img.width || 1, img.height || 1));
          const c = document.createElement('canvas');
          c.width = Math.max(1, Math.round(img.width * scale));
          c.height = Math.max(1, Math.round(img.height * scale));
          c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
          done(resolve, c.toDataURL('image/jpeg', 0.75));
        } catch (e) { done(reject, e); }
      };
      img.onerror = () => done(reject, new Error('图片解析失败'));
      img.src = url;
    });
  },
};

export { AI };
