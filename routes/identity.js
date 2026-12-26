'use strict';
const { route,sendJSON,auth,dbm,audit,nowISO }=require('../lib/route-context');
const identity=require('../lib/identity');
const { limited }=require('../lib/shared-session');

async function requirePassword(c) {
  if (!c.user || await limited('link:'+c.user.id,8) ||
      !auth.verifyPassword(c.body.password || '',c.user.password)) {
    sendJSON(c.res,403,{error:'请使用当前账号密码验证身份，或稍后重试'});
    return false;
  }
  return true;
}
async function signIn(c,user,method) {
  const {token}=await auth.createSession(user.id,user.session_version);
  c.res.setHeader('Set-Cookie',auth.cookieHeader(token,auth.SESSION_DAYS*86400));
  dbm.run('UPDATE users SET last_login_at=? WHERE id=?',nowISO(),user.id);
  audit(user.tenant_id,user,method+'登录','',c.ip);
}

route('GET','/api/auth/methods',c=>sendJSON(c.res,200,identity.methods()),{auth:'none'});
route('GET','/api/auth/links',c=>{
  const rows=dbm.all('SELECT provider,display_hint,linked_at FROM login_links WHERE user_id=?',c.user.id);
  sendJSON(c.res,200,{...identity.methods(),links:rows,user:auth.safeUser(c.user,c.tenant)});
});

route('POST','/api/auth/links/remove',async c=>{
  if (!await requirePassword(c)) return;
  const provider=c.body.provider;
  if (!['sms','wechat'].includes(provider)) return sendJSON(c.res,400,{error:'无效的绑定类型'});
  const removed=auth.revokeSessions(c.user.id,[
    ['DELETE FROM login_links WHERE user_id=? AND provider=?',c.user.id,provider],
    ['DELETE FROM login_challenges WHERE user_id=?',c.user.id],
  ],[`SELECT u.id FROM users u JOIN login_links l ON l.user_id=u.id
       WHERE u.id=? AND u.session_version=? AND l.provider=?`,c.user.id,c.user.session_version,provider]);
  if (!removed) return sendJSON(c.res,409,{error:'账号绑定状态已改变，请刷新'});
  c.res.setHeader('Set-Cookie',auth.cookieHeader('',0));
  audit(c.tenant.id,c.user,'解绑登录方式',provider,c.ip);
  sendJSON(c.res,200,{ok:true});
});

route('POST','/api/auth/sms/request',async c=>{
  if (!identity.methods().sms) return sendJSON(c.res,503,{error:'短信登录未启用'});
  if (await limited('sms-request:'+c.ip,8)) return sendJSON(c.res,429,{error:'请求频繁，请稍后再试'});
  const phone=String(c.body.phone || '').trim();
  if (!/^1[3-9]\d{9}$/.test(phone)) return sendJSON(c.res,400,{error:'请输入正确的中国大陆手机号'});
  const bind=c.body.bind===true;
  if (bind && !await requirePassword(c)) return;
  const id=identity.nonce();
  sendJSON(c.res,202,{id});
  setImmediate(()=>identity.issueSMS(id,phone,bind?c.user:null,c.ip).catch(()=>console.error('[SMS] 服务暂不可用')));
},{auth:'none'});

route('POST','/api/auth/sms/verify',async c=>{
  if (!identity.methods().sms) return sendJSON(c.res,503,{error:'短信登录未启用'});
  if (await limited('sms-verify:'+c.ip,12)) return sendJSON(c.res,429,{error:'请稍后再试'});
  const r=identity.consumeSMS(String(c.body.id||''),String(c.body.phone||'').trim(),String(c.body.code||''),c.user);
  if (!r) return sendJSON(c.res,400,{error:'验证码无效、已过期或账号不可用'});
  if (r.bound) audit(c.user.tenant_id,c.user,'绑定手机号','',c.ip);
  else await signIn(c,r.account,'短信');
  sendJSON(c.res,200,{ok:true,bound:!!r.bound});
},{auth:'none'});

function wxCookie(value) {
  return 'xm_wx='+value+'; HttpOnly; SameSite=Lax; Path=/api/auth/wechat/callback; Max-Age='+
    (value?300:0)+(process.env.NODE_ENV==='production'?'; Secure':'');
}
route('POST','/api/auth/wechat/start',async c=>{
  if (!identity.methods().wechat) return sendJSON(c.res,503,{error:'微信登录未启用'});
  if (await limited('wechat:'+c.ip,10)) return sendJSON(c.res,429,{error:'请稍后再试'});
  const bind=c.body.bind===true;
  if (bind && !await requirePassword(c)) return;
  const {browser,url}=identity.startWechat(bind?c.user:null);
  c.res.setHeader('Set-Cookie',wxCookie(browser));
  sendJSON(c.res,200,{url});
},{auth:'none'});

route('GET','/api/auth/wechat/callback',async c=>{
  const state=c.query.get('state')||'';
  const r=identity.methods().wechat && await identity.finishWechat(state,auth.parseCookies(c.req).xm_wx,c.query.get('code'));
  if (r?.bound) audit(r.account.tenant_id,r.account,'绑定微信','',c.ip);
  else if (r) await signIn(c,r.account,'微信');
  if (r) c.res.appendHeader('Set-Cookie',wxCookie(''));
  // 先回本站公开登录页再导航，确保 Strict 登录 Cookie 可以正常生效。
  c.res.writeHead(303,{Location:'/login?wechat='+(r?.bound?'bound':r?'ok':'failed'),
    'Cache-Control':'no-store','Referrer-Policy':'no-referrer'});
  c.res.end();
},{auth:'none'});
