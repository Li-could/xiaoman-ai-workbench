'use strict';
/* 小满消息桥 · 后台 Service Worker
 * 职责：
 *  1. 周期性向工作台报告心跳（/api/bridge/beat），让工作台显示「网页监听中」
 *  2. 内容脚本抓到新消息后，由这里统一 POST 到 /api/hooks/inbox/<token>
 *  3. 统一读取配置（popup 里保存的 hook 地址 / 开关）
 */

const ALARM = 'xm-beat';
/* MV3 规定 alarms 最小周期为 0.5 分钟（30s），小于该值会被强制钳制并在部分版本报错 */
const BEAT_MIN = 0.5;

// 未配置时保持关闭。一次操作只使用同一份配置，不向其他工作台重试。
async function apiFetch(c, path, body) {
  try {
    const url = new URL(c.hookUrl);
    if (!c.enabled || !tokenOf(c.hookUrl) || url.username || url.password ||
        !(url.protocol === 'https:' || (url.protocol === 'http:' && ['127.0.0.1','localhost'].includes(url.hostname)))) {
      return { __ok:false,error:'请先配置工作台 HTTPS 地址或本机地址' };
    }
    const r = await fetch(url.origin + path, {
      method:'POST', credentials:'omit', redirect:'error', signal:AbortSignal.timeout(15000),
      headers:{'Content-Type':'application/json'},body:JSON.stringify(body),
    });
    const result = await r.json();
    return { ...result, __status:r.status, __ok:r.ok };
  } catch {
    return { __ok:false, __offline:true, error:'连接工作台失败' };
  }
}
function hookPath(c) { return '/api/hooks/inbox/' + tokenOf(c.hookUrl); }

function cfg() {
  return new Promise((resolve) => {
    try {
      chrome.storage.local.get(
        { hookUrl: '', beatUrl: '', enabled: false, selectors: null },
        (v) => {
          if (chrome.runtime.lastError) return resolve({ hookUrl: '', beatUrl: '', enabled: false, selectors: null });
          resolve(v || {});
        }
      );
    } catch (e) {
      resolve({ hookUrl: '', beatUrl: '', enabled: false, selectors: null });
    }
  });
}

function tokenOf(hookUrl) {
  const m = /\/api\/hooks\/inbox\/(ik_[0-9a-f]{32})$/.exec(hookUrl || '');
  return m ? m[1] : '';
}
function platformOf(host) {
  if (/pinduoduo/.test(host)) return '拼多多';
  if (/taobao|tmall/.test(host)) return '淘宝/天猫';
  if (/jd\.com/.test(host)) return '京东';
  if (/kuaishou/.test(host)) return '快手';
  if (/douyin|jinritemai/.test(host)) return '抖店';
  if (/weixin\.qq/.test(host)) return '微信小店';
  return host || '网页';
}

/* 心跳 */
async function beat(extra = {}) {
  const c = await cfg();
  if (!c.enabled || !c.hookUrl) return;
  try {
    await apiFetch(c, '/api/bridge/beat', {
      token: tokenOf(c.hookUrl),
      platform: platformOf(extra.host || (extra.url ? new URL(extra.url).host : '')),
      page: extra.url ? new URL(extra.url).origin : '',
      capturedAt: extra.capturedAt || 0,
    });
  } catch (e) { /* 工作台没启动时静默，下个周期再试 */ }
}

/* 转发新消息到工作台 */
async function forward(msg) {
  const c = await cfg();
  if (!c.enabled || !c.hookUrl) return { ok: false, error: '未配置或未开启' };
  const j = await apiFetch(c, hookPath(c), msg);
  return { ok: Boolean(j.__ok && j.ok), status: j.__status, error: j.error || '' };
}

/* 转发整段聊天记录到工作台（平台「聊天记录查询」页导入） */
async function forwardThread(payload) {
  const c = await cfg();
  if (!c.enabled || !c.hookUrl) return { ok: false, error: '未配置或未开启' };
  const j = await apiFetch(c, hookPath(c) + '/thread', payload);
  return Object.assign({ ok: Boolean(j.__ok && j.ok), status: j.__status }, j);
}

/* 上传「当前聊天页结构诊断」（不含任何账号密码，只有元素与文字片段，用于校准抓取规则） */
async function postSnapshot(payload) {
  const c = await cfg();
  if (!c.enabled || !c.hookUrl) return { ok: false, error: '未配置或未开启' };
  const j = await apiFetch(c, '/api/bridge/snapshot', {
    token: tokenOf(c.hookUrl),
    data: payload.data || payload,
  });
  return Object.assign({ ok: Boolean(j.__ok && j.ok), status: j.__status }, j);
}

/* 轮询工作台：取回待「回写到平台聊天窗口」的回复 */
async function pollReplies() {
  const c = await cfg();
  if (!c.enabled || !c.hookUrl) return { ok: false, replies: [] };
  const j = await apiFetch(c, '/api/bridge/replies', {
    token: tokenOf(c.hookUrl),
    limit: 5,
  });
  return { ok: Boolean(j.__ok && j.ok), replies: j.replies || [] };
}

/* 回执：告诉工作台哪些回复已成功发回平台 */
async function ackReplies(sent, failed) {
  const c = await cfg();
  if (!c.hookUrl) return { ok: false };
  const j = await apiFetch(c, '/api/bridge/replies/ack', {
    token: tokenOf(c.hookUrl),
    sent: sent || [],
    failed: failed || [],
  });
  return { ok: Boolean(j.__ok && j.ok) };
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || !msg.__xm) return;
  if (msg.type === 'capture') {
    forward(msg.payload).then(sendResponse);
    return true; // 异步
  }
  /* 整段聊天记录导入 */
  if (msg.type === 'thread') {
    forwardThread(msg.payload).then(sendResponse);
    return true;
  }
  /* 采集进度：存到本地存储，弹窗打开时展示 */
  if (msg.type === 'harvestStatus') {
    try { chrome.storage.local.set({ harvestStatus: msg.status || null }); } catch (e) { /* 忽略 */ }
    sendResponse({ ok: true });
    return false;
  }
  if (msg.type === 'beat') {
    /* 内容脚本上来的 url 优先（包含 iframe 所在页），避免显示成「网页 / 空页面」 */
    const u = msg.url || (sender.tab && sender.tab.url) || '';
    beat({ url: u, capturedAt: msg.capturedAt }).then(() => sendResponse({ ok: true }));
    return true;
  }
  /* 页面结构诊断：上传聊天页骨架，便于按真实 DOM 校准解析规则 */
  if (msg.type === 'snapshot') {
    postSnapshot(msg.payload && msg.payload.data ? msg.payload : { data: msg.payload || {} })
      .then(sendResponse);
    return true;
  }
  if (msg.type === 'ping') {
    cfg().then((c) => sendResponse({ enabled: c.enabled, hasHook: Boolean(c.hookUrl) }));
    return true;
  }
  /* 内容脚本轮询待回写的回复 */
  if (msg.type === 'pollReplies') {
    pollReplies().then(sendResponse);
    return true;
  }
  /* 内容脚本回执发送结果 */
  if (msg.type === 'ackReplies') {
    ackReplies(msg.sent, msg.failed).then(sendResponse);
    return true;
  }
});

chrome.alarms.create(ALARM, { periodInMinutes: BEAT_MIN });
chrome.alarms.onAlarm.addListener((a) => { if (a.name === ALARM) beat().catch(() => {}); });
