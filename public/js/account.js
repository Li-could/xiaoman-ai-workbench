'use strict';
(() => {
  const el=id=>document.getElementById(id);
  const {request,verify,wechat}=loginMethods;
  const money=fen=>'¥'+(fen/100).toFixed(2);
  function add(parent,tag,text,cls) {
    const node=document.createElement(tag);
    if (text!=null) node.textContent=text;
    if (cls) node.className=cls;
    parent.append(node);
    return node;
  }
  function row(id,cells) {
    const tr=add(el(id),'tr');
    cells.forEach(v=>add(tr,'td',v));
  }
  function check(label,good,value) {
    const line=add(el('checks'),'div',null,'line');
    add(line,'span',label);
    add(line,'b',value || (good?'已配置':'未配置'),good?'good':'warn');
  }
  async function loadBilling() {
    const {checks:s,months,tenantId}=await request('billing');
    const m=months[0];
    el('workspace').textContent=m.period+' · '+m.plan+' · 工作空间 '+tenantId;
    for (const [title,value] of [['成功调用',m.used],['处理中',m.pending],['失败',m.failed],['本月预估',money(m.estimateFen)]]) {
      const cell=add(el('stats'),'div');
      add(cell,'small',title);
      add(cell,'b',value);
    }
    el('filled').parentElement.hidden=!m.total;
    el('filled').style.width=m.total?Math.min(100,100*(m.used+m.pending)/m.total)+'%':'0%';
    el('allowance').textContent=m.total?'剩余 '+m.remain+' 次，共 '+m.total+' 次':'当前未设置调用上限';
    el('cost').textContent='月费 '+money(m.baseFen)+'，含 '+m.included+' 次，超出后每次 '+money(m.extraFen);
    const operation={auto:'自动接待',flow:'工作流',tools:'工具调用',chat:'对话',rag:'知识问答',answer:'回答',polish:'润色',copy:'文案',aftersales:'售后建议',reply:'回复'};
    for (const v of m.calls) row('calls',[Object.hasOwn(operation,v.operation)?operation[v.operation]:v.operation,v.model,
      {pending:'处理中',ok:'成功',failed:'失败'}[v.state],v.n]);
    if (!m.calls.length) row('calls',['本月暂无调用','—','—','0']);
    for (const r of months) row('history',[r.period,r.plan,r.used,money(r.estimateFen)]);
    el('billing').hidden=false;
    check('运行环境',s.production,s.production?'生产':'开发或测试');
    check('业务数据库',s.mysql,s.mysql?'MySQL':'SQLite');
    check('会话存储',true,s.redis?'Redis':'SQL');
    check('大模型凭据',s.model);
    check('邮箱找回密码',s.email,s.email?'已启用':'未启用');
    check('外部消息回传',s.stores>0 && s.callbacks===s.stores,s.callbacks+' / '+s.stores+' 家启用店铺');
    check('回传未确认或未配置',s.failures===0,s.failures+' 条');
    check('本工作空间咨询图片',true,(s.imageBytes/1048576).toFixed(1)+' MB');
    el('readiness').hidden=false;
  }
  let action='';
  function edit(mode,title) {
    action=mode;
    el('linkForm').reset();
    el('feedback').textContent='';
    el('action').textContent=title;
    el('newGroup').hidden=mode!=='password';
    el('newPW').required=mode==='password';
    el('smsGroup').hidden=mode!=='sms';
    el('instruction').textContent=mode.startsWith('remove')?'解除后将退出所有设备，请准备好邮箱和密码。':'请先验证当前账号密码。';
    el('edit').showModal();
    el('currentPW').focus();
  }
  el('cancel').onclick=()=>el('edit').close();
  el('edit').onclose=()=>el('linkForm').reset();
  el('changePW').onclick=()=>edit('password','修改密码');
  el('linkForm').onsubmit=async e=>{
    e.preventDefault();
    const password=el('currentPW').value;
    el('confirm').disabled=true;
    try {
      if (action==='password') {
        await request('auth/password',{oldPassword:password,newPassword:el('newPW').value});
        el('edit').close(); el('notice').textContent='密码已修改，其他设备需要重新登录。';
      } else if (action==='sms') await verify();
      else if (action==='wechat') await wechat(password);
      else {
        await request('auth/links/remove',{provider:action.split('-')[1],password});
        location.replace('/login');
      }
    } catch(err) { el('feedback').textContent=err.message; }
    finally { el('confirm').disabled=false; }
  };
  request('auth/links').then(data=>{
    el('account').hidden=false;
    el('name').textContent=data.user.name;
    el('email').textContent=data.user.email+' · '+data.user.tenantName;
    for (const [key,id,label] of [['sms','sms','手机'],['wechat','wx','微信']]) {
      const link=data.links.find(v=>v.provider===key);
      el(id+'Hint').textContent=link?link.display_hint+(data[key]?'':' · 登录暂未启用'):data[key]?'尚未绑定':'管理员尚未启用此服务';
      const btn=el(id+'Link');
      btn.hidden=!data[key] && !link;
      btn.textContent=(link?'解绑':'绑定')+label;
      btn.onclick=()=>edit(link?'remove-'+key:key,btn.textContent);
    }
    if (data.user.role==='admin') return loadBilling();
  }).catch(err=>{ el('notice').textContent=err.message; });
})();
