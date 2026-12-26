'use strict';
/**
 * 路由模块（P1-⑥ 按域拆分，自动生成）：orders
 * 依赖从 lib/route-context 注入，路由函数体与拆分前完全一致。
 */
const { ALLOWED_ORIGINS, CARRIERS, CARRIER_PREFIX, DEFAULT_STORE_CFG, DEFAULT_SYS_CFG, DEFAULT_TMC_TOPICS, IMG_HOSTS, KB_TYPE_LABEL, MIME, OPEN_WRITE_PATHS, PAGES, PORT, PUBLIC_DIR, RATE_TTL_MS, RATE_WINDOW_MS, ROOT, SNAP_DIR, aiAllowedPlatforms, aiChatHandler, all, allowedPlatforms, applyCORS, audit, auth, autoReply, baseUrl, bridgeOutbox, bridgeState, buckets, callbackUrl, canManageStorePlatform, canWrite, chatCompletions, connectors, convView, dbm, decodeTextFile, deriveShipping, feedConversations, flowEngine, fs, get, getSetting, http, inbox, inboxViewFor, lastSweep, learnItemKnowledge, llm, loadConversations, loadEnv, loadTickets, logFatal, msgView, notifyPush, nowHM, nowISO, orderTimeline, originAllowed, parseMultipart, parsePayload, path, permsFromBody, platformOf, platforms, platformsLib, poller, previewHtml, productImage, rag, rateLimited, readBody, readBuffer, relTime, route, routes, rtfToText, rulesOf, run, safeJSON, scopeWhere, scopedStoreIds, secret, seed, sendJSON, serveFile, server, setSetting, storeAuth, storeOf, storeStats, storeWithIntegration, streamToCapture, sync, tools, uid } = require('../lib/route-context');

route('GET', '/api/orders/:no', async (c) => {
  const no = String(c.params.no || '');
  const sw = scopeWhere(scopedStoreIds(c.user),'store_id');
  const conv = get('SELECT * FROM conversations WHERE tenant_id = ? AND order_no = ?' + sw.sql, c.tenant.id, no,...sw.params);
  if (!conv) return sendJSON(c.res, 404, { error: '订单不存在（可先在店铺工作区同步数据）' });
  const shopOrder = get('SELECT * FROM shop_orders WHERE tenant_id = ? AND tid = ? AND store_id=?', c.tenant.id, no,conv.store_id);
  const store = get('SELECT id,name,platform,short,color FROM stores WHERE id = ?', conv.store_id);
  const demo = process.env.NODE_ENV !== 'production' && !conv.channel && !shopOrder;
  const ship = demo ? deriveShipping(no) : { carrier:'',tracking:'' };
  const status = shopOrder?.status || conv.order_status || (demo ? '待发货' : '待核实');
  return sendJSON(c.res, 200, {
    order: {
      no,
      product: conv.order_product || shopOrder?.title || '商品',
      amount: conv.order_amount || shopOrder?.payment || shopOrder?.total_fee || '0.00',
      status,
      customer: conv.customer,
      store: store ? { id: store.id, name: store.name, platform: store.platform, color: store.color } : null,
      image: productImage(conv.order_product || ''),
      carrier: ship.carrier,
      tracking: ship.tracking,
      payTime: shopOrder?.pay_time || '',
      createdAt: conv.created_at || shopOrder?.created || '',
      receiver: shopOrder?.receiver || '',
      timeline: demo ? orderTimeline(status, conv.created_at) : [],
    },
  });
});
