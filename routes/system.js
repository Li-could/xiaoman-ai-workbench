'use strict';
/**
 * 路由模块（P1-⑥ 按域拆分，自动生成）：system
 * 依赖从 lib/route-context 注入，路由函数体与拆分前完全一致。
 */
const { ALLOWED_ORIGINS, CARRIERS, CARRIER_PREFIX, DEFAULT_STORE_CFG, DEFAULT_SYS_CFG, DEFAULT_TMC_TOPICS, IMG_HOSTS, KB_TYPE_LABEL, MIME, OPEN_WRITE_PATHS, PAGES, PORT, PUBLIC_DIR, RATE_TTL_MS, RATE_WINDOW_MS, ROOT, SNAP_DIR, aiAllowedPlatforms, aiChatHandler, all, allowedPlatforms, applyCORS, audit, auth, autoReply, baseUrl, bridgeOutbox, bridgeState, buckets, callbackUrl, canManageStorePlatform, canWrite, chatCompletions, connectors, convView, dbm, decodeTextFile, deriveShipping, feedConversations, getAsync, flowEngine, fs, get, getSetting, http, inbox, inboxViewFor, learnItemKnowledge, llm, loadConversations, loadEnv, loadTickets, logFatal, msgView, notifyPush, nowHM, nowISO, orderTimeline, originAllowed, parseMultipart, parsePayload, path, permsFromBody, platformOf, platforms, platformsLib, poller, previewHtml, productImage, rag, rateLimited, readBody, readBuffer, relTime, route, routes, rtfToText, rulesOf, run, safeJSON, scopeWhere, scopedStoreIds, secret, seed, sendJSON, serveFile, server, setSetting, storeAuth, storeOf, storeStats, storeWithIntegration, streamToCapture, sync, tools, uid } = require('../lib/route-context');

/* 负载均衡/容器就绪探针：免鉴权，只暴露运行状态，不泄露业务数据 */
route('GET', '/api/health', async (c) => {
  let dbOk = true;
  try { await getAsync('SELECT 1 AS ok'); await require('../lib/shared-session').check(); } catch (e) { dbOk = false; }
  sendJSON(c.res, dbOk ? 200 : 503, {
    ok: dbOk,
    driver: dbm.driver,
    uptime: Math.round(process.uptime()),
    sessionStore: require('../lib/shared-session').enabled ? 'redis' : 'sql',
  });
}, { auth: 'none' });

route('GET', '/api/system/settings', async (c) => {
  const saved = getSetting(c.tenant.id, 'system', {});
  return sendJSON(c.res, 200, {
    settings: { ...DEFAULT_SYS_CFG, ...saved },
    runtime: {
      db: dbm.label,
      driver: dbm.driver,
      node: process.version,
      uptime: Math.round(process.uptime()),
      tmc_poll: process.env.TMC_POLL_MS || '60000',
      base_url: String(process.env.PUBLIC_BASE_URL || '').trim() || baseUrl(c),
    },
  });
});

route('PUT', '/api/system/settings', async (c) => {
  const saved = getSetting(c.tenant.id, 'system', {});
  const next = { ...DEFAULT_SYS_CFG, ...saved, ...(c.body || {}) };
  const clean = {};
  for (const k of Object.keys(DEFAULT_SYS_CFG)) {
    if (next[k] !== undefined) clean[k] = next[k];
  }
  setSetting(c.tenant.id, 'system', clean);
  audit(c.tenant.id, c.user, '更新系统设置', 'logLevel=' + clean.logLevel, c.ip);
  return sendJSON(c.res, 200, { ok: true, settings: clean });
});

route('POST', '/api/system/clear-cache', async (c) => {
  const cutoff = new Date(Date.now() - 7 * 86400000).toISOString();
  const before = get('SELECT COUNT(*) AS n FROM connector_logs WHERE tenant_id = ?', c.tenant.id).n;
  run('DELETE FROM connector_logs WHERE tenant_id = ? AND created_at < ?', c.tenant.id, cutoff);
  const after = get('SELECT COUNT(*) AS n FROM connector_logs WHERE tenant_id = ?', c.tenant.id).n;
  const ntf = get('SELECT COUNT(*) AS n FROM notifications WHERE tenant_id = ? AND `read` = 1', c.tenant.id).n;
  run('DELETE FROM notifications WHERE tenant_id = ? AND `read` = 1', c.tenant.id);
  audit(c.tenant.id, c.user, '清理缓存', `日志 ${before - after} 条 / 通知 ${ntf} 条`, c.ip);
  return sendJSON(c.res, 200, {
    ok: true,
    cleared_logs: before - after,
    cleared_notices: ntf,
    kept_logs: after,
  });
});
