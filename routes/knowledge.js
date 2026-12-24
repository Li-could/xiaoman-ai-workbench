'use strict';
/**
 * 路由模块（P1-⑥ 按域拆分，自动生成）：knowledge
 * 依赖从 lib/route-context 注入，路由函数体与拆分前完全一致。
 */
const { ALLOWED_ORIGINS, CARRIERS, CARRIER_PREFIX, DEFAULT_STORE_CFG, DEFAULT_SYS_CFG, DEFAULT_TMC_TOPICS, IMG_HOSTS, KB_TYPE_LABEL, MIME, OPEN_WRITE_PATHS, PAGES, PORT, PUBLIC_DIR, RATE_TTL_MS, RATE_WINDOW_MS, ROOT, SNAP_DIR, aiAllowedPlatforms, aiChatHandler, all, allowedPlatforms, applyCORS, audit, auth, autoReply, baseUrl, bridgeOutbox, bridgeState, buckets, callbackUrl, canManageStorePlatform, canWrite, chatCompletions, connectors, convView, dbm, decodeTextFile, deriveShipping, feedConversations, flowEngine, fs, get, getSetting, http, inbox, inboxViewFor, lastSweep, learnItemKnowledge, llm, loadConversations, loadEnv, loadTickets, logFatal, msgView, notifyPush, nowHM, nowISO, orderTimeline, originAllowed, parseMultipart, parsePayload, path, permsFromBody, platformOf, platforms, platformsLib, poller, previewHtml, productImage, rag, rateLimited, readBody, readBuffer, relTime, route, routes, rtfToText, rulesOf, run, safeJSON, scopeWhere, scopedStoreIds, secret, seed, sendJSON, serveFile, server, setSetting, storeAuth, storeOf, storeStats, storeWithIntegration, streamToCapture, sync, tools, uid } = require('../lib/route-context');

route('POST', '/api/knowledge', async (c) => {
  const q = String(c.body.q || '').trim();
  const a = String(c.body.a || '').trim();
  if (!q || !a) return sendJSON(c.res, 400, { error: '问题与答案都要填写' });
  const id = uid('kb');
  run('INSERT INTO knowledge (id,tenant_id,q,a,material_id,created_at) VALUES (?,?,?,?,?,?)', id, c.tenant.id, q, a, String(c.body.materialId || ''), nowISO());
  return sendJSON(c.res, 200, { ok: true, item: { id, q, a, materialId: c.body.materialId || '' } });
});

route('DELETE', '/api/knowledge/:id', async (c) => {
  run('DELETE FROM knowledge WHERE id = ? AND tenant_id = ?', c.params.id, c.tenant.id);
  return sendJSON(c.res, 200, { ok: true });
});

route('POST', '/api/knowledge/upload', async (c) => {
  const title = String(c.body.title || '').trim();
  const content = String(c.body.content || '');
  if (!title) return sendJSON(c.res, 400, { error: '请填写文档标题' });
  if (!content.trim()) return sendJSON(c.res, 400, { error: '文档内容不能为空' });
  const platform = String(c.body.platform || '');
  // 子账号只能给被授权的平台入库
  const allowed = aiAllowedPlatforms(c);
  if (platform && allowed.length && !allowed.includes(platformsLib.normalize(platform) || platform)) {
    return sendJSON(c.res, 403, { error: '该平台未授权，无法入库知识' });
  }
  const r = await rag.ingest(c.tenant.id, { title, content, platform, sourceType: c.body.sourceType || 'text' });
  audit(c.tenant.id, c.user, '知识库入库', `${title}（${r.chunkCount} 片段）`, c.ip);
  return sendJSON(c.res, 200, { ok: true, doc: r });
});

route('POST', '/api/knowledge/query', async (c) => {
  const q = String(c.body.q || '').trim();
  if (!q) return sendJSON(c.res, 400, { error: '请输入检索问题' });
  const allowed = aiAllowedPlatforms(c);
  const r = await rag.search(c.tenant.id, q, allowed, Number(c.body.topK) || 4);
  return sendJSON(c.res, 200, { ok: true, hits: r.chunks, provider: r.provider, context: rag.buildContext(r.chunks) });
});

route('GET', '/api/knowledge/docs', async (c) => {
  const rows = all('SELECT id,title,platform,source_type,chunk_count,created_at FROM knowledge_doc WHERE tenant_id = ? ORDER BY created_at DESC', c.tenant.id);
  return sendJSON(c.res, 200, {
    docs: rows,
    stats: rag.stats(c.tenant.id),
  });
});

route('POST', '/api/knowledge/reindex', async (c) => {
  const cfg = rag.embeddingConfig();
  const r = await rag.reindex(c.tenant.id);
  audit(c.tenant.id, c.user, '重建知识向量', `${r.rebuilt} 片段 → ${r.provider}/${r.dim}`, c.ip);
  return sendJSON(c.res, 200, { ok: true, ...r, currentProvider: cfg.provider });
});

route('DELETE', '/api/knowledge/doc/:id', async (c) => {
  const doc = get('SELECT id FROM knowledge_doc WHERE id = ? AND tenant_id = ?', c.params.id, c.tenant.id);
  if (!doc) return sendJSON(c.res, 404, { error: '文档不存在' });
  run('DELETE FROM knowledge_chunk WHERE doc_id = ? AND tenant_id = ?', c.params.id, c.tenant.id);
  run('DELETE FROM knowledge_doc WHERE id = ? AND tenant_id = ?', c.params.id, c.tenant.id);
  audit(c.tenant.id, c.user, '删除知识文档', c.params.id, c.ip);
  return sendJSON(c.res, 200, { ok: true });
});
