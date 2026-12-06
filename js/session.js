/* ===== 会话状态（纯内存 UI 状态，零依赖）======
 * 所有会随交互变化的界面状态集中在此，避免各模块互相 import App。
 * 持久化数据在 store.js；这里只存「这一屏/这一次会话」的东西。
 */
export const Session = {
  // 路由
  page: 'home',
  params: {},

  // 做饭计划：勾选成员 + 访客 + 份量 + 已选菜
  sel: { memberIds: [], guests: 0, portion: 1, dishIds: [] },

  // 推荐缓存（rules/ai 双引擎结果）
  rec: {
    menu: false, source: 'rules', ids: [], reasons: [], est: null, ctx: null,
    seen: [], people: 2, equivalents: 2, dirty: true, aiPending: false,
  },

  // 识别流程
  recog: { img: null, sceneLabel: '', meta: null, loading: false, items: null, chosen: [] },
  quickFlow: false,
  quickPhase: '',           // 'recognizing' | 'planning'

  // 列表搜索
  cookCat: '全部',
  cookQuery: '',
  pantryQuery: '',

  // AI 排菜
  aiAvoidNames: [],
  recError: '',              // 最近一次 AI 排菜失败原因（持久展示）
  planRequestId: 0,          // 递增令牌：旧请求返回时丢弃
  weekGenId: 0,              // 周计划生成令牌
  quickGenId: 0,             // 快速拍照流程令牌

  // 周计划
  week: { generating: null },   // {i,total,source}
  weekCooking: null,            // 正在做的那一餐 {dayIdx, meal}
  weekStop: false,              // 停止生成标志

  // 成员编辑
  meDraft: null,
  meEditId: null,

  // 做饭模式
  cookSteps: { list: [] },
  voiceMode: false,

  // 记账 / 分享
  lastMeal: null,
  lastJob: null,
  delId: '',
  editName: '',

  // 下单
  order: { platform: '小象超市', fromWeek: false },

  // AI 助手
  chatLog: [],
  chatTyping: false,

  // 云同步状态（sync.js 维护）
  sync: { status: 'local', rev: 0, updatedAt: 0, error: '' },

  // 账号/认证表单
  auth: { email: '', password: '', code: '', agreed: true, mode: 'register', err: '' },

  // 服务器公开配置（不含密钥）。null 表示还没连上。
  publicConfig: null,
  pendingPay: null,
  shopping: null,

  // 数据版本（每次 Store.save 递增，用于缓存失效）
  dataVersion: 0,
  cache: { usageByDays: {} },
};
