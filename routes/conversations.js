'use strict';
/**
 * 路由模块（P1-⑥ 按域拆分，自动生成）：conversations
 * 依赖从 lib/route-context 注入，路由函数体与拆分前完全一致。
 */
const { ALLOWED_ORIGINS, CARRIERS, CARRIER_PREFIX, DEFAULT_STORE_CFG, DEFAULT_SYS_CFG, DEFAULT_TMC_TOPICS, IMG_HOSTS, KB_TYPE_LABEL, MIME, OPEN_WRITE_PATHS, PAGES, PORT, PUBLIC_DIR, RATE_TTL_MS, RATE_WINDOW_MS, ROOT, SNAP_DIR, aiAllowedPlatforms, aiChatHandler, all, allowedPlatforms, applyCORS, audit, auth, autoReply, baseUrl, bridgeOutbox, bridgeState, buckets, callbackUrl, canManageStorePlatform, canWrite, chatCompletions, connectors, convView, dbm, decodeTextFile, deriveShipping, feedConversations, allAsync, feedConversationsAsync, flowEngine, fs, get, getSetting, http, inbox, inboxViewFor, lastSweep, learnItemKnowledge, llm, loadConversations, loadEnv, loadTickets, logFatal, msgView, notifyPush, nowHM, nowISO, orderTimeline, originAllowed, parseMultipart, parsePayload, path, permsFromBody, platformOf, platforms, platformsLib, poller, previewHtml, productImage, rag, rateLimited, readBody, readBuffer, relTime, route, routes, rtfToText, rulesOf, run, safeJSON, scopeWhere, scopedStoreIds, secret, seed, sendJSON, serveFile, server, setSetting, storeAuth, storeOf, storeStats, storeWithIntegration, streamToCapture, sync, tools, uid } = require('../lib/route-context');

route('POST', '/api/conversations/read-all', async (c) => {
  run('UPDATE conversations SET unread = 0 WHERE tenant_id = ?', c.tenant.id);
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

  const time = nowHM();
  run('INSERT INTO messages (tenant_id,conv_id,role,text,time,kind,payload,created_at) VALUES (?,?,?,?,?,?,?,?)',
    c.tenant.id, conv.id, role, shown, time, kind, payload, nowISO());
  if (role === 'customer') {
    /* 客户消息：更新列表预览为客户说的话 */
    run(
      'UPDATE conversations SET last_msg = ?, last_time = ?, updated_at = ?, unread = ? WHERE id = ?',
      shown, time, nowISO(), (conv.unread || 0) + 1, conv.id
    );
  } else {
    /* 客服/AI 回复：不覆盖列表预览（保留客户最近说的话），仅刷新排序时间与状态 */
    run(
      'UPDATE conversations SET updated_at = ?, unread = 0, status = ? WHERE id = ?',
      nowISO(), 'human', conv.id
    );
  }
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
  /* 网页桥接会话：人工回复与 AI 回复都推入回写队列，由扩展发回平台聊天窗口 */
  try {
    if (role === 'agent' && shown) bridgeOutbox.enqueueForConv(conv.id, shown);
    if (aiText) bridgeOutbox.enqueueForConv(conv.id, aiText);
  } catch (e) { /* 回写入队失败不影响主流程 */ }
  return sendJSON(c.res, 200, {
    ok: true,
    message: { role, text: shown, time, kind, payload: c.body.payload || null },
    aiReply: aiText ? { role: 'ai', text: aiText, time: nowHM() } : null,
    flowRun: flowRun ? { flowId: flowRun.flowId, flowName: flowRun.flowName, intent: flowRun.intent } : null,
  });
});

route('POST', '/api/conversations/:id/status', async (c) => {
  const status = ['ai', 'human', 'waiting'].includes(c.body.status) ? c.body.status : null;
  if (!status) return sendJSON(c.res, 400, { error: '状态不合法' });
  run('UPDATE conversations SET status = ?, updated_at = ? WHERE id = ? AND tenant_id = ?',
    status, nowISO(), c.params.id, c.tenant.id);
  /* 转 AI 后若最新消息是顾客发的，立即接管回复 */
  let aiText = '';
  if (status === 'ai') aiText = await autoReply.maybeAutoReply(c.tenant.id, c.params.id);
  /* 网页桥接会话：接管回复也回写到平台 */
  if (aiText) { try { bridgeOutbox.enqueueForConv(c.params.id, aiText); } catch (e) {} }
  return sendJSON(c.res, 200, {
    ok: true,
    aiReply: aiText ? { role: 'ai', text: aiText, time: nowHM() } : null,
  });
});

route('GET', '/api/conversations/feed', async (c) => {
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
    at: nowISO(),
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
