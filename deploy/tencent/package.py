"""Build an encrypted, one-time transfer for the owner's Tencent server.

Requires pyrage and a private directory with state/ from restore_d1.py and
wheels/ from pip download --only-binary=:all: -r requirements.txt.
"""
import argparse
from io import BytesIO
import os
from pathlib import Path
import shutil
import tarfile
from tempfile import TemporaryDirectory
from zipfile import ZipFile

from pyrage import encrypt, x25519

CONFIG = Path(__file__).resolve().parent
ROOT = CONFIG.parents[1]
FOOTER = '<a href="https://beian.miit.gov.cn/" target="_blank" rel="noopener noreferrer">晋ICP备2024052809号-3</a>'


def copy_app(app):
    app.mkdir()
    for filename in ('server.py', 'rail_auth.py', 'importer.py', 'app.js', 'admin.js', 'styles.css',
                     'core.mjs', 'map.js', 'modes.mjs', 'network-layers.mjs', 'index.html',
                     'assets/huaguang-logo.png', 'data/administrative.json'):
        dest = app / filename
        dest.parent.mkdir(exist_ok=True)
        shutil.copyfile(ROOT / filename, dest)
    index = app / 'index.html'
    html = index.read_text(encoding='utf-8')
    if html.count('</footer>') != 1:
        raise ValueError('Cannot locate the page footer')
    index.write_text(html.replace('</footer>', FOOTER + '\n    </footer>'), encoding='utf-8')
    with (app/'styles.css').open('a',encoding='utf-8') as output:
        output.write('\n.bottom { justify-content:center; align-items:center; }\n')


def package(source, recipient, out):
    with TemporaryDirectory(dir=source) as temp:
        release = Path(temp)
        copy_app(release / 'app')
        for dependency in ['openpyxl', 'et_xmlfile']:
            wheel, = (source / 'wheels').glob(dependency+'-*-none-any.whl')
            with ZipFile(wheel) as archive:
                archive.extractall(release / 'lib')
        (release / 'state').mkdir()
        for db in ['rail.sqlite3', 'conventional.sqlite3','credentials.sqlite3']:
            shutil.copyfile(source/'state'/db,release/'state'/db)
        (release / 'config').mkdir()
        for name in ['Caddyfile','huaguang-rail.service','huaguang-web.service','prepare.sh']:
            shutil.copyfile(CONFIG/name,release/'config'/name)
        data = BytesIO()
        with tarfile.open(fileobj=data, mode='w:gz') as archive:
            archive.add(release,arcname='release')
        with out.open('xb') as output:
            output.write(encrypt(data.getvalue(), [x25519.Recipient.from_str(recipient)]))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('source', type=Path)
    parser.add_argument('recipient')
    parser.add_argument('output', type=Path)
    args = parser.parse_args()
    os.umask(0o077)
    package(args.source, args.recipient, args.output)
