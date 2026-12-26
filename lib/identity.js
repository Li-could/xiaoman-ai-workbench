'use strict';
const crypto = require('node:crypto');
const { run, get, nowISO, transaction } = require('./db');
const auth = require('./auth');
const methods = () => ({ sms:process.env.SMS_ENABLED==='1', wechat:process.env.WECHAT_ENABLED==='1' });
const nonce = () => crypto.randomBytes(24).toString('hex');
// 只保存经密钥处理的标识和掩码，不记录完整手机号、微信标识、临时口令或授权码。
function tag(domain,value) {
  return crypto.createHmac('sha256',process.env.APP_SECRET).update(domain+'\0'+value).digest('hex');
}
function subject(provider,value) {
  return tag(provider, (provider==='wechat' ? process.env.WECHAT_APP_ID+':' : '') + value);
}
function linked(provider,hash) {
  return get(`SELECT u.* FROM users u JOIN login_links l ON u.id=l.user_id
    WHERE l.provider=? AND l.subject_hash=? AND u.status='active'`,provider,hash);
}
function bind(provider,hash,label,id,version) {
  try {
    return transaction([
      ['INSERT INTO login_links(provider,subject_hash,user_id,display_hint,linked_at) VALUES(?,?,?,?,?)',provider,hash,id,label,nowISO()],
    ],["SELECT id FROM users WHERE id=? AND session_version=? AND status='active'",id,version]).length>0;
  } catch (e) {
    if (e.code==='ER_DUP_ENTRY' || /UNIQUE constraint failed/.test(e.message)) return false;
    throw e;
  }
}
function clean() {
  run('DELETE FROM login_challenges WHERE valid_until<=?',Date.now());
  run('DELETE FROM sms_limits WHERE valid_until<=?',Date.now());
}
function allowance(key,limit,ttl) {
  run('INSERT OR IGNORE INTO sms_limits (bucket_key,sent_count,valid_until) VALUES (?,0,?)',key,Date.now()+ttl);
  return run('UPDATE sms_limits SET sent_count=sent_count+1 WHERE bucket_key=? AND sent_count<?',key,limit).changes===1;
}

async function sendSMS(phone, code) {
  const env = process.env;
  const Client = require('tencentcloud-sdk-nodejs-sms').sms.v20210111.Client;
  const sdk = new Client({
    credential:{secretId:env.TENCENT_SECRET_ID,secretKey:env.TENCENT_SECRET_KEY},
    region:env.SMS_REGION || 'ap-guangzhou',
    profile:{httpProfile:{reqTimeout:8}},
  });
  const r = await sdk.SendSms({PhoneNumberSet:['+86'+phone], SmsSdkAppId:env.SMS_APP_ID,
    SignName:env.SMS_SIGN,TemplateId:env.SMS_TEMPLATE_ID,TemplateParamSet:[code,'5']});
  if (r.SendStatusSet?.[0]?.Code!=='Ok') throw new Error('短信未确认');
}

function challenge(id,purpose,u,hash,proof) {
  run(`INSERT INTO login_challenges(id,purpose,user_id,auth_version,subject_hash,proof,valid_until)
    VALUES (?,?,?,?,?,?,?)`,id,purpose,u?.id || '',u?.session_version || 0,hash,proof,Date.now()+300000);
}

async function issueSMS(id,phone,user,ip) {
  clean();
  const hash=subject('sms',phone);
  const owner=linked('sms',hash);
  if (user ? owner : !owner) return;
  const day=Math.floor((Date.now()+28800000)/86400000);
  if (!allowance('phone:'+hash,1,60000) ||
      !allowance('daily:'+day+':'+hash,5,86400000) ||
      !allowance('ip:'+day+':'+tag('ip',ip),20,86400000) ||
      !allowance('site:'+day,Number(process.env.SMS_DAILY_LIMIT || 100),86400000)) return;
  const code=String(crypto.randomInt(1000000)).padStart(6,'0');
  run("DELETE FROM login_challenges WHERE subject_hash=? AND purpose IN ('sms-bind','sms-login')",hash);
  challenge(id,user?'sms-bind':'sms-login',user || owner,hash,tag(id,code));
  try { await module.exports.sendSMS(phone,code); }
  catch { run('DELETE FROM login_challenges WHERE id=?',id); console.warn('[SMS] 短信发送未确认'); }
}
function consumeSMS(id,phone,code,user) {
  if (!/^[a-f0-9]{48}$/.test(id) || !/^\d{6}$/.test(code)) return null;
  const hash=subject('sms',phone);
  const found=get("SELECT * FROM login_challenges WHERE id=? AND purpose IN ('sms-bind','sms-login') AND subject_hash=?",id,hash);
  if (!found || (found.purpose==='sms-bind' && user?.id!==found.user_id)) return null;
  if (!run('UPDATE login_challenges SET attempts=attempts+1 WHERE id=? AND attempts<5 AND valid_until>?',id,Date.now()).changes) return null;
  if (!run('DELETE FROM login_challenges WHERE id=? AND proof=? AND valid_until>?',id,tag(id,code),Date.now()).changes) return null;
  if (found.purpose==='sms-bind') {
    return bind('sms',hash,phone.slice(0,3)+'****'+phone.slice(-4),user.id,found.auth_version) ? {bound:true} : null;
  }
  const account=linked('sms',hash);
  return account?.id===found.user_id && account.session_version===found.auth_version ? {account} : null;
}

function startWechat(user) {
  clean();
  const state=nonce(), browser=nonce();
  challenge(state,user?'wx-bind':'wx-login',user,'',tag(state,browser));
  const query=new URLSearchParams({appid:process.env.WECHAT_APP_ID,
    redirect_uri:new URL('/api/auth/wechat/callback',process.env.PUBLIC_BASE_URL).href,
    response_type:'code',scope:'snsapi_login',state});
  return {url:'https://open.weixin.qq.com/connect/qrconnect?'+query+'#wechat_redirect',browser};
}

async function exchange(code) {
  const url=new URL('https://api.weixin.qq.com/sns/oauth2/access_token');
  url.search=new URLSearchParams({appid:process.env.WECHAT_APP_ID,secret:process.env.WECHAT_APP_SECRET,
    code,grant_type:'authorization_code'});
  const response=await fetch(url,{signal:AbortSignal.timeout(8000),redirect:'error'});
  if (!response.ok) return null;
  const result=await response.json();
  if (result.errcode || !result.access_token || typeof result.openid!=='string') return null;
  return result.openid;
}

async function finishWechat(state,browser,code) {
  if (!/^[a-f0-9]{48}$/.test(state) || !browser || !code || code.length>256) return null;
  const row=get("SELECT * FROM login_challenges WHERE id=? AND purpose IN ('wx-login','wx-bind')",state);
  if (!row || !run('DELETE FROM login_challenges WHERE id=? AND proof=? AND valid_until>?',state,tag(state,browser),Date.now()).changes) return null;
  let openid;
  try { openid=await module.exports.exchange(code); } catch { return null; }
  if (!openid) return null;
  const hash=subject('wechat',openid);
  if (row.purpose==='wx-bind') {
    const account=get('SELECT * FROM users WHERE id=?',row.user_id);
    return account && bind('wechat',hash,'已绑定微信',row.user_id,row.auth_version) ? {bound:true,account} : null;
  }
  const account=linked('wechat',hash);
  return account ? {account} : null;
}
module.exports={methods,nonce,linked,issueSMS,consumeSMS,sendSMS,startWechat,finishWechat,exchange};
