'use strict';
/**
 * 路由模块（P1-⑥ 按域拆分，自动生成）：conversations
 * 依赖从 lib/route-context 注入，路由函数体与拆分前完全一致。
 */
const { ALLOWED_ORIGINS, CARRIERS, CARRIER_PREFIX, DEFAULT_STORE_CFG, DEFAULT_SYS_CFG, DEFAULT_TMC_TOPICS, IMG_HOSTS, KB_TYPE_LABEL, MIME, OPEN_WRITE_PATHS, PAGES, PORT, PUBLIC_DIR, RATE_TTL_MS, RATE_WINDOW_MS, ROOT, SNAP_DIR, aiAllowedPlatforms, aiChatHandler, all, allowedPlatforms, applyCORS, audit, auth, autoReply, baseUrl, bridgeOutbox, bridgeState, buckets, callbackUrl, canManageStorePlatform, canWrite, chatCompletions, connectors, convView, dbm, decodeTextFile, deriveShipping, feedConversations, allAsync, feedConversationsAsync, flowEngine, fs, get, getSetting, http, inbox, inboxViewFor, lastSweep, learnItemKnowledge, llm, loadConversations, loadEnv, loadTickets, logFatal, msgView, notifyPush, nowHM, nowISO, orderTimeline, originAllowed, parseMultipart, parsePayload, path, permsFromBody, platformOf, platforms, platformsLib, poller, previewHtml, productImage, rag, rateLimited, readBody, readBuffer, relTime, route, routes, rtfToText, rulesOf, run, safeJSON, scopeWhere, scopedStoreIds, secret, seed, sendJSON, serveFile, server, setSetting, storeAuth, storeOf, storeStats, storeWithIntegration, streamToCapture, sync, tools, uid } = require('../lib/route-context');

route('POST', '/api/conversations/read-all', async (c) => {
  const sw = scopeWhere(scopedStoreIds(c.user), 'store_id');
  run('UPDATE conversations SET unread = 0 WHERE tenant_id = ?' + sw.sql, c.tenant.id, ...sw.params);
  return sendJSON(c.res, 200, { ok: true });
});

route('POST', '/api/conversations/:id/read', async (c) => {
  run('UPDATE conversations SET unread = 0 WHERE id = ? AND tenant_id = ?', c.params.id, c.tenant.id);
  return sendJSON(c.res, 200, { ok: true });
});

route('POST', '/api/conversations/:id/messages', async (c) => {
  const conv = get('SELECT * FROM conversations WHERE id = ? AND tenant_id = ?', c.params.id, c.tenant.id);
  if (!conv) return sendJSON(c.res, 404, { error: '会话不存在' });
  const _scope = scopedStoreIds(c.user);
  if (_scope && _scope.indexOf(String(conv.store_id)) < 0) {
    return sendJSON(c.res, 403, { error: '该会话所属店铺不在你的授权范围内' });
  }
  const text = String(c.body.text || '').slice(0, 4000).trim();
  const role = ['agent', 'customer'].includes(c.body.role) ? c.body.role : 'agent';
  /* kind=order 时为订单卡片消息：文本可为空，结构化数据放 payload */
  const kind = c.body.kind === 'order' ? 'order' : '';
  if (!text && !kind) return sendJSON(c.res, 400, { error: '消息内容为空' });
  const payload = kind && c.body.payload ? JSON.stringify(c.body.payload) : '';
  const shown = text || (kind === 'order' ? '[订单卡片]' : '');

  if (role === 'customer' && (process.env.NODE_ENV === 'production' || conv.channel)) {
    return sendJSON(c.res, 400, { error: '真实会话不支持模拟买家消息' });
  }
  const message = require('../lib/service').record(conv, role, shown, { actor: c.user.name, authorId:c.user.id, kind, payload });
  /* 顾客消息：先触发已启用的工作流（消息触发 + 意图路由），未命中再由「转AI」连续回复兜底 */
  let aiText = '';
  let flowRun = null;
  if (role === 'customer' && kind !== 'order') {
    flowRun = await flowEngine.handleCustomerMessage(c.tenant.id, conv.id);
    if (flowRun) {
      aiText = flowRun.reply;
    } else {
      aiText = await autoReply.maybeAutoReply(c.tenant.id, conv.id);
    }
  }
  return sendJSON(c.res, 200, {
    ok: true,
    message: { ...message, payload: c.body.payload || null },
    aiReply: aiText ? { role: 'ai', text: aiText, time: nowHM() } : null,
    flowRun: flowRun ? { flowId: flowRun.flowId, flowName: flowRun.flowName, intent: flowRun.intent } : null,
  });
});

route('POST', '/api/conversations/:id/status', async (c) => {
  const conv = get('SELECT * FROM conversations WHERE id=? AND tenant_id=?', c.params.id, c.tenant.id);
  if (!conv) return sendJSON(c.res, 404, { error: '会话不存在' });
  if (c.body.status === 'ai' && !llm.getAiConfig(c.tenant.id).apiKey && (conv.channel || process.env.NODE_ENV === 'production'))
    return sendJSON(c.res, 409, { error: '请先配置真实模型，再转 AI' });
  const status = ['ai', 'human', 'waiting'].includes(c.body.status) ? c.body.status : null;
  if (!status) return sendJSON(c.res, 400, { error: '状态不合法' });
  if (status === 'ai') {
    const enabled = get('SELECT inbox_ai FROM stores WHERE tenant_id=? AND id=?',c.tenant.id,conv.store_id)?.inbox_ai;
    if (!enabled || !llm.getAiConfig(c.tenant.id).autoReply) return sendJSON(c.res,409,{error:'请先开启店铺 AI 首响和 AI 自动接待'});
    run("UPDATE conversations SET assignee_id='' WHERE id=? AND tenant_id=?",conv.id,c.tenant.id);
  }
  run('UPDATE conversations SET status = ?, updated_at = ? WHERE id = ? AND tenant_id = ?',
    status, nowISO(), c.params.id, c.tenant.id);
  /* 转 AI 后若最新消息是顾客发的，立即接管回复 */
  let aiText = '';
  if (status === 'ai') aiText = await autoReply.maybeAutoReply(c.tenant.id, c.params.id);
  return sendJSON(c.res, 200, {
    ok: true,
    aiReply: aiText ? { role: 'ai', text: aiText, time: nowHM() } : null,
  });
});

route('GET', '/api/conversations/feed', async (c) => {
  const cutoff = new Date(Date.now() - 1000).toISOString();
  const since = String(c.query.get('since') || '') || new Date(Date.now() - 60000).toISOString();
  const scope = scopedStoreIds(c.user);
  const sw = scopeWhere(scope, 'store_id');
  /* 生产高并发：轮询接口是系统内 QPS 最高的读路径，全异步 + 两查并行 */
  const [idRows, conversations] = await Promise.all([
    allAsync(`SELECT id FROM conversations WHERE tenant_id = ?${sw.sql}`, c.tenant.id, ...sw.params),
    feedConversationsAsync(c.tenant.id, since, scope),
  ]);
  return sendJSON(c.res, 200, {
    ok: true,
    at: cutoff,
    conversations,
    ids: idRows.map((r) => r.id),
  });
});

route('POST', '/api/conversations/:id/transfer', async (c) => {
  const row = get('SELECT * FROM conversations WHERE id = ? AND tenant_id = ?', c.params.id, c.tenant.id);
  if (!row) return sendJSON(c.res, 404, { error: '会话不存在' });
  run(
    "UPDATE conversations SET status = 'human', transferred_at = ?, updated_at = ? WHERE id = ? AND tenant_id = ?",
    nowISO(), nowISO(), row.id, c.tenant.id
  );
  audit(c.tenant.id, c.user, '转人工接待', row.customer, c.ip);
  return sendJSON(c.res, 200, { ok: true, transferred_at: nowISO() });
});

function consultation(c) {
  return get("SELECT * FROM conversations WHERE id=? AND tenant_id=? AND channel='consult'",c.params.id,c.tenant.id);
}

const images = require('../lib/chat-images');

route('POST','/api/conversations/:id/images',async c => {
  const cv = consultation(c);
  if (!cv) return sendJSON(c.res,409,{error:'仅自有在线咨询支持图片'});
  const image = await images.accept(c,{id:cv.store_id});
  if (!image) return;
  const message = require('../lib/service').record(cv,'agent','[图片]',{actor:c.user.name,authorId:c.user.id,image});
  if (!message) return sendJSON(c.res,409,{error:'店铺已停用或图片容量已满'});
  sendJSON(c.res,200,{ok:true,message});
},{raw:true});

route('GET','/api/conversations/:id/images/:pic',c => images.show(c,consultation(c)));

route('POST','/api/conversations/:id/recall',c => {
  const cv = consultation(c);
  if (!cv) return sendJSON(c.res,409,{error:'仅自有在线咨询支持撤回'});
  const id = Number(c.body.messageId);
  if (!Number.isSafeInteger(id) || id<=0) return sendJSON(c.res,400,{error:'消息编号无效'});
  const args = [id, cv.tenant_id, cv.id, c.user.id];
  const where = "id=? AND tenant_id=? AND conv_id=? AND author_id=? AND role='agent' AND kind<>'recalled'";
  const msg = get('SELECT kind,payload FROM messages WHERE '+where,...args);
  if (!msg) return sendJSON(c.res,403,{error:'只能撤回本人尚未撤回的回复'});
  const changes = [
    ["UPDATE messages SET kind='recalled',text='客服撤回了一条消息',payload=NULL WHERE id=?",id],
    ['UPDATE conversations SET updated_at=? WHERE id=? AND tenant_id=?',nowISO(),cv.id,cv.tenant_id],
  ];
  if (msg.kind==='attachment') changes.push([
    'DELETE FROM chat_images WHERE id=? AND conv_id=? AND tenant_id=?',JSON.parse(msg.payload).imageId,cv.id,cv.tenant_id,
  ]);
  const done = dbm.transaction(changes, ['SELECT id FROM messages WHERE '+where+' AND created_at >= ?',
    ...args,new Date(Date.now()-120000).toISOString()]);
  if (!done.length) return sendJSON(c.res,409,{error:'消息已撤回或已超过两分钟'});
  audit(c.tenant.id,c.user,'撤回咨询消息',cv.id+'/'+id,c.ip);
  sendJSON(c.res,200,{ok:true});
});
