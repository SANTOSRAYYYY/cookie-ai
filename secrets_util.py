"""少量编码工具，避免各模块互相依赖业务代码。"""
import base64


def b64url_encode(data):
    if isinstance(data, str):
        data = data.encode('utf-8')
    return base64.urlsafe_b64encode(data).rstrip(b'=').decode('ascii')


def b64url_decode(text):
    raw = str(text or '').strip().encode('ascii')
    pad = b'=' * ((4 - len(raw) % 4) % 4)
    return base64.urlsafe_b64decode(raw + pad)
