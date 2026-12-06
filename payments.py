"""支付宝电脑/手机网站支付（RSA2）。

密钥缺失时 configured() 为假，调用方必须返回明确错误，不能把订单标成已支付。
只有验签通过且金额、app_id、订单号一致时，才允许把状态改为 paid。
"""
import base64
import json
import os
from decimal import Decimal, InvalidOperation
from urllib.parse import urlencode

from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import padding

PLANS = {
    'monthly': {'days': 30, 'amount': '19.00', 'label': 'AI小灶月卡'},
    'yearly': {'days': 365, 'amount': '128.00', 'label': 'AI小灶年卡'},
}

_REQUIRED = ('ALIPAY_APP_ID', 'ALIPAY_PRIVATE_KEY', 'ALIPAY_PUBLIC_KEY', 'ALIPAY_NOTIFY_URL')


def _read_material(name):
    raw = os.environ.get(name, '')
    if not raw.strip():
        return ''
    value = raw.strip()
    path = value[5:] if value.startswith('file:') else value
    if value.startswith('file:') or (os.path.isfile(path) and 'BEGIN' not in value):
        with open(path, encoding='utf-8') as f:
            return f.read()
    return value.replace('\\n', '\n')


def configured():
    missing = [name for name in _REQUIRED if not os.environ.get(name, '').strip()]
    gateway = os.environ.get('ALIPAY_GATEWAY', 'https://openapi.alipaydev.com/gateway.do').strip()
    sandbox = 'alipaydev.com' in gateway or os.environ.get('ALIPAY_SANDBOX', '').strip() in ('1', 'true', 'yes')
    if missing:
        return {
            'configured': False,
            'sandbox': sandbox,
            'reason': '支付宝未配置，无法创建真实订单。缺少 ' + '、'.join(missing) + '。',
            'missing': missing,
            'gatewayHost': gateway.split('/')[2] if '://' in gateway else gateway,
        }
    return {
        'configured': True,
        'sandbox': sandbox,
        'reason': '',
        'missing': [],
        'gatewayHost': gateway.split('/')[2] if '://' in gateway else gateway,
    }


def _private_key():
    pem = _read_material('ALIPAY_PRIVATE_KEY')
    return serialization.load_pem_private_key(pem.encode('utf-8'), password=None)


def _public_key():
    pem = _read_material('ALIPAY_PUBLIC_KEY')
    return serialization.load_pem_public_key(pem.encode('utf-8'))


def _sign_content(params):
    items = []
    for key in sorted(params):
        if key == 'sign' or params[key] is None or params[key] == '':
            continue
        items.append(f'{key}={params[key]}')
    return '&'.join(items)


def sign_params(params):
    content = _sign_content(params).encode('utf-8')
    sig = _private_key().sign(content, padding.PKCS1v15(), hashes.SHA256())
    return base64.b64encode(sig).decode('ascii')


def amounts_equal(left, right):
    """支付宝通知里的金额可能是 19.0，订单里存的是 19.00。按数值比，非法或非正数一律不等。"""
    try:
        a = Decimal(str(left).strip())
        b = Decimal(str(right).strip())
    except (InvalidOperation, ValueError, ArithmeticError):
        return False
    return a == b and a > 0


def verify_params(params):
    signature = params.get('sign') or ''
    content = _sign_content(params).encode('utf-8')
    try:
        _public_key().verify(base64.b64decode(signature), content, padding.PKCS1v15(), hashes.SHA256())
        return True
    except Exception:  # noqa: BLE001
        return False


def build_pay_url(order_id, plan_key, timestamp):
    """生成跳转 URL。不访问支付宝，也不改订单状态。"""
    st = configured()
    if not st['configured']:
        raise RuntimeError(st['reason'])
    plan = PLANS[plan_key]
    biz = {
        'out_trade_no': order_id,
        'total_amount': plan['amount'],
        'subject': plan['label'],
        'product_code': 'QUICK_WAP_WAY',
    }
    params = {
        'app_id': os.environ['ALIPAY_APP_ID'].strip(),
        'method': 'alipay.trade.wap.pay',
        'format': 'JSON',
        'charset': 'utf-8',
        'sign_type': 'RSA2',
        'timestamp': timestamp,
        'version': '1.0',
        'notify_url': os.environ['ALIPAY_NOTIFY_URL'].strip(),
        'biz_content': json.dumps(biz, ensure_ascii=False, separators=(',', ':')),
    }
    return_url = os.environ.get('ALIPAY_RETURN_URL', '').strip()
    if return_url:
        params['return_url'] = return_url
    params['sign'] = sign_params(params)
    gateway = os.environ.get('ALIPAY_GATEWAY', 'https://openapi.alipaydev.com/gateway.do').strip()
    return gateway + ('&' if '?' in gateway else '?') + urlencode(params)
