'use strict';
/**
 * HTTP 基础工具（P1-⑥ 从 server.js 下沉）：MIME、响应/请求体读取、
 * multipart 解析、CORS 白名单、Origin 校验、内存限流。
 * 本模块不依赖任何业务 lib，可独立测试。
 */
const fs = require('fs');
const path = require('path');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml', '.gif': 'image/gif', '.ico': 'image/x-icon',
  '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf',
  '.eot': 'application/vnd.ms-fontobject', '.otf': 'font/otf',
  '.map': 'application/json', '.webp': 'image/webp', '.wav': 'audio/wav',
  '.bmp': 'image/bmp', '.avif': 'image/avif',
  '.mp4': 'video/mp4', '.webm': 'video/webm', '.mov': 'video/quicktime',
  '.avi': 'video/x-msvideo', '.mkv': 'video/x-matroska', '.m4v': 'video/mp4',
  '.mp3': 'audio/mpeg', '.ogg': 'audio/ogg', '.m4a': 'audio/mp4',
  '.pdf': 'application/pdf', '.doc': 'application/msword',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xls': 'application/vnd.ms-excel',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.ppt': 'application/vnd.ms-powerpoint',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  '.txt': 'text/plain; charset=utf-8', '.csv': 'text/csv; charset=utf-8',
  '.zip': 'application/zip', '.rar': 'application/x-rar-compressed',
};

/* P0-③ 进程级异常兜底：未捕获异常/未处理 Promise 拒绝落盘，进程不退出。
   配合 PM2/systemd Restart=always 可实现崩溃自愈。 */
function logFatal(tag, err) {
  try {
    const dir = path.join(__dirname, '..', 'data');
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    const line = `[${new Date().toISOString()}] ${tag} ${(err && err.stack) || err}\n`;
    fs.appendFileSync(path.join(dir, 'runtime-errors.log'), line);
  } catch (e) { /* 日志失败不影响进程 */ }
  console.error('[FATAL]', tag, err);
}

/* P0-② CORS 白名单：只回显匹配的 Origin，不匹配的不输出任何 CORS 头。
   ALLOWED_ORIGINS 未配置时仅允许同源，不开放跨域（比原来的 '*' 安全）。 */
const ALLOWED_ORIGINS = String(process.env.ALLOWED_ORIGINS || '')
  .split(',').map((s) => s.trim()).filter(Boolean);
function applyCORS(req, res) {
  const origin = req.headers.origin || '';
  if (origin && ALLOWED_ORIGINS.indexOf(origin) >= 0) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Access-Control-Allow-Credentials', 'true');
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type,Authorization');
    return true;
  }
  return false;
}
/* 状态变更接口的来源校验：带 Origin/Referer 的请求必须与 Host 同源或在白名单内；
   无 Origin 的非浏览器客户端（如脚本用 Bearer token 调用）按惯例放行。 */
function originAllowed(req) {
  const origin = req.headers.origin;
  if (!origin) return true;
  if (ALLOWED_ORIGINS.indexOf(origin) >= 0) return true;
  const host = req.headers.host || '';
  const same = (u) => { try { return new URL(u).host === host; } catch (e) { return false; } };
  if (same(origin)) return true;
  const ref = req.headers.referer || req.headers.referrer || '';
  if (ref && same(ref)) return true;
  return false;
}

function sendJSON(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function readBody(req, limit = 1024 * 512) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) { reject(new Error('请求体过大')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

/* 读取原始二进制（供 multipart 文件上传，单独更高的上限） */
function readBuffer(req, limit = 256 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) { reject(new Error('文件过大（上限 256MB）')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

/* 极简但足够健壮的 multipart/form-data 解析（内存模式，适合中文件上传） */
function parseMultipart(buf, contentType) {
  const m = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(contentType || '');
  const result = { fields: {}, files: [] };
  if (!m) return result;
  const boundary = '--' + (m[1] || m[2]).trim();
  let pos = buf.indexOf(boundary);
  if (pos < 0) return result;
  pos += boundary.length;
  while (pos < buf.length) {
    if (buf[pos] === 0x0d && buf[pos + 1] === 0x0a) pos += 2;
    else if (buf[pos] === 0x0a) pos += 1;
    if (buf[pos] === 0x2d && buf[pos + 1] === 0x2d) break; // 结束边界 "--"
    const next = buf.indexOf(boundary, pos);
    if (next < 0) break;
    const part = buf.slice(pos, next);
    const he = part.indexOf('\r\n\r\n');
    if (he < 0) { pos = next + boundary.length; continue; }
    const headerLines = part.slice(0, he).toString('utf8').split('\r\n');
    let body = part.slice(he + 4);
    if (body.length >= 2 && body[body.length - 2] === 0x0d && body[body.length - 1] === 0x0a) {
      body = body.slice(0, body.length - 2);
    }
    let name = null, filename = null, ct = null;
    for (const line of headerLines) {
      const ci = line.indexOf(':');
      if (ci < 0) continue;
      const key = line.slice(0, ci).trim().toLowerCase();
      const val = line.slice(ci + 1).trim();
      if (key === 'content-disposition') {
        const nm = /name="([^"]*)"/i.exec(val);
        const fn = /filename="([^"]*)"/i.exec(val);
        if (nm) name = nm[1];
        if (fn) filename = fn[1];
      } else if (key === 'content-type') ct = val;
    }
    if (name == null) { pos = next + boundary.length; continue; }
    if (filename) {
      result.files.push({ name, filename, contentType: ct || 'application/octet-stream', data: body });
    } else {
      result.fields[name] = body.toString('utf8');
    }
    pos = next + boundary.length;
  }
  return result;
}

/* 限流：登录/注册 20 次/分钟；AI 60 次/分钟
   P1-⑦：每个 key 记录 lastSeen，定期 sweep 清理超过 TTL 未访问的桶，避免 Map 无限膨胀。 */
const buckets = new Map();
const RATE_WINDOW_MS = 60000;
const RATE_TTL_MS = 10 * 60 * 1000; // 10 分钟未再访问即回收
let lastSweep = Date.now();
function rateLimited(key, max) {
  const now = Date.now();
  const rec = buckets.get(key) || { count: 0, reset: now + RATE_WINDOW_MS, lastSeen: now };
  if (now > rec.reset) { rec.count = 0; rec.reset = now + RATE_WINDOW_MS; }
  rec.count++;
  rec.lastSeen = now;
  buckets.set(key, rec);
  /* 每 5 分钟做一次过期清理（摊到请求上，避免定时器常驻） */
  if (now - lastSweep > 5 * 60 * 1000) {
    lastSweep = now;
    for (const [k, v] of buckets) if (now - v.lastSeen > RATE_TTL_MS) buckets.delete(k);
  }
  return rec.count > max;
}

module.exports = {
  MIME, logFatal, ALLOWED_ORIGINS, applyCORS, originAllowed,
  sendJSON, readBody, readBuffer, parseMultipart,
  buckets, RATE_WINDOW_MS, RATE_TTL_MS, rateLimited,
  get lastSweep() { return lastSweep; },
};
