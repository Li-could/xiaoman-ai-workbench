'use strict';
/**
 * RAG 引擎：文档解析 → 切分 → Embedding → 混合检索 → Rerank → 引用溯源
 *
 * 设计原则：
 *  1. 权限贯穿：所有检索强制按 tenant_id + platform 过滤（多租户隔离 + 平台授权）
 *  2. 可降级：无 Embedding Key 时用本地确定性哈希向量；无 Qdrant 时用内存向量 + SQL LIKE 混合检索
 *  3. 可演进：预留 vectorStore 接口，Qdrant 就绪后只需替换 embed/search 的底层实现
 *
 * 技术选型（方案已定）：Embedding=阿里 text-embedding-v3，向量库=Qdrant，Rerank=bge-reranker
 * 当前环境 Docker 未运行，故默认走降级路径，接口保持一致。
 */
const crypto = require('crypto');
const https = require('https');
const http = require('http');
const { all, get, run, uid, nowISO } = require('./db');

const VEC_DIM = 512; // 本地降级向量维度
const CHUNK_SIZE = 600; // 每片段目标字符数（方案 300~800）
const CHUNK_OVERLAP = 80;

/* ==================================================================
   Embedding
   ================================================================== */
function embeddingConfig() {
  const cfg = {
    provider: 'local',
    baseURL: process.env.EMBEDDING_BASE_URL || 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    model: process.env.EMBEDDING_MODEL || 'text-embedding-v3',
    apiKey: process.env.EMBEDDING_API_KEY || process.env.DASHSCOPE_API_KEY || '',
    dim: VEC_DIM,
  };
  cfg.provider = cfg.apiKey ? 'dashscope' : 'local';
  return cfg;
}

/** 本地确定性哈希向量（无需外部 API，语义弱但可跑通全链路） */
function localEmbed(text) {
  const v = new Array(VEC_DIM).fill(0);
  const s = String(text || '').toLowerCase();
  // 字符 bigram + 单词 token 双通道 hashing，降低碰撞
  for (let i = 0; i < s.length; i++) {
    const bigram = s.slice(i, i + 2);
    const h = crypto.createHash('sha1').update(bigram).digest();
    const idx = h.readUInt16BE(0) % VEC_DIM;
    const sign = (h[2] & 1) ? 1 : -1;
    v[idx] += sign * (1 + (h[3] % 5) / 10);
  }
  const toks = s.split(/[\s，。！？、,.;!?]+/).filter((x) => x.length >= 2);
  for (const t of toks) {
    const h = crypto.createHash('sha1').update(t).digest();
    const idx = h.readUInt16BE(4) % VEC_DIM;
    v[idx] += 2;
  }
  // L2 归一
  let norm = Math.sqrt(v.reduce((a, x) => a + x * x, 0)) || 1;
  return v.map((x) => Number((x / norm).toFixed(4)));
}

/** 从向量推断实际维度（P0-④）：优先取配置 dim，否则读首个向量长度 */
function vectorDim(vectors, fallback) {
  if (vectors && vectors.length && Array.isArray(vectors[0]) && vectors[0].length) return vectors[0].length;
  return fallback || 0;
}

/** 阿里 text-embedding-v3（OpenAI 兼容 /embeddings），失败回退本地 */
async function embed(texts) {
  if (texts.length <= 10 || embeddingConfig().provider === 'local') return embedBatch(texts);
  const vectors = [];
  for (let i=0; i<texts.length; i+=10) {
    const batch = await embedBatch(texts.slice(i,i+10));
    if (batch.provider === 'local' || (vectors.length && vectors[0].length !== batch.dim)) {
      return { vectors: texts.map(localEmbed), provider: 'local', dim: VEC_DIM };
    }
    vectors.push(...batch.vectors);
  }
  return { vectors, provider: 'dashscope', dim: vectors[0].length };
}
function embedBatch(texts) {
  const cfg = embeddingConfig();
  if (cfg.provider === 'local') {
    const vectors = texts.map(localEmbed);
    return Promise.resolve({ vectors, provider: 'local', dim: vectorDim(vectors, VEC_DIM) });
  }
  return new Promise((resolve) => {
    let target;
    try { target = new URL(cfg.baseURL.replace(/\/+$/, '') + '/embeddings'); }
    catch (e) { const vectors = texts.map(localEmbed); return resolve({ vectors, provider: 'local', dim: vectorDim(vectors, VEC_DIM) }); }
    const body = JSON.stringify({ model: cfg.model, input: texts.map((t) => String(t).slice(0, 8000)) });
    const lib = target.protocol === 'https:' ? https : http;
    const req = lib.request(target, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + cfg.apiKey },
      timeout: 30000,
    }, (up) => {
      let b = '';
      up.on('data', (d) => (b += d));
      up.on('end', () => {
        try {
          const j = JSON.parse(b);
          const list = (j.data || []).slice().sort((a, b2) => (a.index || 0) - (b2.index || 0));
          const vectors = list.map((x) => x.embedding);
          if (vectors.length !== texts.length || vectors.some(v => !Array.isArray(v) || !v.length || v.length !== vectors[0].length || !v.every(Number.isFinite))) throw new Error('维度不匹配');
          resolve({ vectors, provider: 'dashscope', dim: vectorDim(vectors, cfg.dim) });
        } catch (e) {
          const vectors = texts.map(localEmbed);
          resolve({ vectors, provider: 'local', dim: vectorDim(vectors, VEC_DIM) });
        }
      });
    });
    const localFallback = () => { const vectors = texts.map(localEmbed); resolve({ vectors, provider: 'local', dim: vectorDim(vectors, VEC_DIM) }); };
    req.on('error', localFallback);
    req.on('timeout', () => { try { req.destroy(); } catch (e) {} localFallback(); });
    req.write(body);
    req.end();
  });
}

/* ==================================================================
   文档解析与切分
   ================================================================== */
/** 从上传内容中提取纯文本：支持 text 原文、faq（Q/A 对）、json 数组 */
function parseDocument(content, sourceType) {
  const raw = String(content || '');
  if (sourceType === 'faq' || sourceType === 'json') {
    try {
      const arr = JSON.parse(raw);
      if (Array.isArray(arr)) {
        return arr.map((x) => {
          if (typeof x === 'string') return x;
          const q = x.q || x.question || '';
          const a = x.a || x.answer || '';
          return q && a ? `问：${q}\n答：${a}` : (q || a);
        }).filter(Boolean);
      }
    } catch (e) { /* 非 JSON 按纯文本处理 */ }
  }
  // FAQ 文本格式：每行「问：… 答：…」或「Q: … A: …」
  if (/^(问[:：]|Q[:：])/m.test(raw)) {
    return raw.split(/\n(?=(?:问|Q)[:：])/m).filter((x) => x.trim());
  }
  return [raw];
}

/** 滑动窗口切分，保留段落边界优先 */
function chunkText(text, size = CHUNK_SIZE, overlap = CHUNK_OVERLAP) {
  const s = String(text || '').replace(/\r\n/g, '\n').trim();
  if (!s) return [];
  if (s.length <= size) return [s];
  const out = [];
  let i = 0;
  while (i < s.length) {
    let end = Math.min(i + size, s.length);
    if (end < s.length) {
      const slice = s.slice(i, end);
      const brk = Math.max(slice.lastIndexOf('\n'), slice.lastIndexOf('。'), slice.lastIndexOf('！'), slice.lastIndexOf('？'));
      if (brk > size * 0.6) end = i + brk + 1;
    }
    out.push(s.slice(i, end).trim());
    if (end >= s.length) break;
    i = Math.max(end - overlap, i + 1);
  }
  return out.filter(Boolean);
}

/** 文档入库：解析 → 切分 → 向量化 → 写 knowledge_doc / knowledge_chunk */
async function ingest(tenantId, opts) {
  const title = String(opts.title || '未命名文档').slice(0, 255);
  const platform = String(opts.platform || '').slice(0, 40);
  const sourceType = String(opts.sourceType || 'text').slice(0, 20);
  const content = String(opts.content || '');
  if (!content.trim()) throw new Error('文档内容为空');

  const blocks = parseDocument(content, sourceType);
  const chunks = [];
  for (const b of blocks) chunks.push(...chunkText(b));
  if (!chunks.length) throw new Error('没有可入库的内容');

  const hash = crypto.createHash('sha256').update(content).digest('hex').slice(0, 16);
  const docId = opts.id || uid('kdoc');
  const { vectors, provider, dim } = await embed(chunks);
  const created = nowISO();
  const vecDim = dim || vectorDim(vectors, VEC_DIM);

  const statements = [...(opts.before || [])];
  if (opts.id) {
    statements.push(['DELETE FROM knowledge_chunk WHERE tenant_id=? AND doc_id=?',tenantId,docId],
      ['DELETE FROM knowledge_doc WHERE tenant_id=? AND id=?',tenantId,docId]);
  }
  statements.push(['INSERT INTO knowledge_doc (id,tenant_id,platform,title,source_type,content_hash,chunk_count,created_at,source_text) VALUES (?,?,?,?,?,?,?,?,?)',
    docId, tenantId, platform, title, sourceType, hash, chunks.length, created, content]);
  chunks.forEach((c, i) => {
    const meta = JSON.stringify({ index: i, title, sourceType });
    statements.push(['INSERT INTO knowledge_chunk (id,doc_id,tenant_id,platform,content,embedding,embedding_provider,embedding_dim,metadata,created_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
      uid('kchk'), docId, tenantId, platform, c, JSON.stringify(vectors[i]), provider, vecDim, meta, created]);
  });
  require('./db').transaction(statements);
  return { id: docId, title, platform, chunkCount: chunks.length, embeddingProvider: provider, embeddingDim: vecDim };
}

/* ==================================================================
   检索（混合检索 + Rerank + 权限过滤）
   ================================================================== */
function cosine(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b)) return 0;
  let dot = 0, na = 0, nb = 0;
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) { dot += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i]; }
  if (!na || !nb) return 0;
  return dot / (Math.sqrt(na) * Math.sqrt(nb));
}

/** BM25 简化版关键词得分（中文按 bigram，英文按词） */
function lexicalScore(query, text) {
  const q = String(query || '').toLowerCase();
  const t = String(text || '').toLowerCase();
  if (!q || !t) return 0;
  const tokens = [];
  for (let i = 0; i < q.length - 1; i++) tokens.push(q.slice(i, i + 2));
  q.split(/[\s]+/).filter((x) => x.length > 1).forEach((x) => tokens.push(x));
  if (!tokens.length) return 0;
  let hit = 0;
  for (const tk of tokens) if (t.indexOf(tk) >= 0) hit++;
  return hit / tokens.length;
}

/**
 * 检索：按 tenant_id + 授权 platform 过滤（权限落点）
 * @param tenantId 租户
 * @param query 问题
 * @param platforms 允许的平台数组（用户授权平台，空数组=不过滤平台但仍按租户隔离）
 * @param topK 返回条数
 */
async function search(tenantId, query, platforms = [], topK = 4) {
  const q = String(query || '').trim().slice(0,1000);
  if (!q) return { chunks: [], provider: 'none' };

  /* P0-④：先算出当前查询向量，拿到 provider/dim，用它过滤历史片段，避免维度混用静默答错 */
  const { vectors: [qv], provider, dim } = await embed([q]);
  const qDim = dim || vectorDim([qv], VEC_DIM);

  // 权限过滤：SQL 层先按 tenant + platform 收窄
  // 兼容存储口径：知识库可存平台 key（taobao）或中文名（淘宝），这里把两者都展开匹配
  const PLATFORM_ALIAS = {
    taobao: ['taobao', '淘宝'], tmall: ['tmall', '天猫'],
    jd: ['jd', '京东'], pdd: ['pdd', '拼多多'], douyin: ['douyin', '抖音'],
    kuaishou: ['kuaishou', '快手'], xhs: ['xhs', '小红书'], channels: ['channels', '视频号'],
    hours: ['hours'], taofactory: ['taofactory', '淘工厂'],
  };
  /* P1-⑧ 预筛：SQL 层拼 WHERE 片段 + LIMIT 候选，避免把该租户全表片段拉进内存再算分。
     策略：先用查询词 bigram 做 LIKE 预筛，命中候选有限时直接算分；若预筛为空则回退全量（带硬上限）。 */
  const CANDIDATE_LIMIT = 500;
  const terms = [];
  for (let i = 0; i < q.length - 1; i++) {
    const bg = q.slice(i, i + 2);
    if (/[\u4e00-\u9fa5a-zA-Z0-9]{2}/.test(bg) && terms.indexOf(bg) < 0) terms.push(bg);
  }
  const likeTerms = terms.slice(0, 6); // 最多 6 个 bigram，防止 SQL 过长

  const where = ['kc.tenant_id = ?'];
  const args = [tenantId];
  if (platforms && platforms.length) {
    const expanded = [];
    for (const p of platforms) { expanded.push(p, ...(PLATFORM_ALIAS[p] || [])); }
    const uniq = Array.from(new Set(expanded));
    where.push(`(kc.platform = '' OR kc.platform IN (${uniq.map(() => '?').join(',')}))`);
    args.push(...uniq);
  }
  /* P0-④ 维度过滤：只认「provider 相同且 dim 相同」的片段；老数据(provider/dim 为空)放行，
     但在打分阶段用向量实际长度再校验一次，双保险。 */
  where.push('(kc.embedding_provider = ? OR kc.embedding_provider = \'\')');
  args.push(provider);
  where.push('(kc.embedding_dim = ? OR kc.embedding_dim = 0)');
  args.push(qDim);

  const baseFrom = 'FROM knowledge_chunk kc LEFT JOIN knowledge_doc kd ON kd.id = kc.doc_id WHERE ' + where.join(' AND ');
  const selectCols = 'SELECT kc.*, kd.title AS doc_title ';

  // 先尝试 LIKE 预筛候选
  let rows = [];
  if (likeTerms.length) {
    const likeWhere = likeTerms.map(() => 'kc.content LIKE ?').join(' OR ');
    rows = all(selectCols + baseFrom + ' AND (' + likeWhere + ') ORDER BY kc.created_at DESC LIMIT ' + CANDIDATE_LIMIT,
      ...args, ...likeTerms.map((t) => '%' + t + '%'));
  }
  // 预筛未命中：回退全量（仍带硬上限，防止单租户片段过多拖垮内存）
  if (!rows.length) {
    rows = all(selectCols + baseFrom + ' ORDER BY kc.created_at DESC LIMIT ' + CANDIDATE_LIMIT, ...args);
  }
  if (!rows.length) return { chunks: [], provider };

  const scored = rows.map((r) => {
    let vec = [];
    try { vec = JSON.parse(r.embedding || '[]'); } catch (e) {}
    /* P0-④ 二次校验：向量实际长度与查询向量不一致 → 判 0 分，宁可少召回不可错召回 */
    const vs = (vec.length && vec.length === qDim) ? cosine(qv, vec) : 0;
    const ls = lexicalScore(q, r.content);
    // Rerank：向量相似度 60% + 关键词覆盖 40%（bge-reranker 就绪后可替换此加权）
    const score = vs * 0.6 + ls * 0.4;
    return { id: r.id, docId: r.doc_id, title: r.doc_title || r.title || '', platform: r.platform, content: r.content, score: Number(score.toFixed(4)), vectorScore: Number(vs.toFixed(4)), lexicalScore: Number(ls.toFixed(4)) };
  });
  scored.sort((a, b) => b.score - a.score);
  return { chunks: scored.slice(0, Math.max(1, Math.min(20, topK))).filter((x) => x.score > 0), provider };
}

/** P0-④ reindex：切换 Embedding provider 后，把某租户所有片段按当前配置重建向量（保持 provider/dim 一致） */
async function indexFaq(tenantId, id, q, a, before = []) {
  return ingest(tenantId, { id: 'faq_' + id, sourceType: 'faq', title: q, content: '问：' + q + '\n答：' + a, before });
}

async function reindex(tenantId) {
  for (const row of all("SELECT id,q,a FROM knowledge WHERE tenant_id=?",tenantId)) {
    if (!get('SELECT id FROM knowledge_doc WHERE tenant_id=? AND id=?',tenantId,'faq_' + row.id)) {
      await indexFaq(tenantId,row.id,row.q,row.a);
    }
  }
  const rows = all('SELECT id, content FROM knowledge_chunk WHERE tenant_id = ?', tenantId);
  if (!rows.length) return { rebuilt: 0, provider: embeddingConfig().provider, dim: 0 };
  const { vectors, provider, dim } = await embed(rows.map((r) => r.content));
  const vecDim = dim || vectorDim(vectors, VEC_DIM);
  rows.forEach((r, i) => {
    run('UPDATE knowledge_chunk SET embedding = ?, embedding_provider = ?, embedding_dim = ? WHERE id = ?',
      JSON.stringify(vectors[i]), provider, vecDim, r.id);
  });
  return { rebuilt: rows.length, provider, dim: vecDim };
}

/** 六层上下文组装中的「检索知识」层：把命中片段拼成可注入 Prompt 的文本 */
function buildContext(hits) {
  if (!hits || !hits.length) return '';
  return hits.map((h, i) => `【资料${i + 1}｜${h.title || '知识文档'}${h.platform ? '｜' + h.platform : ''}】\n${h.content}`).join('\n\n');
}

function stats(tenantId) {
  const docs = get('SELECT COUNT(*) n FROM knowledge_doc WHERE tenant_id = ?', tenantId).n;
  const chunks = get('SELECT COUNT(*) n FROM knowledge_chunk WHERE tenant_id = ?', tenantId).n;
  const platforms = all('SELECT DISTINCT platform FROM knowledge_doc WHERE tenant_id = ? AND platform != ""', tenantId).map((x) => x.platform);
  const cfg = embeddingConfig();
  return { docs, chunks, platforms, embedding: cfg.provider, embeddingDim: cfg.dim, vectorStore: 'memory+sql' };
}

module.exports = { ingest, indexFaq, search, reindex, buildContext, parseDocument, chunkText, embed, localEmbed, stats, embeddingConfig };
