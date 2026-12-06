"""CookJob 厂商适配：局域网 HTTP 或 MQTT（QoS 0）。

没有 COOKJOB_VENDOR 配置时，status().configured 为假。
调用方不得把这种结果说成设备已收到。预览不走这里。
"""
import json
import os
import socket
import urllib.error
import urllib.request


def status():
    mode = os.environ.get('COOKJOB_VENDOR', '').strip().lower()
    if mode == 'http':
        url = os.environ.get('COOKJOB_HTTP_URL', '').strip()
        if not url:
            return {'configured': False, 'mode': 'http', 'reason': '已选择 HTTP 适配，但没有设置 COOKJOB_HTTP_URL。'}
        return {'configured': True, 'mode': 'http', 'reason': ''}
    if mode == 'mqtt':
        host = os.environ.get('COOKJOB_MQTT_HOST', '').strip()
        if not host:
            return {'configured': False, 'mode': 'mqtt', 'reason': '已选择 MQTT 适配，但没有设置 COOKJOB_MQTT_HOST。'}
        return {'configured': True, 'mode': 'mqtt', 'reason': ''}
    if mode:
        return {'configured': False, 'mode': mode, 'reason': 'COOKJOB_VENDOR 只能是 http 或 mqtt。'}
    return {
        'configured': False,
        'mode': 'none',
        'reason': '未配置炒菜机器人。设置 COOKJOB_VENDOR=http 或 mqtt 后才会联系设备；当前只可预览工单。',
    }


def _http_base():
    return os.environ['COOKJOB_HTTP_URL'].strip().rstrip('/')


def _http_post(path, payload):
    url = _http_base() + path
    data = json.dumps(payload, ensure_ascii=False).encode('utf-8')
    headers = {'Content-Type': 'application/json'}
    token = os.environ.get('COOKJOB_HTTP_TOKEN', '').strip()
    if token:
        headers['Authorization'] = f'Bearer {token}'
    req = urllib.request.Request(url, data=data, headers=headers, method='POST')
    try:
        with urllib.request.urlopen(req, timeout=8) as resp:
            raw = resp.read()
            return resp.status, raw
    except urllib.error.HTTPError as e:
        detail = e.read().decode('utf-8', 'ignore')[:300]
        raise RuntimeError(f'设备返回 HTTP {e.code}: {detail}') from e
    except Exception as e:  # noqa: BLE001
        raise RuntimeError(f'没有连上设备：{e}') from e


def _mqtt_str(data):
    if isinstance(data, str):
        data = data.encode('utf-8')
    return len(data).to_bytes(2, 'big') + data


def _enc_len(n):
    out = bytearray()
    while True:
        digit = n % 128
        n //= 128
        if n:
            digit |= 0x80
        out.append(digit)
        if not n:
            break
    return bytes(out)


def _mqtt_publish(topic, payload):
    host = os.environ['COOKJOB_MQTT_HOST'].strip()
    port = int(os.environ.get('COOKJOB_MQTT_PORT', '1883'))
    username = os.environ.get('COOKJOB_MQTT_USER', '')
    password = os.environ.get('COOKJOB_MQTT_PASSWORD', '')
    client_id = b'aik-cook'
    flags = 0x02
    variable = b'\x00\x04MQTT\x04' + bytes([flags]) + (10).to_bytes(2, 'big') + _mqtt_str(client_id)
    if username:
        flags = 0x02 | 0x80 | (0x40 if password != '' else 0)
        variable = b'\x00\x04MQTT\x04' + bytes([flags]) + (10).to_bytes(2, 'big') + _mqtt_str(client_id)
        variable += _mqtt_str(username)
        if password != '':
            variable += _mqtt_str(password)
    connect = bytes([0x10]) + _enc_len(len(variable)) + variable
    body = payload if isinstance(payload, bytes) else json.dumps(payload, ensure_ascii=False).encode('utf-8')
    publish_var = _mqtt_str(topic) + body
    publish = bytes([0x30]) + _enc_len(len(publish_var)) + publish_var
    disconnect = bytes([0xE0, 0x00])
    try:
        with socket.create_connection((host, port), timeout=5) as sock:
            sock.settimeout(5)
            sock.sendall(connect)
            ack = _recv_exact(sock, 4)
            if len(ack) < 4 or ack[0] != 0x20 or ack[3] != 0:
                raise RuntimeError('MQTT 连接被拒绝')
            sock.sendall(publish)
            sock.sendall(disconnect)
    except RuntimeError:
        raise
    except Exception as e:  # noqa: BLE001
        raise RuntimeError(f'没有连上 MQTT 设备：{e}') from e


def _recv_exact(sock, n):
    buf = b''
    while len(buf) < n:
        chunk = sock.recv(n - len(buf))
        if not chunk:
            break
        buf += chunk
    return buf


def _topic(suffix):
    base = os.environ.get('COOKJOB_MQTT_TOPIC', 'cookjob/job').strip().rstrip('/')
    return f'{base}/{suffix}' if suffix else base


def deliver(kind, job_id, payload):
    """kind: job | confirm | abort。成功返回 {'delivered': True}，失败抛错。"""
    st = status()
    if not st['configured']:
        raise RuntimeError(st['reason'])
    if st['mode'] == 'http':
        path = '/jobs' if kind == 'job' else f'/jobs/{job_id}/{kind}'
        _http_post(path, payload)
        return {'delivered': True, 'mode': 'http'}
    topic = _topic('') if kind == 'job' else _topic(f'{job_id}/{kind}')
    _mqtt_publish(topic, payload)
    return {'delivered': True, 'mode': 'mqtt'}
