'use strict';
const { get,all,run,transaction,uid,nowISO }=require('./db');
const { plan }=require('./plans');
const month = () => new Date(Date.now()+8*3600000).toISOString().slice(0,7);

function settle(row,ok) {
  const changes=[["UPDATE ai_usage SET state=?,ended_at=? WHERE id=?",ok?'ok':'failed',nowISO(),row.id]];
  if (!ok) changes.push(['UPDATE ai_months SET reserved_calls=reserved_calls-1 WHERE tenant_id=? AND period_id=?',
    row.tenant_id,row.period_id]);
  transaction(changes,["SELECT id FROM ai_usage WHERE id=? AND state='pending'",row.id]);
}
function expire(tenantId) {
  const cutoff=new Date(Date.now()-300000).toISOString();
  for (const row of all("SELECT id,tenant_id,period_id FROM ai_usage WHERE tenant_id=? AND state='pending' AND created_at<? LIMIT 100",tenantId,cutoff)) {
    settle(row,false);
  }
}

// 同月首次调用固定套餐。占用名额、记录请求原子提交，超额时不调用供应商。
const operations=new Set(['chat','auto','flow','tools','answer','polish','rag','copy','aftersales','reply']);
function reserve(cfg,operation) {
  if (!operations.has(operation)) operation='chat';
  const t=cfg.tenantId, period=month(), p=plan(t);
  if (!t) throw Error('缺少调用工作空间');
  expire(t);
  run(`INSERT OR IGNORE INTO ai_months(tenant_id,period_id,plan_name,base_fen,included_calls,extra_fen,hard_limit)
    VALUES (?,?,?,?,?,?,?)`,t,period,p.name,p.baseFen,p.included,p.extraFen,p.limit);
  const id=uid('usage');
  const saved=transaction([
    ['UPDATE ai_months SET reserved_calls=reserved_calls+1 WHERE tenant_id=? AND period_id=?',t,period],
    [`INSERT INTO ai_usage(id,tenant_id,period_id,operation,model,state,created_at)
      VALUES (?,?,?,?,?,'pending',?)`,id,t,period,operation,String(cfg.model || '').slice(0,128),nowISO()],
  ],[`SELECT tenant_id FROM ai_months WHERE tenant_id=? AND period_id=? AND
      (hard_limit=0 OR reserved_calls<hard_limit)`,t,period]);
  if (!saved.length) return null;
  let done=false;
  return ok=>{
    if (done) return;
    done=true;
    try { settle({id,tenant_id:t,period_id:period},ok); }
    catch { console.error('[billing] 记录结算失败，请核查请求',id); }
  };
}
function statement(t,period=month()) {
  const p=plan(t);
  const m=get('SELECT * FROM ai_months WHERE tenant_id=? AND period_id=?',t,period);
  const total=m?.hard_limit ?? p.limit;
  const calls=all(`SELECT state,operation,model,COUNT(*) AS n FROM ai_usage
    WHERE tenant_id=? AND period_id=? GROUP BY state,operation,model ORDER BY state,operation,model`,t,period);
  const count = status => calls.reduce((acc,v)=>acc+(v.state===status?Number(v.n):0),0);
  const used=count('ok'),pending=count('pending'),failed=count('failed');
  const included=m?.included_calls ?? p.included, extraFen=m?.extra_fen ?? p.extraFen;
  const baseFen=m?.base_fen ?? p.baseFen;
  const estimateFen=baseFen+Math.max(0,used-included)*extraFen;
  return {period,plan:m?.plan_name ?? p.name,baseFen,included,extraFen,total,used,failed,pending,
    remain:total?Math.max(0,total-used-pending):null,estimateFen,calls};
}
function history(t) {
  expire(t);
  const current=month();
  const previous=all('SELECT period_id FROM ai_months WHERE tenant_id=? AND period_id<? ORDER BY period_id DESC LIMIT 11',t,current);
  return [current,...previous.map(r=>r.period_id)].map(id=>statement(t,id));
}
module.exports={reserve,statement,history};
