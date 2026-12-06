/* ===== 炒菜机器人接入层（未来硬件对接的接口面）=====
 * 设计原则：应用负责把「这顿饭」编译成机器可执行的工单（CookJob），
 * 机器人侧只需要实现 CookJob 解释器。人吃和机器人炒共用同一份菜谱数据，
 * 有 robotSteps 的菜可直接下发，没有的菜降级为人工烹饪模式。
 *
 * 对接方式（上线时三选一，工单格式不变）：
 *   1. 局域网直连：App → MQTT/HTTP → 家庭机器人（无云端依赖，响应最快）
 *   2. 云端中转：App → 云 API → 设备影子 → 机器人（支持远程下单，到家即开炒）
 *   3. 厂商 SDK：对接既有机器人生态时做协议适配层
 *
 * 安全约定：工单带 safety 字段（最高油温、要求人在场确认、油烟机联动），
 * 机器人在开火前必须回传 confirm_required 的确认事件，App 端可随时下发 abort。
 */
import { INGREDIENTS, DISH_BY_ID } from './data.js';

const ROBOT = {
  PROTOCOL: 'CookJob',
  VERSION: '0.2',

  // 把一顿饭编译为机器人工单
  // dishes: 含 robotSteps 的菜按顺序排入时间线（单灶串行，多灶并行留待 v0.3）
  buildJob(dishIds, people) {
    const menu = dishIds.map((id, i) => {
      const d = DISH_BY_ID[id];
      return {
        seq: i + 1,
        dish_id: id,
        name: d.name.replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu, '').trim(),
        servings: people,
        mode: d.robotSteps ? 'robot' : 'manual',   // 无结构化步骤的菜降级人工
      };
    });
    const timeline = [];
    let t = 0;
    dishIds.forEach(id => {
      const d = DISH_BY_ID[id];
      if (!d.robotSteps) return;
      d.robotSteps.forEach(s => {
        timeline.push({ t, device: 'burner_1', dish_id: id, ...s });
        t += s.duration_s || 0;
      });
    });
    // 备料清单（用量按人数缩放，烹饪时长不随人数线性缩放，由机器人侧自适应）
    const prep = [];
    const need = {};
    dishIds.forEach(id => DISH_BY_ID[id].ing.forEach(([n, amt]) => { need[n] = (need[n] || 0) + amt * people; }));
    Object.entries(need).forEach(([n, q]) => {
      const info = INGREDIENTS[n] || { unit: 'g' };
      prep.push({ name: n, qty: Math.round(q * 10) / 10, unit: info.unit, staple: !!info.staple });
    });
    return {
      protocol: this.PROTOCOL,
      version: this.VERSION,
      job_id: 'cj_' + Date.now().toString(36),
      created_at: new Date().toISOString(),
      servings: people,
      menu,
      prep,
      timeline,
      expected_duration_s: timeline.length ? Math.max(...timeline.map(s => s.t + (s.duration_s || 0))) : 0,
      safety: {
        max_temp_c: 220,
        requires_human_confirm: true,   // 开火前需确认人在厨房
        fume_extractor: 'auto',         // 油烟机联动
        abort_command: 'POST /robot/abort {job_id}',
      },
    };
  },

};

// 下发结果的文案：delivered 不是 true 时，不能说设备已经收到
export function dispatchResult(res) {
  if (res && res.delivered === true) return { delivered: true, text: '设备已收到工单' };
  if (res && res.needsConfirm) {
    return { delivered: false, text: res.error || '开火前需要确认有人在厨房。设备还没有收到工单。' };
  }
  if (res && res.aborted && res.delivered !== true) {
    return { delivered: false, text: res.message || '已取消。设备没有收到这张工单。' };
  }
  return { delivered: false, text: (res && (res.error || res.message)) || '没有连上真实设备' };
}

export { ROBOT };
