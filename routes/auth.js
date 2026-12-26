'use strict';
/**
 * 路由模块（P1-⑥ 按域拆分，自动生成）：auth
 * 依赖从 lib/route-context 注入，路由函数体与拆分前完全一致。
 */
const { ALLOWED_ORIGINS, CARRIERS, CARRIER_PREFIX, DEFAULT_STORE_CFG, DEFAULT_SYS_CFG, DEFAULT_TMC_TOPICS, IMG_HOSTS, KB_TYPE_LABEL, MIME, OPEN_WRITE_PATHS, PAGES, PORT, PUBLIC_DIR, RATE_TTL_MS, RATE_WINDOW_MS, ROOT, SNAP_DIR, aiAllowedPlatforms, aiChatHandler, all, allowedPlatforms, applyCORS, audit, auth, autoReply, baseUrl, bridgeOutbox, bridgeState, buckets, callbackUrl, canManageStorePlatform, canWrite, chatCompletions, connectors, convView, dbm, decodeTextFile, deriveShipping, feedConversations, flowEngine, fs, get, getSetting, http, inbox, inboxViewFor, lastSweep, learnItemKnowledge, llm, loadConversations, loadEnv, loadTickets, logFatal, msgView, notifyPush, nowHM, nowISO, orderTimeline, originAllowed, parseMultipart, parsePayload, path, permsFromBody, platformOf, platforms, platformsLib, poller, previewHtml, productImage, rag, rateLimited, readBody, readBuffer, relTime, route, routes, rtfToText, rulesOf, run, safeJSON, scopeWhere, scopedStoreIds, secret, seed, sendJSON, serveFile, server, setSetting, storeAuth, storeOf, storeStats, storeWithIntegration, streamToCapture, sync, tools, uid } = require('../lib/route-context');

route('POST', '/api/auth/register', async (c) => {
  const ip = c.ip;
  if (process.env.NODE_ENV === 'production') return sendJSON(c.res, 403, { error: '请联系工作空间管理员开通账号' });
  if (rateLimited('reg:' + ip, 20)) return sendJSON(c.res, 429, { error: '操作过于频繁，请稍后再试' });

  const name = String(c.body.name || '').trim();
  const email = String(c.body.email || '').trim().toLowerCase();
  const password = String(c.body.password || '');
  const company = String(c.body.company || '').trim();

  if (name.length < 2 || name.length > 20) return sendJSON(c.res, 400, { error: '姓名需为 2-20 个字符' });
  if (!auth.validEmail(email)) return sendJSON(c.res, 400, { error: '邮箱格式不正确' });
  if (password.length < 6) return sendJSON(c.res, 400, { error: '密码至少 6 位' });
  if (get('SELECT id FROM users WHERE email = ?', email)) {
    return sendJSON(c.res, 409, { error: '该邮箱已注册，请直接登录' });
  }

  /* 新注册账号统一挂到主管理员（首个 admin）所在工作空间下，作为子账号：
     角色 agent、0 点数、默认只读（0 操作权限），需管理员在「子账号管理」里给权限后才能操作 */
  const anchor = get(
    `SELECT * FROM users WHERE email = 'admin@xiaoman.ai' AND role = 'admin' AND status = 'active' ORDER BY created_at ASC, id ASC LIMIT 1`
  );
  const userId = uid('us');
  let tenantId;
  if (anchor) {
    tenantId = anchor.tenant_id;
    run(
      `INSERT INTO users (id,tenant_id,name,email,password,role,status,title,points,created_at,last_login_at)
       VALUES (?,?,?,?,?,'agent','active',?,0,?,?)`,
      userId, tenantId, name, email, auth.hashPassword(password), company || '客服坐席', nowISO(), nowISO()
    );
    audit(tenantId, anchor, '新成员注册', `${name}（${email}）加入工作空间，等待管理员分配权限`, ip);
  } else {
    /* 兜底：系统里还没有任何管理员时，保持旧行为（自建工作空间并成为管理员） */
    tenantId = seed.createTenant(company || `${name}的工作台`);
    seed.seedTenant(tenantId);
    run(
      `INSERT INTO users (id,tenant_id,name,email,password,role,status,title,created_at,last_login_at)
       VALUES (?,?,?,?,?,'admin','active',?,?,?)`,
      userId, tenantId, name, email, auth.hashPassword(password), '工作空间所有者', nowISO(), nowISO()
    );
  }

  const { token } = await auth.createSession(userId);
  c.res.setHeader('Set-Cookie', auth.cookieHeader(token, auth.SESSION_DAYS * 86400));
  audit(tenantId, { id: userId, name }, '注册账号', email, ip);
  const tenant = get('SELECT * FROM tenants WHERE id = ?', tenantId);
  return sendJSON(c.res, 200, { ok: true, user: auth.safeUser(get('SELECT * FROM users WHERE id = ?', userId), tenant) });
}, { auth: 'none' });

route('POST', '/api/auth/login', async (c) => {
  const ip = c.ip;
  if (await require('../lib/shared-session').limited('login:' + ip, 20)) return sendJSON(c.res, 429, { error: '尝试过于频繁，请 1 分钟后再试' });

  const email = String(c.body.email || '').trim().toLowerCase();
  const password = String(c.body.password || '');
  if (!email || !password) return sendJSON(c.res, 400, { error: '请输入邮箱与密码' });

  const user = get('SELECT * FROM users WHERE email = ?', email);
  if (!user || !auth.verifyPassword(password, user.password)) {
    return sendJSON(c.res, 401, { error: '邮箱或密码不正确' });
  }
  if (user.status !== 'active') return sendJSON(c.res, 403, { error: '账号已被禁用，请联系管理员' });

  run('UPDATE users SET last_login_at = ? WHERE id = ?', nowISO(), user.id);
  const { token } = await auth.createSession(user.id,user.session_version);
  c.res.setHeader('Set-Cookie', auth.cookieHeader(token, auth.SESSION_DAYS * 86400));
  const tenant = get('SELECT * FROM tenants WHERE id = ?', user.tenant_id);
  audit(user.tenant_id, user, '登录', email, ip);
  return sendJSON(c.res, 200, { ok: true, user: auth.safeUser(user, tenant) });
}, { auth: 'none' });

route('POST', '/api/auth/logout', async (c) => {
  await auth.destroySession(c.token);
  c.res.setHeader('Set-Cookie', auth.cookieHeader('', 0));
  return sendJSON(c.res, 200, { ok: true });
}, { auth: 'none' });

route('GET', '/api/auth/me', async (c) => {
  return sendJSON(c.res, 200, { user: auth.safeUser(c.user, c.tenant) });
}, { auth: 'none' });

route('POST', '/api/auth/password', async (c) => {
  const oldPw = String(c.body.oldPassword || '');
  const newPw = String(c.body.newPassword || '');
  if (!auth.validNewPassword(newPw)) return sendJSON(c.res, 400, { error: '新密码需为 12 至 256 位' });
  const row = get('SELECT * FROM users WHERE id = ?', c.user.id);
  if (!auth.verifyPassword(oldPw, row.password)) return sendJSON(c.res, 400, { error: '原密码不正确' });
  const saved = auth.revokeSessions(c.user.id, [['UPDATE users SET password = ? WHERE id = ?', auth.hashPassword(newPw), c.user.id]],
    ["SELECT id FROM users WHERE id=? AND status='active' AND session_version=?",c.user.id,row.session_version]);
  if (!saved) return sendJSON(c.res,409,{error:'账号状态已改变，请重新登录'});
  const { token } = await auth.createSession(c.user.id,row.session_version+1);
  c.res.setHeader('Set-Cookie',auth.cookieHeader(token,auth.SESSION_DAYS * 86400));
  audit(c.tenant.id, c.user, '修改密码', c.user.email, c.ip);
  return sendJSON(c.res, 200, { ok: true });
});

const recovery = require('../lib/recovery');
const { limited } = require('../lib/shared-session');

route('GET','/api/auth/recovery',c => sendJSON(c.res,200,{enabled:recovery.enabled()}),{auth:'none'});

route('POST','/api/auth/forgot',async c => {
  if (!recovery.enabled()) return sendJSON(c.res,503,{error:'邮件服务未启用，请联系工作空间管理员重置密码'});
  const email = String(c.body.email || '').trim().toLowerCase();
  if (email.length>190 || !auth.validEmail(email)) return sendJSON(c.res,400,{error:'请输入有效邮箱'});
  if (await limited('forgot:'+c.ip,5)) return sendJSON(c.res,429,{error:'操作频繁，请稍后再试'});
  const allowed = !await limited('forgot-mail:'+recovery.digest(email),2);
  sendJSON(c.res,202,{ok:true});
  // 有无账号使用相同的响应，异步交付邮件，避免将账户状态或 SMTP 错误传给访客。
  if (allowed) setImmediate(()=>recovery.issue(email,c.ip).catch(()=>console.error('[SMTP] 找回密码请求处理失败')));
},{auth:'none'});

route('POST','/api/auth/reset',async c => {
  if (!recovery.enabled()) return sendJSON(c.res,503,{error:'邮件服务未启用，请联系管理员'});
  if (await limited('reset:'+c.ip,10)) return sendJSON(c.res,429,{error:'操作频繁，请稍后再试'});
  if (!auth.validNewPassword(c.body.password)) return sendJSON(c.res,400,{error:'新密码需为 12 至 256 位'});
  const ok = recovery.reset(String(c.body.token || ''),c.body.password,c.ip);
  if (!ok) return sendJSON(c.res,400,{error:'链接无效或已过期，请重新申请'});
  c.res.setHeader('Set-Cookie',auth.cookieHeader('',0));
  sendJSON(c.res,200,{ok:true});
},{auth:'none'});
