"""在本机临时 MySQL 8 实例上验证服务，不读取项目数据库配置。"""
import contextlib
import os
import secrets
import shutil
import socket
import subprocess
import tempfile
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
FLAGS = getattr(subprocess, 'CREATE_NO_WINDOW', 0)


def binary(name):
    folder = os.getenv('MYSQL_BIN') or r'C:\Program Files\MySQL\MySQL Server 8.0\bin'
    result = shutil.which(name, path=folder) or shutil.which(name)
    if not result:
        raise SystemExit('找不到 ' + name + '，请设置 MYSQL_BIN 指向 MySQL 8 的 bin 目录')
    return result


@contextlib.contextmanager
def instance():
    mysqld, admin = binary('mysqld'), binary('mysqladmin')
    # 部分 Windows 版 MySQL 无法打开含非 ASCII 字符的 init-file。
    parent = ROOT.parent if os.name == 'nt' and str(ROOT.parent).isascii() else None
    with tempfile.TemporaryDirectory(prefix='xm-mysql-',dir=parent) as temp:
        folder = Path(temp)
        with socket.socket() as sock:
            for _ in range(50):
                try:
                    sock.bind(('127.0.0.1',20000+secrets.randbelow(40000)))
                    break
                except OSError:
                    continue
            else:
                raise RuntimeError('没有空闲测试端口')
            port = str(sock.getsockname()[1])
        password = secrets.token_hex(24)
        sql = folder / 'setup.sql'
        sql.write_text("ALTER USER 'root'@'localhost' IDENTIFIED BY '" + password + "';\n", encoding='ascii')
        sql.chmod(0o600)
        args = [mysqld, '--no-defaults', '--datadir=' + str(folder/'db'),
                '--log-error=' + str(folder/'mysql.log'), '--innodb-buffer-pool-size=64M']
        subprocess.run(args + ['--initialize-insecure'], check=True, timeout=90, creationflags=FLAGS)
        process = subprocess.Popen(args + ['--mysqlx=0','--bind-address=127.0.0.1','--port='+port,
                                          '--init-file='+str(sql)], creationflags=FLAGS)
        client = [admin, '--no-defaults', '--protocol=tcp', '--host=127.0.0.1', '--user=root',
                  '--connect-timeout=2', '--port='+port]
        def command(mode):
            return subprocess.run(client+[mode],env=dict(os.environ,MYSQL_PWD=password),
                                  capture_output=True,timeout=30,creationflags=FLAGS).returncode
        ready = False
        try:
            for _ in range(100):
                if process.poll() is not None:
                    errors = [line for line in (folder/'mysql.log').read_text(encoding='utf8',errors='replace').splitlines()
                              if '[ERROR]' in line and 'IDENTIFIED BY' not in line]
                    raise RuntimeError('临时数据库提前退出 '+str(errors[-4:]).replace(password,'***'))
                if command('status') == 0:
                    ready = True
                    break
                time.sleep(.25)
            if not ready:
                raise RuntimeError('未能连接临时 MySQL 实例')
            sql.unlink()
            yield port, password
        finally:
            if process.poll() is None:
                try:
                    if ready:
                        command('shutdown')
                        process.wait(timeout=15)
                finally:
                    if process.poll() is None:
                        process.terminate()
                        process.wait(timeout=15)


def migration(port, password):
    """在独立 MySQL 库验证迁移、幂等、不同数据冲突和自检。"""
    with tempfile.TemporaryDirectory(prefix='xm-migrate-') as temp:
        env = dict(os.environ, NODE_ENV='test',ENV_FILE=str(Path(temp)/'none'),
                   XM_DATA_DIR=temp, DB_FILE=str(Path(temp)/'test.db'), DB_DRIVER='sqlite',
                   DB_HOST='127.0.0.1',DB_PORT=port,DB_USER='root',DB_PASSWORD=password,
                   DB_STRICT='1',DB_WORKERS='2',DB_NAME='xm_move_'+secrets.token_hex(8),
                   APP_SECRET='local-check',LLM_API_KEY='',REDIS_URL='',TMC_POLL_MS='0')
        def node(*args, conflict=False):
            result = subprocess.run(['node',*args],cwd=ROOT,env=env,stdout=subprocess.PIPE,
                                    stderr=subprocess.STDOUT,timeout=50,creationflags=FLAGS)
            output = result.stdout.decode('utf8',errors='replace')
            if conflict:
                if result.returncode==0 or '已停止迁移' not in output:
                    raise RuntimeError('冲突未正确报告')
            elif result.returncode:
                raise RuntimeError(output[-1200:])
            return output

        node('-e',"""
          const db=require('./lib/db');
          const t=require('./lib/seed').ensureDemoTenant();
          const cv=db.get('SELECT * FROM conversations WHERE tenant_id=? LIMIT 1',t);
          db.run("UPDATE conversations SET channel='consult' WHERE id=?",cv.id);
          cv.channel='consult';
          require('./lib/service').record(cv,'agent','[图片]',{image:{id:'pic_test',bytes:3,base64:'YWJj'}});
          db.run("INSERT INTO sessions (token,user_id,expires_at,created_at) VALUES ('unused',?,?,?)",
                 db.get("SELECT id FROM users LIMIT 1").id,Date.now()+10000,db.nowISO());
          db.close();
        """)
        env['DB_DRIVER']='mysql'
        for _ in range(2):
            print(next(x for x in node('tools/migrate-sqlite-to-mysql.js').splitlines() if x.startswith('完成')))
        node('-e',"""
          const db=require('./lib/db'), assert=require('node:assert/strict');
          assert.equal(db.get("SELECT content FROM chat_images WHERE id='pic_test'").content,'YWJj');
          assert.equal(db.get("SELECT COUNT(*) AS n FROM sessions").n,0);
          db.run("CREATE TABLE __ping (v INT)");
          db.run("INSERT INTO __ping VALUES (123)");
          db.run("UPDATE tenants SET name='new tenant name'");
          db.close();
        """)
        node('tools/migrate-sqlite-to-mysql.js',conflict=True)
        node('tools/db-check.js')
        node('-e',"""
          const db=require('./lib/db'), assert=require('node:assert/strict');
          assert.equal(db.get('SELECT v FROM __ping').v,123);
          assert.equal(db.get('SELECT name FROM tenants LIMIT 1').name,'new tenant name');
          console.log(db.tables.length);
          db.close();
        """)
        print('Migration and DB check OK')
        # 在同一临时实例中恢复到独立新库。备份文件和临时账号均随夹具销毁。
        source=env['DB_NAME']
        dest='xm_restore_'+secrets.token_hex(8)
        args=['--no-defaults','--protocol=tcp','--host=127.0.0.1','--user=root','--port='+port,'--default-character-set=utf8mb4']
        def sql(name,*extra,**files):
            return subprocess.run([binary(name),*args,*extra],env=dict(os.environ,MYSQL_PWD=password),
                                  timeout=45,creationflags=FLAGS,check=True,**files)
        def snapshot(name):
            return sql('mysql','-N','-B',name,'-e',
                       'SELECT COUNT(*) FROM information_schema.tables WHERE table_schema=DATABASE(); '
                       'SELECT COUNT(*) FROM messages; SELECT id,content FROM chat_images ORDER BY id; '
                       'SELECT id,name FROM tenants ORDER BY id; SELECT id,name FROM users ORDER BY id;',
                       stdout=subprocess.PIPE).stdout
        with tempfile.TemporaryFile() as backup:
            sql('mysqldump','--single-transaction','--no-tablespaces','--set-gtid-purged=OFF',source,stdout=backup)
            sql('mysql','-e','CREATE DATABASE '+dest+' DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci')
            backup.seek(0)
            sql('mysql',dest,stdin=backup)
        original=snapshot(source)
        assert b'pic_test' in original and original==snapshot(dest)
        print('MySQL dump and restore OK: table count, messages count, images, tenants, users')


if __name__ == '__main__':
    with instance() as (port, password):
        env = dict(os.environ,XM_TEST_MYSQL_PORT=port,XM_TEST_MYSQL_PASSWORD=password)
        test = subprocess.run(['node','--test','--test-reporter=tap','--test-timeout=45000','test/service.test.js'],
                              cwd=ROOT,env=env,timeout=100,creationflags=FLAGS,
                              stdout=subprocess.PIPE,stderr=subprocess.STDOUT)
        print(test.stdout.decode('utf8',errors='replace'))
        test.check_returncode()
        migration(port,password)
