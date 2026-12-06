"""Web Push（VAPID + aes128gcm），仅标准库 + cryptography。

未配置 VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY / VAPID_SUBJECT 时，
status() 说明原因，send() 拒绝发送，不会假装通知已送达。
"""
import json
import os
import time
import urllib.error
import urllib.request

from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.hkdf import HKDF

import secrets_util


def _priv_from_raw(raw):
    value = int.from_bytes(raw, 'big')
    return ec.derive_private_key(value, ec.SECP256R1())


def _load_private():
    raw = os.environ.get('VAPID_PRIVATE_KEY', '').strip()
    if not raw:
        return None
    if raw.startswith('file:'):
        raw = open(raw[5:], encoding='utf-8').read().strip()
    if 'BEGIN' in raw:
        return serialization.load_pem_private_key(raw.replace('\\n', '\n').encode(), password=None)
    return _priv_from_raw(secrets_util.b64url_decode(raw))


def _load_public_bytes():
    raw = os.environ.get('VAPID_PUBLIC_KEY', '').strip()
    if not raw:
        return None
    if raw.startswith('file:'):
        raw = open(raw[5:], encoding='utf-8').read().strip()
    if 'BEGIN' in raw:
        key = serialization.load_pem_public_key(raw.replace('\\n', '\n').encode())
        return key.public_bytes(serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint)
    return secrets_util.b64url_decode(raw)


def status():
    missing = [name for name in ('VAPID_PUBLIC_KEY', 'VAPID_PRIVATE_KEY', 'VAPID_SUBJECT')
               if not os.environ.get(name, '').strip()]
    if missing:
        return {
            'enabled': False,
            'publicKey': None,
            'reason': 'Web Push 未启用：缺少 ' + '、'.join(missing) + '。配置后即可在 PWA 关闭时推送。',
            'missing': missing,
        }
    try:
        pub = _load_public_bytes()
        priv = _load_private()
    except Exception as e:  # noqa: BLE001
        return {
            'enabled': False,
            'publicKey': None,
            'reason': f'VAPID 密钥无法解析（{type(e).__name__}），推送未启用。',
        }
    if not pub or not priv or len(pub) != 65:
        return {
            'enabled': False,
            'publicKey': None,
            'reason': 'VAPID 公钥必须是 P-256 未压缩点（65 字节，base64url）。',
        }
    return {
        'enabled': True,
        'publicKey': secrets_util.b64url_encode(pub),
        'reason': '',
    }


def _hkdf(salt, ikm, info, length):
    return HKDF(algorithm=hashes.SHA256(), length=length, salt=salt, info=info).derive(ikm)


def encrypt(payload, ua_public, auth_secret, salt=None, server_private=None):
    """aes128gcm 加密。ua_public / auth_secret 为原始字节。返回 body 字节。"""
    if server_private is None:
        server_private = ec.generate_private_key(ec.SECP256R1())
    if salt is None:
        salt = os.urandom(16)
    as_public = server_private.public_key().public_bytes(
        serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint)
    ua_key = ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), ua_public)
    shared = server_private.exchange(ec.ECDH(), ua_key)
    # RFC 8291：ua_public 是订阅方，as_public 是本次临时密钥
    key_info = b'WebPush: info\x00' + ua_public + as_public
    ikm = _hkdf(auth_secret, shared, key_info, 32)
    cek = _hkdf(salt, ikm, b'Content-Encoding: aes128gcm\x00', 16)
    nonce = _hkdf(salt, ikm, b'Content-Encoding: nonce\x00', 12)
    record = payload + b'\x02'
    ciphertext = AESGCM(cek).encrypt(nonce, record, None)
    rs = 4096
    return salt + rs.to_bytes(4, 'big') + bytes([len(as_public)]) + as_public + ciphertext


def decrypt(body, ua_private, auth_secret):
    """订阅方解密，供测试与自检。ua_private 为 EllipticCurvePrivateKey。"""
    salt = body[:16]
    idlen = body[20]
    as_public = body[21:21 + idlen]
    ciphertext = body[21 + idlen:]
    ua_public = ua_private.public_key().public_bytes(
        serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint)
    as_key = ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), as_public)
    shared = ua_private.exchange(ec.ECDH(), as_key)
    key_info = b'WebPush: info\x00' + ua_public + as_public
    ikm = _hkdf(auth_secret, shared, key_info, 32)
    cek = _hkdf(salt, ikm, b'Content-Encoding: aes128gcm\x00', 16)
    nonce = _hkdf(salt, ikm, b'Content-Encoding: nonce\x00', 12)
    record = AESGCM(cek).decrypt(nonce, ciphertext, None)
    if not record.endswith(b'\x02'):
        raise ValueError('padding delimiter missing')
    return record[:-1]


def _vapid_jwt(endpoint):
    import urllib.parse
    priv = _load_private()
    pub = _load_public_bytes()
    parts = urllib.parse.urlsplit(endpoint)
    aud = f'{parts.scheme}://{parts.netloc}'
    header = secrets_util.b64url_encode(json.dumps({'typ': 'JWT', 'alg': 'ES256'}, separators=(',', ':')).encode())
    payload = secrets_util.b64url_encode(json.dumps({
        'aud': aud,
        'exp': int(time.time()) + 12 * 3600,
        'sub': os.environ.get('VAPID_SUBJECT', '').strip(),
    }, separators=(',', ':')).encode())
    signing_input = f'{header}.{payload}'.encode()
    der = priv.sign(signing_input, ec.ECDSA(hashes.SHA256()))
    from cryptography.hazmat.primitives.asymmetric.utils import decode_dss_signature
    r, s = decode_dss_signature(der)
    sig = secrets_util.b64url_encode(r.to_bytes(32, 'big') + s.to_bytes(32, 'big'))
    return f'{header}.{payload}.{sig}', secrets_util.b64url_encode(pub)


def send(endpoint, p256dh_b64, auth_b64, payload, ttl=60):
    """向推送服务投递。失败抛错，不返回假的成功。"""
    st = status()
    if not st['enabled']:
        raise RuntimeError(st['reason'])
    ua_public = secrets_util.b64url_decode(p256dh_b64)
    auth_secret = secrets_util.b64url_decode(auth_b64)
    body = encrypt(json.dumps(payload, ensure_ascii=False).encode('utf-8'), ua_public, auth_secret)
    token, pub = _vapid_jwt(endpoint)
    req = urllib.request.Request(
        endpoint,
        data=body,
        method='POST',
        headers={
            'Content-Type': 'application/octet-stream',
            'Content-Encoding': 'aes128gcm',
            'TTL': str(int(ttl)),
            'Authorization': f'vapid t={token}, k={pub}',
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=15) as resp:
            return {'status': resp.status, 'delivered': 200 <= resp.status < 300}
    except urllib.error.HTTPError as e:
        detail = e.read().decode('utf-8', 'ignore')[:300]
        raise RuntimeError(f'push endpoint HTTP {e.code}: {detail}') from e
