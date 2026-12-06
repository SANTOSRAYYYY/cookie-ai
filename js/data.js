/* ===== 静态数据层：食材库 / 菜谱库 / 演示数据 / 核心计算 =====
 * 纯数据与纯函数，不依赖 store/session，便于单元测试。
 */
import { fmtMoney } from './utils.js';

// 食材库：unit 为库存与菜谱的统一计量单位
// price：元/单位；minBuy：线上下单起售量；shelf：保存天数；staple：厨房常备（不参与缺货判断）
const INGREDIENTS = {
  '西红柿':  { emoji:'🍅', cat:'蔬菜', unit:'个',  price:1.5,   minBuy:3,    shelf:7 },
  '黄瓜':    { emoji:'🥒', cat:'蔬菜', unit:'根',  price:2,     minBuy:2,    shelf:7 },
  '土豆':    { emoji:'🥔', cat:'蔬菜', unit:'g',   price:0.01,  minBuy:500,  shelf:30 },
  '青椒':    { emoji:'🫑', cat:'蔬菜', unit:'g',   price:0.02,  minBuy:300,  shelf:7 },
  '洋葱':    { emoji:'🧅', cat:'蔬菜', unit:'个',  price:1.5,   minBuy:1,    shelf:30 },
  '胡萝卜':  { emoji:'🥕', cat:'蔬菜', unit:'个',  price:1,     minBuy:2,    shelf:20 },
  '西兰花':  { emoji:'🥦', cat:'蔬菜', unit:'g',   price:0.02,  minBuy:400,  shelf:5 },
  '生菜':    { emoji:'🥗', cat:'蔬菜', unit:'g',   price:0.008, minBuy:300,  shelf:4 },
  '小白菜':  { emoji:'🥬', cat:'蔬菜', unit:'g',   price:0.015, minBuy:300,  shelf:4 },
  '香菇':    { emoji:'🍄', cat:'蔬菜', unit:'g',   price:0.04,  minBuy:200,  shelf:6 },
  '豆腐':    { emoji:'🍮', cat:'其他', unit:'g',   price:0.012, minBuy:300,  shelf:3 },
  '鸡蛋':    { emoji:'🥚', cat:'肉蛋', unit:'个',  price:1.2,   minBuy:4,    shelf:20 },
  '猪五花肉':{ emoji:'🥓', cat:'肉蛋', unit:'g',   price:0.04,  minBuy:300,  shelf:4 },
  '猪里脊':  { emoji:'🍖', cat:'肉蛋', unit:'g',   price:0.045, minBuy:300,  shelf:4 },
  '鸡胸肉':  { emoji:'🍗', cat:'肉蛋', unit:'g',   price:0.025, minBuy:400,  shelf:4 },
  '鸡翅':    { emoji:'🍗', cat:'肉蛋', unit:'g',   price:0.045, minBuy:500,  shelf:4 },
  '牛肉':    { emoji:'🥩', cat:'肉蛋', unit:'g',   price:0.06,  minBuy:300,  shelf:4 },
  '虾':      { emoji:'🦐', cat:'水产', unit:'g',   price:0.08,  minBuy:300,  shelf:3 },
  '鲈鱼':    { emoji:'🐟', cat:'水产', unit:'g',   price:0.05,  minBuy:500,  shelf:2 },
  '大米':    { emoji:'🍚', cat:'主食', unit:'g',   price:0.008, minBuy:1000, shelf:365 },
  '挂面':    { emoji:'🍜', cat:'主食', unit:'g',   price:0.012, minBuy:500,  shelf:365 },
  '牛奶':    { emoji:'🥛', cat:'其他', unit:'ml',  price:0.015, minBuy:250,  shelf:10 },
  '可乐':    { emoji:'🥤', cat:'其他', unit:'ml',  price:0.009, minBuy:330,  shelf:300 },
  '紫菜':    { emoji:'🌊', cat:'其他', unit:'g',   price:0.4,   minBuy:10,   shelf:365 },
  '花生米':  { emoji:'🥜', cat:'其他', unit:'g',   price:0.03,  minBuy:100,  shelf:180 },
  '排骨':    { emoji:'🦴', cat:'肉蛋', unit:'g',   price:0.06,  minBuy:500,  shelf:3 },
  '玉米':    { emoji:'🌽', cat:'蔬菜', unit:'个',  price:3,     minBuy:2,    shelf:7 },
  '冬瓜':    { emoji:'🍈', cat:'蔬菜', unit:'g',   price:0.008, minBuy:500,  shelf:10 },
  '金针菇':  { emoji:'🍄', cat:'蔬菜', unit:'g',   price:0.03,  minBuy:200,  shelf:5 },
  '绿豆芽':  { emoji:'🌱', cat:'蔬菜', unit:'g',   price:0.01,  minBuy:300,  shelf:3 },
  '藕':      { emoji:'🪷', cat:'蔬菜', unit:'g',   price:0.03,  minBuy:400,  shelf:7 },
  '红薯':    { emoji:'🍠', cat:'主食', unit:'g',   price:0.01,  minBuy:500,  shelf:20 },
  '羊肉卷':  { emoji:'🥩', cat:'肉蛋', unit:'g',   price:0.09,  minBuy:300,  shelf:4 },
  '鸡腿':    { emoji:'🍗', cat:'肉蛋', unit:'g',   price:0.035, minBuy:500,  shelf:4 },
  '腊肠':    { emoji:'🌭', cat:'肉蛋', unit:'g',   price:0.08,  minBuy:300,  shelf:60 },
  '粉丝':    { emoji:'🍜', cat:'主食', unit:'g',   price:0.03,  minBuy:200,  shelf:365 },
  // —— 厨房常备（计入成本与扣减，但永远不会进购物单）——
  '盐':      { emoji:'🧂', cat:'调料', unit:'g',   price:0.005, minBuy:200,  shelf:999, staple:true },
  '糖':      { emoji:'🍬', cat:'调料', unit:'g',   price:0.01,  minBuy:200,  shelf:999, staple:true },
  '食用油':  { emoji:'🫗', cat:'调料', unit:'ml',  price:0.02,  minBuy:500,  shelf:999, staple:true },
  '生抽':    { emoji:'🍶', cat:'调料', unit:'ml',  price:0.02,  minBuy:500,  shelf:999, staple:true },
  '老抽':    { emoji:'🍶', cat:'调料', unit:'ml',  price:0.02,  minBuy:500,  shelf:999, staple:true },
  '醋':      { emoji:'🍶', cat:'调料', unit:'ml',  price:0.02,  minBuy:500,  shelf:999, staple:true },
  '料酒':    { emoji:'🍶', cat:'调料', unit:'ml',  price:0.02,  minBuy:500,  shelf:999, staple:true },
  '蒜':      { emoji:'🧄', cat:'调料', unit:'个',  price:0.3,   minBuy:3,    shelf:30,  staple:true },
  '姜':      { emoji:'🫚', cat:'调料', unit:'个',  price:1,     minBuy:1,    shelf:30,  staple:true },
  '葱':      { emoji:'🌿', cat:'调料', unit:'根',  price:0.5,   minBuy:2,    shelf:10,  staple:true },
  '干辣椒':  { emoji:'🌶️', cat:'调料', unit:'g',   price:0.05,  minBuy:50,   shelf:999, staple:true },
  '豆瓣酱':  { emoji:'🫘', cat:'调料', unit:'g',   price:0.02,  minBuy:200,  shelf:300, staple:true },
  '孜然粉':  { emoji:'🧉', cat:'调料', unit:'g',   price:0.05,  minBuy:30,   shelf:999, staple:true },
  '淀粉':    { emoji:'🥣', cat:'调料', unit:'g',   price:0.02,  minBuy:200,  shelf:999, staple:true },
};

// 菜谱库：ing 为 [食材, 每1人份用量, 单位]，kcal/宏量营养素为每 1 人份
// method：烹饪方式（多样性打分用）；proteinType：主蛋白（荤素搭配打分用）
// spicy：辣（“不吃辣”开关过滤）；robotSteps：结构化烹饪步骤（CookJob 工单用，用量为每1人份）
const DISHES = [
  { id:'d01', name:'西红柿炒鸡蛋', emoji:'🍅', cat:'素菜', time:10, kcal:280, protein:12, carb:18, fat:18, takeout:18,
    method:'炒', proteinType:'蛋',
    ing:[['西红柿',2,'个'],['鸡蛋',3,'个'],['糖',5,'g'],['食用油',15,'ml']],
    steps:['西红柿切块，鸡蛋加少许盐打散','热锅凉油，倒入蛋液炒至八成熟盛出','余油下西红柿炒出汁，加盐和糖','倒回鸡蛋翻匀，出锅'],
    robotSteps:[
      { action:'add', item:'食用油', amount:'15ml' },
      { action:'heat', power:'high', duration_s:15 },
      { action:'add', item:'鸡蛋液', amount:'3个(已加盐打散)' },
      { action:'stir', power:'medium', duration_s:35, note:'炒至八成熟' },
      { action:'remove_to', item:'炒蛋', to:'备菜碗' },
      { action:'add', item:'西红柿块', amount:'2个' },
      { action:'stir', power:'high', duration_s:55, note:'炒出汁' },
      { action:'season', items:[['盐','2g'],['糖','5g']] },
      { action:'add', item:'炒蛋', amount:'回锅' },
      { action:'stir', power:'medium', duration_s:20 },
      { action:'plate' },
    ] },
  { id:'d02', name:'青椒肉丝', emoji:'🫑', cat:'荤菜', time:20, kcal:320, protein:25, carb:10, fat:20, takeout:26,
    method:'炒', proteinType:'猪肉',
    ing:[['猪里脊',120,'g'],['青椒',100,'g'],['蒜',2,'个'],['生抽',10,'ml'],['淀粉',5,'g']],
    steps:['里脊切丝，加盐、生抽、淀粉抓匀腌10分钟','青椒切丝，蒜切片','滑炒肉丝至变色盛出','下青椒蒜片大火翻炒，回锅肉丝调味出锅'],
    robotSteps:[
      { action:'marinate', item:'肉丝', with:['盐2g','生抽10ml','淀粉5g'], duration_s:600, note:'建议提前人工完成' },
      { action:'add', item:'食用油', amount:'20ml' },
      { action:'heat', power:'high', duration_s:15 },
      { action:'add', item:'肉丝', amount:'120g' },
      { action:'stir', power:'high', duration_s:40, note:'滑炒至变色' },
      { action:'remove_to', item:'肉丝', to:'备菜碗' },
      { action:'add', item:'蒜片+青椒丝', amount:'2瓣/100g' },
      { action:'stir', power:'high', duration_s:50 },
      { action:'season', items:[['盐','2g']] },
      { action:'add', item:'肉丝', amount:'回锅' },
      { action:'stir', power:'high', duration_s:15 },
      { action:'plate' },
    ] },
  { id:'d03', name:'土豆炖牛肉', emoji:'🥘', cat:'荤菜', time:60, kcal:520, protein:35, carb:30, fat:28, takeout:42,
    method:'炖', proteinType:'牛肉',
    ing:[['牛肉',200,'g'],['土豆',200,'g'],['洋葱',1,'个'],['姜',2,'个'],['生抽',15,'ml'],['老抽',5,'ml']],
    steps:['牛肉切块冷水下锅，焯水撇沫','热油爆香姜和洋葱，下牛肉加生抽老抽翻炒','加热水没过牛肉，小火炖40分钟','下土豆块再炖20分钟，收汁调味'] },
  { id:'d04', name:'麻婆豆腐', emoji:'🌶️', cat:'素菜', time:20, kcal:340, protein:18, carb:12, fat:24, takeout:22,
    method:'烧', proteinType:'豆腐', spicy:true,
    ing:[['豆腐',300,'g'],['猪五花肉',50,'g'],['豆瓣酱',15,'g'],['蒜',2,'个'],['葱',1,'根']],
    steps:['豆腐切块，盐水焯1分钟','五花肉末煸出油，加豆瓣酱和蒜末炒香','加半碗水烧开，下豆腐轻推','中小火3分钟，撒葱花出锅'] },
  { id:'d05', name:'蒜蓉西兰花', emoji:'🥦', cat:'素菜', time:10, kcal:130, protein:8, carb:12, fat:6, takeout:16,
    method:'炒', proteinType:'素',
    ing:[['西兰花',300,'g'],['蒜',3,'个'],['食用油',15,'ml'],['盐',3,'g']],
    steps:['西兰花切小朵，盐水焯30秒','蒜末小火爆香','下西兰花大火快炒','加盐调味出锅'],
    robotSteps:[
      { action:'blanch', item:'西兰花小朵', with:['盐水'], duration_s:30 },
      { action:'add', item:'食用油+蒜末', amount:'15ml/3瓣' },
      { action:'heat', power:'low', duration_s:15 },
      { action:'add', item:'西兰花', amount:'300g' },
      { action:'stir', power:'high', duration_s:45 },
      { action:'season', items:[['盐','3g']] },
      { action:'plate' },
    ] },
  { id:'d06', name:'清炒小白菜', emoji:'🥬', cat:'素菜', time:8, kcal:110, protein:6, carb:9, fat:6, takeout:14,
    method:'炒', proteinType:'素',
    ing:[['小白菜',300,'g'],['蒜',2,'个'],['食用油',15,'ml'],['盐',2,'g']],
    steps:['小白菜洗净切段，蒜拍碎','热油爆香蒜末','下小白菜大火快炒1分钟','加盐出锅'] },
  { id:'d07', name:'白灼生菜', emoji:'🥗', cat:'素菜', time:6, kcal:90, protein:4, carb:7, fat:5, takeout:12,
    method:'焯', proteinType:'素',
    ing:[['生菜',250,'g'],['蒜',2,'个'],['生抽',15,'ml'],['食用油',10,'ml']],
    steps:['水烧开加少许油盐','生菜下锅烫15秒捞出装盘','蒜末热油浇在生菜上','淋生抽上桌'] },
  { id:'d08', name:'红烧大虾', emoji:'🦐', cat:'荤菜', time:20, kcal:300, protein:30, carb:15, fat:14, takeout:48,
    method:'烧', proteinType:'虾',
    ing:[['虾',250,'g'],['葱',1,'根'],['姜',2,'个'],['糖',8,'g'],['生抽',15,'ml'],['料酒',10,'ml']],
    steps:['虾剪须开背去线','热油煎虾至变红出虾油','下葱姜，加生抽、糖、料酒和小半碗水','收汁裹匀出锅'] },
  { id:'d09', name:'清蒸鲈鱼', emoji:'🐟', cat:'荤菜', time:25, kcal:320, protein:40, carb:5, fat:16, takeout:58,
    method:'蒸', proteinType:'鱼',
    ing:[['鲈鱼',500,'g'],['葱',2,'根'],['姜',3,'个'],['生抽',20,'ml'],['食用油',20,'ml']],
    steps:['鲈鱼两面划刀，塞姜片葱段','水开后大火蒸8分钟','倒掉盘中汤汁，铺葱丝','热油浇葱丝，淋生抽'] },
  { id:'d10', name:'可乐鸡翅', emoji:'🍗', cat:'荤菜', time:30, kcal:480, protein:30, carb:35, fat:25, takeout:38,
    method:'烧', proteinType:'鸡肉',
    ing:[['鸡翅',400,'g'],['可乐',200,'ml'],['生抽',15,'ml'],['老抽',5,'ml'],['姜',2,'个']],
    steps:['鸡翅两面划刀，焯水','少油煎至两面金黄','倒入可乐、生抽、老抽、姜片','烧开转中小火15分钟，大火收汁'],
    robotSteps:[
      { action:'blanch', item:'鸡翅', duration_s:120, note:'焯水去腥' },
      { action:'add', item:'食用油', amount:'10ml' },
      { action:'add', item:'鸡翅', amount:'400g' },
      { action:'pan_fry', power:'medium', duration_s:180, note:'两面金黄' },
      { action:'add', item:'可乐+生抽+老抽+姜片', amount:'200ml/15ml/5ml/2个' },
      { action:'simmer', power:'medium', duration_s:900 },
      { action:'reduce', power:'high', duration_s:120, note:'大火收汁' },
      { action:'plate' },
    ] },
  { id:'d11', name:'宫保鸡丁', emoji:'🥜', cat:'荤菜', time:25, kcal:480, protein:35, carb:20, fat:28, takeout:36,
    method:'炒', proteinType:'鸡肉', spicy:true,
    ing:[['鸡胸肉',250,'g'],['花生米',30,'g'],['干辣椒',5,'g'],['葱',1,'根'],['生抽',10,'ml'],['糖',8,'g'],['淀粉',5,'g']],
    steps:['鸡胸切丁，加盐、生抽、淀粉腌10分钟','调碗汁：生抽、糖、淀粉、水','鸡丁滑炒至变色盛出','下干辣椒葱花爆香，回锅鸡丁花生米，倒碗汁翻匀'] },
  { id:'d12', name:'孜然牛肉', emoji:'🥩', cat:'荤菜', time:20, kcal:450, protein:38, carb:8, fat:30, takeout:52,
    method:'炒', proteinType:'牛肉', spicy:true,
    ing:[['牛肉',250,'g'],['洋葱',1,'个'],['孜然粉',5,'g'],['干辣椒',3,'g'],['盐',3,'g']],
    steps:['牛肉切薄片，加盐和油拌匀','洋葱切丝','大火滑炒牛肉至变色','下洋葱、孜然粉、干辣椒炒匀'] },
  { id:'d13', name:'胡萝卜炒肉丝', emoji:'🥕', cat:'荤菜', time:15, kcal:310, protein:22, carb:12, fat:20, takeout:22,
    method:'炒', proteinType:'猪肉',
    ing:[['猪里脊',100,'g'],['胡萝卜',1,'个'],['蒜',1,'个'],['盐',2,'g'],['食用油',15,'ml']],
    steps:['里脊切丝腌制10分钟','胡萝卜切丝','滑炒肉丝盛出','下胡萝卜丝炒软，回锅肉丝加盐调味'] },
  { id:'d14', name:'黄瓜炒鸡蛋', emoji:'🥒', cat:'素菜', time:10, kcal:240, protein:11, carb:12, fat:16, takeout:15,
    method:'炒', proteinType:'蛋',
    ing:[['黄瓜',1,'根'],['鸡蛋',2,'个'],['蒜',1,'个'],['盐',2,'g'],['食用油',15,'ml']],
    steps:['黄瓜切片，鸡蛋打散','先炒蛋盛出','下黄瓜片翻炒1分钟','回锅鸡蛋加盐翻匀'] },
  { id:'d15', name:'醋溜土豆丝', emoji:'🥔', cat:'素菜', time:15, kcal:220, protein:5, carb:40, fat:6, takeout:14,
    method:'炒', proteinType:'素', spicy:true,
    ing:[['土豆',300,'g'],['青椒',50,'g'],['干辣椒',3,'g'],['醋',15,'ml'],['盐',2,'g'],['食用油',20,'ml']],
    steps:['土豆切细丝泡水去淀粉','热油下干辣椒爆香','下土豆丝大火炒2分钟','淋醋，加盐、青椒丝炒匀'] },
  { id:'d16', name:'凉拌黄瓜', emoji:'🥒', cat:'素菜', time:5, kcal:90, protein:3, carb:10, fat:4, takeout:10,
    method:'拌', proteinType:'素',
    ing:[['黄瓜',2,'根'],['蒜',3,'个'],['醋',10,'ml'],['糖',5,'g'],['食用油',5,'ml']],
    steps:['黄瓜拍裂切段','加蒜末、盐腌5分钟倒掉水分','加醋、糖、油拌匀','冷藏10分钟更爽口'] },
  { id:'d17', name:'洋葱炒蛋', emoji:'🧅', cat:'素菜', time:10, kcal:260, protein:11, carb:15, fat:17, takeout:14,
    method:'炒', proteinType:'蛋',
    ing:[['洋葱',1,'个'],['鸡蛋',2,'个'],['盐',2,'g'],['食用油',15,'ml']],
    steps:['洋葱切丝，鸡蛋打散','先炒蛋盛出','下洋葱丝炒软微焦','回锅鸡蛋加盐翻匀'] },
  { id:'d18', name:'家常豆腐', emoji:'🍮', cat:'素菜', time:15, kcal:300, protein:16, carb:14, fat:20, takeout:20,
    method:'烧', proteinType:'豆腐',
    ing:[['豆腐',300,'g'],['青椒',80,'g'],['胡萝卜',1,'个'],['豆瓣酱',15,'g'],['蒜',2,'个']],
    steps:['豆腐切三角块，煎至两面金黄','下青椒片、胡萝卜片翻炒','加豆瓣酱、蒜末和半碗水','烧2分钟收汁出锅'] },
  { id:'d19', name:'蛋炒饭', emoji:'🍚', cat:'主食', time:12, kcal:480, protein:14, carb:70, fat:16, takeout:16,
    method:'炒', proteinType:'蛋',
    ing:[['大米',150,'g'],['鸡蛋',2,'个'],['葱',1,'根'],['食用油',20,'ml'],['盐',2,'g']],
    steps:['米饭提前煮好稍晾','鸡蛋打散，热油炒碎','下米饭压散大火翻炒','加盐和葱花炒匀出锅'] },
  { id:'d20', name:'番茄牛腩面', emoji:'🍜', cat:'主食', time:35, kcal:560, protein:28, carb:85, fat:14, takeout:28,
    method:'煮', proteinType:'牛肉',
    ing:[['挂面',150,'g'],['牛肉',100,'g'],['西红柿',2,'个'],['葱',1,'根'],['生抽',10,'ml']],
    steps:['牛肉切块炖软（或用卤牛肉切片）','西红柿炒出浓汁，加水烧开','下面条煮8分钟','装碗铺牛肉，撒葱花'] },
  { id:'d21', name:'紫菜蛋花汤', emoji:'🥣', cat:'汤', time:6, kcal:60, protein:5, carb:4, fat:3, takeout:8,
    method:'煮', proteinType:'素',
    ing:[['紫菜',10,'g'],['鸡蛋',1,'个'],['葱',1,'根'],['盐',2,'g'],['食用油',3,'ml']],
    steps:['水烧开，紫菜撕碎下锅','淋蛋液成蛋花','加盐、几滴油','撒葱花出锅'] },
  { id:'d22', name:'西红柿鸡蛋汤', emoji:'🍲', cat:'汤', time:8, kcal:90, protein:6, carb:7, fat:4, takeout:8,
    method:'煮', proteinType:'素',
    ing:[['西红柿',1,'个'],['鸡蛋',1,'个'],['葱',1,'根'],['盐',2,'g'],['食用油',5,'ml']],
    steps:['西红柿切块炒出汁','加水烧开煮2分钟','淋蛋液，加盐','撒葱花出锅'] },
  { id:'d23', name:'糖醋排骨', emoji:'🦴', cat:'荤菜', time:45, kcal:560, protein:32, carb:40, fat:30, takeout:48,
    method:'烧', proteinType:'猪肉',
    ing:[['排骨',350,'g'],['糖',15,'g'],['醋',20,'ml'],['生抽',15,'ml'],['姜',2,'个']],
    steps:['排骨冷水下锅焯水','调糖醋汁：糖、醋、生抽、小半碗水','排骨煎至微黄，倒汁焖30分钟','大火收汁裹匀'] },
  { id:'d24', name:'冬瓜排骨汤', emoji:'🍈', cat:'汤', time:60, kcal:320, protein:22, carb:12, fat:20, takeout:30,
    method:'煮', proteinType:'猪肉',
    ing:[['排骨',200,'g'],['冬瓜',300,'g'],['姜',2,'个'],['料酒',10,'ml'],['盐',3,'g']],
    steps:['排骨焯水撇沫','加水姜片料酒，炖40分钟','下冬瓜再炖15分钟','加盐调味出锅'] },
  { id:'d25', name:'玉米排骨汤', emoji:'🌽', cat:'汤', time:60, kcal:340, protein:22, carb:18, fat:20, takeout:30,
    method:'煮', proteinType:'猪肉',
    ing:[['排骨',200,'g'],['玉米',1,'个'],['姜',2,'个'],['盐',3,'g']],
    steps:['排骨焯水撇沫','玉米切段','同炖50分钟','加盐调味'] },
  { id:'d26', name:'香菇蒸鸡', emoji:'🍗', cat:'荤菜', time:35, kcal:420, protein:35, carb:8, fat:28, takeout:42,
    method:'蒸', proteinType:'鸡肉',
    ing:[['鸡腿',300,'g'],['香菇',100,'g'],['姜',2,'个'],['生抽',15,'ml']],
    steps:['鸡腿切块，加生抽姜片腌15分钟','香菇铺底，码上鸡块','水开后大火蒸20分钟','出锅淋少许热油'] },
  { id:'d27', name:'黄焖鸡', emoji:'🍗', cat:'荤菜', time:40, kcal:520, protein:32, carb:35, fat:28, takeout:40,
    method:'烧', proteinType:'鸡肉',
    ing:[['鸡腿',300,'g'],['土豆',150,'g'],['青椒',50,'g'],['姜',2,'个'],['生抽',15,'ml'],['老抽',5,'ml']],
    steps:['鸡腿块焯水','热油炒糖色，下鸡块翻炒','加土豆块和热水，焖25分钟','下青椒收汁'] },
  { id:'d28', name:'孜然羊肉', emoji:'🥩', cat:'荤菜', time:15, kcal:500, protein:35, carb:8, fat:36, takeout:58,
    method:'炒', proteinType:'羊肉', spicy:true,
    ing:[['羊肉卷',250,'g'],['洋葱',1,'个'],['孜然粉',5,'g'],['干辣椒',3,'g'],['盐',3,'g']],
    steps:['洋葱切丝','大火爆炒羊肉卷至变色','下洋葱丝炒软','撒孜然粉、干辣椒、盐炒匀'] },
  { id:'d29', name:'腊肠炒饭', emoji:'🌭', cat:'主食', time:15, kcal:540, protein:16, carb:75, fat:20, takeout:18,
    method:'炒', proteinType:'猪肉',
    ing:[['腊肠',50,'g'],['大米',150,'g'],['鸡蛋',1,'个'],['葱',1,'根']],
    steps:['腊肠切丁，小火煸出油','鸡蛋打散炒碎','下米饭压散翻炒','加盐和葱花'] },
  { id:'d30', name:'藕片炒肉', emoji:'🪷', cat:'荤菜', time:15, kcal:380, protein:20, carb:30, fat:22, takeout:26,
    method:'炒', proteinType:'猪肉',
    ing:[['藕',200,'g'],['猪里脊',100,'g'],['青椒',30,'g'],['蒜',1,'个'],['盐',2,'g']],
    steps:['藕切片泡水防黑','滑炒肉丝至变色盛出','下藕片青椒大火炒1分钟','回锅肉丝加盐调味'] },
  { id:'d31', name:'金针菇肥牛', emoji:'🍄', cat:'荤菜', time:20, kcal:460, protein:30, carb:10, fat:34, takeout:46,
    method:'煮', proteinType:'牛肉',
    ing:[['牛肉',200,'g'],['金针菇',200,'g'],['蒜',2,'个'],['生抽',10,'ml']],
    steps:['金针菇焯熟垫盘底','肥牛焯水铺在上面','热油爆香蒜末，加生抽','连热油浇上去'] },
  { id:'d32', name:'白灼虾', emoji:'🦐', cat:'荤菜', time:10, kcal:240, protein:35, carb:5, fat:10, takeout:52,
    method:'焯', proteinType:'虾',
    ing:[['虾',300,'g'],['姜',2,'个'],['葱',1,'根'],['生抽',15,'ml']],
    steps:['水中加姜片葱段烧开','下虾煮2分钟变红捞出','剥壳蘸生抽姜丝吃'] },
  { id:'d33', name:'豆芽炒牛肉', emoji:'🌱', cat:'荤菜', time:15, kcal:380, protein:30, carb:12, fat:26, takeout:34,
    method:'炒', proteinType:'牛肉',
    ing:[['牛肉',150,'g'],['绿豆芽',200,'g'],['葱',1,'根'],['生抽',10,'ml']],
    steps:['牛肉切薄片腌制10分钟','大火滑炒牛肉至变色盛出','下豆芽大火炒1分钟','回锅牛肉加生抽翻匀'] },
  { id:'d34', name:'排骨焖饭', emoji:'🦴', cat:'主食', time:40, kcal:620, protein:28, carb:80, fat:22, takeout:32,
    method:'煮', proteinType:'猪肉',
    ing:[['排骨',150,'g'],['大米',150,'g'],['姜',2,'个'],['生抽',10,'ml']],
    steps:['排骨焯水后煎香','大米洗净入锅，铺上排骨','加水没过米，加生抽焖20分钟','开盖拌匀'] },
  { id:'d35', name:'红薯粥', emoji:'🍠', cat:'主食', time:30, kcal:260, protein:6, carb:55, fat:2, takeout:8,
    method:'煮', proteinType:'素',
    ing:[['红薯',150,'g'],['大米',50,'g']],
    steps:['红薯去皮切小块','大米淘洗加水','同煮25分钟至软糯'] },
  { id:'d36', name:'蒜蓉粉丝虾', emoji:'🦐', cat:'荤菜', time:25, kcal:380, protein:30, carb:30, fat:18, takeout:56,
    method:'蒸', proteinType:'虾',
    ing:[['虾',250,'g'],['粉丝',50,'g'],['蒜',3,'个'],['生抽',15,'ml']],
    steps:['粉丝泡软铺盘底','虾开背去线摆在粉丝上','蒜蓉热油拌生抽铺在虾上','水开蒸8分钟'] },
  { id:'d37', name:'醋溜绿豆芽', emoji:'🌱', cat:'素菜', time:8, kcal:120, protein:6, carb:18, fat:4, takeout:12,
    method:'炒', proteinType:'素',
    ing:[['绿豆芽',300,'g'],['青椒',30,'g'],['醋',10,'ml'],['盐',2,'g']],
    steps:['豆芽洗净沥干','大火快炒1分钟','沿锅边淋醋','加盐、青椒丝翻匀出锅'] },
  { id:'d38', name:'凉拌金针菇', emoji:'🍄', cat:'素菜', time:10, kcal:130, protein:8, carb:15, fat:6, takeout:14,
    method:'拌', proteinType:'素',
    ing:[['金针菇',250,'g'],['蒜',2,'个'],['生抽',10,'ml'],['醋',5,'ml']],
    steps:['金针菇去根焯水30秒','过凉水沥干','调蒜蓉生抽汁拌匀','冷藏5分钟更入味'] },
  { id:'d39', name:'清炒藕片', emoji:'🪷', cat:'素菜', time:12, kcal:200, protein:5, carb:35, fat:5, takeout:14,
    method:'炒', proteinType:'素',
    ing:[['藕',300,'g'],['青椒',30,'g'],['醋',5,'ml'],['盐',2,'g']],
    steps:['藕切薄片泡水','热油大火炒1分钟','淋少许醋保持脆白','加盐和青椒片翻匀'] },
  { id:'d40', name:'香菇青菜', emoji:'🍄', cat:'素菜', time:10, kcal:130, protein:7, carb:12, fat:7, takeout:14,
    method:'炒', proteinType:'素',
    ing:[['小白菜',250,'g'],['香菇',100,'g'],['蒜',2,'个'],['盐',2,'g']],
    steps:['香菇切片，青菜洗净','先下香菇炒出香味','下青菜炒软','加盐调味'] },
  { id:'d41', name:'红烧冬瓜', emoji:'🍈', cat:'素菜', time:12, kcal:130, protein:4, carb:18, fat:6, takeout:12,
    method:'烧', proteinType:'素',
    ing:[['冬瓜',400,'g'],['蒜',2,'个'],['生抽',10,'ml'],['老抽',3,'ml']],
    steps:['冬瓜去皮切块','少油煎至微黄','加生抽老抽和小半碗水','焖5分钟收汁'] },
  { id:'d42', name:'糖拌西红柿', emoji:'🍅', cat:'素菜', time:5, kcal:90, protein:2, carb:20, fat:1, takeout:8,
    method:'拌', proteinType:'素',
    ing:[['西红柿',2,'个'],['糖',10,'g']],
    steps:['西红柿切片装盘','均匀撒糖','腌2分钟出汁即可'] },
  { id:'d43', name:'蒸红薯', emoji:'🍠', cat:'主食', time:30, kcal:320, protein:6, carb:75, fat:1, takeout:8,
    method:'蒸', proteinType:'素',
    ing:[['红薯',400,'g']],
    steps:['红薯洗净','水开后上锅蒸25分钟','筷子能扎透就熟了'] },
  { id:'d44', name:'虎皮青椒', emoji:'🫑', cat:'素菜', time:12, kcal:180, protein:5, carb:20, fat:10, takeout:14,
    method:'煎', proteinType:'素',
    ing:[['青椒',300,'g'],['蒜',2,'个'],['生抽',10,'ml'],['醋',5,'ml'],['糖',3,'g']],
    steps:['青椒去蒂用锅铲按压','少油煎出虎皮纹','下蒜末、生抽醋糖的料汁','翻匀收汁'] },
  { id:'d45', name:'香煎豆腐', emoji:'🍮', cat:'素菜', time:12, kcal:280, protein:20, carb:10, fat:18, takeout:16,
    method:'煎', proteinType:'豆腐',
    ing:[['豆腐',300,'g'],['蒜',2,'个'],['生抽',10,'ml']],
    steps:['豆腐切块吸干水分','中小火煎至两面金黄','淋生抽蒜末汁','翻匀出锅'] },
  { id:'d46', name:'香菇鸡汤', emoji:'🍄', cat:'汤', time:50, kcal:300, protein:25, carb:10, fat:18, takeout:28,
    method:'煮', proteinType:'鸡肉',
    ing:[['鸡腿',200,'g'],['香菇',100,'g'],['姜',2,'个'],['盐',3,'g']],
    steps:['鸡腿切块焯水','加水姜片炖30分钟','下香菇再炖15分钟','加盐调味'] },
  { id:'d47', name:'番茄豆腐汤', emoji:'🍅', cat:'汤', time:12, kcal:180, protein:12, carb:10, fat:10, takeout:12,
    method:'煮', proteinType:'豆腐',
    ing:[['西红柿',1,'个'],['豆腐',200,'g'],['葱',1,'根'],['盐',2,'g']],
    steps:['西红柿炒出汁加水烧开','下豆腐块煮3分钟','加盐调味','撒葱花出锅'] },
  { id:'d48', name:'金针菇番茄汤', emoji:'🍄', cat:'汤', time:10, kcal:110, protein:5, carb:14, fat:4, takeout:10,
    method:'煮', proteinType:'素',
    ing:[['金针菇',150,'g'],['西红柿',1,'个'],['葱',1,'根'],['盐',2,'g']],
    steps:['西红柿炒出汁加水','下金针菇煮2分钟','加盐调味','撒葱花'] },
  { id:'d50', name:'葱油拌面', emoji:'🍜', cat:'主食', time:12, kcal:520, protein:12, carb:80, fat:16, takeout:16,
    method:'拌', proteinType:'素',
    ing:[['挂面',150,'g'],['葱',2,'根'],['生抽',15,'ml'],['食用油',20,'ml']],
    steps:['葱段小火熬出葱油','面煮熟捞入碗中','淋生抽和葱油','拌匀开吃'] },
  { id:'d51', name:'阳春面', emoji:'🍜', cat:'主食', time:10, kcal:440, protein:12, carb:80, fat:8, takeout:12,
    method:'煮', proteinType:'素',
    ing:[['挂面',150,'g'],['葱',1,'根'],['生抽',10,'ml'],['醋',5,'ml']],
    steps:['碗底放生抽、醋、几滴油','面煮熟连汤舀入碗','撒葱花即成'] },
];

const DISH_BY_ID = Object.fromEntries(DISHES.map(d => [d.id, d]));
const CATS = ['荤菜', '素菜', '汤', '主食'];

// 未收录食材的保鲜期默认值（按品类估算，天数）
const DEFAULT_SHELF = { '蔬菜': 5, '肉蛋': 3, '水产': 2, '主食': 180, '调料': 365, '其他': 7 };
function guessShelf(name, cat) {
  if (INGREDIENTS[name]) return INGREDIENTS[name].shelf;
  return DEFAULT_SHELF[cat] || 7;
}

// ===== 家庭画像（会员功能地基）=====
// 成员模板：kcalFactor 为饭量/热量系数（食材用量与热量按当量人数缩放）
const MEMBER_TEMPLATES = [
  { key: 'adult', label: '成人', emoji: '🧑', kcalFactor: 1.0 },
  { key: 'elder', label: '老人', emoji: '👵', kcalFactor: 0.7 },
  { key: 'child', label: '小孩', emoji: '🧒', kcalFactor: 0.6 },
  { key: 'diet',  label: '减脂', emoji: '🏃', kcalFactor: 0.8 },
  { key: 'fit',   label: '健身', emoji: '💪', kcalFactor: 1.2 },
];

// 常用忌口快捷标签 → 映射到食材库的食材名集合（辣单独走 noSpicy 开关）
const DISLIKE_TAGS = [
  { label: '海鲜',   items: ['虾', '鲈鱼'] },
  { label: '牛肉',   items: ['牛肉', '羊肉卷'] },
  { label: '猪肉',   items: ['猪里脊', '猪五花肉', '排骨', '腊肠'] },
  { label: '鸡蛋',   items: ['鸡蛋'] },
  { label: '牛奶',   items: ['牛奶'] },
  { label: '菌菇',   items: ['香菇', '金针菇'] },
  { label: '豆制品', items: ['豆腐'] },
  { label: '禽肉',   items: ['鸡胸肉', '鸡腿', '鸡翅'] },
];

// 默认家庭成员（新数据/迁移时使用）
function DEFAULT_MEMBERS() {
  return [
    { id: 'mem1', name: '我',   emoji: '🧑', kcalFactor: 1.0, noSpicy: false, dislikes: [], goal: 'balanced' },
    { id: 'mem2', name: '家人', emoji: '👩', kcalFactor: 1.0, noSpicy: false, dislikes: [], goal: 'balanced' },
  ];
}

// 健康目标模板：prompt 指令喂给大模型，goals 集合喂给规则打分
const GOAL_TEMPLATES = {
  balanced: { label: '均衡饮食', emoji: '⚖️', prompt: '正常均衡搭配' },
  slim:     { label: '减脂',     emoji: '🏃', prompt: '高蛋白（鸡胸/虾/蛋/豆腐）、少油少糖、多蔬菜，避免油炸和淀粉类' },
  muscle:   { label: '增肌',     emoji: '💪', prompt: '每餐必有高蛋白主菜（鸡胸/牛肉/虾/蛋），碳水适中' },
  sugar:    { label: '控糖',     emoji: '🩸', prompt: '低碳水，不放糖，主食减量，多蔬菜和蛋白' },
};

// 菜是否命中忌口食材（在 family.js 中与 buildFamilyFilter 一起导出）

// ===== AI 演示识别场景（“试试示例照片”轮换使用）=====
const RECOGNITION_SCENES = [
  { label:'番茄青菜组合', items:[['西红柿',3,0.94],['小白菜',300,0.91],['葱',2,0.85]] },
  { label:'肉类蛋类组合', items:[['猪五花肉',300,0.93],['鸡蛋',6,0.96],['青椒',200,0.9]] },
  { label:'根茎类组合',   items:[['土豆',600,0.95],['洋葱',1,0.92],['胡萝卜',2,0.9],['蒜',3,0.82]] },
  { label:'汤料组合',     items:[['排骨',500,0.93],['玉米',2,0.9],['冬瓜',600,0.88],['香菇',150,0.91]] },
];

// ===== 演示用“历史订单”（从订单导入功能）=====
const MOCK_ORDERS = [
  { platform:'小象超市', date:'11-19', items:[['鸡蛋',10],['牛奶',250],['西红柿',6]] },
  { platform:'盒马',     date:'11-15', items:[['猪里脊',400],['香菇',200],['小白菜',300]] },
];

// ===== 初始存粮：[食材名, 数量, N天后到期] =====
const SEED_PANTRY = [
  ['鸡蛋',8,15],['西红柿',4,2],['黄瓜',2,5],['土豆',800,25],['青椒',300,4],
  ['洋葱',2,20],['胡萝卜',3,15],['生菜',500,1],['小白菜',400,2],['香菇',200,5],
  ['猪里脊',400,3],['猪五花肉',200,3],['鸡胸肉',500,3],['花生米',150,100],
  ['大米',5000,200],['挂面',500,300],['紫菜',30,300],['可乐',660,150],['牛奶',500,7],
  ['盐',500,999],['糖',300,999],['食用油',1200,999],['生抽',600,999],['老抽',300,999],
  ['醋',500,999],['料酒',500,999],['蒜',6,30],['姜',2,30],['葱',4,10],
  ['干辣椒',50,999],['豆瓣酱',300,300],['孜然粉',40,999],['淀粉',300,999],
  ['排骨',600,3],['冬瓜',800,6],['玉米',2,7],['金针菇',200,5],
];

// ===== 核心计算：按选中的菜 + 人数（+ 份量系数），汇总需求、缺货、成本、热量 =====
function estimateMeal(dishIds, people, pantry, portion = 1) {
  const ids = (dishIds || []).filter(id => DISH_BY_ID[id]);   // 防御：AI 菜可能已被 LRU 淘汰
  const factor = people * (portion || 1);
  const need = {};                                   // 食材 -> 总需求量
  ids.forEach(id => {
    DISH_BY_ID[id].ing.forEach(([n, amt]) => { need[n] = (need[n] || 0) + amt * factor; });
  });
  const missing = {};                                // 食材 -> 建议购买量（按起售量取整）
  let buyCost = 0, homeCost = 0;
  for (const [name, qty] of Object.entries(need)) {
    const info = INGREDIENTS[name];
    if (!info) continue;
    homeCost += qty * info.price;                    // 食材成本按用量计价（含常备调料）
    if (info.staple) continue;
    const have = (pantry && pantry[name] && pantry[name].qty) || 0;
    const miss = Math.max(0, qty - have);
    if (miss > 0.001) {
      const buyQ = Math.max(info.minBuy, Math.ceil(miss));
      missing[name] = buyQ;
      buyCost += buyQ * info.price;
    }
  }
  const takeout = ids.reduce((s, id) => s + DISH_BY_ID[id].takeout, 0) * people;
  const macro = ids.reduce((a, id) => {
    const d = DISH_BY_ID[id];
    a.p += d.protein; a.c += d.carb; a.f += d.fat;
    return a;
  }, { p:0, c:0, f:0 });
  return {
    need, missing,
    homeCost: Math.round(homeCost * 10) / 10,
    buyCost: Math.round(buyCost * 10) / 10,
    takeout: Math.round(takeout * 10) / 10,
    saved: Math.max(0, Math.round((takeout - homeCost) * 10) / 10),
    kcal: ids.reduce((s, id) => s + DISH_BY_ID[id].kcal, 0),
    macro,
  };
}

// ===== 演示数据生成工具（store.seed 使用）=====
function mulberry32(a) {
  return function () {
    a |= 0; a = a + 0x6D2B79F5 | 0;
    let t = Math.imul(a ^ a >>> 15, 1 | a);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}
function pickDishes(rng, n) {
  const ids = DISHES.map(d => d.id);
  for (let i = ids.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [ids[i], ids[j]] = [ids[j], ids[i]];
  }
  return ids.slice(0, n);
}
function makeMeal(ts, ids, people) {
  const est = estimateMeal(ids, people, {});
  return {
    id: 'm' + Math.random().toString(36).slice(2, 9),
    ts, dishes: ids,
    names: ids.map(id => DISH_BY_ID[id].name),
    people,
    homeCost: est.homeCost, takeout: est.takeout, saved: est.saved,
    demo: true,   // 种子账单：不计入消耗预测/口味画像/AI 近期记录
  };
}

export {
  INGREDIENTS, DISHES, DISH_BY_ID, CATS, DEFAULT_SHELF, guessShelf,
  MEMBER_TEMPLATES, DISLIKE_TAGS, GOAL_TEMPLATES, DEFAULT_MEMBERS,
  RECOGNITION_SCENES, MOCK_ORDERS, SEED_PANTRY,
  estimateMeal, mulberry32, pickDishes, makeMeal,
};
