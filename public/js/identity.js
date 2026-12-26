'use strict';
const loginMethods = (() => {
  const el=id=>document.getElementById(id);
  const account=!!el('account');
  const report=(message,success=false)=>{
    if (account) el('feedback').textContent=message;
    else show(message,success?'ok':'err');
  };
  async function request(path,body) {
    const r=await fetch('/api/'+path,body?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{});
    const result=await r.json();
    if (r.status===401 && account) location.replace('/login');
    if (!r.ok) throw Error(result.error || '请求失败');
    return result;
  }
  let smsId='',phone='';
  const verify=async ()=>{
    if (!smsId || phone!==el('phone').value.trim()) throw Error('请先为当前号码获取验证码');
    if (!/^\d{6}$/.test(el('otp').value)) throw Error('请输入六位验证码');
    const result=await request('auth/sms/verify',{phone,code:el('otp').value,id:smsId});
    location.replace(result.bound?'/account':'/app');
  };
  const wechat=async password=>{
    const {url}=await request('auth/wechat/start',{bind:account,password});
    if (new URL(url).origin!=='https://open.weixin.qq.com') throw Error('微信地址异常');
    location.assign(url);
  };
  el('requestSMS').onclick=async e=>{
    const btn=e.currentTarget;
    const mobile=el('phone').value.trim();
    if (!/^1[3-9]\d{9}$/.test(mobile)) return report('请输入正确的中国大陆手机号');
    if (account && !el('currentPW').value) return report('请先填写当前密码');
    btn.disabled=true;
    try {
      const result=await request('auth/sms/request',{phone:mobile,bind:account,password:el('currentPW')?.value});
      smsId=result.id; phone=mobile;
      report(account?'符合绑定条件的号码将收到验证码，5 分钟内有效。':'已绑定的手机号将收到验证码，5 分钟内有效。',true);
      el('otp').focus();
      let n=60;
      btn.textContent=n+' 秒';
      const timer=setInterval(()=>{
        n--;
        btn.textContent=n?n+' 秒':'重新获取';
        if (!n) { clearInterval(timer); btn.disabled=false; }
      },1000);
    } catch(err) { btn.disabled=false; report(err.message); }
  };
  if (!account) {
    const wx=new URLSearchParams(location.search).get('wechat');
    if (wx==='ok' || wx==='bound') location.replace(wx==='ok'?'/app':'/account');
    if (wx==='failed') report('微信授权失败或尚未绑定，请先使用邮箱密码登录并绑定。');
    request('auth/methods').then(data=>{
      el('useSMS').hidden=!data.sms;
      el('useWX').hidden=!data.wechat;
      el('otherMethods').hidden=el('loginForm').hidden || !(data.sms || data.wechat);
    }).catch(()=>{});
    el('useSMS').onclick=()=>{
      for (const id of ['loginForm','otherMethods','demoArea']) el(id).hidden=true;
      el('smsForm').hidden=false;
      el('title').textContent='手机验证码登录';
      el('intro').textContent='首次使用请先通过邮箱登录，在账号安全中绑定手机。';
      report(''); el('phone').focus();
    };
    el('useWX').onclick=()=>wechat().catch(err=>report(err.message));
    el('emailLogin').onclick=()=>location.replace('/login');
    el('smsForm').onsubmit=async e=>{
      e.preventDefault();
      el('verifySMS').disabled=true;
      try { await verify(); } catch(err) { report(err.message); el('verifySMS').disabled=false; }
    };
  }
  return {request,verify,wechat};
})();
