'use strict';
/**
 * 路由模块（P1-⑥ 按域拆分，自动生成）：shop-items
 * 依赖从 lib/route-context 注入，路由函数体与拆分前完全一致。
 */
const { ALLOWED_ORIGINS, CARRIERS, CARRIER_PREFIX, DEFAULT_STORE_CFG, DEFAULT_SYS_CFG, DEFAULT_TMC_TOPICS, IMG_HOSTS, KB_TYPE_LABEL, MIME, OPEN_WRITE_PATHS, PAGES, PORT, PUBLIC_DIR, RATE_TTL_MS, RATE_WINDOW_MS, ROOT, SNAP_DIR, aiAllowedPlatforms, aiChatHandler, all, allowedPlatforms, applyCORS, audit, auth, autoReply, baseUrl, bridgeOutbox, bridgeState, buckets, callbackUrl, canManageStorePlatform, canWrite, chatCompletions, connectors, convView, dbm, decodeTextFile, deriveShipping, feedConversations, flowEngine, fs, get, getSetting, http, inbox, inboxViewFor, lastSweep, learnItemKnowledge, llm, loadConversations, loadEnv, loadTickets, logFatal, msgView, notifyPush, nowHM, nowISO, orderTimeline, originAllowed, parseMultipart, parsePayload, path, permsFromBody, platformOf, platforms, platformsLib, poller, previewHtml, productImage, rag, rateLimited, readBody, readBuffer, relTime, route, routes, rtfToText, rulesOf, run, safeJSON, scopeWhere, scopedStoreIds, secret, seed, sendJSON, serveFile, server, setSetting, storeAuth, storeOf, storeStats, storeWithIntegration, streamToCapture, sync, tools, uid } = require('../lib/route-context');

route('DELETE', '/api/shop-items/:numIid', async (c) => {
  if (c.user.role !== 'admin') return sendJSON(c.res, 403, { error: '仅管理员可删除商品' });
  const row = get('SELECT * FROM shop_items WHERE num_iid = ? AND tenant_id = ?', c.params.numIid, c.tenant.id);
  if (!row) return sendJSON(c.res, 404, { error: '商品不存在' });
  run('DELETE FROM shop_items WHERE num_iid = ? AND tenant_id = ?', c.params.numIid, c.tenant.id);
  run("DELETE FROM store_knowledge WHERE tenant_id = ? AND store_id = ? AND product_id = ? AND type = 'product'",
    c.tenant.id, row.store_id, c.params.numIid);
  audit(c.tenant.id, c.user, '删除商品', row.title, c.ip);
  return sendJSON(c.res, 200, { ok: true });
});

route('POST', '/api/shop-items/:numIid/learn', async (c) => {
  const row = get('SELECT * FROM shop_items WHERE num_iid = ? AND tenant_id = ?', c.params.numIid, c.tenant.id);
  if (!row) return sendJSON(c.res, 404, { error: '商品不存在' });
  const n = learnItemKnowledge(c.tenant.id, row.store_id, row);
  audit(c.tenant.id, c.user, 'AI 学习商品', row.title, c.ip);
  return sendJSON(c.res, 200, { ok: true, learned: n, message: n ? `已从商品资料里提炼 ${n} 条知识` : '商品资料为空，没什么可学的' });
});

route('PUT', '/api/shop-items/:numIid', async (c) => {
  const row = get('SELECT * FROM shop_items WHERE num_iid = ? AND tenant_id = ?', c.params.numIid, c.tenant.id);
  if (!row) return sendJSON(c.res, 404, { error: '商品不存在' });
  const b = c.body || {};
  const sets = [];
  const args = [];
  if (b.title !== undefined) { sets.push('title = ?'); args.push(String(b.title).slice(0, 500)); }
  if (b.description !== undefined) { sets.push('description = ?'); args.push(String(b.description)); }
  if (b.specs !== undefined) { sets.push('specs = ?'); args.push(String(b.specs)); }
  if (b.attrs !== undefined) { sets.push('attrs = ?'); args.push(String(b.attrs)); }
  if (!sets.length) return sendJSON(c.res, 400, { error: '没有需要更新的字段' });
  args.push(c.params.numIid, c.tenant.id);
  run(`UPDATE shop_items SET ${sets.join(', ')} WHERE num_iid = ? AND tenant_id = ?`, ...args);

  /* 默认保存后让 AI 重新学习（前端可传 learn:false 关闭） */
  let learned = 0;
  if (b.learn !== false) {
    const fresh = get('SELECT * FROM shop_items WHERE num_iid = ? AND tenant_id = ?', c.params.numIid, c.tenant.id);
    learned = learnItemKnowledge(c.tenant.id, fresh.store_id, fresh);
  }

  audit(c.tenant.id, c.user, '编辑商品参数', c.params.numIid, c.ip);
  return sendJSON(c.res, 200, { ok: true, learned });
});
