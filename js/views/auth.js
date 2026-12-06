/* ===== 视图：邮箱注册 / 登录 / 重置密码 ===== */
import { Session } from '../session.js';
import { esc } from '../utils.js';
import { icon } from '../icons.js';

export function vAuth() {
  const a = Session.auth;
  const isLogin = a.mode === 'login';
  const isReset = a.mode === 'reset';
  const agreed = !!a.agreed;
  const mail = Session.publicConfig && Session.publicConfig.mail;
  const mailHint = !Session.publicConfig
    ? '还没连上服务器时，注册会提示失败；服务器完全不可达才会降级为本机账号。'
    : (mail && mail.configured
      ? (mail.transport === 'sink' ? '当前验证码写入测试收件箱，不会发到真实邮箱。' : '验证码会发到这个邮箱。')
      : ((mail && mail.reason) || '邮件服务未配置，无法发送验证码。'));
  const oauth = (Session.publicConfig && Session.publicConfig.oauth) || [
    { id: 'wechat', label: '微信', configured: false, reason: '未配置' },
    { id: 'alipay', label: '支付宝', configured: false, reason: '未配置' },
    { id: 'generic', label: '通用 OAuth', configured: false, reason: '未配置' },
  ];
  return `
  <div class="auth">
    <div class="auth-hero">
      <div class="auth-logo">${icon('chef-hat')}</div>
      <h1>AI小灶</h1>
      <p>拍一下食材，今晚吃什么由 AI 帮你定</p>
    </div>

    <div class="card auth-card">
      <div class="auth-benefits">
        <div><i>${icon('bot')}</i><span><b>AI 智能排菜</b><small>按存粮/口味/健康目标现想菜单</small></span></div>
        <div><i>${icon('calendar-days')}</i><span><b>一周菜单</b><small>午晚 7 天一次排好，采购清单可跳转搜索</small></span></div>
        <div><i>${icon('piggy-bank')}</i><span><b>省钱账单</b><small>这月比下馆子省了多少一目了然</small></span></div>
      </div>
      <div class="auth-trial">当前<b>全部功能免费</b>，注册即可使用</div>

      <label for="auth-email">邮箱</label>
      <input id="auth-email" type="email" autocomplete="email" inputmode="email" maxlength="60"
             value="${esc(a.email)}" placeholder="you@example.com">
      ${isLogin ? '' : `
      <label for="auth-code">验证码</label>
      <div class="code-row">
        <input id="auth-code" inputmode="numeric" maxlength="6" autocomplete="one-time-code"
               value="${esc(a.code || '')}" placeholder="6 位验证码">
        <button class="btn ghost" data-act="auth-send-code">获取验证码</button>
      </div>`}
      <label for="auth-password">${isReset ? '新密码' : '密码'}</label>
      <input id="auth-password" type="password" autocomplete="${isLogin ? 'current-password' : 'new-password'}"
             maxlength="64" value="${esc(a.password)}" placeholder="至少 6 位">
      ${isLogin ? '' : `<small class="hint">${esc(mailHint)}</small>`}
      ${isReset ? '' : `<label class="checkline"><input type="checkbox" id="auth-agree" ${agreed ? 'checked' : ''}>
        我已阅读并同意《用户协议》与《隐私政策》</label>`}
      ${a.err ? `<small class="hint err">${esc(a.err)}</small>` : ''}
      <button class="btn primary" data-act="auth-submit">${isReset ? '重置密码' : (isLogin ? '登录' : '注册并开始使用')}</button>
      <div class="auth-switch">
        ${isLogin
          ? '<button class="linkbtn" data-act="auth-mode" data-arg="register">还没有账号？邮箱注册</button>'
          : (isReset
            ? '<button class="linkbtn" data-act="auth-mode" data-arg="login">返回登录</button>'
            : '<button class="linkbtn" data-act="auth-mode" data-arg="login">已有账号？用邮箱登录</button>')}
        ${isLogin ? '<button class="linkbtn" data-act="auth-mode" data-arg="reset">忘记密码</button>' : ''}
      </div>
      <div class="btnrow">
        ${oauth.map(p => `<button class="btn ghost" data-act="auth-oauth" data-arg="${esc(p.id)}">${esc(p.label)}登录${p.configured ? '' : '（未配置）'}</button>`).join('')}
      </div>
      <button class="btn ghost auth-guest" data-act="auth-guest">先随便逛逛</button>
      <small class="hint center">第三方登录只在配置了对应密钥后跳转；未配置会说明缺什么，不会假装登录成功。</small>
    </div>
  </div>`;
}
