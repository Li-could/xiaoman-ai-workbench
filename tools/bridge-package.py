# -*- coding: utf-8 -*-
'''生成或检查可下载的浏览器扩展。只包含运行时需要的五个文件。'''
import re
import sys
from pathlib import Path
from zipfile import ZipFile, ZipInfo, ZIP_DEFLATED

root = Path(__file__).resolve().parents[1]
archive = root / 'public' / 'xiaoman-bridge.zip'
files = {}
for name in ('manifest.json', 'background.js', 'content.js', 'popup.html', 'popup.js'):
    body = (root / 'extension' / name).read_bytes().replace(b'\r\n', b'\n')
    if re.search(rb'ik_[0-9A-Fa-f]{24,}|(?:sk-|ghp_)[\w-]{20,}', body):
        sys.exit('Credential found in ' + name)
    files[name] = body
if '--check' not in sys.argv:
    with ZipFile(archive, 'w') as output:
        for name, body in files.items():
            info = ZipInfo(name)
            info.create_system = 3
            info.external_attr = 0o644 << 16
            output.writestr(info, body, compress_type=ZIP_DEFLATED)
with ZipFile(archive) as source:
    if sorted(source.namelist()) != sorted(files) or any(source.read(k) != data for k, data in files.items()):
        sys.exit('Bridge package is stale. Run python tools/bridge-package.py')
print('Bridge package OK')
