'use strict';
// 只向部署者显式登记的店铺地址投递，地址和密钥均不由买家或请求体决定。
const { createHmac } = require('node:crypto');
const { get, all, run, nowISO } = require('./db');

function destinations(raw = process.env.REPLY_WEBHOOKS) {
  const entries = JSON.parse(raw || '{}');
  const out = new Map();
  for (const [storeId, config] of Object.entries(entries)) {
    const url = new URL(config.url);
    const local = process.env.NODE_ENV !== 'production' && url.protocol === 'http:' && url.hostname === '127.0.0.1';
    if ((!local && url.protocol !== 'https:') || url.username || url.password ||
        typeof config.secret !== 'string' || config.secret.length < 32) {
      throw new Error('请检查 REPLY_WEBHOOKS 的 HTTPS 地址及签名密钥（至少 32 位）');
    }
    out.set(storeId, { url, secret: config.secret });
  }
  return out;
}
const targets = destinations();
let running = false;

async function drain(now = Date.now()) {
  if (running || !targets.size) return;
  running = true;
  try {
    for (const [storeId, config] of targets) {
      const rows = all(`SELECT m.*,c.visitor_id FROM messages m JOIN conversations c ON c.id=m.conv_id AND c.tenant_id=m.tenant_id
        WHERE c.store_id=? AND c.channel='webhook' AND EXISTS (SELECT 1 FROM stores s WHERE s.id=c.store_id AND s.tenant_id=c.tenant_id AND s.status='active') AND m.delivery IN ('pending','sending') AND m.next_try<=?
        AND NOT EXISTS (SELECT 1 FROM messages p WHERE p.conv_id=m.conv_id AND p.id<m.id AND p.delivery IN ('pending','sending'))
        ORDER BY m.id LIMIT 10`, storeId, now);
      await Promise.all(rows.map(async row => {
        const claim = run(`UPDATE messages SET delivery='sending',attempts=attempts+1,next_try=?
          WHERE id=? AND attempts=? AND delivery IN ('pending','sending') AND next_try<=?`,
          Date.now()+30000, row.id, row.attempts, now);
        if (!claim.changes) return;
        const id = row.conv_id + ':' + row.id;
        const body = JSON.stringify({ id, storeId, visitor: row.visitor_id, convId: row.conv_id,
          role: row.role, text: row.text, kind: row.kind, createdAt: row.created_at });
        const timestamp = String(Date.now());
        const signature = createHmac('sha256', config.secret).update(timestamp + '.' + body).digest('hex');
        let ok = false;
        try {
          const response = await fetch(config.url, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(6000),
            headers: { 'Content-Type': 'application/json', 'Idempotency-Key': id,
              'X-XM-Timestamp': timestamp, 'X-XM-Signature': signature }, body });
          ok = response.ok;
          await response.body?.cancel();
        } catch { /* 超时和非 2xx 都要重试，接收方按稳定 id 去重 */ }
        const state = ok ? 'sent' : row.attempts >= 4 ? 'failed' : 'pending';
        run("UPDATE messages SET delivery=?,next_try=? WHERE id=? AND delivery='sending' AND attempts=?",
          state, Date.now() + 5000 * 2 ** row.attempts, row.id, row.attempts+1);
        run('UPDATE conversations SET updated_at=? WHERE id=? AND tenant_id=?', nowISO(), row.conv_id, row.tenant_id);
      }));
    }
  } finally { running = false; }
}

function start() {
  if (!targets.size) return;
  const timer = setInterval(() => drain().catch(() => console.error('回复回传轮询失败')), 2000);
  timer.unref();
  return timer;
}
module.exports = { drain, start, destinations, configured: id => targets.has(id) };
