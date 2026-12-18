// Automatic current-shop traffic plus optional manual collection tools.
function wbDailyAuthPage(value){
 // Content scripts run in a different context from wbAuthUrl in the worker.
 try{
  const url=new URL(value);
  if(url.protocol!=='https:'||!['agentseller.temu.com','agentseller-us.temu.com','ads.temu.com'].includes(url.hostname))return false;
  return /^(?:\/mmsos)?\/(?:auth|login|signin)(?:[/.\-_]|$)/i.test(url.pathname)||
   (/[?&]redirectUrl=/i.test(url.search)&&/auth|login|sign.?in|sso|passport|select[-_/]?(?:region|site|area)/i.test(url.pathname));
 }catch{return false}
}
async function wbDailyMount(){
 if(typeof location!=='undefined'&&location.hostname==='ads.temu.com')return;
 const isAuthPage=()=>typeof location!=='undefined'&&wbDailyAuthPage(location.href);
 if(isAuthPage())return;
 if(typeof location!=='undefined'){
  try{
   const url=new URL(location.href);
   if(['wb_product_status','wb_auto_flow','wb_auto_ads','wb_auto_orders','wb_accelerator_status','wb_daily_audit','wb_schedule','wb_traffic_worker','wb_delist_worker','wb_site_publish_worker'].some(key=>url.searchParams.has(key)))return;
  }catch{}
 }
 if(document.getElementById('wbDailyBar'))return;
 const box=document.createElement('div');box.id='wbDailyBar';
 box.style.cssText='position:fixed;bottom:18px;left:364px;z-index:2147483000;padding:10px 14px;background:#fff8ee;border:1px solid #deab72;border-radius:10px;box-shadow:0 3px 15px #0002;font:13px sans-serif;color:#493c31;box-sizing:border-box;max-width:min(850px,calc(100vw - 16px));max-height:calc(100vh - 16px);overflow:auto';
 const title=document.createElement('strong');title.textContent='每日数据更新 · 静默自动采集';box.append(title);
 const status=document.createElement('div');status.style.margin='6px 0';box.append(status);
 async function check(){try{const s=await chrome.runtime.sendMessage({type:'WORKBENCH_RETRY'});status.textContent=`待补传 ${s.pending??'未知'} 批 · 最近本地同步：${s.last_success?new Date(s.last_success).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai'}):'尚未成功'}。`;if(s.last_error)status.textContent+=' '+s.last_error;}catch{status.textContent='连接中断；请启动本地工作台后重试。'}}
 for(const [mode,label] of [['seller','更新订单＋流量'],['products','更新商品＋活动'],['ads','更新广告']]){const b=document.createElement('button');b.textContent=label;b.style.cssText='margin:3px;padding:6px;cursor:pointer';b.onclick=()=>document.dispatchEvent(new CustomEvent('mingyue-collector-open',{detail:{mode}}));box.append(b);}
 const accel=document.createElement('button');accel.textContent='更新加速器状态';accel.style.cssText='margin:3px;padding:6px;cursor:pointer';
 accel.onclick=async()=>{accel.disabled=true;try{const s=await chrome.runtime.sendMessage({type:'WORKBENCH_ACCELERATOR_NOW'});if(s?.error)throw Error(s.error);showAuto(s);autoStatus.textContent=(s.queued_message?s.queued_message+' · ':'')+(autoStatus.textContent||'');}catch(error){autoStatus.textContent='加速器更新失败：'+String(error.message||error);}finally{accel.disabled=false;await check();}};
 box.append(accel);
 const autoStatus=document.createElement('div');autoStatus.style.margin='6px 0';box.append(autoStatus);
 const autoButton=document.createElement('button');autoButton.style.marginRight='8px';box.append(autoButton);
 let autoEnabled=true;
 function showAuto(s){if(!s)return;autoEnabled=s.enabled!==false;autoButton.textContent=autoEnabled?'暂停自动更新':'开启自动更新';const mins=Number(s.intervalMinutes)||60;autoStatus.textContent=s.authPaused?'账号掉线 · 已暂停，重新登录商家后台后自动恢复':(autoEnabled?`静默自动更新已开启（每 ${mins} 分钟） · `:'已暂停 · ')+(s.message||'手动刷新优先；后台静默更新商品、活动、加速器与流量')+(s.productError?' · 商品/报名更新失败：'+s.productError:'')+(s.acceleratorError?' · 加速器更新失败：'+s.acceleratorError:'')+(s.error&&s.error!==s.productError?' · '+s.error:'')+(s.job?' · 编号 '+s.job:'');}
 autoButton.onclick=async()=>{showAuto(await chrome.runtime.sendMessage({type:'WORKBENCH_AUTO_ENABLE',enabled:!autoEnabled}));if(autoEnabled)tick()};
 async function tick(){if(isAuthPage())return;try{showAuto(await chrome.runtime.sendMessage({type:'WORKBENCH_AUTO_TICK'}));await check()}catch{autoStatus.textContent='扩展连接失效，请刷新此店铺页面'}}
 async function autoCheck(){
  if(isAuthPage())return;
  chrome.runtime.sendMessage({type:'WORKBENCH_CONTROL_POLL'}).catch(()=>{});
  if(document.hidden)return;
  try{showAuto(await chrome.runtime.sendMessage({type:'WORKBENCH_AUTO_STATUS'}))}catch{}
 }
 const retry=document.createElement('button');retry.textContent='检查 / 补传';retry.onclick=check;box.append(retry);
 const collapse = document.createElement('button');
 collapse.textContent = '收起';
 collapse.style.marginLeft = '8px';
 collapse.onclick = () => {
   const compact = box.toggleAttribute('data-compact');
   for (const child of box.children) {
     if (child !== title && child !== collapse) child.hidden = compact;
   }
   collapse.textContent = compact ? '展开' : '收起';
 };
 box.append(collapse);
 document.body.append(box);
 globalThis.WorkbenchPanelDrag?.bind(box, {handle:title,key:'workbench.daily.panel.position.v1'});
 await check();
 setTimeout(tick,10000);
 setInterval(tick,60000);
 setInterval(autoCheck,15000);
 const badgeTick=()=>{if(!document.hidden&&!isAuthPage())chrome.runtime.sendMessage({type:'WORKBENCH_SIDEBAR_TICK'}).catch(()=>{})};
 setTimeout(()=>{badgeTick();setInterval(badgeTick,60000)},8000);
 await autoCheck();
}
