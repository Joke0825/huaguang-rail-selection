#!/usr/bin/env python3
"""Create private per-database consistent SQLite snapshots without modifying sources.

SQLite's online backup API includes committed WAL pages. Each database is
consistent, but the three snapshots are taken sequentially. Pause all writes
for a coordinated point-in-time set. No plaintext password files are copied.
"""
import argparse
from contextlib import closing
import os
from pathlib import Path
import sqlite3
import sys
import tempfile
import time

DATABASES = {
    'rail.sqlite3': {'active', 'versions'},
    'conventional.sqlite3': {'active', 'versions'},
    'credentials.sqlite3': {'credentials'},
}


def backup_file(source, destination):
    start = time.monotonic()

    def progress(status, remaining, total):
        if time.monotonic() - start > 30:
            raise TimeoutError('SQLite backup timed out')

    with closing(sqlite3.connect(source.as_uri() + '?mode=ro', uri=True, timeout=5)) as current:
        with closing(sqlite3.connect(destination)) as copy:
            current.backup(copy, pages=256, progress=progress, sleep=.05)
            if copy.execute('PRAGMA integrity_check').fetchone()[0] != 'ok':
                raise ValueError('database integrity check failed')
            if copy.execute('PRAGMA foreign_key_check').fetchone() is not None:
                raise ValueError('database foreign key check failed')
            tables = {row[0] for row in copy.execute("SELECT name FROM sqlite_master WHERE type='table'")}
            if not DATABASES[source.name].issubset(tables):
                raise ValueError('incorrect database schema')


def main(argv=None):
    parser = argparse.ArgumentParser(description='安全备份高铁、普铁与管理员凭据的 SQLite 数据库。')
    parser.add_argument('--source', type=Path, required=True, help='包含三份数据库的状态目录')
    parser.add_argument('--destination', type=Path, required=True, help='已存在的备份父目录')
    args = parser.parse_args(argv)
    os.umask(0o077)
    try:
        source = args.source.resolve(strict=True)
        destination = args.destination.resolve(strict=True)
    except OSError:
        parser.error('来源和备份目标均须是已存在且可访问的目录。')
    if not source.is_dir() or not destination.is_dir():
        parser.error('来源和备份目标均须是已存在的目录。')
    if destination == source or source in destination.parents:
        parser.error('备份目标不能是来源目录或其子目录。')
    files = [source / name for name in DATABASES]
    if not all(path.is_file() and not path.is_symlink() for path in files):
        parser.error('来源目录缺少数据库或包含符号链接；未开始备份。')
    target = None
    try:
        target = Path(tempfile.mkdtemp(prefix='.rail-backup-incomplete-', dir=destination))
        for path in files:
            backup_file(path, target / path.name)
        final = target.with_name(target.name.replace('.rail-backup-incomplete-', 'rail-backup-', 1))
        os.rename(target, final)
    except (OSError, sqlite3.Error, ValueError, TimeoutError):
        print('备份失败，未生成完整备份。原数据库未修改；如有残留，仅为隐藏的不完整备份目录。', file=sys.stderr)
        return 1
    print(f'备份完成：{final}')
    print('每个数据库均为一致快照；三库按顺序备份，要获得同一时间点须在执行前暂停所有写入。')
    print('未复制明文密码文件；凭据数据库含敏感哈希，请妥善保护此备份。')
    return 0


if __name__ == '__main__':
    sys.exit(main())
