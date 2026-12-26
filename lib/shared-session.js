'use strict';
const crypto = require('node:crypto');
const enabled = Boolean(process.env.REDIS_URL);
const prefix = process.env.REDIS_PREFIX || 'xiaoman:';
let client;
let connecting;
async function connection() {
  if (client?.isReady) return client;
  if (!connecting) {
    client = require('redis').createClient({ url: process.env.REDIS_URL, disableOfflineQueue: true,
      socket: { connectTimeout: 2500, reconnectStrategy: false } });
    client.on('error', () => console.warn('[redis] 会话存储暂不可用'));
    connecting = client.connect().finally(() => { connecting = null; });
  }
  await connecting;
  return client;
}
async function redis(action) {
  try { return await action(await connection()); }
  catch {
    const error = new Error('会话服务不可用');
    error.status = 503;
    throw error;
  }
}
const key = token => prefix + 'sid:' + crypto.createHash('sha256').update(token).digest('hex');
async function limited(name, max) {
  if (!enabled) return require('./http-helpers').rateLimited(name,max);
  const id = prefix + 'limit:' + Math.floor(Date.now()/60000) + ':' + name;
  const [n] = await redis(c => c.multi().incr(id).expire(id,120).exec());
  return n > max;
}
module.exports = {
  enabled, limited,
  put: (token, value, ttl) => redis(c => c.set(key(token), JSON.stringify(value), { EX: ttl })),
  read: token => redis(c => c.get(key(token))).then(value => value && JSON.parse(value)),
  remove: token => redis(c => c.del(key(token))),
  check: () => enabled ? redis(c => c.ping()) : true,
  close() { if (client?.isOpen) client.destroy(); },
};
