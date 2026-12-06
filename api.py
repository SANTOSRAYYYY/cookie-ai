"""AI小灶后端：账号、验证码、会话、快照、推送、支付、OAuth、机器人。

仅被 server.py 调用。密钥只从环境变量读取，响应里不回传私钥。
"""
import contextlib
import hashlib
import hmac
import json
import os
import re
import secrets
import sqlite3
import threading
import time
import urllib.parse
from datetime import datetime
from zoneinfo import ZoneInfo

import mailer
import oauth_flow
import payments
import robot_vendor
import webpush

VERSION = '1.0.5'
BASE_DIR = os.path.dirname(os.path.abspath(__file__))
DB_PATH = os.environ.get('AI_KITCHEN_DB') or os.path.join(BASE_DIR, 'ai_kitchen.db')
TOKEN_TTL = 30 * 86400
PBKDF2_ITERS = 200_000
MAX_DATA_BYTES = 4 * 1024 * 1024
EMAIL_RE = re.compile(r'^[^\s@]+@[^\s@]+\.[^\s@]{2,}$')
CODE_TTL = 600
CODE_ATTEMPTS = 5

_lock = threading.Lock()
_buckets = {}
_housekeep_at = 0
RATE_LIMIT = int(os.environ.get('AI_KITCHEN_RATE', '5'))
RATE_WINDOW = 60


def _conn():
    c = sqlite3.connect(DB_PATH)
    c.row_factory = sqlite3.Row
    c.execute('PRAGMA journal_mode=WAL')
    c.execute('PRAGMA foreign_keys=ON')
    c.execute('PRAGMA busy_timeout=5000')
    c.execute('PRAGMA synchronous=NORMAL')
    return c


@contextlib.contextmanager
def db():
    c = _conn()
    try:
        yield c
        c.commit()
    finally:
        c.close()


def _add_col(c, table, col, typedef):
    cols = [r[1] for r in c.execute(f'PRAGMA table_info({table})')]
    if col not in cols:
        c.execute(f'ALTER TABLE {table} ADD COLUMN {col} {typedef}')


def _mig_1(c):
    c.executescript('''
        CREATE TABLE IF NOT EXISTS users (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            email TEXT NOT NULL UNIQUE,
            pwd_hash TEXT NOT NULL,
            salt TEXT NOT NULL,
            created_at INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS sessions (
            token_hash TEXT PRIMARY KEY,
            user_id INTEGER NOT NULL,
            created_at INTEGER NOT NULL,
            expires_at INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS snapshots (
            user_id INTEGER PRIMARY KEY,
            rev INTEGER NOT NULL DEFAULT 0,
            updated_at INTEGER NOT NULL DEFAULT 0,
            data TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
    ''')


def _mig_2(c):
    _add_col(c, 'users', 'email_verified', 'INTEGER NOT NULL DEFAULT 0')
    _add_col(c, 'users', 'plan', "TEXT NOT NULL DEFAULT ''")
    _add_col(c, 'users', 'plan_expires_at', 'INTEGER NOT NULL DEFAULT 0')
    _add_col(c, 'sessions', 'session_id', 'TEXT')
    _add_col(c, 'sessions', 'device', "TEXT NOT NULL DEFAULT ''")
    _add_col(c, 'sessions', 'ip', "TEXT NOT NULL DEFAULT ''")
    _add_col(c, 'sessions', 'last_seen', 'INTEGER NOT NULL DEFAULT 0')
    _add_col(c, 'sessions', 'revoked', 'INTEGER NOT NULL DEFAULT 0')
    rows = c.execute("SELECT token_hash FROM sessions WHERE session_id IS NULL OR session_id = ''").fetchall()
    for row in rows:
        c.execute(
            'UPDATE sessions SET session_id=? WHERE token_hash=?',
            ('legacy-' + row['token_hash'][:16], row['token_hash']),
        )
    c.execute('CREATE UNIQUE INDEX IF NOT EXISTS idx_sessions_sid ON sessions(session_id)')
    c.executescript('''
        CREATE TABLE IF NOT EXISTS email_codes (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            email TEXT NOT NULL,
            purpose TEXT NOT NULL,
            code_hash TEXT NOT NULL,
            salt TEXT NOT NULL,
            expires_at INTEGER NOT NULL,
            attempts INTEGER NOT NULL DEFAULT 0,
            used INTEGER NOT NULL DEFAULT 0,
            created_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_email_codes ON email_codes(email, purpose, used);
    ''')


def _mig_3(c):
    c.executescript('''
        CREATE TABLE IF NOT EXISTS push_subs (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            user_id INTEGER NOT NULL,
            endpoint TEXT NOT NULL UNIQUE,
            p256dh TEXT NOT NULL,
            auth TEXT NOT NULL,
            reminder INTEGER NOT NULL DEFAULT 1,
            created_at INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS push_log (
            user_id INTEGER NOT NULL,
            day TEXT NOT NULL,
            ok INTEGER NOT NULL,
            detail TEXT,
            PRIMARY KEY (user_id, day)
        );
    ''')


def _mig_4(c):
    c.executescript('''
        CREATE TABLE IF NOT EXISTS pay_orders (
            id TEXT PRIMARY KEY,
            user_id INTEGER NOT NULL,
            plan TEXT NOT NULL,
            amount TEXT NOT NULL,
            status TEXT NOT NULL,
            provider TEXT NOT NULL,
            trade_no TEXT,
            created_at INTEGER NOT NULL,
            paid_at INTEGER
        );
        CREATE INDEX IF NOT EXISTS idx_pay_user ON pay_orders(user_id);
        CREATE TABLE IF NOT EXISTS oauth_states (
            state TEXT PRIMARY KEY,
            provider TEXT NOT NULL,
            verifier TEXT,
            created_at INTEGER NOT NULL,
            expires_at INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS oauth_accounts (
            provider TEXT NOT NULL,
            subject TEXT NOT NULL,
            user_id INTEGER NOT NULL,
            email TEXT,
            PRIMARY KEY (provider, subject)
        );
    ''')


def _mig_5(c):
    c.executescript('''
        CREATE TABLE IF NOT EXISTS robot_jobs (
            job_id TEXT PRIMARY KEY,
            user_id INTEGER,
            payload TEXT NOT NULL,
            status TEXT NOT NULL,
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL
        );
    ''')


MIGRATIONS = [
    (1, _mig_1),
    (2, _mig_2),
    (3, _mig_3),
    (4, _mig_4),
    (5, _mig_5),
]


def schema_version():
    with _lock, db() as c:
        c.execute('''CREATE TABLE IF NOT EXISTS schema_migrations (
            version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL)''')
        row = c.execute('SELECT COALESCE(MAX(version), 0) AS v FROM schema_migrations').fetchone()
        return int(row['v'])


def init_db():
    with _lock, db() as c:
        c.execute('''CREATE TABLE IF NOT EXISTS schema_migrations (
            version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL)''')
        current = c.execute('SELECT COALESCE(MAX(version), 0) FROM schema_migrations').fetchone()[0]
        for ver, fn in MIGRATIONS:
            if ver > current:
                fn(c)
                c.execute(
                    'INSERT INTO schema_migrations(version, applied_at) VALUES (?, ?)',
                    (ver, int(time.time())),
                )
        _housekeep(c)


def _hash_pwd(password, salt_hex):
    return hashlib.pbkdf2_hmac('sha256', password.encode('utf-8'), bytes.fromhex(salt_hex), PBKDF2_ITERS).hex()


def _token_hash(token):
    return hashlib.sha256(token.encode('utf-8')).hexdigest()


def _hash_code(code, salt_hex):
    return hashlib.sha256((salt_hex + ':' + code).encode('utf-8')).hexdigest()


def _user_payload(row):
    exp = int(row['plan_expires_at'] or 0)
    return {
        'id': row['id'],
        'email': row['email'],
        'createdAt': row['created_at'],
        'emailVerified': bool(row['email_verified']),
        'plan': row['plan'] or '',
        'planExpiresAt': exp * 1000 if exp else 0,
    }


def _issue_token(c, user_id, device='', ip=''):
    token = secrets.token_urlsafe(32)
    sid = 'ses_' + secrets.token_urlsafe(9)
    now = int(time.time())
    c.execute(
        '''INSERT INTO sessions(token_hash, user_id, created_at, expires_at, session_id, device, ip, last_seen, revoked)
           VALUES (?,?,?,?,?,?,?,?,0)''',
        (_token_hash(token), user_id, now, now + TOKEN_TTL, sid, device[:80], ip[:64], now),
    )
    return token


def _housekeep(c, now=None):
    """清掉过期验证码、一次性 OAuth state 和过期会话。表很小，顺手做即可。"""
    now = int(now or time.time())
    c.execute(
        'DELETE FROM email_codes WHERE expires_at < ? OR (used=1 AND created_at < ?)',
        (now, now - 86400),
    )
    c.execute('DELETE FROM oauth_states WHERE expires_at < ?', (now,))
    c.execute(
        'DELETE FROM sessions WHERE expires_at < ? OR (revoked=1 AND last_seen < ?)',
        (now, now - 7 * 86400),
    )


def _maybe_housekeep(c):
    global _housekeep_at
    now = int(time.time())
    if now - _housekeep_at < 3600:
        return
    _housekeep_at = now
    _housekeep(c, now)


def _auth_user(c, headers):
    _maybe_housekeep(c)
    auth = headers.get('Authorization', '') if headers else ''
    if not auth.startswith('Bearer '):
        return None
    th = _token_hash(auth[7:].strip())
    row = c.execute('SELECT * FROM sessions WHERE token_hash=?', (th,)).fetchone()
    now = int(time.time())
    if not row or row['expires_at'] < now or row['revoked']:
        return None
    seen = int(row['last_seen'] or 0)
    if now - seen >= 60:
        c.execute('UPDATE sessions SET last_seen=? WHERE token_hash=?', (now, th))
    return c.execute('SELECT * FROM users WHERE id=?', (row['user_id'],)).fetchone()


def _session_row(c, headers):
    auth = headers.get('Authorization', '') if headers else ''
    if not auth.startswith('Bearer '):
        return None
    return c.execute('SELECT * FROM sessions WHERE token_hash=?', (_token_hash(auth[7:].strip()),)).fetchone()


def _allow(bucket, limit, window):
    now = time.time()
    # 丢弃过期桶，避免长期运行后按 IP/邮箱把内存撑住
    if len(_buckets) > 500:
        stale = [k for k, arr in _buckets.items() if not arr or now - arr[-1] >= window]
        for k in stale:
            _buckets.pop(k, None)
    arr = [t for t in _buckets.get(bucket, []) if now - t < window]
    if len(arr) >= limit:
        _buckets[bucket] = arr
        return False
    arr.append(now)
    _buckets[bucket] = arr
    return True


def _rate_ok(ip):
    return _allow('auth:' + ip, RATE_LIMIT, RATE_WINDOW)


def _email_rate_ok(ip, email):
    limit = int(os.environ.get('AI_KITCHEN_EMAIL_RATE', '5'))
    return _allow('mailip:' + ip, limit, 600) and _allow('mail:' + email, limit, 600)


def _device(body):
    text = str((body or {}).get('device') or '')
    return re.sub(r'[\x00-\x1f]', '', text).strip()[:80]


def _mask_ip(ip):
    parts = str(ip or '').split('.')
    if len(parts) == 4:
        return '.'.join(parts[:2] + ['*', '*'])
    if ':' in str(ip):
        return str(ip).split(':')[0] + ':*'
    return ''


def handle(method, path, body, headers, ip='127.0.0.1'):
    try:
        parsed_path, _, query = (path or '').partition('?')
        from urllib.parse import parse_qs
        qs = {k: v[-1] for k, v in parse_qs(query).items()}
        return _route(method, parsed_path, body or {}, headers or {}, ip, qs)
    except Exception as e:  # noqa: BLE001
        return 500, {'error': f'server error: {type(e).__name__}'}


def _route(method, path, body, headers, ip, qs):
    if path == '/api/health' and method == 'GET':
        return 200, {'ok': True, 'version': VERSION}
    if path == '/api/config/public' and method == 'GET':
        return 200, public_config()
    if path == '/api/market/config' and method == 'GET':
        return 200, market_public()

    if path == '/api/auth/send-code' and method == 'POST':
        return _send_code(body, ip)
    if path == '/api/auth/register' and method == 'POST':
        return _register(body, ip)
    if path == '/api/auth/login' and method == 'POST':
        return _login(body, ip)
    if path == '/api/auth/reset' and method == 'POST':
        return _reset_password(body, ip)
    if path == '/api/auth/logout' and method == 'POST':
        return _logout(headers)
    if path == '/api/auth/me' and method == 'GET':
        return _me(headers)
    if path == '/api/auth/sessions' and method == 'GET':
        return _sessions(headers)
    if path == '/api/auth/sessions/revoke' and method == 'POST':
        return _revoke(body, headers, others=False)
    if path == '/api/auth/sessions/revoke-others' and method == 'POST':
        return _revoke(body, headers, others=True)

    if path.startswith('/api/auth/oauth/'):
        return _oauth(method, path, headers, qs)

    if path == '/api/data' and method == 'GET':
        return _data_get(headers)
    if path == '/api/data' and method == 'PUT':
        return _data_put(body, headers)

    if path == '/api/push/vapid' and method == 'GET':
        return 200, webpush.status()
    if path == '/api/push/subscribe' and method == 'POST':
        return _push_subscribe(body, headers)
    if path == '/api/push/unsubscribe' and method == 'POST':
        return _push_unsubscribe(body, headers)
    if path == '/api/push/test' and method == 'POST':
        return _push_test(headers)

    if path == '/api/pay/config' and method == 'GET':
        return 200, {'alipay': payments.configured()}
    if path == '/api/pay/alipay/create' and method == 'POST':
        return _pay_create(body, headers, ip)
    if path == '/api/pay/alipay/notify' and method == 'POST':
        return _pay_notify(body)
    if path == '/api/pay/orders' and method == 'GET':
        return _pay_orders(headers)
    if path.startswith('/api/pay/orders/') and method == 'GET':
        return _pay_order(path.rsplit('/', 1)[-1], headers)

    if path == '/api/robot/status' and method == 'GET':
        return 200, robot_vendor.status()
    if path == '/api/robot/preview' and method == 'POST':
        return _robot_preview(body)
    if path == '/api/robot/dispatch' and method == 'POST':
        return _robot_dispatch(body, headers)
    if path == '/api/robot/confirm' and method == 'POST':
        return _robot_confirm(body, headers)
    if path == '/api/robot/abort' and method == 'POST':
        return _robot_abort(body, headers)

    return 404, {'error': 'not found'}


def public_config():
    mail = mailer.status()
    push = webpush.status()
    return {
        'version': VERSION,
        'mail': {'configured': mail['configured'], 'transport': mail.get('transport'), 'reason': mail.get('reason') or ''},
        'push': {'enabled': push['enabled'], 'publicKey': push.get('publicKey'), 'reason': push.get('reason') or ''},
        'pay': {'alipay': payments.configured()},
        'oauth': oauth_flow.providers(),
        'robot': robot_vendor.status(),
        'market': market_public(),
    }


def _public_http(value):
    raw = str(value or '').strip()
    if not raw or any(ch in raw for ch in ' \r\n'):
        return ''
    try:
        parts = urllib.parse.urlsplit(raw)
    except ValueError:
        return ''
    if parts.scheme not in ('http', 'https') or not parts.hostname:
        return ''
    if parts.username or parts.password:
        return ''
    return raw[:500]


def _public_id(value):
    raw = str(value or '').strip()
    if not re.fullmatch(r'[A-Za-z0-9_-]{0,64}', raw):
        return ''
    return raw


def _public_path(value):
    raw = str(value or '').strip()
    lower = raw.lower()
    if not raw or any(ch in raw for ch in '\r\n') or lower.startswith(('javascript:', 'data:')):
        return ''
    return raw[:300]


def market_public():
    return {
        'officialOrderApi': False,
        'note': '小象超市与盒马没有公开的第三方下单 API。下面的地址只是可配置的搜索跳转，不会代替用户下单。',
        'channels': [
            {
                'id': 'xiaoxiang',
                'name': '小象超市',
                'h5': _public_http(os.environ.get('MARKET_XIAOXIANG_H5', '')),
                'miniProgramAppId': _public_id(os.environ.get('MARKET_XIAOXIANG_APPID', '')),
                'miniProgramPath': _public_path(os.environ.get('MARKET_XIAOXIANG_PATH', 'pages/search/index?keyword={q}')),
            },
            {
                'id': 'hema',
                'name': '盒马',
                'h5': _public_http(os.environ.get('MARKET_HEMA_H5', '')),
                'miniProgramAppId': _public_id(os.environ.get('MARKET_HEMA_APPID', '')),
                'miniProgramPath': _public_path(os.environ.get('MARKET_HEMA_PATH', '')),
            },
        ],
    }


def _credentials(body):
    email = str(body.get('email') or '').strip().lower()
    pwd = str(body.get('password') or '')
    if not EMAIL_RE.match(email):
        return None, (400, {'error': '请输入有效邮箱'})
    if len(pwd) < 6:
        return None, (400, {'error': '密码至少 6 位'})
    if len(pwd) > 128:
        return None, (400, {'error': '密码过长'})
    return (email, pwd), None


def _send_code(body, ip):
    email = str(body.get('email') or '').strip().lower()
    purpose = str(body.get('purpose') or '')
    if purpose not in ('register', 'reset'):
        return 400, {'error': 'purpose 只能是 register 或 reset'}
    if not EMAIL_RE.match(email):
        return 400, {'error': '请输入有效邮箱'}
    if not _email_rate_ok(ip, email):
        return 429, {'error': '验证码发送太频繁，请稍后再试'}
    mail_st = mailer.status()
    if not mail_st['configured']:
        return 503, {'error': mail_st['reason'], 'code': 'smtp_not_configured', 'missing': mail_st.get('missing') or []}
    with _lock, db() as c:
        exists = c.execute('SELECT 1 FROM users WHERE email=?', (email,)).fetchone()
        if purpose == 'register' and exists:
            return 409, {'error': '该邮箱已注册，请直接登录'}
        if purpose == 'reset' and not exists:
            # 不透露邮箱是否存在，也不假装发了信：未注册就不写验证码。
            return 200, {'ok': True, 'accepted': True, 'transport': mail_st['transport'],
                         'message': '如果该邮箱已注册，验证码会发到邮箱'}
        code = f'{secrets.randbelow(1000000):06d}'
        salt = secrets.token_hex(8)
        now = int(time.time())
        c.execute('DELETE FROM email_codes WHERE email=? AND purpose=? AND used=0', (email, purpose))
        c.execute(
            '''INSERT INTO email_codes(email, purpose, code_hash, salt, expires_at, attempts, used, created_at)
               VALUES (?,?,?,?,?,0,0,?)''',
            (email, purpose, _hash_code(code, salt), salt, now + CODE_TTL, now),
        )
    try:
        delivered = mailer.deliver_code(email, purpose, code)
    except mailer.MailNotConfigured as e:
        return 503, {'error': '邮件服务未配置，无法发送验证码', 'code': 'smtp_not_configured', 'missing': e.missing}
    except Exception as e:  # noqa: BLE001
        return 502, {'error': f'验证码发送失败：{type(e).__name__}', 'code': 'smtp_failed'}
    return 200, {
        'ok': True,
        'transport': delivered['transport'],
        'expiresIn': CODE_TTL,
        'message': '验证码已写入测试收件箱，没有通过 SMTP 发送' if delivered['transport'] == 'sink' else '验证码已发送',
    }


def _take_code(c, email, purpose, code):
    row = c.execute(
        '''SELECT * FROM email_codes WHERE email=? AND purpose=? AND used=0
           ORDER BY id DESC LIMIT 1''',
        (email, purpose),
    ).fetchone()
    if not row:
        return False, '请先获取验证码'
    if row['expires_at'] < int(time.time()) or row['attempts'] >= CODE_ATTEMPTS:
        return False, '验证码已失效，请重新获取'
    ok = hmac.compare_digest(row['code_hash'], _hash_code(str(code or '').strip(), row['salt']))
    if not ok:
        c.execute('UPDATE email_codes SET attempts=attempts+1 WHERE id=?', (row['id'],))
        return False, '验证码不正确'
    c.execute('UPDATE email_codes SET used=1 WHERE id=?', (row['id'],))
    return True, ''


def _register(body, ip):
    if not _rate_ok(ip):
        return 429, {'error': '尝试太频繁，请稍后再试'}
    creds, err = _credentials(body)
    if err:
        return err
    email, pwd = creds
    code = str(body.get('code') or '').strip()
    if not re.fullmatch(r'\d{6}', code):
        return 400, {'error': '请填写 6 位邮箱验证码', 'code': 'code_required'}
    with _lock, db() as c:
        if c.execute('SELECT 1 FROM users WHERE email=?', (email,)).fetchone():
            return 409, {'error': '该邮箱已注册，请直接登录'}
        ok, msg = _take_code(c, email, 'register', code)
        if not ok:
            return 400, {'error': msg, 'code': 'code_invalid'}
        salt = secrets.token_hex(16)
        now = int(time.time())
        cur = c.execute(
            '''INSERT INTO users(email, pwd_hash, salt, created_at, email_verified, plan, plan_expires_at)
               VALUES (?,?,?,?,1,'',0)''',
            (email, _hash_pwd(pwd, salt), salt, now),
        )
        token = _issue_token(c, cur.lastrowid, _device(body), ip)
        user = c.execute('SELECT * FROM users WHERE id=?', (cur.lastrowid,)).fetchone()
        return 201, {'token': token, 'user': _user_payload(user)}


def _login(body, ip):
    if not _rate_ok(ip):
        return 429, {'error': '尝试太频繁，请稍后再试'}
    creds, err = _credentials(body)
    if err:
        return err
    email, pwd = creds
    with _lock, db() as c:
        row = c.execute('SELECT * FROM users WHERE email=?', (email,)).fetchone()
        # 未注册也走一遍同样的哈希，避免用响应时间区分邮箱是否存在。
        salt = row['salt'] if row else '00' * 16
        digest = _hash_pwd(pwd, salt)
        if not row or not hmac.compare_digest(row['pwd_hash'], digest):
            return 401, {'error': '邮箱或密码不正确'}
        token = _issue_token(c, row['id'], _device(body), ip)
        return 200, {'token': token, 'user': _user_payload(row)}


def _reset_password(body, ip):
    if not _rate_ok(ip):
        return 429, {'error': '尝试太频繁，请稍后再试'}
    creds, err = _credentials(body)
    if err:
        return err
    email, pwd = creds
    code = str(body.get('code') or '').strip()
    if not re.fullmatch(r'\d{6}', code):
        return 400, {'error': '请填写 6 位邮箱验证码', 'code': 'code_required'}
    with _lock, db() as c:
        row = c.execute('SELECT * FROM users WHERE email=?', (email,)).fetchone()
        ok, msg = _take_code(c, email, 'reset', code)
        if not row or not ok:
            return 400, {'error': '验证码不正确或邮箱未注册', 'code': 'code_invalid'}
        salt = secrets.token_hex(16)
        c.execute('UPDATE users SET pwd_hash=?, salt=? WHERE id=?', (_hash_pwd(pwd, salt), salt, row['id']))
        c.execute('UPDATE sessions SET revoked=1 WHERE user_id=?', (row['id'],))
        return 200, {'ok': True}


def _logout(headers):
    with _lock, db() as c:
        auth = headers.get('Authorization', '')
        if auth.startswith('Bearer '):
            c.execute('DELETE FROM sessions WHERE token_hash=?', (_token_hash(auth[7:].strip()),))
    return 200, {'ok': True}


def _me(headers):
    with _lock, db() as c:
        row = _auth_user(c, headers)
        if not row:
            return 401, {'error': '未登录或登录已过期'}
        return 200, {'user': _user_payload(row)}


def _sessions(headers):
    with _lock, db() as c:
        user = _auth_user(c, headers)
        current = _session_row(c, headers)
        if not user or not current:
            return 401, {'error': '未登录或登录已过期'}
        rows = c.execute(
            '''SELECT session_id, device, ip, created_at, last_seen, expires_at, revoked
               FROM sessions WHERE user_id=? AND revoked=0 AND expires_at>=? ORDER BY last_seen DESC''',
            (user['id'], int(time.time())),
        ).fetchall()
        return 200, {'sessions': [{
            'id': row['session_id'],
            'device': row['device'] or '未知设备',
            'ip': _mask_ip(row['ip']),
            'createdAt': row['created_at'] * 1000,
            'lastSeen': (row['last_seen'] or row['created_at']) * 1000,
            'current': row['session_id'] == current['session_id'],
        } for row in rows]}


def _revoke(body, headers, others):
    with _lock, db() as c:
        user = _auth_user(c, headers)
        current = _session_row(c, headers)
        if not user or not current:
            return 401, {'error': '未登录或登录已过期'}
        if others:
            cur = c.execute(
                'UPDATE sessions SET revoked=1 WHERE user_id=? AND session_id!=? AND revoked=0',
                (user['id'], current['session_id']),
            )
            return 200, {'ok': True, 'revoked': cur.rowcount}
        sid = str(body.get('sessionId') or '')
        if not sid:
            return 400, {'error': '缺少 sessionId'}
        if sid == current['session_id']:
            return 400, {'error': '不能在这里注销本机，请使用退出登录'}
        cur = c.execute(
            'UPDATE sessions SET revoked=1 WHERE user_id=? AND session_id=? AND revoked=0',
            (user['id'], sid),
        )
        if not cur.rowcount:
            return 404, {'error': '没有这台设备的登录'}
        return 200, {'ok': True}


def _oauth(method, path, headers, qs):
    parts = path.strip('/').split('/')
    # api / auth / oauth / provider / action
    if len(parts) == 3 and parts[2] == 'oauth' and method == 'GET':
        return 200, {'providers': oauth_flow.providers()}
    if len(parts) != 5:
        return 404, {'error': 'not found'}
    provider, action = parts[3], parts[4]
    if action == 'start' and method == 'GET':
        if not _allow('oauth:' + provider, 30, 60):
            return 429, {'error': '尝试太频繁，请稍后再试'}
        state = secrets.token_urlsafe(18)
        verifier, challenge = oauth_flow.new_pkce()
        url, err = oauth_flow.build_authorize(provider, state, challenge)
        if err:
            return 503, err
        now = int(time.time())
        with _lock, db() as c:
            c.execute(
                'INSERT INTO oauth_states(state, provider, verifier, created_at, expires_at) VALUES (?,?,?,?,?)',
                (state, provider, verifier, now, now + 600),
            )
        return 200, {'ok': True, 'url': url, 'provider': provider}
    if action == 'callback' and method == 'GET':
        return _oauth_callback(provider, qs, headers)
    return 404, {'error': 'not found'}


def _oauth_callback(provider, qs, headers):
    code = qs.get('code') or ''
    state = qs.get('state') or ''
    if not code or not state:
        return 400, {'error': '缺少 code 或 state', 'code': 'oauth_bad_callback'}
    with _lock, db() as c:
        row = c.execute('SELECT * FROM oauth_states WHERE state=?', (state,)).fetchone()
        if not row or row['provider'] != provider or row['expires_at'] < int(time.time()):
            return 400, {'error': '登录状态已失效，请重新发起', 'code': 'oauth_state'}
        c.execute('DELETE FROM oauth_states WHERE state=?', (state,))
        verifier = row['verifier']
    try:
        ident = oauth_flow.exchange(provider, code, verifier)
    except Exception as e:  # noqa: BLE001
        return 502, {'error': str(e), 'code': 'oauth_exchange_failed'}
    subject = ident.get('subject') or ''
    if not subject:
        return 502, {'error': '身份提供方没有返回用户标识，登录未完成', 'code': 'oauth_no_subject'}
    email = (ident.get('email') or '').strip().lower()
    with _lock, db() as c:
        link = c.execute(
            'SELECT * FROM oauth_accounts WHERE provider=? AND subject=?',
            (provider, subject),
        ).fetchone()
        if link:
            user = c.execute('SELECT * FROM users WHERE id=?', (link['user_id'],)).fetchone()
        else:
            if email and c.execute('SELECT 1 FROM users WHERE email=?', (email,)).fetchone():
                return 409, {'error': '该邮箱已用密码注册，请先用密码登录', 'code': 'oauth_email_taken'}
            if not email:
                email = f'{provider}:{subject}'
            salt = secrets.token_hex(16)
            now = int(time.time())
            random_pwd = secrets.token_urlsafe(32)
            verified = 1 if ident.get('email_verified') and '@' in email else 0
            cur = c.execute(
                '''INSERT INTO users(email, pwd_hash, salt, created_at, email_verified, plan, plan_expires_at)
                   VALUES (?,?,?,?,?,?,0)''',
                (email, _hash_pwd(random_pwd, salt), salt, now, verified, ''),
            )
            uid = cur.lastrowid
            c.execute(
                'INSERT INTO oauth_accounts(provider, subject, user_id, email) VALUES (?,?,?,?)',
                (provider, subject, uid, email),
            )
            user = c.execute('SELECT * FROM users WHERE id=?', (uid,)).fetchone()
        if not user:
            return 500, {'error': 'server error: missing user'}
        token = _issue_token(c, user['id'], 'oauth:' + provider, '')
        payload = {'token': token, 'user': _user_payload(user)}
    accept = headers.get('Accept', '') if headers else ''
    if 'application/json' in accept:
        return 200, payload
    token_js = json.dumps(token)
    html = (
        '<!doctype html><meta charset="utf-8"><title>登录成功</title>'
        '<p>登录成功，正在返回 AI小灶…</p><script>'
        f'localStorage.setItem("ai_kitchen_token", {token_js});'
        'location.replace("./#settings");</script>'
    )
    return 200, {'_body': html, '_type': 'text/html; charset=utf-8'}


def _sanitize_snapshot(data):
    """云端只存业务数据。本机密码簿和模型 Key 不入库、也不从旧快照里再吐出来。"""
    if not isinstance(data, dict):
        return data
    out = dict(data)
    out.pop('accounts', None)
    account = out.get('account')
    if isinstance(account, dict):
        account = dict(account)
        account.pop('pwdHash', None)
        out['account'] = account
    settings = out.get('settings')
    if isinstance(settings, dict):
        settings = dict(settings)
        settings.pop('apiKey', None)
        out['settings'] = settings
    return out


def _load_snapshot(raw):
    if not raw:
        return None
    try:
        data = json.loads(raw)
    except json.JSONDecodeError:
        return None
    if not isinstance(data, dict):
        return None
    return _sanitize_snapshot(data)


def _data_get(headers):
    with _lock, db() as c:
        user = _auth_user(c, headers)
        if not user:
            return 401, {'error': '未登录或登录已过期'}
        row = c.execute('SELECT * FROM snapshots WHERE user_id=?', (user['id'],)).fetchone()
        if not row:
            return 200, {'rev': 0, 'updatedAt': 0, 'data': None}
        return 200, {
            'rev': row['rev'],
            'updatedAt': row['updated_at'],
            'data': _load_snapshot(row['data']),
        }


def _data_put(body, headers):
    data = body.get('data')
    try:
        base_rev = int(body.get('baseRev') or 0)
    except (TypeError, ValueError):
        return 400, {'error': 'baseRev 无效'}
    if not isinstance(data, dict):
        return 400, {'error': 'data 必须是对象'}
    data = _sanitize_snapshot(data)
    raw = json.dumps(data, ensure_ascii=False, separators=(',', ':'))
    if len(raw.encode('utf-8')) > MAX_DATA_BYTES:
        return 413, {'error': '数据过大'}
    with _lock, db() as c:
        user = _auth_user(c, headers)
        if not user:
            return 401, {'error': '未登录或登录已过期'}
        row = c.execute('SELECT * FROM snapshots WHERE user_id=?', (user['id'],)).fetchone()
        cur_rev = row['rev'] if row else 0
        if base_rev != cur_rev:
            return 409, {
                'error': 'conflict',
                'rev': cur_rev,
                'updatedAt': row['updated_at'] if row else 0,
                'data': _load_snapshot(row['data']) if row else None,
            }
        now = int(time.time() * 1000)
        c.execute(
            '''INSERT INTO snapshots(user_id, rev, updated_at, data) VALUES (?,?,?,?)
               ON CONFLICT(user_id) DO UPDATE SET rev=excluded.rev,
               updated_at=excluded.updated_at, data=excluded.data''',
            (user['id'], cur_rev + 1, now, raw),
        )
        return 200, {'rev': cur_rev + 1, 'updatedAt': now}


def _push_endpoint_ok(endpoint):
    if not isinstance(endpoint, str) or len(endpoint) < 12 or len(endpoint) > 2000:
        return False
    if endpoint.startswith('https://'):
        return True
    return endpoint.startswith('http://127.0.0.1') or endpoint.startswith('http://localhost')


def _push_subscribe(body, headers):
    sub = body.get('subscription') if isinstance(body.get('subscription'), dict) else body
    endpoint = sub.get('endpoint') if isinstance(sub, dict) else ''
    keys = sub.get('keys') if isinstance(sub, dict) else None
    if not isinstance(keys, dict):
        return 400, {'error': '缺少推送密钥'}
    if not _push_endpoint_ok(endpoint):
        return 400, {'error': '推送地址必须是 https，或本机测试地址'}
    p256dh = str(keys.get('p256dh') or '')
    auth = str(keys.get('auth') or '')
    if len(p256dh) < 20 or len(auth) < 8:
        return 400, {'error': '推送密钥不完整'}
    st = webpush.status()
    if not st['enabled']:
        return 503, {'error': st['reason'], 'code': 'push_not_configured'}
    with _lock, db() as c:
        user = _auth_user(c, headers)
        if not user:
            return 401, {'error': '未登录或登录已过期'}
        c.execute(
            '''INSERT INTO push_subs(user_id, endpoint, p256dh, auth, reminder, created_at)
               VALUES (?,?,?,?,1,?)
               ON CONFLICT(endpoint) DO UPDATE SET user_id=excluded.user_id, p256dh=excluded.p256dh,
               auth=excluded.auth, reminder=1''',
            (user['id'], endpoint, p256dh, auth, int(time.time())),
        )
    return 200, {'ok': True}


def _push_unsubscribe(body, headers):
    endpoint = str(body.get('endpoint') or '')
    with _lock, db() as c:
        user = _auth_user(c, headers)
        if not user:
            return 401, {'error': '未登录或登录已过期'}
        c.execute('DELETE FROM push_subs WHERE user_id=? AND endpoint=?', (user['id'], endpoint))
    return 200, {'ok': True}


def _redact_remote(text):
    return re.sub(r'https?://\S+', '[endpoint]', str(text))[:200]


def _push_test(headers):
    st = webpush.status()
    if not st['enabled']:
        return 503, {'error': st['reason'], 'code': 'push_not_configured', 'delivered': False}
    with _lock, db() as c:
        user = _auth_user(c, headers)
        if not user:
            return 401, {'error': '未登录或登录已过期'}
        rows = c.execute('SELECT * FROM push_subs WHERE user_id=?', (user['id'],)).fetchall()
    if not rows:
        return 400, {'error': '这台设备还没有订阅推送', 'delivered': False}
    payload = {'title': 'AI小灶', 'body': '推送通道已接通', 'tag': 'aik-test', 'url': './#cook'}
    errors = []
    delivered = 0
    for row in rows:
        try:
            webpush.send(row['endpoint'], row['p256dh'], row['auth'], payload)
            delivered += 1
        except Exception as e:  # noqa: BLE001
            errors.append(_redact_remote(e))
    if not delivered:
        return 502, {'delivered': False, 'error': (errors[0] if errors else '推送失败')[:180]}
    return 200, {'delivered': True, 'count': delivered}


def tick_reminders(now=None, force=False):
    """晚饭提醒。未配置 VAPID 时直接说明，不记成已发送。"""
    if int(time.time()) - _housekeep_at >= 3600:
        with _lock, db() as c:
            _maybe_housekeep(c)
    st = webpush.status()
    if not st['enabled']:
        return {'sent': 0, 'delivered': False, 'reason': st['reason']}
    tz = ZoneInfo(os.environ.get('AI_KITCHEN_TZ', 'Asia/Shanghai'))
    moment = now or datetime.now(tz)
    if not force and not (moment.hour == 17 and moment.minute <= 2):
        return {'sent': 0, 'skipped': True}
    day = moment.strftime('%Y-%m-%d')
    sent = 0
    with _lock, db() as c:
        rows = c.execute('''
            SELECT s.*, u.id AS uid FROM push_subs s
            JOIN users u ON u.id = s.user_id
            WHERE s.reminder=1
        ''').fetchall()
        targets = []
        for row in rows:
            done = c.execute('SELECT ok FROM push_log WHERE user_id=? AND day=?', (row['uid'], day)).fetchone()
            if done and done['ok']:
                continue
            targets.append(row)
    for row in targets:
        try:
            webpush.send(row['endpoint'], row['p256dh'], row['auth'], {
                'title': 'AI小灶 · 该做饭啦',
                'body': '看看今晚的菜单',
                'tag': 'aik-dinner',
                'url': './#cook',
            })
            with _lock, db() as c:
                c.execute(
                    'INSERT INTO push_log(user_id, day, ok, detail) VALUES (?,?,1,?) ON CONFLICT(user_id, day) DO UPDATE SET ok=1, detail=excluded.detail',
                    (row['uid'], day, 'sent'),
                )
            sent += 1
        except Exception as e:  # noqa: BLE001
            with _lock, db() as c:
                c.execute(
                    'INSERT INTO push_log(user_id, day, ok, detail) VALUES (?,?,0,?) ON CONFLICT(user_id, day) DO UPDATE SET ok=0, detail=excluded.detail',
                    (row['uid'], day, _redact_remote(e)),
                )
    return {'sent': sent, 'delivered': sent > 0}


def _pay_create(body, headers, ip):
    if not _allow('pay:' + ip, 10, 60):
        return 429, {'error': '尝试太频繁，请稍后再试'}
    st = payments.configured()
    if not st['configured']:
        return 503, {'error': st['reason'], 'code': 'alipay_not_configured', 'missing': st.get('missing') or [], 'paid': False}
    plan = str(body.get('plan') or '')
    if plan not in payments.PLANS:
        return 400, {'error': '套餐只能是 monthly 或 yearly'}
    with _lock, db() as c:
        user = _auth_user(c, headers)
        if not user:
            return 401, {'error': '未登录或登录已过期'}
        order_id = 'ak' + secrets.token_hex(8)
        amount = payments.PLANS[plan]['amount']
        now = int(time.time())
        c.execute(
            '''INSERT INTO pay_orders(id, user_id, plan, amount, status, provider, created_at)
               VALUES (?,?,?,?, 'pending', 'alipay', ?)''',
            (order_id, user['id'], plan, amount, now),
        )
    try:
        pay_url = payments.build_pay_url(order_id, plan, datetime.now().strftime('%Y-%m-%d %H:%M:%S'))
    except Exception as e:  # noqa: BLE001
        return 500, {'error': f'无法生成支付宝请求：{type(e).__name__}', 'paid': False}
    return 200, {
        'ok': True,
        'paid': False,
        'status': 'pending',
        'orderId': order_id,
        'amount': payments.PLANS[plan]['amount'],
        'payUrl': pay_url,
        'sandbox': st['sandbox'],
    }


def _pay_notify(body):
    if not payments.configured()['configured']:
        return 503, {'error': '支付宝未配置', 'code': 'alipay_not_configured', '_body': 'fail', '_type': 'text/plain; charset=utf-8'}
    if not payments.verify_params(body):
        return 400, {'error': '支付宝通知验签失败', 'paid': False, '_body': 'fail', '_type': 'text/plain; charset=utf-8'}
    if str(body.get('app_id') or '') != os.environ.get('ALIPAY_APP_ID', '').strip():
        return 400, {'error': 'app_id 不匹配', 'paid': False, '_body': 'fail', '_type': 'text/plain; charset=utf-8'}
    trade_status = str(body.get('trade_status') or '')
    if trade_status not in ('TRADE_SUCCESS', 'TRADE_FINISHED'):
        return 200, {'_body': 'success', '_type': 'text/plain; charset=utf-8', 'paid': False, 'ignored': True}
    order_id = str(body.get('out_trade_no') or '')
    with _lock, db() as c:
        order = c.execute('SELECT * FROM pay_orders WHERE id=?', (order_id,)).fetchone()
        if not order:
            return 404, {'error': '订单不存在', '_body': 'fail', '_type': 'text/plain; charset=utf-8'}
        if not payments.amounts_equal(body.get('total_amount'), order['amount']):
            return 400, {'error': '金额不一致，未入账', 'paid': False, '_body': 'fail', '_type': 'text/plain; charset=utf-8'}
        if order['status'] != 'paid':
            user = c.execute('SELECT * FROM users WHERE id=?', (order['user_id'],)).fetchone()
            if not user:
                return 404, {'error': '订单所属账号不存在', 'paid': False, '_body': 'fail', '_type': 'text/plain; charset=utf-8'}
            days = payments.PLANS[order['plan']]['days']
            now = int(time.time())
            base = user['plan_expires_at'] if user['plan_expires_at'] and user['plan_expires_at'] > now else now
            c.execute(
                'UPDATE users SET plan=?, plan_expires_at=? WHERE id=?',
                (order['plan'], base + days * 86400, user['id']),
            )
            c.execute(
                'UPDATE pay_orders SET status=?, trade_no=?, paid_at=? WHERE id=?',
                ('paid', str(body.get('trade_no') or ''), now, order_id),
            )
    return 200, {'_body': 'success', '_type': 'text/plain; charset=utf-8', 'paid': True}


def _pay_orders(headers):
    with _lock, db() as c:
        user = _auth_user(c, headers)
        if not user:
            return 401, {'error': '未登录或登录已过期'}
        rows = c.execute(
            'SELECT id, plan, amount, status, created_at, paid_at FROM pay_orders WHERE user_id=? ORDER BY created_at DESC LIMIT 20',
            (user['id'],),
        ).fetchall()
        return 200, {'orders': [dict(row) for row in rows]}


def _pay_order(order_id, headers):
    with _lock, db() as c:
        user = _auth_user(c, headers)
        if not user:
            return 401, {'error': '未登录或登录已过期'}
        row = c.execute('SELECT * FROM pay_orders WHERE id=? AND user_id=?', (order_id, user['id'])).fetchone()
        if not row:
            return 404, {'error': '订单不存在'}
        return 200, {'order': {
            'id': row['id'], 'plan': row['plan'], 'amount': row['amount'],
            'status': row['status'], 'paid': row['status'] == 'paid',
        }}


def _robot_job(body):
    job = body.get('job') if isinstance(body.get('job'), dict) else body if body.get('protocol') == 'CookJob' else None
    if not isinstance(job, dict) or job.get('protocol') != 'CookJob':
        return None
    if len(json.dumps(job, ensure_ascii=False)) > 256 * 1024:
        return None
    return job


def _needs_confirm(job):
    safety = job.get('safety') if isinstance(job.get('safety'), dict) else {}
    if safety.get('requires_human_confirm', True):
        return True
    timeline = job.get('timeline') if isinstance(job.get('timeline'), list) else []
    return any(isinstance(step, dict) and step.get('action') == 'heat' for step in timeline)


def _robot_preview(body):
    job = _robot_job(body)
    if not job:
        return 400, {'error': 'job 必须是 CookJob 对象', 'delivered': False, 'preview': True}
    return 200, {
        'ok': True,
        'preview': True,
        'delivered': False,
        'needsConfirm': _needs_confirm(job),
        'vendor': robot_vendor.status(),
        'job_id': job.get('job_id') or '',
    }


def _robot_dispatch(body, headers):
    job = _robot_job(body)
    if not job or not job.get('job_id'):
        return 400, {'error': '工单缺少 job_id', 'delivered': False}
    st = robot_vendor.status()
    if not st['configured']:
        return 503, {
            'ok': False,
            'delivered': False,
            'preview': True,
            'error': st['reason'],
            'code': 'vendor_not_configured',
        }
    confirmed = body.get('confirmed') is True
    with _lock, db() as c:
        user = _auth_user(c, headers)
        if not user:
            return 401, {'error': '请先登录再下发到设备', 'delivered': False}
        uid = user['id']
        now = int(time.time())
        if _needs_confirm(job) and not confirmed:
            c.execute(
                '''INSERT INTO robot_jobs(job_id, user_id, payload, status, created_at, updated_at)
                   VALUES (?,?,?,?,?,?)
                   ON CONFLICT(job_id) DO UPDATE SET payload=excluded.payload, status='pending_confirm', updated_at=excluded.updated_at''',
                (str(job['job_id']), uid, json.dumps(job, ensure_ascii=False), 'pending_confirm', now, now),
            )
            return 200, {
                'ok': True,
                'delivered': False,
                'needsConfirm': True,
                'job_id': job['job_id'],
                'error': '开火前需要确认有人在厨房。设备还没有收到工单。',
            }
    return _robot_send(str(job['job_id']), job, headers)


def _robot_send(job_id, job, headers):
    with _lock, db() as c:
        user = _auth_user(c, headers)
        uid = user['id'] if user else None
        now = int(time.time())
        c.execute(
            '''INSERT INTO robot_jobs(job_id, user_id, payload, status, created_at, updated_at)
               VALUES (?,?,?,?,?,?)
               ON CONFLICT(job_id) DO UPDATE SET status='sending', updated_at=excluded.updated_at, payload=excluded.payload''',
            (job_id, uid, json.dumps(job, ensure_ascii=False), 'sending', now, now),
        )
    try:
        robot_vendor.deliver('job', job_id, job)
    except Exception as e:  # noqa: BLE001
        with _lock, db() as c:
            c.execute("UPDATE robot_jobs SET status='failed', updated_at=? WHERE job_id=?", (int(time.time()), job_id))
        return 502, {'ok': False, 'delivered': False, 'error': str(e), 'job_id': job_id}
    with _lock, db() as c:
        c.execute("UPDATE robot_jobs SET status='sent', updated_at=? WHERE job_id=?", (int(time.time()), job_id))
    return 200, {'ok': True, 'delivered': True, 'job_id': job_id}


def _load_job(c, job_id, headers):
    user = _auth_user(c, headers)
    row = c.execute('SELECT * FROM robot_jobs WHERE job_id=?', (job_id,)).fetchone()
    if not row:
        return None, user, (404, {'error': '没有这张工单', 'delivered': False})
    if row['user_id'] and (not user or user['id'] != row['user_id']):
        return None, user, (404, {'error': '没有这张工单', 'delivered': False})
    return row, user, None


def _robot_confirm(body, headers):
    st = robot_vendor.status()
    if not st['configured']:
        return 503, {'ok': False, 'delivered': False, 'error': st['reason'], 'code': 'vendor_not_configured'}
    job_id = str(body.get('job_id') or body.get('jobId') or '')
    with _lock, db() as c:
        row, _user, err = _load_job(c, job_id, headers)
        if err:
            return err
        if row['status'] == 'sent':
            return 200, {'ok': True, 'delivered': True, 'job_id': job_id, 'message': '工单已经在设备上'}
        job = json.loads(row['payload'])
    return _robot_send(job_id, job, headers)


def _robot_abort(body, headers):
    job_id = str(body.get('job_id') or body.get('jobId') or '')
    if not job_id:
        return 400, {'error': '缺少 job_id', 'delivered': False}
    with _lock, db() as c:
        row, _user, err = _load_job(c, job_id, headers)
        if err:
            return err
        status = row['status']
        if status in ('pending_confirm', 'failed', 'preview'):
            c.execute("UPDATE robot_jobs SET status='aborted', updated_at=? WHERE job_id=?", (int(time.time()), job_id))
            return 200, {
                'ok': True, 'delivered': False, 'aborted': True, 'job_id': job_id,
                'message': '已取消。设备没有收到这张工单。',
            }
    st = robot_vendor.status()
    if not st['configured']:
        return 503, {'ok': False, 'delivered': False, 'error': st['reason'], 'code': 'vendor_not_configured'}
    try:
        robot_vendor.deliver('abort', job_id, {'job_id': job_id, 'command': 'abort'})
    except Exception as e:  # noqa: BLE001
        return 502, {'ok': False, 'delivered': False, 'aborted': False, 'error': str(e)}
    with _lock, db() as c:
        c.execute("UPDATE robot_jobs SET status='aborted', updated_at=? WHERE job_id=?", (int(time.time()), job_id))
    return 200, {'ok': True, 'delivered': True, 'aborted': True, 'job_id': job_id, 'message': '已向设备发送中止'}
