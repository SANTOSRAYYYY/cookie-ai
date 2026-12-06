"""用 SQLite backup API 做一致性备份，并按数量清理旧文件。

用法：
  python scripts/backup.py
  python scripts/backup.py --retain 14

环境变量：
  AI_KITCHEN_DB          源数据库
  AI_KITCHEN_BACKUP_DIR  备份目录（默认 ./backups）
"""
import argparse
import os
import sqlite3
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import api  # noqa: E402


def backup_db(dest_dir=None, retain=14):
    folder = dest_dir or os.environ.get('AI_KITCHEN_BACKUP_DIR') or os.path.join(
        os.path.dirname(api.DB_PATH) if os.path.dirname(api.DB_PATH) else '.', 'backups')
    os.makedirs(folder, exist_ok=True)
    name = time.strftime('ai_kitchen-%Y%m%d-%H%M%S.db')
    dest = os.path.join(folder, name)
    source = sqlite3.connect(api.DB_PATH)
    try:
        target = sqlite3.connect(dest)
        try:
            source.backup(target)
        finally:
            target.close()
    finally:
        source.close()
    os.chmod(dest, 0o600)
    files = sorted(
        (os.path.join(folder, fn) for fn in os.listdir(folder) if fn.startswith('ai_kitchen-') and fn.endswith('.db')),
        key=os.path.getmtime,
    )
    removed = 0
    if retain >= 0 and len(files) > retain:
        for old in files[:len(files) - retain]:
            os.remove(old)
            removed += 1
    return {'path': dest, 'removed': removed, 'kept': min(len(files), retain if retain >= 0 else len(files))}


def main():
    parser = argparse.ArgumentParser(description='备份 AI小灶 SQLite 数据库')
    parser.add_argument('--retain', type=int, default=14, help='保留最近多少份备份')
    args = parser.parse_args()
    if not os.path.exists(api.DB_PATH):
        print(f'数据库不存在：{api.DB_PATH}', file=sys.stderr)
        return 1
    result = backup_db(retain=args.retain)
    print(f'backup: {result["path"]}')
    print(f'kept: {result["kept"]}  removed: {result["removed"]}')
    return 0


if __name__ == '__main__':
    sys.exit(main())
