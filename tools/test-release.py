"""从实际候选包验收首次启动、图片权限和重启持久化，使用独立数据库。"""
import contextlib
import hashlib
import http.client
import json
import os
import runpy
import secrets
import shutil
import socket
import subprocess
import tempfile
import time
from pathlib import Path
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[1]
fixture = runpy.run_path(str(ROOT/'tools'/'test-mysql.py'))
version = json.loads((ROOT/'package.json').read_text(encoding='utf8'))['version']
archive = ROOT/'dist'/('xiaoman-ai-'+version+'-rc.zip')
assert hashlib.sha256(archive.read_bytes()).hexdigest() == Path(str(archive)+'.sha256').read_text().split()[0]
flags = fixture['FLAGS']


def check(directory,db_port,db_password):
    with socket.socket() as sock:
        sock.bind(('127.0.0.1',0))
        port = sock.getsockname()[1]
    pw, email = secrets.token_hex(24), 'admin@example.test'
    env = dict(os.environ,NODE_ENV='development',ENV_FILE=str(directory/'unused'),DB_DRIVER='mysql',
               DB_STRICT='0',DB_PORT=db_port,DB_HOST='127.0.0.1',DB_NAME='xm_release_'+secrets.token_hex(6),
               DB_USER='root',DB_PASSWORD=db_password,DB_WORKERS='2',HOST='127.0.0.1',PORT=str(port),
               REDIS_URL='',APP_SECRET=secrets.token_hex(32),PUBLIC_BASE_URL='https://127.0.0.1:'+str(port),
               XM_DATA_DIR=str(directory/'data'),TMC_POLL_MS='0',LLM_API_KEY='',LLM_BASE_URL='',
               EMBEDDING_API_KEY='',DASHSCOPE_API_KEY='',REPLY_WEBHOOKS='',WECHAT_ENABLED='0',SMS_ENABLED='0',BILLING_PLANS='{}',PASSWORD_RESET_EMAIL='0')
    def node(*args,**params):
        p = subprocess.run(['node',*args],cwd=directory,env=dict(env,**params),capture_output=True,
                           timeout=35,creationflags=flags)
        if p.returncode:
            raise RuntimeError(p.stderr.decode('utf8',errors='replace')[-700:])
        return p.stdout
    node('tools/init-admin.js',INIT_ADMIN_EMAIL=email,INIT_ADMIN_PASSWORD=pw)
    png = node('-e',"require('sharp')({create:{width:8,height:6,channels:3,background:'red'}}).png().pipe(process.stdout)")
    def request(path,body=None,cookie='',code=200):
        conn = http.client.HTTPConnection('127.0.0.1',port,timeout=5)
        raw = isinstance(body,bytes)
        try:
            data = body if body is None or raw else json.dumps(body).encode()
            conn.request('GET' if body is None else 'POST',path,data,
                         {'Content-Type':'image/png' if raw else 'application/json','Cookie':cookie})
            res = conn.getresponse()
            payload = res.read()
            assert res.status==code,(path,res.status,code)
            if res.getheader('Content-Type','').startswith('application/json'):
                payload = json.loads(payload)
            return payload,res.getheader('Set-Cookie','')
        finally:
            conn.close()
    @contextlib.contextmanager
    def server():
        with (directory/'server.log').open('wb') as log:
            p = subprocess.Popen(['node','server.js'],cwd=directory,env=env,stdout=log,
                                 stderr=log,creationflags=flags)
            try:
                for _ in range(100):
                    if p.poll() is not None:
                        raise RuntimeError('候选包启动失败')
                    try:
                        status,_ = request('/api/health')
                        assert status['driver']=='mysql' and status['ok']
                        break
                    except OSError:
                        time.sleep(.15)
                else:
                    raise RuntimeError('健康检查超时')
                yield
            finally:
                if p.poll() is None:
                    p.terminate()
                p.wait(timeout=10)

    with server():
        assert b'xiaoman123' not in request('/login')[0]
        request('/api/auth/register',{},code=403)
        request('/api/auth/forgot',{'email':email},code=503)
        _,session = request('/api/auth/login',{'email':email,'password':pw})
        assert 'Secure' in session and 'HttpOnly' in session
        session = session.split(';')[0]
        assert not request('/api/bootstrap',cookie=session)[0]['stores']
        assert request('/api/auth/methods')[0]==dict(sms=False,wechat=False)
        assert b'/js/account.js' in request('/account',cookie=session)[0]
        checks=request('/api/billing',cookie=session)[0]['checks']
        assert checks['production'] and checks['mysql'] and not checks['model']
        from concurrent.futures import ThreadPoolExecutor
        def read_only(i):
            if i%2:
                assert request('/api/health')[0]['ok']
            else:
                assert not request('/api/bootstrap',cookie=session)[0]['stores']
        with ThreadPoolExecutor(max_workers=8) as pool:
            list(pool.map(read_only,range(40)))
        print('Concurrent read smoke OK: 8 workers, 40 requests')
        store,_ = request('/api/stores',{'platform':'jd','mode':'web','name':'测试店铺'},session)
        details,_ = request('/api/stores/'+store['id']+'/inbox',cookie=session)
        url = '/api/inbox/'+details['inbox']['code']
        _,visitor = request(url)
        assert 'Secure' in visitor and 'HttpOnly' in visitor
        visitor = visitor.split(';')[0]
        request(url+'/images',png,visitor)
        conv,_ = request(url+'/messages',cookie=visitor)
        photo = '/images/'+conv['messages'][0]['imageId']
        staff_path = '/api/conversations/'+conv['convId']+photo
        request(staff_path,code=401)
        request(url+photo,code=404)
        assert request(staff_path,cookie=session)[0][8:12]==b'WEBP'
    with server():
        assert request(staff_path,cookie=session)[0]==request(url+photo,cookie=visitor)[0]
        assert request('/api/bootstrap',cookie=session)[0]['stores'][0]['id']==store['id']
        print('Production release OK: no demo, secure cookies, MySQL, image access and restart')


if __name__ == '__main__':
    with tempfile.TemporaryDirectory(prefix='xm-release-') as d, ZipFile(archive) as z:
        folder=Path(d)
        assert z.testzip() is None
        assert not any(p.startswith(('public/uploads/','data/','node_modules/','.git/')) or p=='.env'
                       or not (folder/p).resolve().is_relative_to(folder.resolve()) for p in z.namelist())
        z.extractall(folder)
        npm=shutil.which('npm.cmd' if os.name=='nt' else 'npm')
        subprocess.run([npm,'ci','--ignore-scripts','--omit=dev','--no-fund'],cwd=folder,check=True,timeout=150,creationflags=flags)
        with fixture['instance']() as args:
            check(folder,*args)
