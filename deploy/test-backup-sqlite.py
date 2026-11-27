import contextlib
import importlib.util
import io
import json
import os
from pathlib import Path
import sqlite3
import tempfile
import sys
import unittest

SCRIPT = Path(__file__).with_name('backup-sqlite.py')
spec = importlib.util.spec_from_file_location('backup_sqlite', SCRIPT)
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


class BackupTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        self.source = self.root / 'source'
        self.dest = self.root / 'destination'
        self.source.mkdir(); self.dest.mkdir()
        for filename, tables in module.DATABASES.items():
            with contextlib.closing(sqlite3.connect(self.source / filename)) as connection:
                for table in tables:
                    connection.execute(f'CREATE TABLE {table} (id INTEGER PRIMARY KEY, value TEXT)')
                    connection.execute(f'INSERT INTO {table}(value) VALUES (?)', ('fixture',))
                connection.commit()
        (self.source / '后台初始密码.txt').write_text('not included')

    def tearDown(self):
        self.temp.cleanup()

    def run_backup(self):
        with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
            return module.main(['--source', str(self.source), '--destination', str(self.dest)])

    def test_snapshots_are_private_complete_and_exclude_other_files(self):
        self.assertEqual(self.run_backup(), 0)
        backups = list(self.dest.glob('rail-backup-*'))
        self.assertEqual(len(backups), 1)
        backup = backups[0]
        self.assertEqual(backup.stat().st_mode & 0o777, 0o700)
        self.assertEqual({p.name for p in backup.iterdir()}, set(module.DATABASES))
        for file in backup.iterdir():
            self.assertEqual(file.stat().st_mode & 0o777, 0o600)
            with contextlib.closing(sqlite3.connect(file)) as connection:
                self.assertEqual(connection.execute('PRAGMA integrity_check').fetchone()[0], 'ok')

    def test_backup_includes_committed_wal_and_excludes_uncommitted_write(self):
        source = self.source / 'rail.sqlite3'
        with contextlib.closing(sqlite3.connect(source)) as writer:
            writer.execute('PRAGMA journal_mode=WAL')
            writer.execute('INSERT INTO versions(value) VALUES (?)', ('committed',))
            writer.commit()
            writer.execute('BEGIN IMMEDIATE')
            writer.execute('INSERT INTO versions(value) VALUES (?)', ('uncommitted',))
            self.assertEqual(self.run_backup(), 0)
            backup = next(self.dest.glob('rail-backup-*')) / 'rail.sqlite3'
            with contextlib.closing(sqlite3.connect(backup)) as connection:
                self.assertEqual(connection.execute('SELECT COUNT(*) FROM versions').fetchone()[0], 2)
            writer.rollback()

    def test_missing_or_nested_destination_does_not_create_backup(self):
        (self.source / 'credentials.sqlite3').unlink()
        with contextlib.redirect_stderr(io.StringIO()), self.assertRaises(SystemExit):
            self.run_backup()
        self.assertEqual(list(self.dest.iterdir()), [])
        with contextlib.redirect_stderr(io.StringIO()), self.assertRaises(SystemExit):
            module.main(['--source', str(self.source), '--destination', str(self.source)])

    def test_restored_app_databases_keep_published_data_drafts_and_credentials(self):
        sys.path.insert(0, str(SCRIPT.parents[1]))
        from server import Store
        from rail_auth import CredentialStore
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            project = root / 'project'
            data = project / 'data'
            data.mkdir(parents=True)
            original = root / 'state'
            dest = root / 'backups'
            dest.mkdir()
            seed = {'routes':[{'id':'X1','code':'X1','aliases':['X1'],'group':1,
                               'from':'A','to':'B','stops':['A','B']}],
                    'groups':[{'id':1}], 'summary':{}, 'issues':[]}
            for name in ('routes.json', 'conventional.json'):
                (data / name).write_text(json.dumps(seed))
            (data / 'geo.json').write_text('{"stations":{},"regions":[]}')
            (data / 'conventional-geo.json').write_text('{"stations":{},"corridors":{"type":"FeatureCollection","features":[]}}')
            high = Store(original / 'rail.sqlite3', project)
            conventional = Store(original / 'conventional.sqlite3', project, conventional=True)
            credentials = CredentialStore(original)
            credentials.bootstrap('temporary-fixture')
            published = high.public()
            published['routes'][0]['code'] = 'X2'
            draft = high.change('draft', {'baseVersion':published['version']['id'], 'draft':published})
            high.change('publish', {'baseVersion':published['version']['id'], 'revision':draft['revision']})
            current = conventional.public()
            current['routes'][0]['code'] = 'X3'
            conventional.change('draft', {'baseVersion':current['version']['id'], 'draft':current})
            expected_high, expected_conv = high.public(), conventional.admin()
            with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
                self.assertEqual(module.main(['--source',str(original),'--destination',str(dest)]), 0)
            restored = next(dest.glob('rail-backup-*'))
            self.assertEqual(Store(restored / 'rail.sqlite3', project).public(), expected_high)
            self.assertEqual(Store(restored / 'conventional.sqlite3', project, conventional=True).admin(), expected_conv)
            self.assertIsNotNone(CredentialStore(restored).authenticate('temporary-fixture'))

    def test_invalid_database_is_never_reported_as_complete(self):
        (self.source / 'conventional.sqlite3').write_bytes(b'not a database')
        self.assertEqual(self.run_backup(), 1)
        self.assertEqual(list(self.dest.glob('rail-backup-*')), [])
        self.assertEqual(len(list(self.dest.glob('.rail-backup-incomplete-*'))), 1)


if __name__ == '__main__':
    unittest.main()
