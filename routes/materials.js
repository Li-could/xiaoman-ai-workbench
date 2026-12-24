'use strict';
/**
 * 路由模块（P1-⑥ 按域拆分，自动生成）：materials
 * 依赖从 lib/route-context 注入，路由函数体与拆分前完全一致。
 */
const { ALLOWED_ORIGINS, CARRIERS, CARRIER_PREFIX, DEFAULT_STORE_CFG, DEFAULT_SYS_CFG, DEFAULT_TMC_TOPICS, IMG_HOSTS, KB_TYPE_LABEL, MIME, OPEN_WRITE_PATHS, PAGES, PORT, PUBLIC_DIR, RATE_TTL_MS, RATE_WINDOW_MS, ROOT, SNAP_DIR, aiAllowedPlatforms, aiChatHandler, all, allowedPlatforms, applyCORS, audit, auth, autoReply, baseUrl, bridgeOutbox, bridgeState, buckets, callbackUrl, canManageStorePlatform, canWrite, chatCompletions, connectors, convView, dbm, decodeTextFile, deriveShipping, feedConversations, flowEngine, fs, get, getSetting, http, inbox, inboxViewFor, lastSweep, learnItemKnowledge, llm, loadConversations, loadEnv, loadTickets, logFatal, msgView, notifyPush, nowHM, nowISO, orderTimeline, originAllowed, parseMultipart, parsePayload, path, permsFromBody, platformOf, platforms, platformsLib, poller, previewHtml, productImage, rag, rateLimited, readBody, readBuffer, relTime, route, routes, rtfToText, rulesOf, run, safeJSON, scopeWhere, scopedStoreIds, secret, seed, sendJSON, serveFile, server, setSetting, storeAuth, storeOf, storeStats, storeWithIntegration, streamToCapture, sync, tools, uid } = require('../lib/route-context');

route('GET', '/api/materials', async (c) => {
  const items = all('SELECT * FROM materials WHERE tenant_id = ? ORDER BY created_at DESC', c.tenant.id)
    .map((m) => ({
      id: m.id, name: m.name, type: m.type, tag: m.tag,
      size: m.size, color: m.color, time: relTime(m.created_at),
      content: m.content || '',
      poster: m.poster || '',
    }));
  return sendJSON(c.res, 200, { items });
});

route('POST', '/api/materials', async (c) => {
  const name = String((c.body.name || '').toString().trim());
  if (!name) return sendJSON(c.res, 400, { error: '请填写素材名称' });
  const palette = { image: '#165DFF', video: '#722ED1', doc: '#00B42A', text: '#FF7D00' };

  let content = '';
  let size = '—';
  let type = String((c.body.type || 'image').toString());

  const file = (c.files && c.files[0]) || null;
  if (file) {
    /* 有真实文件：按文件类型推断素材类型，落盘到 public/uploads/ */
    const ft = file.contentType || '';
    const fn = file.filename || '';
    type = ft.startsWith('image/') ? 'image'
      : ft.startsWith('video/') ? 'video'
      : ft.startsWith('audio/') ? 'video'
      : (ft === 'application/pdf' || /\.(docx?|xlsx?|pptx?|pdf|txt|csv)$/i.test(fn)) ? 'doc'
      : 'doc';
    try {
      const ext = (fn.split('.').pop() || 'bin').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 6) || 'bin';
      const dir = path.join(PUBLIC_DIR, 'uploads');
      fs.mkdirSync(dir, { recursive: true });
      const fname = uid('up') + '.' + ext;
      fs.writeFileSync(path.join(dir, fname), file.data);
      content = '/uploads/' + fname;
      const len = file.data.length;
      size = len < 1024 ? len + ' B' : len < 1048576 ? (len / 1024).toFixed(1) + ' KB' : (len / 1048576).toFixed(2) + ' MB';
    } catch (e) {
      return sendJSON(c.res, 500, { error: '文件写入失败：' + e.message });
    }
  } else if (c.body.fileData) {
    /* 兼容旧 JSON base64 方式（小文件） */
    try {
      const dataUrl = String(c.body.fileData);
      const base64 = dataUrl.includes(',') ? dataUrl.split(',')[1] : dataUrl;
      const buf = Buffer.from(base64, 'base64');
      const ext = (String(c.body.fileName || name).split('.').pop() || 'bin').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 6) || 'bin';
      const dir = path.join(PUBLIC_DIR, 'uploads');
      fs.mkdirSync(dir, { recursive: true });
      const fname = uid('up') + '.' + ext;
      fs.writeFileSync(path.join(dir, fname), buf);
      content = '/uploads/' + fname;
      size = buf.length < 1024 ? buf.length + ' B' : buf.length < 1048576 ? (buf.length / 1024).toFixed(1) + ' KB' : (buf.length / 1048576).toFixed(2) + ' MB';
    } catch (e) {
      return sendJSON(c.res, 500, { error: '文件写入失败：' + e.message });
    }
  } else if (type === 'text') {
    content = String(c.body.content || '');
  }

  /* 封面图：视频素材没有可播放文件时用它做缩略图（用户可显式传入，或按名称自动匹配商品图） */
  let poster = String(c.body.poster || '');
  if (!poster && type === 'video') poster = productImage(name);

  const row = {
    id: uid('mt'), tenant: c.tenant.id, name, type,
    tag: String(c.body.tag || '未分类'), size,
    color: palette[type] || '#165DFF', poster,
  };
  run(
    'INSERT INTO materials (id,tenant_id,name,type,tag,size,color,content,poster,created_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
    row.id, row.tenant, row.name, row.type, row.tag, row.size, row.color, content, poster, nowISO()
  );
  audit(c.tenant.id, c.user, '新增素材', name, c.ip);
  return sendJSON(c.res, 200, { ok: true, item: { ...row, content, time: '刚刚' } });
});

route('DELETE', '/api/materials/:id', async (c) => {
  const row = get('SELECT * FROM materials WHERE id = ? AND tenant_id = ?', c.params.id, c.tenant.id);
  if (!row) return sendJSON(c.res, 404, { error: '素材不存在' });
  run('DELETE FROM materials WHERE id = ?', row.id);
  audit(c.tenant.id, c.user, '删除素材', row.name, c.ip);
  return sendJSON(c.res, 200, { ok: true });
});

route('GET', '/api/materials/:id/preview', async (c) => {
  const row = get('SELECT * FROM materials WHERE id = ? AND tenant_id = ?', c.params.id, c.tenant.id);
  if (!row) return sendJSON(c.res, 404, { error: '素材不存在' });
  const esc = (s) => String(s).replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));
  const rel = String(row.content || '');

  /* 纯文本素材（content 不是文件路径，直接是文案内容） */
  if (rel && !rel.startsWith('/uploads/') && !rel.startsWith('/')) {
    c.res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' });
    c.res.end(previewHtml(esc(row.name), esc(rel)));
    return;
  }
  if (!rel.startsWith('/uploads/')) return sendJSON(c.res, 404, { error: '该素材没有可预览的文件' });
  const filePath = path.join(PUBLIC_DIR, rel.replace(/\.\./g, ''));
  if (!fs.existsSync(filePath)) return sendJSON(c.res, 404, { error: '素材文件已丢失，请重新上传' });
  const ext = path.extname(filePath).toLowerCase();

  /* 文档类素材若有 UTF-8 文本伴生文件（生成器写入），直接渲染文本页——
     彻底绕开 PDF 字体嵌入 / RTF 编码在各查看器下的兼容问题 */
  const sidecar = filePath + '.txt';
  if (['.pdf', '.doc', '.rtf', '.docx'].includes(ext) && fs.existsSync(sidecar)) {
    const text = decodeTextFile(fs.readFileSync(sidecar));
    c.res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' });
    c.res.end(previewHtml(esc(row.name), esc(text)));
    return;
  }

  if (ext === '.pdf' || ['.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg', '.mp4', '.webm', '.mov'].includes(ext)) {
    // 浏览器原生可渲染：直接内联返回
    serveFile(c.res, filePath, c.req);
    return;
  }
  if (ext === '.txt' || ext === '.csv' || ext === '.md') {
    const text = decodeTextFile(fs.readFileSync(filePath));
    c.res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' });
    c.res.end(previewHtml(esc(row.name), esc(text)));
    return;
  }
  if (ext === '.doc' || ext === '.rtf' || ext === '.docx') {
    const text = rtfToText(fs.readFileSync(filePath));
    const body = text
      ? text.split('\n').map((l) => esc(l) || '&nbsp;').join('\n')
      : '（该文档为二进制格式，暂不支持在线预览，请下载后用 Word / WPS 打开）';
    c.res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' });
    c.res.end(previewHtml(esc(row.name), body));
    return;
  }
  // xlsx / pptx / zip 等二进制格式：提示下载
  const mime = MIME[ext] || 'application/octet-stream';
  c.res.writeHead(200, { 'Content-Type': mime, 'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(row.name)}` });
  fs.createReadStream(filePath).pipe(c.res);
});
