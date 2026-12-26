'use strict';
/**
 * 路由模块（P1-⑥ 按域拆分，自动生成）：knowledge
 * 依赖从 lib/route-context 注入，路由函数体与拆分前完全一致。
 */
const { ALLOWED_ORIGINS, CARRIERS, CARRIER_PREFIX, DEFAULT_STORE_CFG, DEFAULT_SYS_CFG, DEFAULT_TMC_TOPICS, IMG_HOSTS, KB_TYPE_LABEL, MIME, OPEN_WRITE_PATHS, PAGES, PORT, PUBLIC_DIR, RATE_TTL_MS, RATE_WINDOW_MS, ROOT, SNAP_DIR, aiAllowedPlatforms, aiChatHandler, all, allowedPlatforms, applyCORS, audit, auth, autoReply, baseUrl, bridgeOutbox, bridgeState, buckets, callbackUrl, canManageStorePlatform, canWrite, chatCompletions, connectors, convView, dbm, decodeTextFile, deriveShipping, feedConversations, flowEngine, fs, get, getSetting, http, inbox, inboxViewFor, lastSweep, learnItemKnowledge, llm, loadConversations, loadEnv, loadTickets, logFatal, msgView, notifyPush, nowHM, nowISO, orderTimeline, originAllowed, parseMultipart, parsePayload, path, permsFromBody, platformOf, platforms, platformsLib, poller, previewHtml, productImage, rag, rateLimited, readBody, readBuffer, relTime, route, routes, rtfToText, rulesOf, run, safeJSON, scopeWhere, scopedStoreIds, secret, seed, sendJSON, serveFile, server, setSetting, storeAuth, storeOf, storeStats, storeWithIntegration, streamToCapture, sync, tools, uid } = require('../lib/route-context');

function readable(c, platform) {
  return !platform || c.user.role === 'admin' || aiAllowedPlatforms(c).includes(platformsLib.normalize(platform));
}
async function saveFaq(c) {
  const t = c.tenant.id;
  const id = c.params.id || uid('kb');
  const q = String(c.body.q || '').trim(), a = String(c.body.a || '').trim();
  const materialId = String(c.body.materialId || '');
  if (!q || !a || q.length > 500 || a.length > 12000) return sendJSON(c.res, 400, { error: '问题和答案必填，问题最多 500 字，答案最多 12000 字' });
  if (materialId && !get('SELECT id FROM materials WHERE id=? AND tenant_id=?',materialId,t)) return sendJSON(c.res,404,{error:'素材不存在'});
  if (c.params.id && !get('SELECT id FROM knowledge WHERE id=? AND tenant_id=?',id,t)) return sendJSON(c.res,404,{error:'知识不存在'});
  const op = c.params.id ? ['UPDATE knowledge SET q=?,a=?,material_id=? WHERE id=? AND tenant_id=?',q,a,materialId,id,t]
    : ['INSERT INTO knowledge (id,tenant_id,q,a,material_id,created_at) VALUES (?,?,?,?,?,?)',id,t,q,a,materialId,nowISO()];
  await rag.indexFaq(t,id,q,a,[op]);
  audit(t,c.user,'保存知识',id,c.ip);
  sendJSON(c.res, 200, { ok: true, item: { id, q, a, materialId } });
}
route('POST', '/api/knowledge', saveFaq);
route('PUT', '/api/knowledge/:id', saveFaq);
route('DELETE', '/api/knowledge/:id', c => {
  const t = c.tenant.id, doc = 'faq_' + c.params.id;
  dbm.transaction([
    ['DELETE FROM knowledge WHERE id=? AND tenant_id=?',c.params.id,t],
    ['DELETE FROM knowledge_chunk WHERE doc_id=? AND tenant_id=?',doc,t],
    ['DELETE FROM knowledge_doc WHERE id=? AND tenant_id=?',doc,t],
  ]);
  sendJSON(c.res,200,{ok:true});
});

function documentFor(c) {
  const doc = get('SELECT * FROM knowledge_doc WHERE id=? AND tenant_id=?',c.params.id,c.tenant.id);
  if (!doc || doc.id.startsWith('faq_') || !readable(c, doc.platform)) return null;
  return doc;
}
route('GET','/api/knowledge/doc/:id', c => {
  const doc = documentFor(c);
  if (!doc) return sendJSON(c.res,404,{error:'文档不存在或无权访问'});
  let content = doc.source_text;
  if (!content) {
    const parts = all('SELECT content,metadata FROM knowledge_chunk WHERE doc_id=? AND tenant_id=?',doc.id,c.tenant.id);
    content = parts.sort((a,b)=>safeJSON(a.metadata,{}).index - safeJSON(b.metadata,{}).index).map(r=>r.content).join('\n');
  }
  sendJSON(c.res,200,{id:doc.id, platform:doc.platform, title:doc.title, sourceType:doc.source_type,content, reconstructed:!doc.source_text});
});
route('PUT','/api/knowledge/doc/:id', saveDoc);
route('POST','/api/knowledge/upload', saveDoc);
async function saveDoc(c) {
  if (c.params.id && !documentFor(c)) return sendJSON(c.res,404,{error:'文档不存在或无权访问'});
  const title = String(c.body.title || '').trim(), content = String(c.body.content || '');
  const platform = String(c.body.platform || '').trim();
  if (!title || !content.trim() || title.length>255 || content.length>120000) return sendJSON(c.res,400,{error:'请填写标题和文档内容，正文最多 12 万字'});
  if (!readable(c, platform)) return sendJSON(c.res,403,{error:'该平台未授权'});
  const r = await rag.ingest(c.tenant.id,{ id:c.params.id,title,content,platform,sourceType:c.body.sourceType || 'text' });
  audit(c.tenant.id,c.user,'更新知识文档',r.id,c.ip);
  sendJSON(c.res,200,{ok:true,doc:r});
}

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
    docs: rows.filter(d => readable(c,d.platform) && !d.id.startsWith('faq_')),
    stats: { ...rag.stats(c.tenant.id),
      docs: rows.filter(d=>readable(c,d.platform)).length,
      chunks: rows.filter(d=>readable(c,d.platform)).reduce((n,d)=>n+Number(d.chunk_count),0),
      platforms: [...new Set(rows.filter(d=>readable(c,d.platform)).map(d=>d.platform).filter(Boolean))] },
  });
});

route('POST', '/api/knowledge/reindex', async (c) => {
  const cfg = rag.embeddingConfig();
  const r = await rag.reindex(c.tenant.id);
  audit(c.tenant.id, c.user, '重建知识向量', `${r.rebuilt} 片段 → ${r.provider}/${r.dim}`, c.ip);
  return sendJSON(c.res, 200, { ok: true, ...r, currentProvider: cfg.provider });
});

route('DELETE', '/api/knowledge/doc/:id', async (c) => {
  const doc = documentFor(c);
  if (!doc) return sendJSON(c.res, 404, { error: '文档不存在' });
  dbm.transaction([
    ['DELETE FROM knowledge_chunk WHERE doc_id=? AND tenant_id=?',doc.id,c.tenant.id],
    ['DELETE FROM knowledge_doc WHERE id=? AND tenant_id=?',doc.id,c.tenant.id],
  ]);
  audit(c.tenant.id, c.user, '删除知识文档', c.params.id, c.ip);
  return sendJSON(c.res, 200, { ok: true });
});
