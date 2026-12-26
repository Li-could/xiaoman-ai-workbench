'use strict';
const { createHash, randomBytes } = require('node:crypto');
const auth = require('./auth');
const db = require('./db');

const digest = value => createHash('sha256').update(value).digest('hex');
const enabled = () => process.env.PASSWORD_RESET_EMAIL === '1';

// 只使用部署端的站点根域名，链接片段不会进入 HTTP 访问日志。
async function send(recipient, url) {
  const env = process.env;
  const port = Number(env.SMTP_PORT || 465);
  const transport = require('nodemailer').createTransport({
    host:env.SMTP_HOST,port,secure:port===465,requireTLS:true,
    tls:{ minVersion:'TLSv1.2',rejectUnauthorized:true },
    auth:{user:env.SMTP_USER,pass:env.SMTP_PASSWORD},
    connectionTimeout:8000,greetingTimeout:8000,socketTimeout:15000,
    disableFileAccess:true,disableUrlAccess:true,
  });
  await transport.sendMail({
    from:{name:'小满 AI 客服工作台',address:env.SMTP_FROM},
    to:{address:recipient},subject:'重置小满 AI 工作台登录密码',
    text:'请在 15 分钟内使用以下链接设置新密码。链接只能使用一次，请勿转发。\n\n'+url+
      '\n\n如果你没有发起申请，请忽略本邮件。请勿向任何人提供你的密码。',
  });
}

async function issue(email, ip) {
  const u = db.get("SELECT id,name,email,tenant_id,session_version FROM users WHERE email=? AND status='active'",email);
  if (!u || !auth.validEmail(u.email) || /[,;<>\r\n]/.test(u.email)) return;
  const token = u.id + '.' + randomBytes(32).toString('hex');
  const hash = digest(token);
  const until = Date.now()+900000;
  const r = db.run(`UPDATE users SET reset_hash=?,reset_until=? WHERE id=? AND status='active'
    AND session_version=? AND (reset_until IS NULL OR reset_until<?)`,hash,until,u.id,u.session_version,until-60000);
  if (!r.changes) return;
  try {
    await module.exports.send(u.email,new URL('/login#reset='+token,process.env.PUBLIC_BASE_URL).href);
  } catch {
    db.run('UPDATE users SET reset_hash=NULL,reset_until=NULL WHERE id=? AND reset_hash=?',u.id,hash);
    db.audit(u.tenant_id,u,'找回密码邮件发送失败','',ip);
    console.warn('[SMTP] 重置邮件发送失败，请核对邮件服务');
    return;
  }
  db.audit(u.tenant_id,u,'发送找回密码邮件','',ip);
}

function reset(token, pw, ip) {
  const match = /^([a-zA-Z0-9_-]{1,64})\.[a-f0-9]{64}$/.exec(token);
  if (!match || !auth.validNewPassword(pw)) return false;
  const args = [match[1],digest(token)];
  const valid = "FROM users WHERE id=? AND reset_hash=? AND reset_until>? AND status='active'";
  const u = db.get('SELECT id,name,tenant_id '+valid,...args,Date.now());
  if (!u) return false;
  const saved = auth.revokeSessions(u.id,[
    ['UPDATE users SET password=? WHERE id=?',auth.hashPassword(pw),u.id],
  ],['SELECT id '+valid,...args,Date.now()]);
  if (saved) db.audit(u.tenant_id,u,'通过邮箱重置密码','',ip);
  return saved;
}
module.exports = { enabled, issue, reset, send, digest };
