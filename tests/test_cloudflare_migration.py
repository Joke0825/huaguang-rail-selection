import importlib.util
import json
from contextlib import closing
import os
from deploy.restore_d1 import restore
from server import Store
from rail_auth import CredentialStore
import sqlite3
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('migration', ROOT / 'scripts' / 'cloudflare-migrate.py')
migration = importlib.util.module_from_spec(spec)
spec.loader.exec_module(migration)

class MigrationTest(unittest.TestCase):
    def test_restore_d1_preserves_history_active_draft_and_logins(self):
        with tempfile.TemporaryDirectory() as temp:
            folder = Path(temp)
            sql, target = folder/'rail.sql', folder/'state'
            with closing(sqlite3.connect(':memory:')) as db:
                for name in ['auth','catalog','import']:
                    db.executescript((ROOT/'cloudflare'/f'{name}-schema.sql').read_text())
                for mode,code in [('high','G1'),('conventional','K1')]:
                    for index in ['1','2','3']:
                        key = mode + index
                        raw = json.dumps({'routes':[{'id':key,'code':code,'from':'甲','to':'乙','stops':['甲','乙']}],
                                          'summary':{},'groups':[],'issues':[], 'geo':{'stations':{},'regions':[]}})
                        db.executemany('INSERT INTO catalog_parts VALUES (?,?,?)', [(key,1,raw[32:]),(key,0,raw[:32])])
                        if index != '3':
                            db.execute('INSERT INTO catalog_versions(id,mode,created_at,label,snapshot_id) VALUES(?,?,?,?,?)',
                                       (key,mode,'2026',key,key))
                    db.execute('INSERT INTO catalog_active VALUES(?,?,?,?)', (mode, mode+'2', mode+'3','revision'))
                user = CredentialStore.parameters('u','Test','super',b'test-passphrase')
                db.execute('INSERT INTO credentials VALUES(?,?,?,?,?,?,?)', user)
                sql.write_text('\n'.join(db.iterdump()))
                restore(sql,target)
                with self.assertRaises(FileExistsError):
                    restore(sql,target)
                for mode,filename in [('high','rail.sqlite3'),('conventional','conventional.sqlite3')]:
                    store=Store(target/filename,folder)
                    self.assertEqual(store.public()['version']['id'], mode+'2')
                    self.assertEqual([v['id'] for v in store.admin()['history']], [mode+'2',mode+'1'])
                    self.assertEqual(store.admin()['draft']['routes'][0]['id'], mode+'3')
                    self.assertEqual(store.admin()['revision'], 'revision')
                self.assertEqual(CredentialStore(target).authenticate('test-passphrase')['role'],'super')
                self.assertEqual(len(list(target.iterdir())),3)
                if os.name=='posix':
                    self.assertTrue(all(x.stat().st_mode & 0o077 == 0 for x in target.iterdir()))
                db.execute('DELETE FROM catalog_parts WHERE part_index=0')
                sql.write_text('\n'.join(db.iterdump()))
                with self.assertRaises(ValueError):
                    restore(sql,folder/'invalid')
                self.assertFalse((folder/'invalid').exists())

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
