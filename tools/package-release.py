# -*- coding: utf-8 -*-
'''打包运行所需的文件，排除开发工具、密钥、数据库、上传目录与演示站点。'''
import json
import re
import hashlib
import subprocess
import sys
from pathlib import Path
from zipfile import ZipFile, ZipInfo, ZIP_DEFLATED

root = Path(__file__).resolve().parents[1]
subprocess.run([sys.executable, str(root / 'tools/bridge-package.py'), '--check'], check=True)
meta = json.loads((root / 'package.json').read_text(encoding='utf8'))
version = meta['version']
base = root / 'dist'
base.mkdir(exist_ok=True)
name = 'xiaoman-ai-' + version + '-rc.zip'
files = ['package.json', 'package-lock.json', 'server.js', 'cluster.js', 'ecosystem.config.js',
         'tools/init-admin.js', '.env.production.example', 'routes/_manifest.json',
         'docs/生产发布与验收.md', 'public/xiaoman-bridge.zip']
for pattern in ['lib/*.js','lib/connectors/*.js','routes/*.js','public/js/*.js','public/vendor/*.js','public/css/*.css',
                'public/img/prod-*.svg','public/fonts/fontawesome-webfont.*']:
    files.extend(f.relative_to(root).as_posix() for f in root.glob(pattern) if f.is_file())
files.extend('public/' + p for p in ['3.4.17.js','font-awesome.min.css','customer-service.png','whc.png'])
files.extend('public/' + p + '.html' for p in ['app','admin','login','index','consult','taobao-verify','account'])
def put(archive, filename, data):
    # 固定文件元数据，并去除检出时引入的 CRLF，便于对照源码与候选包。
    if isinstance(data, str):
        data = data.encode('utf8')
    if filename.endswith(('.js','.css','.json','.html','.svg','.md','.example')):
        data = data.replace(b'\r\n',b'\n')
    info = ZipInfo(filename, date_time=(1980,1,1,0,0,0))
    info.create_system = 3
    info.external_attr = 0o100644 << 16
    archive.writestr(info, data, compress_type=ZIP_DEFLATED, compresslevel=9)


with ZipFile(base / name, 'w') as z:
    for filename in sorted(set(files)):
        f = root / filename
        if not f.resolve().is_relative_to(root) or f.is_symlink():
            raise ValueError('Invalid source: ' + filename)
        if filename == 'package.json':
            meta['scripts'] = {k:v for k,v in meta['scripts'].items() if k in ('start','start:single','init:admin')}
            put(z, filename,json.dumps(meta,ensure_ascii=False,indent=2))
        elif filename in ('public/index.html','public/login.html'):
            page = re.sub(r'<!-- DEMO START -->.*?<!-- DEMO END -->|// DEMO START.*?// DEMO END',
                          '', f.read_text(encoding='utf8'), flags=re.S)
            if 'xiaoman123' in page or '/register' in page:
                raise ValueError('Unexpected demo controls in ' + filename)
            put(z, filename, page)
        else:
            if filename.endswith(('.js','.html','.json','.md')) and re.search(
                    rb'ik_[0-9a-fA-F]{24,}|(?:sk-|ghp_|github_pat_)[\w-]{20,}', f.read_bytes()):
                raise ValueError('Potential credential in ' + filename)
            put(z, filename, f.read_bytes())
    put(z, 'release.json', json.dumps(dict(version=version,production=True)))
with ZipFile(base / name) as z:
    if z.testzip() or any(p == '.env' or p.startswith(('data/','public/uploads/','.git/')) for p in z.namelist()):
        raise ValueError('Release archive check failed')
digest = hashlib.sha256((base / name).read_bytes()).hexdigest()
(base / (name + '.sha256')).write_text(digest+'  '+name+'\n',encoding='ascii')
print(name, len(files)+1, 'files', digest)
