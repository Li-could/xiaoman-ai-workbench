'use strict';
/**
 * 路由模块（P1-⑥ 按域拆分，自动生成）：flows
 * 依赖从 lib/route-context 注入，路由函数体与拆分前完全一致。
 */
const { ALLOWED_ORIGINS, CARRIERS, CARRIER_PREFIX, DEFAULT_STORE_CFG, DEFAULT_SYS_CFG, DEFAULT_TMC_TOPICS, IMG_HOSTS, KB_TYPE_LABEL, MIME, OPEN_WRITE_PATHS, PAGES, PORT, PUBLIC_DIR, RATE_TTL_MS, RATE_WINDOW_MS, ROOT, SNAP_DIR, aiAllowedPlatforms, aiChatHandler, all, allowedPlatforms, applyCORS, audit, auth, autoReply, baseUrl, bridgeOutbox, bridgeState, buckets, callbackUrl, canManageStorePlatform, canWrite, chatCompletions, connectors, convView, dbm, decodeTextFile, deriveShipping, feedConversations, flowEngine, fs, get, getSetting, http, inbox, inboxViewFor, lastSweep, learnItemKnowledge, llm, loadConversations, loadEnv, loadTickets, logFatal, msgView, notifyPush, nowHM, nowISO, orderTimeline, originAllowed, parseMultipart, parsePayload, path, permsFromBody, platformOf, platforms, platformsLib, poller, previewHtml, productImage, rag, rateLimited, readBody, readBuffer, relTime, route, routes, rtfToText, rulesOf, run, safeJSON, scopeWhere, scopedStoreIds, secret, seed, sendJSON, serveFile, server, setSetting, storeAuth, storeOf, storeStats, storeWithIntegration, streamToCapture, sync, tools, uid } = require('../lib/route-context');

route('GET', '/api/flows', async (c) => {
  const items = all('SELECT * FROM agent_flows WHERE tenant_id = ? ORDER BY sort ASC, rowid ASC', c.tenant.id)
    .map((f) => {
      const last = get('SELECT created_at, intent FROM flow_runs WHERE flow_id = ? ORDER BY id DESC LIMIT 1', f.id);
      return {
        id: f.id, name: f.name, description: f.description,
        triggerType: f.trigger_type, triggerDesc: f.trigger_desc,
        steps: safeJSON(f.steps, []), enabled: !!f.enabled,
        runs: f.runs, successRate: f.success_rate,
        lastRunAt: last ? last.created_at : null,
        lastIntent: last ? last.intent : null,
      };
    });
  return sendJSON(c.res, 200, { items });
});

route('GET', '/api/flows/:id/runs', async (c) => {
  const row = get('SELECT id FROM agent_flows WHERE id = ? AND tenant_id = ?', c.params.id, c.tenant.id);
  if (!row) return sendJSON(c.res, 404, { error: '工作流不存在' });
  const sw = scopeWhere(scopedStoreIds(c.user),'cv.store_id');
  const items = all(
    'SELECT f.id,f.conv_id,f.customer,f.intent,f.trigger_text,f.reply,f.created_at FROM flow_runs f JOIN conversations cv ON cv.id=f.conv_id AND cv.tenant_id=f.tenant_id WHERE f.flow_id=? AND f.tenant_id=?' + sw.sql + ' ORDER BY f.id DESC LIMIT 20',
    row.id, c.tenant.id, ...sw.params
  );
  return sendJSON(c.res, 200, { items });
});

route('POST', '/api/flows/:id/toggle', async (c) => {
  const row = get('SELECT * FROM agent_flows WHERE id = ? AND tenant_id = ?', c.params.id, c.tenant.id);
  if (!row) return sendJSON(c.res, 404, { error: '工作流不存在' });
  const next = row.enabled ? 0 : 1;
  run('UPDATE agent_flows SET enabled = ? WHERE id = ?', next, row.id);
  audit(c.tenant.id, c.user, next ? '启用工作流' : '停用工作流', row.name, c.ip);
  return sendJSON(c.res, 200, { ok: true, enabled: !!next });
});
