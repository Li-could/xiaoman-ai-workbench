'use strict';
/**
 * 路由模块（P1-⑥ 按域拆分，自动生成）：inbox
 * 依赖从 lib/route-context 注入，路由函数体与拆分前完全一致。
 */
const { ALLOWED_ORIGINS, CARRIERS, CARRIER_PREFIX, DEFAULT_STORE_CFG, DEFAULT_SYS_CFG, DEFAULT_TMC_TOPICS, IMG_HOSTS, KB_TYPE_LABEL, MIME, OPEN_WRITE_PATHS, PAGES, PORT, PUBLIC_DIR, RATE_TTL_MS, RATE_WINDOW_MS, ROOT, SNAP_DIR, aiAllowedPlatforms, aiChatHandler, all, allowedPlatforms, applyCORS, audit, auth, autoReply, baseUrl, bridgeOutbox, bridgeState, buckets, callbackUrl, canManageStorePlatform, canWrite, chatCompletions, connectors, convView, dbm, decodeTextFile, deriveShipping, feedConversations, flowEngine, fs, get, getSetting, http, inbox, inboxViewFor, lastSweep, learnItemKnowledge, llm, loadConversations, loadEnv, loadTickets, logFatal, msgView, notifyPush, nowHM, nowISO, orderTimeline, originAllowed, parseMultipart, parsePayload, path, permsFromBody, platformOf, platforms, platformsLib, poller, previewHtml, productImage, rag, rateLimited, readBody, readBuffer, relTime, route, routes, rtfToText, rulesOf, run, safeJSON, scopeWhere, scopedStoreIds, secret, seed, sendJSON, serveFile, server, setSetting, storeAuth, storeOf, storeStats, storeWithIntegration, streamToCapture, sync, tools, uid } = require('../lib/route-context');

// 访客由每店独立的 HttpOnly 凭证标识，不接受客户端自选的会话号。
function visitorOf(c, store, create = true) {
  const name = 'xm_visit_' + store.inbox_code;
  const signed = auth.parseCookies(c.req)[name];
  const value = signed && secret.verifyState(signed);
  if (value && value.startsWith(store.id + ':')) return value.slice(store.id.length + 1);
  if (!create) return null;
  const visitor = require('node:crypto').randomBytes(24).toString('hex');
  const cookie = secret.signState(store.id + ':' + visitor, 7 * 86400000);
  c.res.setHeader('Set-Cookie', name + '=' + cookie + '; Max-Age=604800; HttpOnly; SameSite=Strict; Path=/api/inbox/' +
    store.inbox_code + (process.env.NODE_ENV === 'production' ? '; Secure' : ''));
  return visitor;
}

route('GET', '/api/inbox/:code', async (c) => {
  const s = inbox.storeByCode(c.params.code);
  if (!s) return sendJSON(c.res, 404, { error: '咨询入口不存在或已关闭' });
  visitorOf(c,s);
  const cfg = llm.getAiConfig(s.tenant_id);
  const ib = inbox.ensureInbox(s.id);
  return sendJSON(c.res, 200, {
    ok: true,
    store: { id: s.id, name: s.name, color: s.color, short: s.short },
    welcome: ib.welcome || '',
    ai: !!(ib.ai && cfg.apiKey && cfg.autoReply),
  });
}, { auth: 'none' });

route('POST', '/api/inbox/:code/messages', async (c) => {
  const s = inbox.storeByCode(c.params.code);
  if (!s) return sendJSON(c.res, 404, { error: '咨询入口不存在或已关闭' });
  if (await require('../lib/shared-session').limited('inbox:' + s.id + ':' + c.ip, 60)) return sendJSON(c.res,429,{error:'请求频繁，请稍后重试'});
  const text = String(c.body.text || '').trim();
  if (!text) return sendJSON(c.res, 400, { error: '消息内容为空' });
  const r = await inbox.receive({
    store: s,
    text,
    name: String(c.body.name || '').slice(0, 40),
    visitorId: visitorOf(c,s),
    channel: 'consult',
    orderNo: String(c.body.orderNo || ''),
    ip: c.ip,
    ua: c.req.headers['user-agent'] || '',
  });
  return sendJSON(c.res, 200, { ok: true, messageId: r.messageId });
}, { auth: 'none' });

route('GET', '/api/inbox/:code/messages', async (c) => {
  const s = inbox.storeByCode(c.params.code);
  if (!s) return sendJSON(c.res, 404, { error: '咨询入口不存在或已关闭' });
  const visitor = visitorOf(c,s);
  const conv = inbox.conversationOf(s.id, visitor);
  if (!conv) return sendJSON(c.res, 200, { ok: true, convId: null, messages: [] });
  const after = Number(c.query.get('after') || 0);
  if (!Number.isSafeInteger(after) || after < 0) return sendJSON(c.res,400,{error:'消息编号无效'});
  return sendJSON(c.res, 200, {
    ok: true,
    convId: conv.id,
    status: conv.status,
    recalled: after ? all("SELECT id FROM messages WHERE conv_id=? AND tenant_id=? AND kind='recalled' AND id<=?",conv.id,s.tenant_id,after).map(r=>r.id) : [],
    messages: inbox.visitorMessages(conv.id, after),
  });
}, { auth: 'none' });

const images = require('../lib/chat-images');

route('POST','/api/inbox/:code/images',async c => {
  const store = inbox.storeByCode(c.params.code);
  const visitorId = store && visitorOf(c,store,false);
  if (!visitorId) return sendJSON(c.res,403,{error:'请先打开店铺在线咨询页'});
  const image = await images.accept(c,store);
  if (!image) return;
  const r = await inbox.receive({store, visitorId, channel:'consult', text:'[图片]', image});
  if (!r) return sendJSON(c.res,409,{error:'店铺暂时无法接收图片，请使用文字'});
  sendJSON(c.res,200,{ok:true,messageId:r.messageId});
},{auth:'none',raw:true});

route('GET','/api/inbox/:code/images/:pic',c => {
  const store = inbox.storeByCode(c.params.code);
  const visitor = store && visitorOf(c,store,false);
  images.show(c,visitor && inbox.conversationOf(store.id,visitor));
},{auth:'none'});

route('POST','/api/inbox/:code/handoff', async c => {
  const store = inbox.storeByCode(c.params.code);
  const visitorId = store && visitorOf(c,store,false);
  if (!visitorId) return sendJSON(c.res,403,{error:'请先打开咨询页'});
  if (await require('../lib/shared-session').limited('handoff:'+store.id+':'+c.ip,12)) {
    return sendJSON(c.res,429,{error:'请求频繁，请稍后再试'});
  }
  const existing = inbox.conversationOf(store.id,visitorId);
  if (!existing) {
    const cfg = llm.getAiConfig(store.tenant_id);
    if (!store.inbox_ai || !cfg.apiKey || !cfg.autoReply) return sendJSON(c.res,200,{status:'waiting'});
  }
  const cv = existing || inbox.findOrCreateConversation({
    store, visitorId, name:String(c.body.name || '').trim().slice(0,40), channel:'consult',
  }).conv;
  const now = nowISO(), text = '顾客请求人工客服', time = nowHM();
  // 状态和提醒一起提交。重复点击不会重复通知，也不能把已接待会话退回队列。
  dbm.transaction([
    [`UPDATE conversations SET status='waiting',assignee_id='',transferred_at=?,updated_at=?,last_msg=?,
      last_time=?,unread=unread+1 WHERE tenant_id=? AND id=?`,now,now,text,time,cv.tenant_id,cv.id],
    [`INSERT INTO messages(tenant_id,conv_id,role,text,time,kind,created_at)
      VALUES (?,?,'customer',?,?,'handoff',?)`,cv.tenant_id,cv.id,text,time,now],
    ['INSERT INTO notifications(id,tenant_id,store_id,type,title,body,level,`read`,created_at) VALUES (?,?,?,?,?,?,?,0,?)',
      uid('ntf'),cv.tenant_id,store.id,'inbox','请求人工接待',store.name+' · '+cv.customer,'warning',now],
  ],["SELECT id FROM conversations WHERE tenant_id=? AND id=? AND visitor_id=? AND status='ai'",cv.tenant_id,cv.id,visitorId]);
  const row = get('SELECT status FROM conversations WHERE id=? AND tenant_id=?',cv.id,cv.tenant_id);
  return sendJSON(c.res,200,{status:row?.status || 'waiting'});
},{auth:'none'});
