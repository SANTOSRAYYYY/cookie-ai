"""OAuth 脚手架：微信、支付宝、通用 OAuth 客户端。

未配置的提供方只返回原因，不发放登录态。
通用提供方会带着 PKCE 去换 token；换票失败不会创建用户。
"""
import base64
import hashlib
import json
import os
import secrets
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime

from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import padding

import secrets_util


def _missing(names):
    return [name for name in names if not os.environ.get(name, '').strip()]


def providers():
    specs = [
        ('wechat', '微信', ('WECHAT_OAUTH_APP_ID', 'WECHAT_OAUTH_SECRET', 'WECHAT_OAUTH_REDIRECT')),
        ('alipay', '支付宝', (
            'ALIPAY_OAUTH_APP_ID', 'ALIPAY_OAUTH_PRIVATE_KEY', 'ALIPAY_OAUTH_PUBLIC_KEY', 'ALIPAY_OAUTH_REDIRECT',
        )),
        ('generic', '通用 OAuth', (
            'OAUTH_CLIENT_ID', 'OAUTH_CLIENT_SECRET', 'OAUTH_AUTHORIZE_URL',
            'OAUTH_TOKEN_URL', 'OAUTH_REDIRECT_URI',
        )),
    ]
    out = []
    for pid, label, keys in specs:
        missing = _missing(keys)
        out.append({
            'id': pid,
            'label': label,
            'configured': not missing,
            'reason': '' if not missing else ('未配置 ' + '、'.join(missing)),
        })
    return out


def _provider(pid):
    for item in providers():
        if item['id'] == pid:
            return item
    return None


def new_pkce():
    verifier = secrets.token_urlsafe(32)
    digest = hashlib.sha256(verifier.encode('ascii')).digest()
    return verifier, secrets_util.b64url_encode(digest)


def build_authorize(provider, state, challenge):
    item = _provider(provider)
    if not item:
        return None, {'error': '未知登录方式', 'code': 'oauth_unknown'}
    if not item['configured']:
        return None, {'error': item['label'] + '登录未配置：' + item['reason'], 'code': 'oauth_not_configured'}
    if provider == 'wechat':
        query = urllib.parse.urlencode({
            'appid': os.environ['WECHAT_OAUTH_APP_ID'].strip(),
            'redirect_uri': os.environ['WECHAT_OAUTH_REDIRECT'].strip(),
            'response_type': 'code',
            'scope': os.environ.get('WECHAT_OAUTH_SCOPE', 'snsapi_userinfo').strip(),
            'state': state,
        })
        return 'https://open.weixin.qq.com/connect/oauth2/authorize?' + query + '#wechat_redirect', None
    if provider == 'alipay':
        query = urllib.parse.urlencode({
            'app_id': os.environ['ALIPAY_OAUTH_APP_ID'].strip(),
            'scope': os.environ.get('ALIPAY_OAUTH_SCOPE', 'auth_user').strip(),
            'redirect_uri': os.environ['ALIPAY_OAUTH_REDIRECT'].strip(),
            'state': state,
        })
        return 'https://openauth.alipay.com/oauth2/publicAppAuthorize.htm?' + query, None
    query = urllib.parse.urlencode({
        'response_type': 'code',
        'client_id': os.environ['OAUTH_CLIENT_ID'].strip(),
        'redirect_uri': os.environ['OAUTH_REDIRECT_URI'].strip(),
        'scope': os.environ.get('OAUTH_SCOPE', 'openid email').strip(),
        'state': state,
        'code_challenge': challenge,
        'code_challenge_method': 'S256',
    })
    base = os.environ['OAUTH_AUTHORIZE_URL'].strip()
    joiner = '&' if '?' in base else '?'
    return base + joiner + query, None


def _alipay_material(name):
    raw = os.environ.get(name, '').strip()
    if raw.startswith('file:'):
        with open(raw[5:], encoding='utf-8') as f:
            return f.read()
    if raw and os.path.isfile(raw) and 'BEGIN' not in raw:
        with open(raw, encoding='utf-8') as f:
            return f.read()
    return raw.replace('\\n', '\n')


def _alipay_token(code):
    """向配置的支付宝网关换票。网关失败或没有 user_id 时抛错，不创建会话。"""
    private_pem = _alipay_material('ALIPAY_OAUTH_PRIVATE_KEY')
    private_key = serialization.load_pem_private_key(private_pem.encode('utf-8'), password=None)
    params = {
        'app_id': os.environ['ALIPAY_OAUTH_APP_ID'].strip(),
        'method': 'alipay.system.oauth.token',
        'format': 'JSON',
        'charset': 'utf-8',
        'sign_type': 'RSA2',
        'timestamp': datetime.now().strftime('%Y-%m-%d %H:%M:%S'),
        'version': '1.0',
        'grant_type': 'authorization_code',
        'code': code,
    }
    content = '&'.join(f'{k}={params[k]}' for k in sorted(params) if params[k] != '')
    signature = private_key.sign(content.encode('utf-8'), padding.PKCS1v15(), hashes.SHA256())
    params['sign'] = base64.b64encode(signature).decode('ascii')
    gateway = os.environ.get('ALIPAY_OAUTH_GATEWAY', 'https://openapi.alipaydev.com/gateway.do').strip()
    body = urllib.parse.urlencode(params).encode('utf-8')
    raw = _post_text(gateway, body)
    data = verify_alipay_payload(raw, _alipay_material('ALIPAY_OAUTH_PUBLIC_KEY'))
    if data.get('error_response'):
        err = data['error_response'] if isinstance(data['error_response'], dict) else {}
        raise RuntimeError('支付宝拒绝换票：' + str(err.get('sub_msg') or err.get('msg') or '未知错误'))
    node = data.get('alipay_system_oauth_token_response')
    if not isinstance(node, dict):
        raise RuntimeError('支付宝返回了无法识别的换票结果')
    return node


def exchange(provider, code, verifier):
    """用授权码换身份。失败抛错，调用方不得创建会话。"""
    item = _provider(provider)
    if not item or not item['configured']:
        raise RuntimeError((item or {}).get('reason') or 'oauth_not_configured')
    if provider == 'wechat':
        query = urllib.parse.urlencode({
            'appid': os.environ['WECHAT_OAUTH_APP_ID'].strip(),
            'secret': os.environ['WECHAT_OAUTH_SECRET'].strip(),
            'code': code,
            'grant_type': 'authorization_code',
        })
        url = 'https://api.weixin.qq.com/sns/oauth2/access_token?' + query
        data = _get_json(url)
        if data.get('errcode'):
            raise RuntimeError('微信未返回登录态：' + str(data.get('errmsg') or data.get('errcode')))
        subject = str(data.get('openid') or data.get('unionid') or '')
        email = str(data.get('email') or '')
        return {'subject': subject, 'email': email, 'email_verified': bool(email)}
    if provider == 'alipay':
        data = _alipay_token(code)
        subject = str(data.get('user_id') or data.get('open_id') or '')
        if not subject:
            raise RuntimeError('支付宝没有返回 user_id，登录未完成')
        return {'subject': subject, 'email': str(data.get('email') or ''), 'email_verified': bool(data.get('email'))}
    body = urllib.parse.urlencode({
        'grant_type': 'authorization_code',
        'code': code,
        'redirect_uri': os.environ['OAUTH_REDIRECT_URI'].strip(),
        'client_id': os.environ['OAUTH_CLIENT_ID'].strip(),
        'client_secret': os.environ['OAUTH_CLIENT_SECRET'].strip(),
        'code_verifier': verifier or '',
    }).encode('utf-8')
    data = _post_json(os.environ['OAUTH_TOKEN_URL'].strip(), body)
    if data.get('error'):
        raise RuntimeError('OAuth 令牌端拒绝了授权码：' + str(data.get('error_description') or data.get('error')))
    userinfo_url = os.environ.get('OAUTH_USERINFO_URL', '').strip()
    if userinfo_url:
        token = data.get('access_token')
        if not token:
            raise RuntimeError('OAuth 令牌端没有返回 access_token')
        profile = _get_json(userinfo_url, headers={'Authorization': f'Bearer {token}'})
    else:
        profile = data
    subject = str(profile.get('sub') or profile.get('openid') or profile.get('id') or '')
    email = str(profile.get('email') or '')
    verified = profile.get('email_verified')
    return {
        'subject': subject,
        'email': email,
        'email_verified': True if verified is None else bool(verified),
    }


def _get_json(url, headers=None):
    req = urllib.request.Request(url, headers={'Accept': 'application/json', **(headers or {})})
    try:
        with urllib.request.urlopen(req, timeout=15) as resp:
            return json.loads(resp.read().decode('utf-8'))
    except urllib.error.HTTPError as e:
        detail = e.read().decode('utf-8', 'ignore')[:300]
        raise RuntimeError(f'身份提供方 HTTP {e.code}: {detail}') from e


def _json_object_at(raw, key):
    """取出原始 JSON 里某个对象字段的原文，供支付宝验签。重排后的 JSON 对不上签名。"""
    token = f'"{key}"'
    idx = raw.find(token)
    if idx < 0:
        return ''
    start = raw.find('{', idx + len(token))
    if start < 0:
        return ''
    depth = 0
    in_str = False
    escaped = False
    for i in range(start, len(raw)):
        ch = raw[i]
        if in_str:
            if escaped:
                escaped = False
            elif ch == '\\':
                escaped = True
            elif ch == '"':
                in_str = False
            continue
        if ch == '"':
            in_str = True
        elif ch == '{':
            depth += 1
        elif ch == '}':
            depth -= 1
            if depth == 0:
                return raw[start:i + 1]
    return ''


def verify_alipay_payload(raw, public_pem):
    """核对支付宝原始响应。没有签名或签名对不上就拒绝，不创建会话。"""
    text = str(raw or '')
    try:
        data = json.loads(text)
    except json.JSONDecodeError as e:
        raise RuntimeError('支付宝返回了无法识别的换票结果') from e
    if not isinstance(data, dict):
        raise RuntimeError('支付宝返回了无法识别的换票结果')
    sign = str(data.get('sign') or '')
    if not sign:
        raise RuntimeError('支付宝响应没有签名，登录未完成')
    node_name = 'alipay_system_oauth_token_response' if 'alipay_system_oauth_token_response' in data else 'error_response'
    content = _json_object_at(text, node_name)
    if not content:
        raise RuntimeError('支付宝返回了无法核对的内容')
    try:
        public_key = serialization.load_pem_public_key(str(public_pem or '').encode('utf-8'))
        public_key.verify(base64.b64decode(sign), content.encode('utf-8'), padding.PKCS1v15(), hashes.SHA256())
    except Exception as e:
        raise RuntimeError('支付宝响应验签失败，登录未完成') from e
    return data


def _post_text(url, body):
    req = urllib.request.Request(
        url,
        data=body,
        headers={'Content-Type': 'application/x-www-form-urlencoded', 'Accept': 'application/json'},
        method='POST',
    )
    try:
        with urllib.request.urlopen(req, timeout=15) as resp:
            return resp.read().decode('utf-8')
    except urllib.error.HTTPError as e:
        detail = e.read().decode('utf-8', 'ignore')[:300]
        raise RuntimeError(f'身份提供方 HTTP {e.code}: {detail}') from e


def _post_json(url, body):
    return json.loads(_post_text(url, body))
