import json
import os
from pathlib import Path
import shutil
import socket
import subprocess
import tempfile
import time
import unittest
from unittest.mock import patch
import urllib.error
import urllib.request

ROOT = Path(__file__).resolve().parents[1]


class LauncherTests(unittest.TestCase):
    def test_first_launch_opens_local_service_without_input_and_preserves_password_on_restart(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            for name in ('server.py', 'rail_auth.py', '启动高铁选线.command', 'index.html'):
                shutil.copy(ROOT / name, root / name)
            shutil.copytree(ROOT / 'data', root / 'data')
            binaries = root / 'bin'
            binaries.mkdir()
            opener = binaries / 'open'
            opener.write_text('#!/bin/sh\ntouch "$RAIL_OPEN_MARKER"\n')
            opener.chmod(0o755)
            with socket.socket() as sock:
                sock.bind(('127.0.0.1', 0))
                port = sock.getsockname()[1]
            env = {**os.environ, 'RAIL_PORT': str(port), 'RAIL_OPEN_MARKER': str(root / 'opened'), 'PATH': f"{binaries}:{os.environ['PATH']}"}
            env.pop('RAIL_ADMIN_PASSWORD', None)
            url = f'http://127.0.0.1:{port}/api/launcher'
            with open(root / 'output.log', 'w+') as log:
                process = subprocess.Popen(['/bin/zsh', str(root / '启动高铁选线.command')], cwd=root, env=env,
                                           stdin=subprocess.DEVNULL, stdout=log, stderr=subprocess.STDOUT)
                try:
                    value = None
                    for _ in range(100):
                        if process.poll() is not None:
                            break
                        try:
                            with urllib.request.urlopen(url, timeout=1) as response:
                                value = json.load(response)
                            break
                        except (OSError, urllib.error.URLError):
                            time.sleep(.1)
                    log.flush(); log.seek(0)
                    output = log.read()
                    self.assertIsNotNone(value, output)
                    self.assertEqual(value['project'], str(root.resolve()))
                    for _ in range(30):
                        if (root / 'opened').exists():
                            break
                        time.sleep(.1)
                    self.assertTrue((root / 'opened').exists(), '启动后未打开本机页面')
                    self.assertIn('首次生成的后台密码已保存到', output)
                    password_file = root / '.runtime' / '后台初始密码.txt'
                    self.assertEqual(password_file.stat().st_mode & 0o777, 0o600)
                    passwords = password_file.read_text()
                    self.assertIn('普通管理员：', passwords)
                    self.assertIn('超级管理员：', passwords)
                    for line in passwords.splitlines()[:2]:
                        self.assertNotIn(line.split('：', 1)[1], output)
                    from rail_auth import CredentialStore
                    credentials = CredentialStore(root / '.runtime')
                    roles = [credentials.authenticate(line.split('：', 1)[1])['role'] for line in passwords.splitlines()[:2]]
                    self.assertEqual(roles, ['admin', 'super'])
                    self.assertIsNone(credentials.bootstrap(None))
                    self.assertEqual(password_file.read_text(), passwords)
                    self.assertNotIn('首次启动，请设置', output)
                finally:
                    process.terminate()
                    process.wait(timeout=5)

    def test_existing_password_file_is_not_overwritten(self):
        from rail_auth import CredentialStore
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            existing = root / '后台初始密码.txt'
            existing.write_text('原有内容')
            credentials = CredentialStore(root)
            generated = Path(credentials.bootstrap(None))
            self.assertNotEqual(generated, existing)
            self.assertEqual(existing.read_text(), '原有内容')
            self.assertTrue(generated.exists())
            self.assertEqual(generated.stat().st_mode & 0o777, 0o600)

    def test_password_file_error_does_not_prevent_frontend_start(self):
        from rail_auth import CredentialStore
        with tempfile.TemporaryDirectory() as folder:
            credentials = CredentialStore(folder)
            with patch('rail_auth.os.open', side_effect=PermissionError('denied')):
                self.assertIsNone(credentials.bootstrap(None))
            self.assertIn('前台仍可使用', credentials.bootstrap_warning)
            with credentials.transaction() as connection:
                self.assertEqual(connection.execute('SELECT COUNT(*) FROM credentials').fetchone()[0], 0)
            self.assertIsNotNone(credentials.bootstrap(None))


if __name__ == '__main__':
    unittest.main()
