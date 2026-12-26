'use strict';

const { uid, get } = require('./db');
const { readBuffer, sendJSON } = require('./http-helpers');
const { limited } = require('./shared-session');
const sharp = require('sharp');
const MB = 1024 * 1024;
let processing = 0;

// 只接受单帧图片。解码后重编码，丢弃文件名、EXIF、定位信息和尾部数据。
async function accept(c, store) {
  const fail = (status,error) => { c.req.resume(); sendJSON(c.res,status,{error}); return null; };
  const type = c.req.headers['content-type'];
  if (!['image/jpeg','image/png','image/webp'].includes(type)) return fail(415,'仅支持 JPG、PNG 和 WebP 图片');
  const size = Number(c.req.headers['content-length']);
  if (!Number.isInteger(size) || size < 1 || size > 5*MB) return fail(413,'图片上限为 5 MB');
  const key = c.user ? 'staff:' + c.user.id : 'buyer:' + c.ip;
  if (await limited('image:'+store.id+':'+key, c.user ? 30 : 6) ||
      await limited('image:store:'+store.id, 120) || processing >= 3) {
    return fail(429,'图片发送过于频繁，请稍后重试');
  }
  processing++;
  try {
    const raw = await readBuffer(c.req,5*MB);
    const source = sharp(raw,{ limitInputPixels:20000000, failOn:'warning' });
    const meta = await source.metadata();
    if ('image/'+meta.format !== type || (meta.pages || 1) !== 1) return fail(415,'请上传格式匹配的静态图片');
    const output = await source.autoOrient().resize({width:1920,height:1920,fit:'inside',withoutEnlargement:true})
      .webp({quality:82}).toBuffer();
    if (output.length > MB) return fail(413,'图片细节过多，请压缩后重试');
    return { id:uid('pic'),bytes:output.length,base64:output.toString('base64') };
  } catch { return fail(415,'图片损坏或超过 2000 万像素'); }
  finally { processing--; }
}

function show(c,conv) {
  const pic = conv && conv.channel === 'consult' && get(
    'SELECT content FROM chat_images WHERE id=? AND conv_id=? AND tenant_id=? AND store_id=?',
    c.params.pic,conv.id,conv.tenant_id,conv.store_id);
  if (!pic) return sendJSON(c.res,404,{error:'图片不可用'});
  const bytes = Buffer.from(pic.content,'base64');
  c.res.writeHead(200,{'Content-Type':'image/webp','Content-Length':bytes.length,
    'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff',
    'Cross-Origin-Resource-Policy':'same-origin','Content-Security-Policy':"default-src 'none'; sandbox"});
  c.res.end(bytes);
}

function capacity(storeId, tenantId, bytes) {
  const quota = Number(process.env.CHAT_IMAGE_QUOTA_MB || 1024) * MB;
  return [`SELECT id FROM stores WHERE id=? AND tenant_id=? AND status='active'
           AND (SELECT COALESCE(SUM(byte_count),0) FROM chat_images WHERE store_id=? AND tenant_id=?) <= ?`,
    storeId,tenantId,storeId,tenantId,quota-bytes];
}
module.exports = { accept, show, capacity };
