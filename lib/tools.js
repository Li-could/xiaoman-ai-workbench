'use strict';
/**
 * Function Calling 工具层：工具定义（JSON Schema）+ 执行 + 权限校验 + 审计
 *
 * 安全设计（方案决策 #6）：
 *  - 只读工具：query_knowledge / get_order / get_refund —— 按 tenant_id + 用户授权平台过滤
 *  - 敏感工具：refund / change_address / cancel_order / issue_coupon —— 必须满足：
 *      ① 用户 ops=true（管理员或有操作权限的子账号）
 *      ② 调用方显式声明 confirmed=true（前端人工确认）
 *      ③ 每次调用写 tool_audit（pending/simulated/done/denied 全程留痕）
 *  - 演示模式：四个敏感工具未对接真实平台 API，审计状态用 simulated，返回值带 demo:true，
 *    绝不冒充 done，避免用户误以为资金/履约操作已真实执行。
 *  - 权限判断复用 lib/auth.parsePermissions，与店铺管理权限口径一致
 */
const auth = require('./auth');
const platforms = require('./platforms');
const db = require('./db');
const rag = require('./rag');

/* ==================================================================
   工具定义（传给模型的 JSON Schema）
   ================================================================== */
const TOOL_DEFS = [
  {
    type: 'function',
    function: {
      name: 'query_knowledge',
      description: '检索店铺知识库，回答商品参数、售后政策、发货规则等问题。会自动按当前用户的租户与平台权限过滤。',
      parameters: {
        type: 'object',
        properties: { question: { type: 'string', description: '要检索的问题' } },
        required: ['question'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_order',
      description: '查询订单状态、物流与金额（只读）。',
      parameters: {
        type: 'object',
        properties: { orderNo: { type: 'string', description: '订单号' } },
        required: ['orderNo'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'refund',
      description: '为订单发起退款。资金类敏感操作，需人工确认后执行。注意：当前为演示模式，不会真实退款，返回 simulated 状态。',
      parameters: {
        type: 'object',
        properties: {
          orderNo: { type: 'string', description: '订单号' },
          amount: { type: 'string', description: '退款金额' },
          reason: { type: 'string', description: '退款原因' },
        },
        required: ['orderNo', 'amount', 'reason'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'change_address',
      description: '修改订单收货地址。履约类敏感操作，需人工确认后执行。演示模式：不会真实修改，返回 simulated 状态。',
      parameters: {
        type: 'object',
        properties: {
          orderNo: { type: 'string', description: '订单号' },
          address: { type: 'string', description: '新收货地址' },
        },
        required: ['orderNo', 'address'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'cancel_order',
      description: '取消订单。履约类敏感操作，需人工确认后执行。演示模式：不会真实取消，返回 simulated 状态。',
      parameters: {
        type: 'object',
        properties: { orderNo: { type: 'string', description: '订单号' }, reason: { type: 'string', description: '取消原因' } },
        required: ['orderNo', 'reason'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'issue_coupon',
      description: '发放优惠券。资金类敏感操作，需人工确认后执行。演示模式：不会真实发券，返回 simulated 状态。',
      parameters: {
        type: 'object',
        properties: {
          amount: { type: 'string', description: '优惠券面额' },
          count: { type: 'number', description: '发放数量' },
        },
        required: ['amount', 'count'],
      },
    },
  },
];

const SENSITIVE = { refund: 1, change_address: 1, cancel_order: 1, issue_coupon: 1 };

function toolDescriptions() { return process.env.NODE_ENV === 'production' ? TOOL_DEFS.filter(t => !SENSITIVE[t.function.name]) : TOOL_DEFS; }

/** 当前用户可用的平台 key 列表（管理员=全部，子账号=授权平台） */
function allowedPlatformKeys(user) {
  if (!user) return [];
  if (user.role === 'admin') return [];
  const perm = auth.parsePermissions(user.permissions);
  if (!perm || !perm.ops) return ['__none__']; // 只读账号：任何写工具都不可执行
  return perm.platforms?.length ? perm.platforms.slice() : ['__none__'];
}

function auditWrite(tenantId, user, toolName, params, status, result) {
  try {
    db.run(
      'INSERT INTO tool_audit (id,tenant_id,operator_id,operator_name,tool_name,params,status,result,created_at) VALUES (?,?,?,?,?,?,?,?,?)',
      db.uid('taud'), tenantId, user ? user.id : '', user ? user.name : '', toolName,
      JSON.stringify(params || {}), status, result ? String(result).slice(0, 2000) : '', db.nowISO()
    );
  } catch (e) { /* 审计失败不阻断主流程，但会打日志 */ console.error('[tool_audit]', e.message); }
}

/**
 * 执行工具
 * @param ctx tenant/user/body 上下文
 * @param call {name, arguments:{}} 模型返回的 tool_call
 * @param confirmed 是否人工确认（前端传）
 */
async function execute(ctx, call, confirmed = false) {
  const name = String((call && call.name) || '');
  const args = (call && call.arguments) || {};
  const tenantId = ctx.tenant.id;
  const user = ctx.user;

  if (!TOOL_DEFS.some((t) => t.function.name === name)) {
    return { ok: false, error: '未知工具：' + name };
  }

  // ops 权限校验（管理员与有 ops 的子账号可操作）
  const perm = auth.parsePermissions(user.permissions);
  if (user.role !== 'admin' && (!perm || !perm.ops)) {
    auditWrite(tenantId, user, name, args, 'denied', '无操作权限');
    return { ok: false, error: '当前账号为只读权限，无法执行操作类工具' };
  }

  // 平台权限校验：工具涉及具体店铺时按授权平台过滤
  const storeId = args.storeId || '';
  if (storeId && user.role !== 'admin') {
    const store = db.get('SELECT platform FROM stores WHERE id = ? AND tenant_id = ?', storeId, tenantId);
    if (store) {
      const key = platforms.normalize(store.platform) || store.platform;
      const allowed = allowedPlatformKeys(user);
      if (!allowed.includes(key)) {
        auditWrite(tenantId, user, name, args, 'denied', '平台未授权：' + store.platform);
        return { ok: false, error: '该平台未授权，无法操作' };
      }
    }
  }

  // 敏感操作：必须人工确认
  if (SENSITIVE[name] && process.env.NODE_ENV === 'production') return {ok:false,error:'尚未接通平台，请由人工处理'};
  if (SENSITIVE[name] && !confirmed) {
    auditWrite(tenantId, user, name, args, 'pending', '等待人工确认');
    return { ok: false, needConfirm: true, error: '该操作涉及资金/履约，需人工确认后执行' };
  }

  let result;
  try {
    switch (name) {
      case 'query_knowledge': {
        const askedPlatform = args.platform ? [platforms.normalize(args.platform) || args.platform] : allowedPlatformKeys(user);
        if (user.role !== 'admin' && askedPlatform.some(p => !allowedPlatformKeys(user).includes(p))) return {ok:false,error:'平台未授权'};
        const hits = await rag.search(tenantId, args.question || '', askedPlatform, 4);
        result = {
          answer: hits.chunks.length ? rag.buildContext(hits.chunks) : '暂无相关知识，建议转人工处理。',
          sources: hits.chunks.map((h) => ({ title: h.title, platform: h.platform, score: h.score })),
        };
        break;
      }
      case 'get_order': {
        const views = require('./views');
        const sw = views.scopeWhere(views.scopedStoreIds(user),'store_id');
        if (!require('./access').visible(user,'inbox')) return {ok:false,error:'无订单权限'};
        const o = db.get('SELECT tid,buyer_nick,status,payment,total_fee,title FROM shop_orders WHERE tid = ? AND tenant_id = ?' + sw.sql,args.orderNo || '',tenantId,...sw.params);
        result = o ? { order: o } : { error: '未找到该订单' };
        break;
      }
      case 'refund':
        result = { status: 'simulated', demo: true, message: '【演示模式】退款操作未真实执行（未对接平台接口）', orderNo: args.orderNo, amount: args.amount };
        break;
      case 'change_address':
        result = { status: 'simulated', demo: true, message: '【演示模式】地址变更未真实执行（未对接平台接口）', orderNo: args.orderNo };
        break;
      case 'cancel_order':
        result = { status: 'simulated', demo: true, message: '【演示模式】取消订单未真实执行（未对接平台接口）', orderNo: args.orderNo };
        break;
      case 'issue_coupon':
        result = { status: 'simulated', demo: true, message: '【演示模式】优惠券发放未真实执行（未对接平台接口）', amount: args.amount, count: args.count };
        break;
      default:
        result = { error: '工具未实现' };
    }
    /* P1-⑨：敏感工具审计状态用 simulated，不再冒充 done，避免"用户以为真执行了"的数据造假 */
    const auditStatus = SENSITIVE[name] ? 'simulated' : 'done';
    auditWrite(tenantId, user, name, args, auditStatus, JSON.stringify(result));
    return { ok: true, result };
  } catch (e) {
    auditWrite(tenantId, user, name, args, 'denied', e.message);
    return { ok: false, error: e.message };
  }
}

/** 审计列表（管理员/本人可见）。limit 统一钳制在 1-500 并走参数化，不拼接进 SQL。 */
function auditList(tenantId, limit = 100) {
  const n = Math.min(Math.max(parseInt(limit, 10) || 100, 1), 500);
  return db.all('SELECT * FROM tool_audit WHERE tenant_id = ? ORDER BY created_at DESC LIMIT ?', tenantId, n);
}

module.exports = { TOOL_DEFS, toolDescriptions, execute, auditList, allowedPlatformKeys };
