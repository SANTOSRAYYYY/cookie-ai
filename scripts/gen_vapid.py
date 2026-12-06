"""生成 Web Push 的 VAPID 密钥并打印环境变量。

不会把密钥写入仓库。需要时自行复制到部署环境的密钥管理里。
"""
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives import serialization

import secrets_util  # noqa: E402


def main():
    key = ec.generate_private_key(ec.SECP256R1())
    priv = key.private_numbers().private_value.to_bytes(32, 'big')
    pub = key.public_key().public_bytes(
        serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint)
    subject = os.environ.get('VAPID_SUBJECT', 'mailto:you@example.com')
    print('# 复制到部署环境，不要提交到 git')
    print('VAPID_PUBLIC_KEY=' + secrets_util.b64url_encode(pub))
    print('VAPID_PRIVATE_KEY=' + secrets_util.b64url_encode(priv))
    print('VAPID_SUBJECT=' + subject)
    return 0


if __name__ == '__main__':
    sys.exit(main())
