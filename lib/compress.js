'use strict';
/**
 * 响应压缩（生产性能 P1）：gzip / Brotli 透明压缩。
 *
 * 原理：在请求入口包装 res，拦截 writeHead/write/end。
 * - 只对文本类 Content-Type（text/*、application/json、image/svg+xml）缓冲压缩；
 * - SSE（text/event-stream）、图片/视频/二进制、204/304、HEAD 一律直通；
 * - 缓冲超过 16MB 自动降级为不压缩原样输出（不会截断响应）；
 * - 小于 512B 的响应不值得压缩（CPU 换不来带宽），原样输出。
 *
 * 对路由完全透明：业务代码照常 res.writeHead + res.write + res.end。
 */
const zlib = require('zlib');

const COMPRESSIBLE = /^(text\/(?!event-stream)|application\/(json|javascript)|image\/svg)/i;
const MAX_BUFFER = 16 * 1024 * 1024;
const MIN_SIZE = 512;

function negotiate(req) {
  const ae = String(req.headers['accept-encoding'] || '');
  /* Brotli 质量 4 的速度/压缩比均衡，适合动态 JSON；静态文本 gzip 也够用 */
  if (/\bbr\b/i.test(ae)) return 'br';
  if (/\bgzip\b/i.test(ae)) return 'gzip';
  return null;
}

/* 从 writeHead 参数里找 headers 对象（兼容 statusMessage 重载） */
function findHeaders(args) {
  for (const a of args) if (a && typeof a === 'object') return a;
  return null;
}

function wrapResponse(req, res) {
  if (req.method === 'HEAD') return;
  const encoding = negotiate(req);
  if (!encoding) return;

  const _writeHead = res.writeHead.bind(res);
  const _write = res.write.bind(res);
  const _end = res.end.bind(res);

  let mode = 'pending';        // pending → buffer | passthrough
  let headArgs = null;
  let chunks = [];
  let bufferedBytes = 0;

  const flushRaw = (tail, cb, finish = true) => {
    _writeHead(...headArgs);
    for (const c of chunks) _write(c);
    chunks = [];
    mode = 'passthrough';
    if (tail && tail.length) _write(tail);
    if (finish) _end(cb);
  };

  res.writeHead = function (...args) {
    if (mode !== 'pending') return _writeHead(...args);
    const code = args[0];
    const headers = findHeaders(args);
    const ct = String(
      (headers && (headers['Content-Type'] || headers['content-type'])) ||
      res.getHeader('Content-Type') || ''
    );
    if (
      code === 204 || code === 304 ||
      !COMPRESSIBLE.test(ct) ||
      (headers && ('Content-Length' in headers || 'content-length' in headers)) ||
      res.getHeader('Content-Length') != null ||
      res.getHeader('Content-Encoding')
    ) {
      mode = 'passthrough';
      return _writeHead(...args);
    }
    mode = 'buffer';
    headArgs = args;
    return res;
  };

  res.write = function (chunk, enc, cb) {
    if (mode !== 'buffer') return _write(chunk, enc, cb);
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), typeof enc === 'string' ? enc : 'utf8');
    chunks.push(buf);
    bufferedBytes += buf.length;
    if (typeof enc === 'function') enc();
    if (typeof cb === 'function') cb();
    if (bufferedBytes > MAX_BUFFER) {
      /* 超大响应：降级不压缩，先把已缓冲的原样刷出去 */
      flushRaw(null, null, false);
    }
    return true;
  };

  res.end = function (chunk, enc, cb) {
    if (mode !== 'buffer') return _end(chunk, enc, cb);
    if (chunk != null && chunk !== '') {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), typeof enc === 'string' ? enc : 'utf8');
      chunks.push(buf);
      bufferedBytes += buf.length;
    }
    const body = Buffer.concat(chunks);
    /* 注意：chunks 必须留给 flushRaw 写出，不能在这里清空
       （否则 <512B 的小响应会把响应体丢成空——登录等接口直接挂） */
    if (bufferedBytes > MAX_BUFFER || body.length < MIN_SIZE) {
      flushRaw(null, cb);
      return res;
    }
    let out;
    try {
      out = encoding === 'br'
        ? zlib.brotliCompressSync(body, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 4 } })
        : zlib.gzipSync(body, { level: 6 });
    } catch (e) {
      flushRaw(null, cb);
      return res;
    }
    const headers = findHeaders(headArgs) || {};
    delete headers['Content-Length'];
    delete headers['content-length'];
    headers['Content-Encoding'] = encoding;
    headers['Content-Length'] = out.length;
    /* 已有 Vary: Origin 时追加 Accept-Encoding，避免缓存错配 */
    const vary = String(headers['Vary'] || res.getHeader('Vary') || '');
    headers['Vary'] = vary
      ? (vary.toLowerCase().includes('accept-encoding') ? vary : vary + ', Accept-Encoding')
      : 'Accept-Encoding';
    _writeHead(...headArgs);
    _end(out, cb);
    return res;
  };
}

module.exports = { wrapResponse };
