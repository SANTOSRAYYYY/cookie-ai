"""后端接口测试：直接调用 api.handle（逻辑）+ 起真实服务器（路由）。

运行：python test/api_test.py
使用临时数据库，不会污染 ai_kitchen.db。
"""
import http.client as httpc
import http.server
import json
import os
import random
import socket
import subprocess
import sys
import tempfile
import time

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
TMP = tempfile.mkdtemp(prefix='aik_test_')
os.environ['AI_KITCHEN_DB'] = os.path.join(TMP, 'test.db')
os.environ['AI_KITCHEN_RATE'] = '50'      # 逻辑测试放宽限流，限流单独用独立 IP 验证
os.environ['AI_KITCHEN_EMAIL_RATE'] = '100'
os.environ['AI_KITCHEN_MAIL_SINK'] = os.path.join(TMP, 'mail.jsonl')
os.environ['AI_KITCHEN_BACKUP_DIR'] = os.path.join(TMP, 'backups')
os.environ.pop('SMTP_HOST', None)
os.environ.pop('SMTP_FROM', None)
sys.path.insert(0, ROOT)

import api  # noqa: E402

pass_n = 0
fail_n = 0


def ok(cond, name, detail=''):
    global pass_n, fail_n
    if cond:
        pass_n += 1
        print(f'  ✅ {name}')
    else:
        fail_n += 1
        print(f'  ❌ {name} {detail}')


def req(method, path, body=None, token=None, ip='10.0.0.1', extra=None):
    headers = dict(extra or {})
    if token:
        headers['Authorization'] = f'Bearer {token}'
    return api.handle(method, path, body, headers, ip)


def latest_code(email, purpose='register'):
    rows = []
    path = os.environ['AI_KITCHEN_MAIL_SINK']
    if os.path.exists(path):
        with open(path, encoding='utf-8') as f:
            for line in f:
                if line.strip():
                    rows.append(json.loads(line))
    for row in reversed(rows):
        if row['email'] == email and row['purpose'] == purpose:
            return row['code']
    raise AssertionError('没有收到验证码 ' + email)


def register(email, password, ip='10.0.0.1'):
    code, sent = req('POST', '/api/auth/send-code', {'email': email, 'purpose': 'register'}, ip=ip)
    if code != 200:
        return code, sent
    mail_code = latest_code(email)
    return req('POST', '/api/auth/register', {
        'email': email, 'password': password, 'code': mail_code, 'device': 'test-phone',
    }, ip=ip)


def section(name):
    print('\n▶ ' + name)


# ---------------- 初始化 ----------------
api.init_db()
EMAIL = 'chef@example.com'
PWD = 'cook123456'

# ---------------- 注册 ----------------
section('注册')
code, r = req('POST', '/api/auth/register', {'email': 'fresh@example.com', 'password': PWD})
ok(code == 400 and r.get('code') == 'code_required', '没有验证码不能注册', str(r))
code, r = register(EMAIL, PWD)
ok(code == 201 and r.get('token') and r['user']['email'] == EMAIL, '注册成功并发放 token', str(r)[:160])
ok(r.get('user', {}).get('emailVerified') is True, '注册后邮箱已验证')
TOKEN = r.get('token')
ok(len(TOKEN or '') > 30, 'token 长度合理')
sent_body = json.dumps(r, ensure_ascii=False)
ok(latest_code(EMAIL) not in sent_body, '接口响应里没有验证码明文')

code, r = req('POST', '/api/auth/register', {'email': EMAIL.upper(), 'password': PWD, 'code': '000000'})
ok(code == 409, '同邮箱（大小写不敏感）重复注册被拒', str(r))
code, r = req('POST', '/api/auth/register', {'email': 'bad-email', 'password': PWD})
ok(code == 400, '非法邮箱被拒', str(r))
code, r = req('POST', '/api/auth/register', {'email': 'a@b.co', 'password': '123'})
ok(code == 400, '过短密码被拒', str(r))

sink = os.environ.pop('AI_KITCHEN_MAIL_SINK')
os.environ.pop('SMTP_HOST', None)
code, r = req('POST', '/api/auth/send-code', {'email': 'nobody-mail@example.com', 'purpose': 'register'}, ip='10.1.1.1')
ok(code == 503 and r.get('code') == 'smtp_not_configured' and 'SMTP_HOST' in ''.join(r.get('missing') or []),
   '未配置 SMTP 时明确失败', str(r))
os.environ['AI_KITCHEN_MAIL_SINK'] = sink

# ---------------- 登录 ----------------
section('登录 / 身份')
code, r = req('POST', '/api/auth/login', {'email': EMAIL, 'password': 'wrongpass'})
ok(code == 401 and r.get('error') == '邮箱或密码不正确', '错误密码返回 401', str(r))
code, r = req('POST', '/api/auth/login', {'email': 'missing-user@example.com', 'password': 'whatever1'}, ip='8.8.4.4')
ok(code == 401 and r.get('error') == '邮箱或密码不正确', '未注册邮箱与错误密码同一句错误', str(r))
code, r = req('POST', '/api/auth/login', {'email': EMAIL, 'password': PWD})
ok(code == 200 and r.get('token'), '正确密码登录成功', str(r))
TOKEN2 = r.get('token')
ok(TOKEN2 != TOKEN, '每次登录发放不同 token')

code, r = req('GET', '/api/auth/me', token=TOKEN)
ok(code == 200 and r['user']['email'] == EMAIL, 'me 返回当前用户', str(r))
code, r = req('GET', '/api/auth/me', token='invalid')
ok(code == 401, '无效 token 被拒', str(r))
code, r = req('GET', '/api/auth/me')
ok(code == 401, '未带 token 被拒', str(r))

# ---------------- 数据快照 ----------------
section('数据同步')
code, r = req('GET', '/api/data', token=TOKEN)
ok(code == 200 and r['rev'] == 0 and r['data'] is None, '新账号无快照', str(r))

snapshot = {'__v': 6, 'pantry': {'土豆': {'qty': 500, 'expiry': '2026-12-31'}}, 'meals': []}
code, r = req('PUT', '/api/data', {'data': snapshot, 'baseRev': 0}, token=TOKEN)
ok(code == 200 and r['rev'] == 1, '首次上传 → rev=1', str(r))

code, r = req('GET', '/api/data', token=TOKEN)
ok(code == 200 and r['rev'] == 1 and r['data']['pantry']['土豆']['qty'] == 500, '拉取到上传的快照', str(r))

code, r = req('PUT', '/api/data', {'data': {'x': 1}, 'baseRev': 0}, token=TOKEN)
ok(code == 409 and r.get('data', {}).get('pantry', {}).get('土豆', {}).get('qty') == 500,
   'baseRev 落后返回 409 + 云端快照', str(r))

code, r = req('PUT', '/api/data', {'data': snapshot, 'baseRev': 1}, token=TOKEN)
ok(code == 200 and r['rev'] == 2, '基于最新 rev 提交成功 → rev=2', str(r))

secret_snap = {
    '__v': 6,
    'pantry': {'土豆': {'qty': 500, 'expiry': '2026-12-31'}},
    'meals': [],
    'accounts': {'a@b.c': {'pwdHash': 'should-not-store'}},
    'account': {'email': 'a@b.c', 'pwdHash': 'also-no'},
    'settings': {'apiKey': 'sk-secret', 'kcalGoal': 2000},
}
code, r = req('PUT', '/api/data', {'data': secret_snap, 'baseRev': 2}, token=TOKEN)
ok(code == 200 and r['rev'] == 3, '含敏感字段的快照仍可提交', str(r))
code, r = req('GET', '/api/data', token=TOKEN)
data = r.get('data') or {}
ok('accounts' not in data and 'pwdHash' not in (data.get('account') or {}) and 'apiKey' not in (data.get('settings') or {}),
   '云端快照不保存密码哈希和 apiKey', str(data)[:240])
ok(data.get('settings', {}).get('kcalGoal') == 2000 and data.get('pantry', {}).get('土豆', {}).get('qty') == 500,
   '剥离后业务数据还在', str(data)[:180])

code, r = req('PUT', '/api/data', {'data': 'not-an-object', 'baseRev': 2}, token=TOKEN)
ok(code == 400, '非法 data 类型被拒', str(r))

# 账号隔离
code, r = register('other@example.com', 'abc123456', ip='10.0.0.2')
TOKEN_OTHER = r.get('token')
code, r = req('GET', '/api/data', token=TOKEN_OTHER, ip='10.0.0.2')
ok(code == 200 and r['rev'] == 0, '另一个账号看不到别人的快照', str(r))

# token 过期
with api._conn() as c:
    c.execute('UPDATE sessions SET expires_at=? WHERE token_hash=?',
              (int(time.time()) - 10, api._token_hash(TOKEN2)))
    c.commit()
code, r = req('GET', '/api/auth/me', token=TOKEN2)
ok(code == 401, '过期 token 被拒绝', str(r))

# ---------------- 登出 ----------------
section('登出')
code, r = req('POST', '/api/auth/logout', token=TOKEN)
ok(code == 200, '登出成功', str(r))
code, r = req('GET', '/api/auth/me', token=TOKEN)
ok(code == 401, '登出后旧 token 失效', str(r))
code, r2 = req('POST', '/api/auth/login', {'email': EMAIL, 'password': PWD})
code, r = req('GET', '/api/auth/me', token=r2.get('token'))
ok(code == 200, '另一设备（新登录 token）仍有效', str(r))

# ---------------- 限流 ----------------
section('限流')
_old_limit = api.RATE_LIMIT
api.RATE_LIMIT = 3
blocked = False
for i in range(10):
    code, _ = req('POST', '/api/auth/login', {'email': 'nobody@example.com', 'password': 'x'}, ip='9.9.9.9')
    if code == 429:
        blocked = True
        break
api.RATE_LIMIT = _old_limit
ok(blocked, '同一 IP 连续尝试触发 429')

# ---------------- 会话 / 重置密码 ----------------
section('多设备会话')
code, r = req('POST', '/api/auth/login', {'email': EMAIL, 'password': PWD, 'device': 'phone-a'})
ok(code == 200 and r.get('token'), '为会话测试重新登录', str(r)[:80])
TOKEN = r.get('token')
code, sessions = req('GET', '/api/auth/sessions', token=TOKEN)
ok(code == 200 and any(s['current'] for s in sessions['sessions']), '能列出当前会话', str(sessions)[:180])
code, r = req('POST', '/api/auth/login', {'email': EMAIL, 'password': PWD, 'device': 'kitchen-tablet'}, ip='10.8.8.8')
OTHER = r.get('token')
code, sessions = req('GET', '/api/auth/sessions', token=TOKEN)
tablet = next(s for s in sessions['sessions'] if 'tablet' in (s.get('device') or ''))
ok(not tablet['current'], '能看到另一台设备')
current_id = next(s['id'] for s in sessions['sessions'] if s['current'])
code, r = req('POST', '/api/auth/sessions/revoke', {'sessionId': current_id}, token=TOKEN)
ok(code == 400, '不能用撤销接口注销本机', str(r))
code, r = req('POST', '/api/auth/sessions/revoke', {'sessionId': tablet['id']}, token=TOKEN)
ok(code == 200, '可以注销其他设备', str(r))
code, r = req('GET', '/api/auth/me', token=OTHER)
ok(code == 401, '被注销的设备 token 失效', str(r))
code, r = req('GET', '/api/auth/me', token=TOKEN)
ok(code == 200, '本机 token 仍然有效', str(r))

section('重置密码')
code, r = req('POST', '/api/auth/send-code', {'email': EMAIL, 'purpose': 'reset'})
ok(code == 200 and r.get('transport') == 'sink', '重置验证码走测试收件箱', str(r))
reset_code = latest_code(EMAIL, 'reset')
code, r = req('POST', '/api/auth/reset', {'email': EMAIL, 'password': 'newpass123', 'code': '000000'})
ok(code == 400, '错误验证码不能重置', str(r))
code, r = req('POST', '/api/auth/reset', {'email': EMAIL, 'password': 'newpass123', 'code': reset_code})
ok(code == 200, '正确验证码可以重置', str(r))
code, r = req('GET', '/api/auth/me', token=TOKEN)
ok(code == 401, '重置后旧会话全部失效', str(r))
code, r = req('POST', '/api/auth/login', {'email': EMAIL, 'password': PWD})
ok(code == 401, '旧密码失效', str(r))
code, r = req('POST', '/api/auth/login', {'email': EMAIL, 'password': 'newpass123'})
ok(code == 200 and r.get('token'), '新密码可以登录', str(r)[:80])
TOKEN = r.get('token')
PWD = 'newpass123'

# ---------------- 推送 / 支付 / OAuth / 机器人 ----------------
section('Web Push')
code, r = req('GET', '/api/push/vapid')
ok(r.get('enabled') is False and 'VAPID' in r.get('reason', ''), '未配置 VAPID 时说明原因', str(r))
code, r = req('POST', '/api/push/test', token=TOKEN)
ok(code == 503 and r.get('delivered') is False, '未配置时测试推送不会假装成功', str(r))

from cryptography.hazmat.primitives.asymmetric import ec, rsa
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import padding
import base64
import secrets_util
import webpush

vapid = ec.generate_private_key(ec.SECP256R1())
os.environ['VAPID_PRIVATE_KEY'] = secrets_util.b64url_encode(vapid.private_numbers().private_value.to_bytes(32, 'big'))
os.environ['VAPID_PUBLIC_KEY'] = secrets_util.b64url_encode(vapid.public_key().public_bytes(
    serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint))
os.environ['VAPID_SUBJECT'] = 'mailto:push@example.com'
code, r = req('GET', '/api/push/vapid')
ok(r.get('enabled') is True and r.get('publicKey'), '配置 VAPID 后返回公钥', str(r)[:80])

push_box = {'body': b'', 'status': 0}

class PushHandler(http.server.BaseHTTPRequestHandler):
    def do_POST(self):
        n = int(self.headers.get('Content-Length', '0'))
        push_box['body'] = self.rfile.read(n)
        push_box['auth'] = self.headers.get('Authorization', '')
        self.send_response(201)
        self.end_headers()
    def log_message(self, fmt, *args):
        return

push_httpd = http.server.ThreadingHTTPServer(('127.0.0.1', 0), PushHandler)
push_port = push_httpd.server_address[1]
push_thread = __import__('threading').Thread(target=push_httpd.serve_forever, daemon=True)
push_thread.start()
ua = ec.generate_private_key(ec.SECP256R1())
ua_pub = ua.public_key().public_bytes(serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint)
auth_secret = os.urandom(16)
sub = {
    'endpoint': f'http://127.0.0.1:{push_port}/push',
    'keys': {'p256dh': secrets_util.b64url_encode(ua_pub), 'auth': secrets_util.b64url_encode(auth_secret)},
}
code, r = req('POST', '/api/push/subscribe', sub, token=TOKEN)
ok(code == 200, '可以保存推送订阅', str(r))
code, r = req('POST', '/api/push/test', token=TOKEN)
ok(code == 200 and r.get('delivered') is True, '推送请求真正发到了端点', str(r))
plain = webpush.decrypt(push_box['body'], ua, auth_secret)
ok(b'\\u63a8\\u9001' in plain or '推送通道已接通'.encode() in plain, '推送正文可被订阅方解密', plain[:80])
ok(push_box.get('auth', '').startswith('vapid '), '带了 VAPID 认证头')
push_httpd.shutdown()
for key in ('VAPID_PRIVATE_KEY', 'VAPID_PUBLIC_KEY', 'VAPID_SUBJECT'):
    os.environ.pop(key, None)
code, r = req('GET', '/api/push/vapid')
ok(r.get('enabled') is False, '卸下密钥后推送再次关闭')

section('支付宝沙箱')
code, r = req('POST', '/api/pay/alipay/create', {'plan': 'monthly'}, token=TOKEN)
ok(code == 503 and r.get('code') == 'alipay_not_configured' and r.get('paid') is False, '没有商户密钥不会假装支付成功', str(r))

def pem_pair():
    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    priv = key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()).decode()
    pub = key.public_key().public_bytes(serialization.Encoding.PEM, serialization.PublicFormat.SubjectPublicKeyInfo).decode()
    return priv, pub

merchant_priv, _merchant_pub = pem_pair()
platform_priv, platform_pub = pem_pair()
os.environ['ALIPAY_APP_ID'] = '2021000000000000'
os.environ['ALIPAY_PRIVATE_KEY'] = merchant_priv
os.environ['ALIPAY_PUBLIC_KEY'] = platform_pub
os.environ['ALIPAY_NOTIFY_URL'] = 'http://127.0.0.1/api/pay/alipay/notify'
os.environ['ALIPAY_GATEWAY'] = 'https://openapi.alipaydev.com/gateway.do'
code, r = req('POST', '/api/pay/alipay/create', {'plan': 'monthly'}, token=TOKEN)
ok(code == 200 and r.get('paid') is False and r.get('status') == 'pending' and 'sign=' in r.get('payUrl', ''),
   '创建订单只返回待支付链接', str(r)[:160])
ORDER = r.get('orderId')
from urllib.parse import parse_qs, urlsplit
query = {k: v[-1] for k, v in parse_qs(urlsplit(r['payUrl']).query).items()}
import payments
signed_ok = False
try:
    merchant_key = serialization.load_pem_private_key(merchant_priv.encode(), password=None)
    unsigned = '&'.join(f'{k}={query[k]}' for k in sorted(query) if k != 'sign' and query[k] != '').encode()
    merchant_key.public_key().verify(base64.b64decode(query['sign']), unsigned, padding.PKCS1v15(), hashes.SHA256())
    signed_ok = True
except Exception as e:  # noqa: BLE001
    signed_ok = False
    print('  sign error', type(e).__name__, e)
ok(signed_ok, '支付链接的 RSA2 签名能用商户公钥验过')
code, row = req('GET', '/api/pay/orders/' + ORDER, token=TOKEN)
ok(code == 200 and row['order']['paid'] is False, '查单仍是未支付', str(row))

def sign_with(pem, params):
    key = serialization.load_pem_private_key(pem.encode(), password=None)
    content = '&'.join(f'{k}={params[k]}' for k in sorted(params) if k != 'sign' and params[k] != '')
    return base64.b64encode(key.sign(content.encode(), padding.PKCS1v15(), hashes.SHA256())).decode()

bad = {'out_trade_no': ORDER, 'total_amount': '19.00', 'trade_status': 'TRADE_SUCCESS', 'app_id': '2021000000000000', 'trade_no': 't1', 'sign_type': 'RSA2', 'sign': 'bm90LXNpZw=='}
code, r = req('POST', '/api/pay/alipay/notify', bad)
ok(code == 400 and r.get('paid') is False, '验签失败不会入账', str(r)[:160])
wrong = {'out_trade_no': ORDER, 'total_amount': '0.01', 'trade_status': 'TRADE_SUCCESS', 'app_id': '2021000000000000', 'trade_no': 't2', 'sign_type': 'RSA2'}
wrong['sign'] = sign_with(platform_priv, wrong)
code, r = req('POST', '/api/pay/alipay/notify', wrong)
ok(code == 400 and r.get('paid') is False, '金额不一致不会入账', str(r)[:160])
ok(payments.amounts_equal('19.00', '19.0') and not payments.amounts_equal('19.00', '0.01') and not payments.amounts_equal('19.00', 'abc'),
   '金额按数值比较，非法字符串不相等')
note = {'out_trade_no': ORDER, 'total_amount': '19.0', 'trade_status': 'TRADE_SUCCESS', 'app_id': '2021000000000000', 'trade_no': 't3', 'sign_type': 'RSA2'}
note['sign'] = sign_with(platform_priv, note)
code, r = req('POST', '/api/pay/alipay/notify', note)
ok(code == 200 and r.get('paid') is True, '验签通过后才入账', str(r)[:160])
code, me = req('GET', '/api/auth/me', token=TOKEN)
ok(me['user']['plan'] == 'monthly' and me['user']['planExpiresAt'] > 0, '会员到期时间写进账号', str(me))
first_exp = me['user']['planExpiresAt']
code, r = req('POST', '/api/pay/alipay/notify', note)
ok(code == 200, '重复通知不报错', str(r)[:80])
code, me = req('GET', '/api/auth/me', token=TOKEN)
ok(me['user']['planExpiresAt'] == first_exp, '重复通知不会把会员期限再延长一次')
for key in ('ALIPAY_APP_ID', 'ALIPAY_PRIVATE_KEY', 'ALIPAY_PUBLIC_KEY', 'ALIPAY_NOTIFY_URL', 'ALIPAY_GATEWAY'):
    os.environ.pop(key, None)

section('OAuth 脚手架')
code, r = req('GET', '/api/auth/oauth/wechat/start')
ok(code == 503 and r.get('code') == 'oauth_not_configured' and 'token' not in r, '微信未配置时不发登录态', str(r))
code, r = req('GET', '/api/auth/oauth/alipay/start')
ok(code == 503 and 'token' not in r, '支付宝登录未配置时不发登录态', str(r))

class OAuthHandler(http.server.BaseHTTPRequestHandler):
    def do_POST(self):
        n = int(self.headers.get('Content-Length', '0'))
        self.rfile.read(n)
        body = json.dumps({'access_token': 'tok-test', 'email': 'oauth-user@example.com', 'sub': 'sub-1'}).encode()
        self.send_response(200)
        self.send_header('Content-Type', 'application/json')
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)
    def log_message(self, fmt, *args):
        return

oauth_httpd = http.server.ThreadingHTTPServer(('127.0.0.1', 0), OAuthHandler)
oauth_port = oauth_httpd.server_address[1]
__import__('threading').Thread(target=oauth_httpd.serve_forever, daemon=True).start()
os.environ['OAUTH_CLIENT_ID'] = 'cid'
os.environ['OAUTH_CLIENT_SECRET'] = 'csecret'
os.environ['OAUTH_AUTHORIZE_URL'] = f'http://127.0.0.1:{oauth_port}/authorize'
os.environ['OAUTH_TOKEN_URL'] = f'http://127.0.0.1:{oauth_port}/token'
os.environ['OAUTH_REDIRECT_URI'] = 'http://127.0.0.1/api/auth/oauth/generic/callback'
code, r = req('GET', '/api/auth/oauth/generic/start')
ok(code == 200 and 'code_challenge=' in r.get('url', '') and 'token' not in r, '通用 OAuth 只返回授权地址', str(r)[:180])
state = parse_qs(urlsplit(r['url']).query)['state'][-1]
code, r = req('GET', f'/api/auth/oauth/generic/callback?code=abc&state={state}', extra={'Accept': 'application/json'})
ok(code == 200 and r.get('token') and r['user']['email'] == 'oauth-user@example.com', '换票成功后才建立会话', str(r)[:180])
code, r = req('GET', f'/api/auth/oauth/generic/callback?code=abc&state={state}', extra={'Accept': 'application/json'})
ok(code == 400, 'state 不能重复使用', str(r))
oauth_httpd.shutdown()
for key in ('OAUTH_CLIENT_ID', 'OAUTH_CLIENT_SECRET', 'OAUTH_AUTHORIZE_URL', 'OAUTH_TOKEN_URL', 'OAUTH_REDIRECT_URI'):
    os.environ.pop(key, None)

section('CookJob 适配')
code, r = req('POST', '/api/robot/preview', {'job': {'protocol': 'CookJob', 'job_id': 'cj_prev', 'safety': {'requires_human_confirm': True}, 'timeline': [{'action': 'heat'}]}})
ok(code == 200 and r.get('delivered') is False and r.get('preview') is True, '未配置时预览仍然可用', str(r))
code, r = req('POST', '/api/robot/dispatch', {'job': {'protocol': 'CookJob', 'job_id': 'cj_prev', 'safety': {'requires_human_confirm': True}}}, token=TOKEN)
ok(code == 503 and r.get('delivered') is False and r.get('code') == 'vendor_not_configured', '未配置时不会声称已下发', str(r))

robot_hits = []

class RobotHandler(http.server.BaseHTTPRequestHandler):
    def do_POST(self):
        n = int(self.headers.get('Content-Length', '0'))
        robot_hits.append((self.path, self.rfile.read(n)))
        raw = b'{"ok":true}'
        self.send_response(200)
        self.send_header('Content-Type', 'application/json')
        self.send_header('Content-Length', str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)
    def log_message(self, fmt, *args):
        return

robot_httpd = http.server.ThreadingHTTPServer(('127.0.0.1', 0), RobotHandler)
robot_port = robot_httpd.server_address[1]
__import__('threading').Thread(target=robot_httpd.serve_forever, daemon=True).start()
os.environ['COOKJOB_VENDOR'] = 'http'
os.environ['COOKJOB_HTTP_URL'] = f'http://127.0.0.1:{robot_port}/cook'
job = {'protocol': 'CookJob', 'job_id': 'cj_live', 'safety': {'requires_human_confirm': True}, 'timeline': [{'action': 'heat', 'duration_s': 5}]}
code, r = req('POST', '/api/robot/preview', {'job': job}, token=TOKEN)
ok(code == 200 and r.get('delivered') is False and not robot_hits, '预览不联系设备', str(r))
code, r = req('POST', '/api/robot/dispatch', {'job': job}, token=TOKEN)
ok(code == 200 and r.get('delivered') is False and r.get('needsConfirm') is True and not robot_hits, '确认前不下发', str(r))
code, r = req('POST', '/api/robot/abort', {'job_id': 'cj_live'}, token=TOKEN)
ok(code == 200 and r.get('aborted') is True and r.get('delivered') is False and not robot_hits, '未下发的工单可以取消', str(r))
code, r = req('POST', '/api/robot/dispatch', {'job': job}, token=TOKEN)
ok(r.get('needsConfirm') is True and not robot_hits, '再次等待确认')
code, r = req('POST', '/api/robot/confirm', {'job_id': 'cj_live'}, token=TOKEN)
ok(code == 200 and r.get('delivered') is True and robot_hits and robot_hits[0][0].endswith('/jobs'), '确认后才发到设备', str(r))
code, r = req('POST', '/api/robot/abort', {'job_id': 'cj_live'}, token=TOKEN)
ok(code == 200 and r.get('aborted') is True and any(path.endswith('/abort') for path, _body in robot_hits), '已下发的工单会发送中止', str(r))
robot_httpd.shutdown()
os.environ.pop('COOKJOB_VENDOR', None)
os.environ.pop('COOKJOB_HTTP_URL', None)

section('迁移与备份')
status = subprocess.run([sys.executable, 'scripts/migrate.py', '--status'], cwd=ROOT, env=os.environ.copy(), capture_output=True, text=True)
ok(status.returncode == 0 and 'schema: 5 / 5' in status.stdout, '迁移状态为当前版本', status.stdout)
again = subprocess.run([sys.executable, 'scripts/migrate.py'], cwd=ROOT, env=os.environ.copy(), capture_output=True, text=True)
ok(again.returncode == 0 and '5 -> 5' in again.stdout, '重复迁移是空操作', again.stdout)
backup = subprocess.run([sys.executable, 'scripts/backup.py', '--retain', '2'], cwd=ROOT, env=os.environ.copy(), capture_output=True, text=True)
ok(backup.returncode == 0 and 'backup:' in backup.stdout, '备份脚本写出数据库副本', backup.stdout + backup.stderr)
ok(any(name.endswith('.db') for name in os.listdir(os.environ['AI_KITCHEN_BACKUP_DIR'])), '备份文件存在')

section('公开跳转地址')
ok(api._public_http('https://user:secret@search.example/q') == '', '带账号的跳转地址不会公开')
ok(api._public_http('https://search.example/q?x=1') == 'https://search.example/q?x=1', '普通 https 搜索地址保留')
ok(api._public_http('javascript:alert(1)') == '', 'javascript 地址被丢掉')
ok('https://' not in api._redact_remote('push https://push.example/abc failed') and '[endpoint]' in api._redact_remote('https://push.example/abc'),
   '推送错误里的地址会被抹掉')

section('支付宝换票验签')
import base64
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import padding, rsa
import oauth_flow
_oauth_key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
_oauth_pub = _oauth_key.public_key().public_bytes(
    serialization.Encoding.PEM, serialization.PublicFormat.SubjectPublicKeyInfo,
).decode()
_oauth_node = '{"user_id":"2088","access_token":"tok"}'
_oauth_sig = base64.b64encode(_oauth_key.sign(_oauth_node.encode(), padding.PKCS1v15(), hashes.SHA256())).decode()
_oauth_raw = '{"alipay_system_oauth_token_response":' + _oauth_node + ',"sign":"' + _oauth_sig + '"}'
_oauth_ok = oauth_flow.verify_alipay_payload(_oauth_raw, _oauth_pub)
ok(_oauth_ok['alipay_system_oauth_token_response']['user_id'] == '2088', '签名相符的支付宝响应可以通过')
try:
    oauth_flow.verify_alipay_payload(_oauth_raw.replace('2088', '9999'), _oauth_pub)
    ok(False, '改过的支付宝响应不能通过验签')
except RuntimeError as e:
    ok('验签失败' in str(e), '改过的支付宝响应不能通过验签', str(e))
try:
    oauth_flow.verify_alipay_payload('{"alipay_system_oauth_token_response":' + _oauth_node + '}', _oauth_pub)
    ok(False, '没有签名的支付宝响应不能登录')
except RuntimeError as e:
    ok('没有签名' in str(e), '没有签名的支付宝响应不能登录', str(e))

# ---------------- HTTP 路由（真实服务器） ----------------
section('HTTP 路由 / 静态安全')


def free_port():
    s = socket.socket()
    s.bind(('127.0.0.1', 0))
    p = s.getsockname()[1]
    s.close()
    return p


PORT = free_port()
env = dict(os.environ, AI_KITCHEN_DB=os.environ['AI_KITCHEN_DB'], AI_KITCHEN_RATE='50',
            MARKET_XIAOXIANG_H5='javascript:alert(1)')
proc = subprocess.Popen([sys.executable, 'server.py', str(PORT)], cwd=ROOT, env=env,
                        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
try:
    for _ in range(50):
        try:
            c = httpc.HTTPConnection('127.0.0.1', PORT, timeout=1)
            c.request('GET', '/api/status')
            if c.getresponse().status == 200:
                break
        except Exception:
            time.sleep(0.1)

    def http(method, path, body=None, token=None):
        c = httpc.HTTPConnection('127.0.0.1', PORT, timeout=10)
        headers = {'Content-Type': 'application/json'}
        if token:
            headers['Authorization'] = f'Bearer {token}'
        payload = json.dumps(body).encode() if body is not None else None
        c.request(method, path, body=payload, headers=headers)
        r = c.getresponse()
        raw = r.read()
        try:
            return r.status, json.loads(raw)
        except Exception:
            return r.status, raw

    http_email = f'http{random.randint(1, 99999)}@example.com'
    code, r = http('POST', '/api/auth/send-code', {'email': http_email, 'purpose': 'register'})
    ok(code == 200 and r.get('transport') == 'sink', 'HTTP 发送验证码', str(r)[:120])
    code, r = http('POST', '/api/auth/register', {'email': http_email, 'password': 'abc123456', 'code': latest_code(http_email)})
    ok(code == 201 and r.get('token'), 'HTTP 注册可用', str(r)[:120])
    t = r.get('token')
    code, r = http('PUT', '/api/data', {'data': {'hello': 'world'}, 'baseRev': 0}, token=t)
    ok(code == 200 and r.get('rev') == 1, 'HTTP 上傳快照可用', str(r))
    code, r = http('GET', '/api/data', token=t)
    ok(code == 200 and r['data']['hello'] == 'world', 'HTTP 拉取快照可用', str(r))
    code, r = http('GET', '/api/auth/me', token=t)
    ok(code == 200, 'HTTP me 可用', str(r))

    code, r = http('GET', '/apikey.txt')
    ok(code == 403, 'apikey.txt 被屏蔽', str(code))
    code, r = http('GET', '/ai_kitchen.db')
    ok(code == 403, '数据库文件被屏蔽', str(code))
    code, r = http('GET', '/api.py')
    ok(code == 403, '服务端源码被屏蔽', str(code))
    code, r = http('GET', '/scripts/migrate.py')
    ok(code == 403, '脚本目录被屏蔽', str(code))
    code, r = http('GET', '/.env')
    ok(code == 403, '.env 被屏蔽', str(code))
    code, pub = http('GET', '/api/config/public')
    blob = json.dumps(pub, ensure_ascii=False) if isinstance(pub, dict) else str(pub)
    channels = (pub.get('market') or {}).get('channels') or []
    xiaoxiang = next((c for c in channels if c.get('id') == 'xiaoxiang'), {})
    ok(code == 200 and 'BEGIN ' not in blob and 'sk-' not in blob and 'javascript:' not in blob
       and pub.get('market', {}).get('officialOrderApi') is False and xiaoxiang.get('h5') == '',
       '公开配置不含密钥，且不声称商超有官方下单接口', blob[:220])
    code, r = http('GET', '/js/app.js')
    ok(code == 200, '静态资源正常', str(code))
    code, r = http('POST', '/api/chat', {'messages': [{'role': 'user', 'content': 'x'}] * 40})
    ok(code == 400 and r.get('error') == 'too many messages', '过多对话轮次被拒绝', str(r)[:80])
finally:
    proc.terminate()
    try:
        proc.wait(timeout=5)
    except Exception:
        proc.kill()

# ---------------- 汇总 ----------------
print(f'\n========== {pass_n} 通过 / {fail_n} 失败 ==========')
sys.exit(1 if fail_n else 0)
