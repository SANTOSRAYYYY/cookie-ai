"""可配置的验证码投递。

优先顺序：
- AI_KITCHEN_MAIL_SINK=文件路径：写入测试收件箱（JSON 行），响应里标明 transport=sink，不声称已发 SMTP。
- SMTP_HOST + SMTP_FROM：用标准库 smtplib 发送。SMTP_USER 若设置则必须同时有 SMTP_PASSWORD。
- 两者都没有：抛 MailNotConfigured，调用方返回 503，绝不假装发送成功。
"""
import json
import os
import smtplib
import ssl
import threading
from email.message import EmailMessage

_sink_lock = threading.Lock()


class MailNotConfigured(Exception):
    def __init__(self, missing):
        super().__init__('smtp_not_configured')
        self.missing = list(missing)


def _smtp_missing():
    missing = []
    if not os.environ.get('SMTP_HOST', '').strip():
        missing.append('SMTP_HOST')
    if not os.environ.get('SMTP_FROM', '').strip():
        missing.append('SMTP_FROM')
    user = os.environ.get('SMTP_USER', '').strip()
    password = os.environ.get('SMTP_PASSWORD', '')
    if user and not password:
        missing.append('SMTP_PASSWORD')
    return missing


def status():
    sink = os.environ.get('AI_KITCHEN_MAIL_SINK', '').strip()
    if sink:
        return {
            'configured': True,
            'transport': 'sink',
            'reason': '当前写入测试收件箱（AI_KITCHEN_MAIL_SINK），没有通过 SMTP 发信。',
        }
    missing = _smtp_missing()
    if missing:
        return {
            'configured': False,
            'transport': None,
            'reason': '邮件服务未配置，无法发送验证码。请设置 ' + '、'.join(missing) + '。',
            'missing': missing,
        }
    return {'configured': True, 'transport': 'smtp', 'reason': ''}


def _write_sink(path, record):
    folder = os.path.dirname(path)
    if folder:
        os.makedirs(folder, exist_ok=True)
    line = json.dumps(record, ensure_ascii=False)
    with _sink_lock:
        with open(path, 'a', encoding='utf-8') as f:
            f.write(line + '\n')


def _send_smtp(email, subject, body):
    host = os.environ['SMTP_HOST'].strip()
    port = int(os.environ.get('SMTP_PORT', '587'))
    user = os.environ.get('SMTP_USER', '').strip()
    password = os.environ.get('SMTP_PASSWORD', '')
    sender = os.environ.get('SMTP_FROM', '').strip()
    use_ssl = os.environ.get('SMTP_SSL', '').strip() in ('1', 'true', 'yes')
    msg = EmailMessage()
    msg['Subject'] = subject
    msg['From'] = sender
    msg['To'] = email
    msg.set_content(body)
    if use_ssl:
        with smtplib.SMTP_SSL(host, port, timeout=20, context=ssl.create_default_context()) as smtp:
            if user:
                smtp.login(user, password)
            smtp.send_message(msg)
        return
    with smtplib.SMTP(host, port, timeout=20) as smtp:
        smtp.ehlo()
        if os.environ.get('SMTP_STARTTLS', '1').strip() not in ('0', 'false', 'no'):
            smtp.starttls(context=ssl.create_default_context())
            smtp.ehlo()
        if user:
            smtp.login(user, password)
        smtp.send_message(msg)


def deliver_code(email, purpose, code):
    """投递验证码。返回 {'transport': 'sink'|'smtp'}。未配置时抛 MailNotConfigured。"""
    sink = os.environ.get('AI_KITCHEN_MAIL_SINK', '').strip()
    subject = 'AI小灶验证码'
    action = '注册' if purpose == 'register' else '重置密码'
    body = (
        f'你的 AI小灶{action}验证码是 {code}，10 分钟内有效。\n'
        '如果不是你本人操作，请忽略这封邮件。\n'
    )
    if sink:
        _write_sink(sink, {
            'email': email,
            'purpose': purpose,
            'code': code,
            'subject': subject,
        })
        return {'transport': 'sink'}
    missing = _smtp_missing()
    if missing:
        raise MailNotConfigured(missing)
    _send_smtp(email, subject, body)
    return {'transport': 'smtp'}
