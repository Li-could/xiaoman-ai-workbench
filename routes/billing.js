'use strict';
const { route, get, all, audit, sendJSON, llm, dbm } = require('../lib/route-context');
const billing = require('../lib/billing');

route('GET','/api/billing',c=>{
  const t=c.tenant.id;
  const cfg=llm.getAiConfig(t);
  const stores=all("SELECT id FROM stores WHERE tenant_id=? AND status='active'",t);
  const callbacks=stores.filter(s=>require('../lib/webhook').configured(s.id)).length;
  const queue=get(`SELECT COUNT(*) AS n FROM messages m JOIN conversations c ON c.id=m.conv_id AND c.tenant_id=m.tenant_id
    WHERE m.tenant_id=? AND m.delivery IN ('unconfigured','failed')`,t);
  const pics=get('SELECT COALESCE(SUM(byte_count),0) AS n FROM chat_images WHERE tenant_id=?',t);
  const checks={
    production:process.env.NODE_ENV==='production', mysql:dbm.driver==='mysql',
    redis:require('../lib/shared-session').enabled, model:Boolean(cfg.apiKey),
    email:require('../lib/recovery').enabled(),stores:stores.length,callbacks,
    failures:Number(queue.n),imageBytes:Number(pics.n),
  };
  sendJSON(c.res,200,{months:billing.history(t),tenantId:t,checks});
},{auth:'admin'});

route('GET','/api/billing/statement.csv',c=>{
  const rows=billing.history(c.tenant.id);
  const csv=[['月份','套餐','成功','失败','处理中','上限（0 为不限）','包含次数','月费（分）','超额单价（分）','预估费用（分）'],
    ...rows.map(r=>[r.period,r.plan,r.used,r.failed,r.pending,r.total,r.included,r.baseFen,r.extraFen,r.estimateFen])];
  audit(c.tenant.id,c.user,'导出用量账单',rows[0].period,c.ip);
  c.res.writeHead(200,{'Content-Type':'text/csv; charset=utf-8','Cache-Control':'no-store',
    'Content-Disposition':'attachment; filename="xiaoman-billing.csv"'});
  c.res.end('\uFEFF'+csv.map(row=>row.map(value=>{
    const s=String(value);
    return '"'+(/^\s*[=+@\-＝＋＠－]/u.test(s)?"'":'')+s.replace(/"/g,'""')+'"';
  }).join(',')).join('\r\n'));
},{auth:'admin'});
