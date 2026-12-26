'use strict';
const { before, after, test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const dir = fs.mkdtempSync(path.join(os.tmpdir(),'xm-integration-'));
Object.assign(process.env, {
  ENV_FILE:path.join(dir,'empty'), NODE_ENV:'test', DB_DRIVER:'sqlite', DB_FILE:path.join(dir,'test.db'),
  XM_DATA_DIR:dir, TMC_POLL_MS:'0', WECHAT_ENABLED:'0',SMS_ENABLED:'0',BILLING_PLANS:'{}',PASSWORD_RESET_EMAIL:'0', REDIS_URL:'', LLM_API_KEY:'', LLM_BASE_URL:'',
  EMBEDDING_API_KEY:'',DASHSCOPE_API_KEY:'',APP_SECRET:'isolated-test-secret', HOST:'127.0.0.1', PORT:'0',
  PUBLIC_BASE_URL:'',ALLOWED_ORIGINS:'',POLL_LEADER:'1',
});
if (process.env.XM_TEST_MYSQL_PORT) {
  // 由 tools/test-mysql.py 注入临时回环服务，禁止继承开发库名或连接地址。
  const port = Number(process.env.XM_TEST_MYSQL_PORT);
  assert.ok(Number.isInteger(port) && port>=10240 && port<=65535 && process.env.XM_TEST_MYSQL_PASSWORD);
  Object.assign(process.env, {
    DB_DRIVER:'mysql',DB_STRICT:'1',DB_HOST:'127.0.0.1',DB_PORT:String(port),DB_WORKERS:'2',
    DB_USER:'root',DB_PASSWORD:process.env.XM_TEST_MYSQL_PASSWORD,DB_NAME:'xm_test_'+crypto.randomBytes(8).toString('hex'),
  });
}
if (process.env.XM_TEST_REDIS_PORT) {
  const port=Number(process.env.XM_TEST_REDIS_PORT);
  assert.ok(Number.isInteger(port) && port>=1024 && port<=65535);
  process.env.REDIS_URL='redis://127.0.0.1:'+port;
  process.env.REDIS_PREFIX='xm-test:'+crypto.randomUUID()+':';
}
const deliveries = [];
let latestPrompt, release, pending;
const secret = crypto.randomBytes(32).toString('hex');
const adapter = http.createServer(async (req,res) => {
  let raw = '';
  req.setEncoding('utf8');
  for await (const part of req) raw += part;
  if (req.url === '/chat/completions') {
    latestPrompt = JSON.parse(raw);
    if (latestPrompt.model==='stream-qa' || latestPrompt.model==='broken-qa') {
      res.writeHead(200,{'Content-Type':'text/event-stream'});
      res.write('data: {"choices":[{"delta":{"content":"你好"}}]}\n\n');
      return res.end(latestPrompt.model==='stream-qa'?'data: [DONE]\n\n':'');
    }
    if (pending) { pending(); pending = null; await new Promise(resolve=>{ release = resolve; }); }
    return res.end(JSON.stringify({ choices:[{message:{content:'请提供凭证。'}}] }));
  }
  const signature = crypto.createHmac('sha256',secret).update(req.headers['x-xm-timestamp'] + '.' + raw).digest('hex');
  deliveries.push({ valid:signature === req.headers['x-xm-signature'], body:JSON.parse(raw), key:req.headers['idempotency-key'] });
  res.writeHead(deliveries.length === 1 ? 503 : 204);
  res.end();
});

let server, base, endpoint, db, admin, store, other, tenant, hook, staff;
function client() {
  const cookies = new Map();
  return async function call(url, body, expected = 200, method = body ? 'POST' : 'GET') {
    const r = await fetch(base + url, { method, redirect:'manual', headers:{ 'content-type':Buffer.isBuffer(body)?'image/png':'application/json',
      cookie:[...cookies].map(([k,v])=>k+'='+v).join('; ') }, body:Buffer.isBuffer(body)?body:body && JSON.stringify(body), signal:AbortSignal.timeout(8000) });
    for (const line of r.headers.getSetCookie()) {
      const [k,v] = line.split(';')[0].split('=');
      cookies.set(k,v);
    }
    if (r.status===200 && expected===200 && r.headers.get('content-type')==='image/webp') {
      assert.match(r.headers.get('cache-control'),/no-store/);
      return Buffer.from(await r.arrayBuffer());
    }
    const raw = await r.text();
    assert.equal(r.status,expected,url.split('/').slice(0,3).join('/') + ' ' + (r.status===expected?'':raw.slice(0,80)));
    if (r.status===303) return r.headers.get('location');
    return (r.headers.get('content-type') || '').includes('application/json') ? JSON.parse(raw) : raw;
  };
}
before(async () => {
  adapter.listen(0,'127.0.0.1');
  await once(adapter,'listening');
  endpoint = 'http://127.0.0.1:' + adapter.address().port;
  db = require('../lib/db');
  assert.equal(db.driver,process.env.XM_TEST_MYSQL_PORT ? 'mysql' : 'sqlite');
  tenant = require('../lib/seed').ensureDemoTenant();
  [store,other] = db.all('SELECT * FROM stores WHERE tenant_id=? ORDER BY sort',tenant);
  process.env.REPLY_WEBHOOKS = JSON.stringify({[store.id]:{url:endpoint + '/receive',secret}});
  server = require('../server').server;
  await once(server,'listening');
  base = 'http://127.0.0.1:' + server.address().port;
  admin = client();
  await admin('/api/auth/login',{email:'admin@xiaoman.ai',password:'xiaoman123'});
  hook = (await admin('/api/stores/' + store.id + '/inbox')).inbox;
  const created = await admin('/api/admin/users',{name:'专属客服',email:'staff@example.test',password:'temporary-pass',
    storeIds:[store.id],permissions:{ops:true,platforms:[require('../lib/platforms').normalize(store.platform)],modules:['inbox','aftersales','qc','dashboard','knowledge','stores','notify']}});
  staff = {...created,call:client()};
  await staff.call('/api/auth/login',{email:'staff@example.test',password:'temporary-pass'});
});

after(async () => {
  if (release) release();
  if (server) { server.closeAllConnections(); await new Promise(resolve=>server.close(resolve)); }
  adapter.closeAllConnections();
  adapter.close();
  require('../lib/shared-session').close();
  if (db) db.close();
  fs.rmSync(dir,{recursive:true,force:true});
});

test('咨询身份隔离、分配、质检、建单、导出和人工回复', async () => {
  const buyer = client(), another = client(), url = '/api/inbox/' + hook.code;
  assert.equal((await buyer(url)).ai,false);
  const sent = await buyer(url+'/messages',{text:'要求私下转账',visitor:'shared',name:'小王'});
  const { convId, messages } = await buyer(url+'/messages?visitor=shared');
  assert.equal(messages.length,1);
  assert.equal(messages[0].id,sent.messageId);
  assert.deepEqual((await another(url+'/messages?visitor=shared')).messages,[]);
  const cv = '/api/conversations/' + convId;
  const owner = await admin(cv+'/assign',{userId:staff.id});
  assert.equal(owner.status,'human');
  assert.equal((await staff.call('/api/bootstrap')).conversations.find(c=>c.id===convId).assigneeId,staff.id);
  await staff.call(cv+'/assign',{userId:staff.id},409);
  await staff.call(cv+'/messages',{text:'只在平台付款'});
  assert.equal((await buyer(url+'/messages?after='+sent.messageId)).messages[0].text,'只在平台付款');
  const item = (await staff.call('/api/qc')).items.find(x=>x.customer==='小王');
  assert.ok(item.issues.includes('敏感词·私下转账'));
  assert.equal((await staff.call('/api/qc/'+item.id+'/detail')).conv.id,convId);
  const policy = {high:1, normal:12, low:48, words:['私下转账','诱导付款']};
  await admin('/api/service/policy',policy,200,'PUT');
  const ticket = await staff.call(cv+'/ticket',{reason:'异常付款',priority:'high'},201);
  assert.ok(Math.abs(Date.parse(ticket.dueAt)-Date.now()-3600000)<10000);
  const updated = await staff.call('/api/tickets/'+ticket.id+'/status',{status:'done'});
  assert.equal(updated.sla,'met');
  assert.ok((await staff.call('/api/reports/tickets')).includes(ticket.id));
  assert.ok((await staff.call('/api/reports/qc')).includes(item.id));
  assert.ok((await staff.call('/api/reports/conversations')).includes(convId));
});

test('权限依据实际的店铺、会话与模块，未分配的数据不会进入子账号', async () => {
  const box = (await admin('/api/stores/'+other.id+'/inbox')).inbox;
  const buyer = client(), url='/api/inbox/'+box.code+'/messages';
  await buyer(url,{text:'其他店咨询'});
  const {convId} = await buyer(url);
  await staff.call('/api/conversations/'+convId+'/transfer',{storeId:store.id,platform:store.platform},403);
  await staff.call('/api/stores/'+other.id+'/detail',null,403);
  await admin('/api/conversations/'+convId+'/assign',{userId:staff.id},403);
  await staff.call('/api/ai/config',{autoReply:false},403);
  assert.ok(!(await staff.call('/api/reports/conversations')).includes(convId));
  assert.ok(!(await staff.call('/api/notifications')).items.some(i=>i.body.includes('其他店咨询')));
  assert.ok(!(await staff.call('/api/stores')).stores.some(s=>s.inbox_token));
  await staff.call('/api/conversations/read-all',{});
  assert.equal(db.get('SELECT unread FROM conversations WHERE id=?',convId).unread,1);
});

test('Webhook 入站去重、人工回复签名、失败重试和接收端确认',async () => {
  const path = '/api/hooks/inbox/'+hook.token;
  const data = {visitor:'external',messageId:'m-123',text:'发货咨询'};
  const sender = client();
  const incoming = await sender(path,data);
  const duplicate = await sender(path,data);
  assert.ok(duplicate.duplicate);
  assert.equal(duplicate.messageId,incoming.messageId);
  const {message} = await admin('/api/conversations/'+incoming.convId+'/messages',{text:'正在核实'});
  assert.equal(message.delivery,'pending');
  const queue = require('../lib/webhook');
  await queue.drain();
  await queue.drain(Date.now()+60000);
  assert.equal(deliveries.length,2);
  assert.equal(deliveries[0].key,deliveries[1].key);
  assert.ok(deliveries.every(d=>d.valid && d.body.visitor==='external'));
  assert.equal(db.get('SELECT delivery FROM messages WHERE id=?',message.id).delivery,'sent');
});

test('知识编辑、索引替换、删除同步；非授权平台文档不可读写',async () => {
  const {item} = await admin('/api/knowledge',{q:'售后凭证',a:'原始凭证'});
  await admin('/api/knowledge/'+item.id,{q:'售后凭证',a:'全新凭证'},200,'PUT');
  const r = await admin('/api/knowledge/query',{q:'售后凭证'});
  assert.match(r.context,/全新凭证/);
  assert.doesNotMatch(r.context,/原始凭证/);
  await admin('/api/knowledge/'+item.id,null,200,'DELETE');
  assert.ok(!(await admin('/api/knowledge/query',{q:'售后凭证'})).context.includes('全新凭证'));
  const {doc} = await admin('/api/knowledge/upload',{title:'须知',platform:'xhs',content:'请保存发票'});
  const path = '/api/knowledge/doc/' + doc.id;
  await staff.call(path,null,404);
  await staff.call(path,null,404,'DELETE');
  await admin(path,{title:'新须知',content:'请保存小票',platform:'xhs'},200,'PUT');
  assert.equal((await admin(path)).content,'请保存小票');
  const answer = await admin('/api/chat/completions',{message:'小票'});
  assert.match(answer,/"type":"done"/);
  const {sessions} = await admin('/api/sessions');
  await staff.call('/api/sessions/'+sessions[0].id,null,404);
  await staff.call('/api/chat/completions',{sessionId:sessions[0].id,message:'小票'},404);
});

test('模拟模型接入、密钥加密、知识注入、人工接管丢弃迟到的自动回复',async () => {
  await admin('/api/ai/config',{baseURL:endpoint,apiKey:'test-model-key',autoReply:true});
  assert.match(db.getSetting(tenant,'ai').apiKey,/^v1:/);
  await admin('/api/knowledge',{q:'保修凭证',a:'请提交电子小票'});
  const buyer=client(),url='/api/inbox/'+hook.code+'/messages';
  await buyer(url,{text:'保修凭证'});
  const {convId,messages}=await buyer(url);
  assert.match(latestPrompt.messages[0].content,/请提交电子小票/);
  assert.equal(messages.at(-1).role,'ai');
  const service = require('../lib/service');
  const conv = db.get('SELECT * FROM conversations WHERE id=?',convId);
  assert.equal(service.record(conv,'ai','重复回复',{replyTo:messages.at(-2).id}),null);
  const started = new Promise(resolve=>{pending=resolve;});
  const request = buyer(url,{text:'再次咨询'});
  await started;
  await admin('/api/conversations/'+convId+'/transfer',{});
  release();
  await request;
  const current = db.get('SELECT MAX(id) AS id FROM messages WHERE conv_id=?',convId);
  assert.equal(service.record(conv,'ai','接管之后',{replyTo:current.id}),null);
  await buyer(url,{text:'人工呢'});
  assert.equal((await buyer(url)).messages.filter(m=>m.role==='ai').length,1);
  const second=client(), root='/api/inbox/'+hook.code;
  assert.equal((await second(root)).ai,true);
  const requested=await second(root+'/handoff',{name:'转接测试'});
  assert.equal(requested.status,'waiting');
  await second(root+'/handoff',{});
  const handoff=await second(root+'/messages');
  assert.equal(handoff.messages.length,1);
  assert.equal(handoff.messages[0].kind,'handoff');
  await second(root+'/messages',{text:'我要售后'});
  assert.equal((await second(root+'/messages')).messages.length,2);
  await admin('/api/conversations/'+handoff.convId+'/assign',{userId:staff.id});
  assert.equal((await second(root+'/handoff',{})).status,'human');
  await admin('/api/ai/config',{clearKey:true});
});

test('原子写入失败全部回滚，工单时限与生产配置校验', () => {
  assert.throws(()=>db.transaction([
    ["UPDATE stores SET name='rollback-test' WHERE id=?",store.id],
    ['INSERT INTO tenants (id,name,created_at) VALUES (?,?,?)',tenant,'重复','now'],
  ]));
  assert.equal(db.get('SELECT name FROM stores WHERE id=?',store.id).name,store.name);
  const prod=require('../lib/production');
  assert.throws(()=>prod.validate({NODE_ENV:'production',DB_DRIVER:'sqlite'}));
  assert.throws(()=>prod.validate({BILLING_PLANS:'{"tenant":{"name":"计划","limit":-1}}'}),/套餐/);
  assert.throws(()=>prod.validate({SMS_ENABLED:'1',APP_SECRET:'x'.repeat(32)}),/短信/);
  assert.throws(()=>prod.validate({WECHAT_ENABLED:'1',APP_SECRET:'x'.repeat(32)}),/微信/);
  assert.throws(()=>prod.checkUsers(db,require('../lib/auth')));
  const service = require('../lib/service');
  assert.equal(service.sla({priority:'high',created_at:'2020-01-01T00:00:00Z'},service.policy(tenant)).sla,'overdue');
});

test('修改密码后旧登录态失效',async () => {
  const old=client();
  await old('/api/auth/login',{email:'staff@example.test',password:'temporary-pass'});
  await staff.call('/api/auth/password',{oldPassword:'temporary-pass',newPassword:'short'},400);
  await old('/api/bootstrap');
  await staff.call('/api/auth/password',{oldPassword:'temporary-pass',newPassword:'changed-password'});
  await old('/api/bootstrap',null,401);
  await staff.call('/api/bootstrap');
});

test('消息桥独占领取、超时人工补发、回执与店铺令牌轮换',async () => {
  const ext=client(), token=hook.token, path='/api/hooks/inbox/'+token;
  const incoming=await ext(path,{visitor:'web_buyer_1',name:'小李',text:'这个杯子什么时候能发货呀',channel:'web_测试'});
  const conv='/api/conversations/'+incoming.convId;
  const {message}=await admin(conv+'/messages',{text:'我来帮您核实'});
  assert.equal(message.delivery,'pending');
  const poll=async ()=>(await ext('/api/bridge/replies',{token})).replies;
  const ack=id=>ext('/api/bridge/replies/ack',{token,sent:[id]});
  const [first]=await poll();
  assert.equal(first.text,message.text);
  assert.deepEqual(await poll(),[]);
  db.run("UPDATE bridge_outbox SET claimed_at='2020-01-01' WHERE id=?",first.id);
  assert.deepEqual(await poll(),[]);
  const state=()=>db.get('SELECT delivery FROM messages WHERE id=?',message.id).delivery;
  assert.equal(state(),'failed');
  await admin(conv+'/retry',{messageId:message.id});
  await admin(conv+'/retry',{messageId:message.id},409);
  const [retry]=await poll();
  assert.notEqual(first.id,retry.id);
  assert.equal((await ack(first.id)).sent,0);
  assert.equal((await ack(retry.id)).sent,1);
  assert.equal(state(),'sent');
  assert.deepEqual(await poll(),[]);
  const reset='/api/stores/'+store.id+'/inbox/reset';
  await staff.call(reset,{},403);
  const fresh=await admin(reset,{});
  await ext(path,null,404);
  await ext('/api/bridge/replies',{token},404);
  assert.ok((await ext('/api/bridge/beat',{token:fresh.inbox.token})).ok);
});

test('咨询图片双向收发、访客隔离、本人限时撤回和过期限制', async () => {
  const sharp = require('sharp');
  const png = await sharp({create:{width:8,height:6,channels:3,background:'red'}}).withExif({IFD0:{Artist:'private'}}).png().toBuffer();
  const buyer=client(), otherBuyer=client(), root='/api/inbox/'+hook.code;
  await buyer(root+'/images',png,403);
  await buyer(root);
  await otherBuyer(root);
  await buyer(root+'/images',Buffer.from('<svg></svg>'),415);
  await buyer(root+'/images',png);
  const {convId,messages}=await buyer(root+'/messages');
  assert.equal(messages.length,1);
  assert.equal(messages[0].kind,'attachment');
  const chat='/api/conversations/'+convId;
  const image='/images/'+messages[0].imageId;
  const received=await staff.call(chat+image);
  const meta=await sharp(received).metadata();
  assert.equal(meta.format,'webp');
  assert.ok(!meta.exif);
  await otherBuyer(root+image,null,404);
  await otherBuyer(chat+image,null,401);
  const {message}=await staff.call(chat+'/images',png);
  const sent='/images/'+message.payload.imageId;
  assert.deepEqual(await buyer(root+sent),received);
  await otherBuyer(root+sent,null,404);
  await admin(chat+'/recall',{messageId:message.id},403);
  await staff.call(chat+'/recall',{messageId:message.id});
  await buyer(root+sent,null,404);
  await admin(chat+sent,null,404);
  assert.deepEqual((await buyer(root+'/messages?after='+message.id)).recalled,[message.id]);
  assert.equal((await buyer(root+'/messages')).messages.at(-1).kind,'recalled');
  const text=await admin(chat+'/messages',{text:'测试回复'});
  db.run('UPDATE messages SET created_at=? WHERE id=?','2000-01-01T00:00:00Z',text.message.id);
  await admin(chat+'/recall',{messageId:text.message.id},409);
  const cv=db.get("SELECT id FROM conversations WHERE channel='webhook' AND store_id=?",store.id);
  await admin('/api/conversations/'+cv.id+'/images',png,409);
});

test('找回密码使用限时单次链接，撤销旧登录，不暴露账号是否存在',async t => {
  const api=client(), email='staff@example.test';
  await api('/api/auth/forgot',{email},503);
  const recovery = require('../lib/recovery');
  const sent = [];
  t.mock.method(recovery,'send',async (recipient,url)=>{ sent.push({recipient,url}); });
  process.env.PUBLIC_BASE_URL='https://support.example.test';
  process.env.PASSWORD_RESET_EMAIL='1';
  t.after(()=>{ process.env.PASSWORD_RESET_EMAIL='0'; process.env.PUBLIC_BASE_URL=''; });
  const missing = await api('/api/auth/forgot',{email:'unknown@example.test'},202);
  assert.deepEqual(await api('/api/auth/forgot',{email},202),missing);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(sent.length,1);
  assert.equal(sent[0].recipient,email);
  const link = new URL(sent[0].url);
  assert.equal(link.origin,'https://support.example.test');
  assert.equal(link.search,'');
  const token = link.hash.split('=')[1];
  const row=db.get('SELECT reset_hash,reset_until FROM users WHERE email=?',email);
  assert.equal(recovery.digest(token),row.reset_hash);
  const password='new-password-2026';
  await api('/api/auth/reset',{token,password:'short'},400);
  db.run('UPDATE users SET reset_until=0 WHERE email=?',email);
  await api('/api/auth/reset',{token,password},400);
  db.run('UPDATE users SET reset_until=? WHERE email=?',row.reset_until,email);
  await api('/api/auth/reset',{token,password});
  await api('/api/auth/reset',{token,password},400);
  await staff.call('/api/bootstrap',null,401);
  await api('/api/auth/login',{email,password:'changed-password'},401);
  await api('/api/auth/login',{email,password});
  await recovery.issue(email,'127.0.0.1');
  await admin('/api/admin/users/'+staff.id+'/password',{password:'admin-reset-pass'});
  await api('/api/auth/reset',{token:sent.at(-1).url.split('=')[1],password},400);
  await api('/api/bootstrap',null,401);
});

test('短信仅允许绑定已有账号，防重放、冷却、校验次数与解绑失效',async t=>{
  const identity=require('../lib/identity');
  const who=client(), anon=client(), phone='13900000001', password='safe-new-pass-123', email='login@example.test';
  const {id:user}=await admin('/api/admin/users',{name:'登录测试',email,password,points:0,permissions:{ops:false,modules:[]}});
  assert.equal(db.get('SELECT points FROM users WHERE id=?',user).points,0);
  await who('/api/auth/login',{email,password});
  await who('/api/billing',null,403);
  await who('/api/billing/statement.csv',null,403);
  const request='/api/auth/sms/request', verify='/api/auth/sms/verify';
  await anon(request,{phone},503);
  const sent=[];
  t.mock.method(identity,'sendSMS',async (number,code)=>sent.push({number,code}));
  process.env.SMS_ENABLED='1';
  t.after(()=>{process.env.SMS_ENABLED='0';});
  const issue=async (caller,body)=>{
    const r=await caller(request,body,202);
    await new Promise(resolve=>setImmediate(resolve));
    assert.match(r.id,/^[a-f0-9]{48}$/);
    return r.id;
  };
  await issue(anon,{phone});
  assert.equal(sent.length,0);
  await who(request,{phone,password:'wrong',bind:true},403);
  const id=await issue(who,{phone,bind:true,password});
  assert.equal(sent[0].number,phone);
  const proof={phone,id,code:sent[0].code};
  await anon(verify,proof,400);
  assert.equal((await who(verify,proof)).bound,true);
  await who(verify,proof,400);
  const links=await who('/api/auth/links');
  assert.equal(links.links[0].display_hint,'139****0001');
  assert.ok(!JSON.stringify(links).includes(phone));
  await issue(anon,{phone});
  assert.equal(sent.length,1);
  const advance=()=>db.run("UPDATE sms_limits SET valid_until=0 WHERE bucket_key LIKE 'phone:%'");
  advance();
  const attempt=await issue(anon,{phone});
  const wrong=sent[1].code==='111111'?'222222':'111111';
  for (let i=0;i<5;i++) await anon(verify,{id:attempt,phone,code:wrong},400);
  await anon(verify,{id:attempt,phone,code:sent[1].code},400);
  advance();
  const login=await issue(anon,{phone});
  assert.equal((await anon(verify,{id:login,phone,code:sent[2].code})).bound,false);
  assert.equal((await anon('/api/auth/links')).user.email,email);
  await who('/api/auth/links/remove',{provider:'sms',password});
  await anon('/api/auth/links',null,401);
});

test('微信网页授权只接受同一浏览器的单次回调，且不自动注册账号',async t=>{
  const identity=require('../lib/identity');
  const who=client(), anon=client(), password='safe-wechat-pass-123',email='wx@example.test';
  await admin('/api/admin/users',{name:'微信测试',email,password});
  await who('/api/auth/login',{email,password});
  const start='/api/auth/wechat/start';
  await anon(start,{},503);
  t.mock.method(identity,'exchange',async code=>code==='ok'?'wx-test-identity':'other-openid');
  Object.assign(process.env,{WECHAT_ENABLED:'1',PUBLIC_BASE_URL:'https://support.example.test',WECHAT_APP_ID:'wx-test'});
  t.after(()=>Object.assign(process.env,{WECHAT_ENABLED:'0',PUBLIC_BASE_URL:'',WECHAT_APP_ID:''}));
  async function callback(c,params,code='ok') {
    const url=new URL((await c(start,params)).url);
    assert.equal(url.origin,'https://open.weixin.qq.com');
    assert.equal(url.searchParams.get('redirect_uri'),'https://support.example.test/api/auth/wechat/callback');
    return '/api/auth/wechat/callback?state='+url.searchParams.get('state')+'&code='+code;
  }
  const link=await callback(who,{bind:true,password});
  assert.equal(await anon(link,null,303),'/login?wechat=failed');
  assert.equal(await who(link,null,303),'/login?wechat=bound');
  assert.equal(await anon(await callback(anon,{},'other'),null,303),'/login?wechat=failed');
  const login=await callback(anon,{});
  assert.equal(await anon(login,null,303),'/login?wechat=ok');
  assert.equal(await anon(login,null,303),'/login?wechat=failed');
  assert.equal((await anon('/api/auth/links')).user.email,email);
  await who('/api/auth/links/remove',{provider:'wechat',password});
  await anon('/api/auth/links',null,401);
});

test('租户套餐隔离、并发预占、流式中断释放、超额拦截与月账单',async t=>{
  const billing=require('../lib/billing'), llm=require('../lib/llm');
  const id='tn_quota', cfg={tenantId:id,baseURL:endpoint,apiKey:'test-only',model:'chat-qa'};
  const messages=[{role:'user',content:'private-input'}];
  const p={name:'测试套餐',baseFen:500,included:1,extraFen:5,limit:2};
  process.env.BILLING_PLANS=JSON.stringify({[id]:p});
  t.after(()=>{process.env.BILLING_PLANS='{}';});
  const a=billing.reserve(cfg,'private-input'),b=billing.reserve(cfg,'flow');
  assert.equal(billing.reserve(cfg,'chat'),null);
  assert.equal(billing.statement(id).pending,2);
  a(false); a(false); b(false);
  assert.equal(billing.statement(id).remain,2);
  process.env.BILLING_PLANS='{}';
  const chunks=[];
  const res={writeHead(){},write(data){chunks.push(data);},end(){}};
  await llm.streamChat(res,{...cfg,model:'broken-qa'},messages);
  assert.match(chunks.join(''),/不完整/);
  assert.equal(billing.statement(id).remain,2);
  chunks.length=0;
  assert.equal(await llm.completeChat(cfg,messages),'请提供凭证。');
  await llm.streamChat(res,{...cfg,model:'stream-qa'},messages);
  assert.match(chunks.join(''),/你好/);
  const row=billing.statement(id);
  assert.equal(row.plan,p.name);
  assert.deepEqual([row.used,row.pending,row.failed,row.remain,row.estimateFen],[2,0,3,0,505]);
  assert.equal(JSON.stringify(row).includes('private-input'),false);
  assert.equal(await llm.completeChat(cfg,messages),'');
  assert.equal(latestPrompt.model,'stream-qa');
  const own=await admin('/api/billing');
  assert.equal(own.tenantId,tenant);
  assert.equal(own.checks.mysql,db.driver==='mysql');
  assert.equal(own.checks.redis,!!process.env.XM_TEST_REDIS_PORT);
  assert.equal(own.months[0].total,0);
  const csv=await admin('/api/billing/statement.csv');
  assert.match(csv,/预估费用/);
  assert.doesNotMatch(csv,/测试套餐/);
});
