import importlib.util
import sqlite3
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('migration', ROOT / 'scripts' / 'cloudflare-migrate.py')
migration = importlib.util.module_from_spec(spec)
spec.loader.exec_module(migration)

class MigrationTest(unittest.TestCase):
    def test_versions_drafts_and_password_hashes_are_preserved_without_sessions(self):
        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp)
            for filename, mode in [('rail.sqlite3', 'high'), ('conventional.sqlite3', 'conv')]:
                with sqlite3.connect(folder / filename) as db:
                    db.executescript('CREATE TABLE versions(id TEXT, created_at TEXT, label TEXT, payload TEXT); CREATE TABLE active(singleton INTEGER, current_id TEXT, draft TEXT, draft_revision TEXT);')
                    db.execute('INSERT INTO versions VALUES(?,?,?,?)', (mode+'-v1','2026','first','{"routes":["中😀"]}'))
                    db.execute('INSERT INTO active VALUES(1,?,?,?)', (mode+'-v1', '{"draft":true}', 'revision'))
            with sqlite3.connect(folder / 'credentials.sqlite3') as db:
                db.execute('CREATE TABLE credentials(id TEXT,label TEXT,role TEXT,created_at TEXT,generation TEXT,salt BLOB,digest BLOB)')
                db.execute('INSERT INTO credentials VALUES(?,?,?,?,?,?,?)',('a','管理员','admin','2026','gen',b'abc',b'def'))
            out=folder/'migration.sql';migration.create_sql(folder,out)
            self.assertEqual(out.stat().st_mode & 0o777,0o600)
            dest=sqlite3.connect(':memory:')
            for name in ['auth','catalog','import']:
                dest.executescript((ROOT/'cloudflare'/f'{name}-schema.sql').read_text())
            dest.executescript(out.read_text())
            self.assertEqual(dest.execute('SELECT count(*) FROM catalog_versions').fetchone()[0],2)
            self.assertEqual(dest.execute('SELECT count(*) FROM catalog_active WHERE draft_revision=?',('revision',)).fetchone()[0],2)
            self.assertEqual(dest.execute('SELECT salt,digest FROM credentials').fetchone(),(b'abc',b'def'))
            self.assertEqual(dest.execute('SELECT count(*) FROM sessions').fetchone()[0],0)
            with self.assertRaises(sqlite3.IntegrityError): dest.executescript(out.read_text())
            dest.close()

if __name__ == '__main__': unittest.main()
