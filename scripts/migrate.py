"""把 ai_kitchen.db 升到当前 schema。可重复执行。

用法：
  python scripts/migrate.py --status
  python scripts/migrate.py
"""
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import api  # noqa: E402


def main():
    status_only = '--status' in sys.argv
    before = 0
    if os.path.exists(api.DB_PATH):
        before = api.schema_version()
    if status_only:
        target = api.MIGRATIONS[-1][0]
        print(f'database: {api.DB_PATH}')
        print(f'schema: {before} / {target}')
        return 0
    api.init_db()
    after = api.schema_version()
    print(f'database: {api.DB_PATH}')
    print(f'schema: {before} -> {after}')
    return 0


if __name__ == '__main__':
    sys.exit(main())
