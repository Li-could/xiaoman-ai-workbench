"""自有咨询和找回密码回归。仅使用临时 SQLite、空的密钥配置和本地邮件测试替身。"""
import os
import subprocess
import tempfile
import time
from pathlib import Path
from playwright.sync_api import sync_playwright, expect

ROOT = Path(__file__).resolve().parents[1]
BOOT = r"""
const fs = require('node:fs');
const path = require('node:path');
const folder = process.env.XM_DATA_DIR;
const server = require('./server').server;
const recovery = require('./lib/recovery');
recovery.send = async (_,url) => fs.writeFileSync(path.join(folder,'mail'),new URL(url).hash);
process.env.PASSWORD_RESET_EMAIL='1';
require('./lib/identity').sendSMS=async (_,code)=>fs.writeFileSync(path.join(folder,'otp'),code);
process.env.SMS_ENABLED='1';
server.once('listening',async () => {
  process.env.PUBLIC_BASE_URL = 'http://127.0.0.1:'+server.address().port;
  const store = require('./lib/db').get("SELECT * FROM stores WHERE status='active' LIMIT 1");
  const code = require('./lib/inbox').ensureInbox(store.id).code;
  await require('sharp')({create:{width:24,height:16,channels:3,background:'orange'}})
    .png().toFile(path.join(folder,'test.png'));
  fs.writeFileSync(path.join(folder,'address'),process.env.PUBLIC_BASE_URL+'/c/'+code);
});
"""


def check(browser, folder, address):
    base = address.split('/c/')[0]
    errors = []
    def tab(width,height):
        page = browser.new_page(viewport=dict(width=width,height=height))
        page.set_default_timeout(12000)
        page.on('dialog', lambda dialog: dialog.accept())
        page.on('pageerror', lambda exc: errors.append(str(exc)))
        return page

    expect.set_options(timeout=12500)
    staff = tab(1440,940)
    staff.goto(base+'/login')
    staff.locator('#fillDemo').click()
    staff.locator('#submitBtn').click()
    staff.get_by_text('会话聚合',exact=True).first.click()

    buyer = tab(390,844)
    buyer.goto(address+'?lang=en')
    buyer.locator('#nick').fill('Photo QA')
    buyer.locator('#handoff').click()
    expect(buyer.locator('#shopSub')).to_have_text('Waiting for an agent')
    buyer.locator('#input').fill('Check this product')
    buyer.locator('#send').click()
    expect(buyer.locator('.msg')).to_have_count(2)
    buyer.locator('#photo').set_input_files(folder/'test.png')
    expect(buyer.locator('.bubble img')).to_have_count(1)
    staff.locator('.conv-item').filter(has_text='Photo QA').first.click()
    photos = staff.locator('.xm-chat-img img')
    expect(photos).to_have_count(1)
    expect(photos.first).to_have_js_property('naturalWidth',24)
    with staff.expect_file_chooser() as fc:
        staff.locator('.composer-toolbar').get_by_text('图片',exact=True).click()
    fc.value.set_files(folder/'test.png')
    expect(photos).to_have_count(2)
    expect(buyer.locator('#shopSub')).to_have_text('Customer support')
    expect(buyer.locator('.bubble img')).to_have_count(2)
    expect(buyer.locator('.bubble img').last).to_have_js_property('naturalWidth',24)
    staff.locator('.msg-time').get_by_text('撤回',exact=True).click()
    expect(photos).to_have_count(1)
    expect(buyer.locator('.recalled')).to_have_count(1)
    buyer.reload()
    expect(buyer.locator('.bubble img')).to_have_count(1)
    expect(buyer.locator('.recalled')).to_have_count(1)
    print('Browser OK: handoff, images, recall sync, reload')

    login = tab(390,844)
    login.goto(base+'/login')
    login.locator('#forgotLink').click()
    login.locator('#mail').fill('admin@xiaoman.ai')
    login.locator('#recoverBtn').click()
    expect(login.locator('#msg')).to_contain_text('收件箱')
    for _ in range(50):
        if (folder/'mail').exists():
            break
        time.sleep(.05)
    login.goto(base+'/login'+(folder/'mail').read_text())
    if '#' in login.url:
        login.reload()
    expect(login.locator('#newPassword')).to_be_visible()
    assert '#' not in login.url
    newpw = 'isolated-browser-test'
    login.locator('#newPassword').fill(newpw)
    login.locator('#repeatPassword').fill(newpw)
    login.locator('#recoverBtn').click()
    expect(login.locator('#msg')).to_contain_text('密码已重置')
    assert staff.request.get(base+'/api/bootstrap').status==401
    login.locator('#email').fill('admin@xiaoman.ai')
    login.locator('#password').fill(newpw)
    login.locator('#submitBtn').click()
    login.wait_for_url(base+'/app')
    login.goto(base+'/account')
    for section in ('account','billing','readiness'):
        expect(login.locator('#'+section)).to_be_visible()
    with login.expect_download() as event:
        login.locator('#billing a[download]').click()
    assert '预估费用' in event.value.path().read_text(encoding='utf-8-sig')
    login.locator('#smsLink').click()
    login.locator('#currentPW').fill(newpw)
    login.locator('#phone').fill('13900000001')
    login.locator('#requestSMS').click()
    for _ in range(50):
        if (folder/'otp').exists() and (folder/'otp').stat().st_size==6:
            break
        time.sleep(.05)
    login.locator('#otp').fill((folder/'otp').read_text())
    login.locator('#confirm').click()
    expect(login.locator('#smsHint')).to_have_text('139****0001')
    print('Browser OK: account, billing CSV, readiness, SMS binding using a local capture')
    assert not errors, errors
    print('Browser OK: email recovery using a local capture, session invalidation, new login')


with tempfile.TemporaryDirectory(prefix='xm-browser-') as d:
    folder = Path(d)
    env = dict(os.environ, XM_DATA_DIR=d, ENV_FILE=str(folder/'none'), DB_DRIVER='sqlite',
               DB_FILE=str(folder/'test.db'),NODE_ENV='test',HOST='127.0.0.1',PORT='0',
               PUBLIC_BASE_URL='', REDIS_URL='', TMC_POLL_MS='0', WECHAT_ENABLED='0',SMS_ENABLED='0',BILLING_PLANS='{}',PASSWORD_RESET_EMAIL='0',
               LLM_API_KEY='local-only', LLM_BASE_URL='http://127.0.0.1:1', EMBEDDING_API_KEY='', DASHSCOPE_API_KEY='',
               APP_SECRET='temporary-test', REPLY_WEBHOOKS='', POLL_LEADER='1')
    proc = subprocess.Popen(['node','-e',BOOT],cwd=ROOT,env=env,
                            creationflags=getattr(subprocess,'CREATE_NO_WINDOW',0))
    try:
        for _ in range(120):
            if (folder/'address').exists() or proc.poll() is not None:
                break
            time.sleep(.1)
        with sync_playwright() as pw:
            browser = pw.chromium.launch(channel=os.getenv('XM_BROWSER','chrome'),headless=True)
            try:
                check(browser,folder,(folder/'address').read_text())
            finally:
                browser.close()
    finally:
        if proc.poll() is None:
            proc.terminate()
        proc.wait(timeout=12)
