"""Restore a trusted Wrangler SQL export to a NEW private rail state directory."""
import argparse
from contextlib import closing
import json
import os
from pathlib import Path
import sqlite3
import sys
from tempfile import TemporaryDirectory

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from server import Store, prepare_snapshot
from rail_auth import CredentialStore


def snapshot(db, key):
    parts = db.execute('SELECT part_index,payload FROM catalog_parts WHERE snapshot_id=? ORDER BY part_index',
                       (key,)).fetchall()
    if not parts or any(row[0] != i for i, row in enumerate(parts)):
        raise ValueError('缺少线路版本分片')
    raw = ''.join(row[1] for row in parts)
    # Validate a parsed copy and retain the original payload byte for byte.
    prepare_snapshot(json.loads(raw))
    return raw


def restore_catalog(db, mode, path):
    current = db.execute('SELECT current_id,draft_snapshot_id,draft_revision FROM catalog_active WHERE mode=?',
                         (mode,)).fetchone()
    if not current or (current[1] is None) != (current[2] is None):
        raise ValueError('找不到完整的线路库状态')
    draft = snapshot(db, current[1]) if current[1] is not None else None
    with closing(sqlite3.connect(path)) as dest, dest:
        dest.execute('PRAGMA foreign_keys=ON')
        Store.create_schema(dest)
        versions = db.execute('SELECT id,created_at,label,snapshot_id FROM catalog_versions WHERE mode=? ORDER BY seq',
                              (mode,))
        for identifier, created, label, key in versions:
            dest.execute('INSERT INTO versions VALUES(?,?,?,?)', (identifier, created, label, snapshot(db, key)))
        dest.execute('INSERT INTO active VALUES(1,?,?,?)', (current[0], draft, current[2]))
        if dest.execute('PRAGMA integrity_check').fetchone()[0] != 'ok':
            raise ValueError('线路库完整性校验失败')


def restore(sql, target):
    target = Path(target)
    if target.exists():
        raise FileExistsError(target)
    with closing(sqlite3.connect(':memory:')) as db, TemporaryDirectory(dir=target.parent) as folder:
        db.executescript(Path(sql).read_text(encoding='utf-8'))
        state = Path(folder) / 'state'
        state.mkdir(mode=0o700)
        restore_catalog(db, 'high', state / 'rail.sqlite3')
        restore_catalog(db, 'conventional', state / 'conventional.sqlite3')
        users = db.execute('SELECT id,label,role,created_at,generation,salt,digest FROM credentials').fetchall()
        if not any(row[2] == 'super' for row in users) or any(
                not isinstance(row[5], bytes) or not row[5] or not isinstance(row[6], bytes) or len(row[6]) != 32
                for row in users):
            raise ValueError('管理员数据不完整')
        with CredentialStore(state).transaction() as dest:
            dest.executemany('INSERT INTO credentials VALUES(?,?,?,?,?,?,?)', users)
        for file in state.iterdir():
            file.chmod(0o600)
        state.rename(target)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('sql', type=Path)
    parser.add_argument('target', type=Path)
    args = parser.parse_args()
    os.umask(0o077)
    restore(args.sql, args.target)
    print('已还原两个线路库、历史版本、草稿及管理员记录，未复制会话。')
