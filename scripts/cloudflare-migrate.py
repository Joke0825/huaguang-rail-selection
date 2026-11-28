"""Create a private one-time D1 import from the application's SQLite databases."""
import argparse
import json
import os
from pathlib import Path
import sqlite3
import uuid


def quote(value):
    if value is None:
        return 'NULL'
    if isinstance(value, bytes):
        return "X'" + value.hex() + "'"
    return "'" + str(value).replace("'", "''") + "'"


def snapshot(path):
    source = sqlite3.connect(path.resolve().as_uri() + '?mode=ro', uri=True)
    memory = sqlite3.connect(':memory:')
    try:
        source.backup(memory)
    finally:
        source.close()
    memory.row_factory = sqlite3.Row
    return memory


def create_sql(state_dir, output):
    state_dir, output = Path(state_dir), Path(output)
    connections = []
    try:
        for name in ('rail.sqlite3', 'conventional.sqlite3', 'credentials.sqlite3'):
            connections.append(snapshot(state_dir / name))
        fd = os.open(output, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        with os.fdopen(fd, 'w', encoding='utf-8') as stream:
            def write(sql): stream.write(sql + ';\n')
            write('INSERT INTO catalog_cas_guard(value) SELECT CASE WHEN (SELECT COUNT(*) FROM catalog_active)=0 AND (SELECT COUNT(*) FROM catalog_versions)=0 AND (SELECT COUNT(*) FROM credentials)=0 THEN 1 ELSE 0 END')
            write('DELETE FROM catalog_cas_guard')
            for mode, conn in zip(('high', 'conventional'), connections[:2]):
                active = conn.execute('SELECT * FROM active WHERE singleton=1').fetchone()
                if active is None:
                    raise ValueError(f'{mode} 数据库没有当前版本')
                versions = conn.execute('SELECT * FROM versions ORDER BY rowid').fetchall()
                if not versions or active['current_id'] not in {row['id'] for row in versions}:
                    raise ValueError(f'{mode} 当前版本无效')
                def insert_parts(snapshot_id, payload):
                    json.loads(payload)
                    for index, start in enumerate(range(0, len(payload), 4000)):
                        part = payload[start:start+4000]
                        write('INSERT INTO catalog_parts(snapshot_id,part_index,payload) VALUES (' + ','.join(map(quote, (snapshot_id,index,part))) + ')')
                for row in versions:
                    version_id = mode + '-' + row['id']
                    snapshot_id = 'version-' + version_id
                    insert_parts(snapshot_id, row['payload'])
                    values = (version_id,mode,row['created_at'],row['label'],snapshot_id)
                    write('INSERT INTO catalog_versions(id,mode,created_at,label,snapshot_id) VALUES (' + ','.join(map(quote,values)) + ')')
                draft_id = None
                if active['draft'] is not None:
                    if not active['draft_revision']:
                        raise ValueError(f'{mode} 草稿缺少版本号')
                    draft_id = 'draft-' + mode + '-' + uuid.uuid4().hex
                    insert_parts(draft_id,active['draft'])
                values = (mode,mode+'-'+active['current_id'],draft_id,active['draft_revision'])
                write('INSERT INTO catalog_active(mode,current_id,draft_snapshot_id,draft_revision) VALUES (' + ','.join(map(quote,values)) + ')')
            for row in connections[2].execute('SELECT id,label,role,created_at,generation,salt,digest FROM credentials'):
                write('INSERT INTO credentials(id,label,role,created_at,generation,salt,digest) VALUES (' + ','.join(quote(row[key]) for key in row.keys()) + ')')
    except Exception:
        if 'fd' in locals():
            output.unlink(missing_ok=True)
        raise
    finally:
        for conn in connections:
            conn.close()


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--state-dir', required=True, type=Path)
    parser.add_argument('--output', required=True, type=Path)
    args = parser.parse_args()
    create_sql(args.state_dir, args.output)
    print('已生成私有迁移文件，请妥善保管并在导入验证后删除。')
