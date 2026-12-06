/* ===== 视图：拍照识别 / ⚡快速模式 ===== */
import { Session } from '../session.js';
import { esc } from '../utils.js';
import { icon } from '../icons.js';

export function vRecognize() {
  const r = Session.recog;
  const quick = Session.quickFlow;
  let body;
  if (!r.img) {
    body = `
      <div class="card dz">
        <div class="dz-emoji">${icon('camera')}</div>
        <p>拍一张冰箱 / 食材的照片<br>AI 识别后直接排好今晚的菜单</p>
        <button class="btn primary" data-act="quick-photo">${icon('camera')} 拍一下，今晚吃啥直接定</button>
        <button class="btn ghost" data-act="demo-photo">${icon('sparkles')} 示例照片：一键出菜单</button>
        <div class="divline"></div>
        <button class="btn ghost" data-act="choose-photo">${icon('image')} 普通模式：只识别入库</button>
        <button class="btn ghost" data-act="demo-photo-normal">${icon('sparkles')} 示例：只识别入库</button>
        <small class="hint">快速模式：识别 → 自动入库 → AI 排菜 → 确认页，全程不用挑。保鲜期也由 AI 按食材新鲜度自动估算。</small>
      </div>`;
  } else {
    const preview = r.img === 'demo'
      ? `<div class="demoimg"><span>🥬🍅🥩</span><small>示例照片 · ${esc(r.sceneLabel)}</small></div>`
      : `<img class="rimg" src="${r.img}" alt="食材照片">`;
    if (Session.quickPhase === 'recognizing') {
      body = `${preview}<div class="card loading"><div class="spin"></div><p>AI 正在识别食材和新鲜度…</p></div>`;
    } else if (Session.quickPhase === 'planning') {
      body = `${preview}<div class="card loading"><div class="spin"></div><p>食材入库完成，AI 正在排今晚的菜单…</p></div>`;
    } else if (r.loading) {
      body = `${preview}<div class="card loading"><div class="spin"></div><p>AI 正在识别食材…</p></div>`;
    } else {
      const rows = (r.items || []).length ? (r.items || []).map((it, i) => `
        <div class="rrow">
          <input type="checkbox" data-rchk="${i}" ${r.chosen[i] ? 'checked' : ''} aria-label="入库 ${esc(it.name)}">
          <span class="pe">${esc(it.emoji)}</span>
          <div class="pinfo"><b>${esc(it.name)}</b><small>${esc(it.cat)} · 约可存${it.shelf}天（AI估算）</small></div>
          <span class="conf" title="识别置信度"><i style="width:${Math.round(it.conf * 100)}%"></i></span>
          <small class="mut" style="width:30px">${Math.round(it.conf * 100)}%</small>
          <input class="rqty" type="number" data-rqty="${i}" value="${it.qty}" min="0" aria-label="${esc(it.name)} 数量">
          <span class="mut">${esc(it.unit)}</span>
        </div>`).join('') : `<div class="empty">没认出食材，换个角度重拍试试
          <div class="btnrow">
            <button class="btn ghost" data-act="open-manual">手动添加</button>
            <button class="btn ghost" data-act="demo-photo-normal">用示例照片</button>
          </div></div>`;
      body = `
        ${preview}
        <div class="card"><div class="row"><b>识别结果</b><small class="mut">数量与保鲜期可改</small></div>${rows}</div>
        <button class="btn primary" data-act="confirm-add">${icon('check')} 确认入库</button>
        <button class="btn ghost" data-act="retake">${icon('refresh-cw')} 重拍 / 换一张</button>`;
    }
  }
  return `
  <div class="top"><button class="back" data-act="recog-back" aria-label="返回厨房">${icon('arrow-left')}</button><h1>${quick ? '⚡ 快速出菜单' : '拍照识别食材'}</h1></div>
  ${body}`;
}
