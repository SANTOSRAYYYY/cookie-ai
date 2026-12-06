"""AI小灶 本地服务器：静态资源 + AI 代理 + 账号/同步后端。

用法：python3 server.py [端口]   （默认 8767）

- 静态资源禁用缓存；敏感文件（apikey.txt / *.py / *.db / test/ 等）一律 403
- POST /api/chat：AI 代理，Key 与模型都在服务端
- /api/auth/*、/api/data：账号与数据快照（见 api.py，SQLite 存储）
- 默认监听 127.0.0.1；生产用 AI_KITCHEN_HOST 改绑定地址
"""
import json
import os
import re
import sys
import threading
import time
import urllib.error
import urllib.request
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

import api

BASE_DIR = os.path.dirname(os.path.abspath(__file__))

DEFAULT_MODELS = {
    'deepseek': 'deepseek-flash',
    'zhipu': 'glm-4v-flash',
    'dashscope': 'qwen-vl-max',
    'openai': 'gpt-4o-mini',
}

ENDPOINTS = {
    'deepseek': 'https://api.deepseek.com/chat/completions',
    'zhipu': 'https://open.bigmodel.cn/api/paas/v4/chat/completions',
    'dashscope': 'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions',
    'openai': 'https://api.openai.com/v1/chat/completions',
}

# 禁止通过静态服务访问的路径（防止密钥、源码、数据库泄露）
BLOCKED_SUFFIXES = (
    '.py', '.pyc', '.pyo', '.txt', '.md', '.log', '.db', '.db-wal', '.db-shm',
    '.pem', '.key', '.env', '.sqlite', '.bak', '.sql', '.jsonl',
)
BLOCKED_DIRS = ('__pycache__', 'test', 'testdata', 'icons_src', '.git', 'scripts', 'deploy', 'backups', 'docs')
BLOCKED_FILES = ('package.json', 'apikey.txt', 'requirements.txt', 'Dockerfile', 'docker-compose.yml', '.env')

MAX_BODY = 8 * 1024 * 1024   # 8MB（含 base64 图片）
CHAT_RATE = 30               # 每分钟最多 30 次 AI 请求（每 IP）
_chat_hits = {}

KEYS = {}


def load_keys():
    keys = {}
    path = os.path.join(BASE_DIR, 'apikey.txt')
    if os.path.exists(path):
        with open(path, encoding='utf-8') as f:
            for line in f:
                line = line.strip()
                if line and not line.startswith('#') and '=' in line:
                    k, v = line.split('=', 1)
                    keys[k.strip()] = v.strip()
    return keys


class Handler(SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0')
        self.send_header('X-Content-Type-Options', 'nosniff')
        self.send_header('Referrer-Policy', 'same-origin')
        self.send_header('X-Frame-Options', 'DENY')
        self.send_header(
            'Content-Security-Policy',
            "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; "
            "img-src 'self' data: blob:; connect-src 'self'; manifest-src 'self'; worker-src 'self'; "
            "base-uri 'self'; form-action 'self'",
        )
        super().end_headers()

    # ---------- 静态资源安全 ----------
    def _client_ip(self):
        if os.environ.get('AI_KITCHEN_TRUST_PROXY', '').strip() == '1':
            forwarded = self.headers.get('X-Forwarded-For', '')
            if forwarded:
                return forwarded.split(',')[0].strip()[:64]
        return self.client_address[0]

    def _is_blocked(self):
        path = self.path.split('?', 1)[0]
        if '\x00' in path or path.startswith('/..') or '/../' in path:
            return True
        rel = os.path.relpath(self.translate_path(path), BASE_DIR).replace('\\', '/')
        if rel.startswith('..'):
            return True
        parts = rel.split('/')
        name = parts[-1] if parts else rel
        if rel in BLOCKED_FILES or name in BLOCKED_FILES:
            return True
        if any(p in BLOCKED_DIRS for p in parts):
            return True
        if rel.lower().endswith(BLOCKED_SUFFIXES) or name.lower().endswith(BLOCKED_SUFFIXES):
            return True
        if any(p.startswith('.') for p in parts if p not in ('.', '')):
            return True
        return False

    def do_GET(self):
        path = self.path.split('?', 1)[0]
        if path == '/api/status':
            self._json(200, {'ready': bool(KEYS), 'ok': True})   # 不暴露厂商与 Key
            return
        if path.startswith('/api/'):
            code, payload = api.handle('GET', self.path, None, self.headers, self._client_ip())
            self._json(code, payload)
            return
        if self._is_blocked():
            self._json(403, {'error': 'forbidden'})
            return
        super().do_GET()

    def do_HEAD(self):
        if self._is_blocked():
            self._json(403, {'error': 'forbidden'})
            return
        super().do_HEAD()

    def _json(self, code, payload):
        if isinstance(payload, dict) and '_body' in payload:
            data = str(payload.get('_body') or '').encode('utf-8')
            ctype = payload.get('_type') or 'text/plain; charset=utf-8'
        else:
            data = json.dumps(payload, ensure_ascii=False).encode('utf-8')
            ctype = 'application/json; charset=utf-8'
        self.send_response(code)
        self.send_header('Content-Type', ctype)
        self.send_header('Content-Length', str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def _read_body(self):
        try:
            length = int(self.headers.get('Content-Length', 0))
        except ValueError:
            return None, (400, {'error': 'bad content-length'})
        if length <= 0 or length > MAX_BODY:
            return None, (413, {'error': f'body size must be 1..{MAX_BODY} bytes'})
        raw = self.rfile.read(length)
        ctype = self.headers.get('Content-Type', '')
        try:
            if 'application/x-www-form-urlencoded' in ctype:
                import urllib.parse
                parsed = urllib.parse.parse_qs(raw.decode('utf-8', 'replace'), keep_blank_values=True)
                return {k: v[-1] for k, v in parsed.items()}, None
            return json.loads(raw or b'{}'), None
        except Exception:
            return None, (400, {'error': 'bad request body'})

    # ---------- 账号 / 同步 ----------
    def _delegate(self, method):
        path = self.path.split('?', 1)[0]
        body, err = self._read_body()
        if err:
            self._json(*err)
            return
        code, payload = api.handle(method, self.path, body, self.headers, self._client_ip())
        self._json(code, payload)

    def do_POST(self):
        path = self.path.split('?', 1)[0]
        if path == '/api/chat':
            self._handle_chat()
            return
        if path.startswith('/api/'):
            self._delegate('POST')
            return
        self._json(404, {'error': 'not found'})

    def do_PUT(self):
        if self.path.split('?', 1)[0].startswith('/api/'):
            self._delegate('PUT')
            return
        self._json(404, {'error': 'not found'})

    # ---------- AI 代理 ----------
    def _handle_chat(self):
        ip = self._client_ip()
        now = time.time()
        if len(_chat_hits) > 500:
            stale = [k for k, arr in _chat_hits.items() if not arr or now - arr[-1] >= 60]
            for k in stale:
                _chat_hits.pop(k, None)
        hits = [t for t in _chat_hits.get(ip, []) if now - t < 60]
        if len(hits) >= CHAT_RATE:
            self._json(429, {'error': '请求太频繁，请稍后再试'})
            return
        hits.append(now)
        _chat_hits[ip] = hits

        # 同源校验：拒绝跨站页面借本机代理刷 AI
        origin = self.headers.get('Origin', '')
        host = self.headers.get('Host', '')
        if origin and host and origin.split('://')[-1] != host:
            self._json(403, {'error': 'origin not allowed'})
            return

        body, err = self._read_body()
        if err:
            self._json(*err)
            return
        if not isinstance(body, dict):
            self._json(400, {'error': 'messages required'})
            return
        messages = body.get('messages')
        if not isinstance(messages, list) or not messages:
            self._json(400, {'error': 'messages required'})
            return
        if len(messages) > 32:
            self._json(400, {'error': 'too many messages'})
            return
        if any(not isinstance(msg, dict) for msg in messages):
            self._json(400, {'error': 'invalid message'})
            return

        # 模型由服务端决定（预设），客户端不能指定厂商
        provider = os.environ.get('AI_PROVIDER') or (sorted(KEYS.keys())[0] if KEYS else '')
        if provider not in ENDPOINTS:
            self._json(503, {'error': 'AI service not configured'})
            return
        key = KEYS.get(provider)
        if not key:
            self._json(401, {'error': 'AI service key missing'})
            return

        try:
            max_tokens = int(body.get('max_tokens') or 12000)
        except (TypeError, ValueError):
            max_tokens = 12000
        try:
            temperature = float(body.get('temperature', 0.8))
        except (TypeError, ValueError):
            temperature = 0.8
        payload = {
            'model': os.environ.get('AI_MODEL') or DEFAULT_MODELS.get(provider),
            'messages': messages,
            'temperature': max(0.0, min(2.0, temperature)),
            'max_tokens': max(1, min(32000, max_tokens)),
        }
        req = urllib.request.Request(
            ENDPOINTS[provider],
            data=json.dumps(payload, ensure_ascii=False).encode('utf-8'),
            headers={'Content-Type': 'application/json', 'Authorization': f'Bearer {key}'},
            method='POST',
        )
        try:
            with urllib.request.urlopen(req, timeout=150) as resp:
                self._json(resp.status, json.loads(resp.read().decode('utf-8')))
        except urllib.error.HTTPError as e:
            detail = _public_error(e.read().decode('utf-8', 'ignore'))
            self._json(e.code, {'error': f'provider HTTP {e.code}: {detail}'})
        except Exception as e:
            self._json(502, {'error': f'proxy upstream failed: {_public_error(e)}'})

    def log_message(self, fmt, *args):
        sys.stderr.write('[server] ' + (fmt % args) + '\n')


def _public_error(text, limit=400):
    text = re.sub(r'(?i)bearer\s+\S+', 'Bearer [redacted]', str(text))
    text = re.sub(r'sk-[A-Za-z0-9_\-]+', 'sk-[redacted]', text)
    return text[:limit]


def _reminder_loop():
    while True:
        time.sleep(30)
        try:
            api.tick_reminders()
        except Exception as e:  # noqa: BLE001
            sys.stderr.write(f'[server] reminder: {type(e).__name__}\n')


if __name__ == '__main__':
    KEYS.update(load_keys())
    api.init_db()
    threading.Thread(target=_reminder_loop, daemon=True).start()
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8767
    host = os.environ.get('AI_KITCHEN_HOST', '127.0.0.1')
    print(f'AI小灶 {api.VERSION} running at http://{host}:{port}')
    print(f'AI service: {"ready (" + (sorted(KEYS)[0]) + ")" if KEYS else "not configured — put a key in apikey.txt"}')
    print(f'Accounts DB: {api.DB_PATH}')
    ThreadingHTTPServer((host, port), Handler).serve_forever()
