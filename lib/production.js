'use strict';
function validate(env = process.env) {
  require('./plans').plans(env);
  if (env.SMS_ENABLED==='1' || env.WECHAT_ENABLED==='1') {
    if (String(env.APP_SECRET || '').trim().length<32) throw new Error('绑定账号需要稳定的 APP_SECRET');
    if (env.SMS_ENABLED==='1') {
      if (!env.TENCENT_SECRET_ID || !env.TENCENT_SECRET_KEY || !env.SMS_APP_ID || !env.SMS_TEMPLATE_ID || !env.SMS_SIGN ||
          !/^[1-9]\d{0,5}$/.test(env.SMS_DAILY_LIMIT || '100')) throw new Error('请核对腾讯云短信凭据、应用、模板、签名和每日限额');
    }
    if (env.WECHAT_ENABLED==='1' && (!env.WECHAT_APP_ID || !env.WECHAT_APP_SECRET ||
        !/^https:\/\//.test(env.PUBLIC_BASE_URL || '') || new URL(env.PUBLIC_BASE_URL).origin !== env.PUBLIC_BASE_URL.replace(/\/$/,''))) {
      throw new Error('微信网站登录需要 AppID、AppSecret 及 HTTPS 站点根地址');
    }
  }
  if (env.PASSWORD_RESET_EMAIL === '1') {
    if (!env.SMTP_HOST || !env.SMTP_USER || !env.SMTP_PASSWORD || !/^[^@,;<>\s]+@[^@,;<>\s]+\.[^@,;<>\s]+$/.test(env.SMTP_FROM || '') ||
        ![465,587].includes(Number(env.SMTP_PORT || 465))) throw new Error('请配置 SMTP_HOST、SMTP_USER、SMTP_PASSWORD、SMTP_FROM 和安全端口 465 或 587');
    if (!/^https:\/\//.test(env.PUBLIC_BASE_URL || '') ||
        new URL(env.PUBLIC_BASE_URL).origin !== env.PUBLIC_BASE_URL.replace(/\/$/,'')) throw new Error('找回密码需要 HTTPS 站点根地址');
  }
  if (env.NODE_ENV !== 'production') {
    if (env.HOST && !['localhost','127.0.0.1','::1'].includes(env.HOST)) throw new Error('演示模式仅限回环地址，请先设置 NODE_ENV=production');
    return;
  }
  const errors = [];
  if ((env.DB_DRIVER || 'mysql').toLowerCase() !== 'mysql') errors.push('生产环境必须使用 MySQL');
  if (!env.DB_PASSWORD || env.DB_PASSWORD === '你的MySQL密码' || !env.DB_USER || !env.DB_NAME) errors.push('请明确设置 DB_USER、DB_PASSWORD、DB_NAME');
  if (String(env.APP_SECRET || '').trim().length < 32) errors.push('APP_SECRET 至少需要 32 位随机字符');
  try {
    const url = new URL(env.PUBLIC_BASE_URL);
    if (url.protocol !== 'https:' || url.origin !== env.PUBLIC_BASE_URL.replace(/\/$/, '')) throw Error();
  } catch { errors.push('PUBLIC_BASE_URL 需为 HTTPS 站点根地址'); }
  if (env.LLM_API_KEY && !env.LLM_BASE_URL) errors.push('使用全局模型密钥时需指定 LLM_BASE_URL');
  if (env.LLM_BASE_URL && !env.LLM_BASE_URL.startsWith('https://')) errors.push('LLM_BASE_URL 需使用 HTTPS');
  if (env.DB_PORT && !(Number.isInteger(Number(env.DB_PORT)) && Number(env.DB_PORT)>0 && Number(env.DB_PORT)<=65535)) errors.push('DB_PORT 无效');
  if (env.CHAT_IMAGE_QUOTA_MB && (!Number.isSafeInteger(+env.CHAT_IMAGE_QUOTA_MB) || +env.CHAT_IMAGE_QUOTA_MB < 1)) errors.push('图片容量必须为正整数 MB');
  if (env.REDIS_URL && !/^rediss?:\/\//.test(env.REDIS_URL)) errors.push('REDIS_URL 应使用 redis 或 rediss 协议');
  if (errors.length) throw new Error(errors.join('，'));
}
function checkUsers(db, auth) {
  const admins = db.all("SELECT id FROM users WHERE role='admin' AND status='active'");
  if (!admins.length) throw new Error('缺少已启用的管理员，请先执行 npm run init:admin');
  const demo = db.all("SELECT password FROM users WHERE email IN ('admin@xiaoman.ai','agent@xiaoman.ai') AND status='active'");
  if (demo.some(u => auth.verifyPassword('xiaoman123',u.password))) throw new Error('检测到启用中的默认演示口令，请使用独立生产库或先修改密码并清退旧会话');
}
module.exports = { validate, checkUsers };
