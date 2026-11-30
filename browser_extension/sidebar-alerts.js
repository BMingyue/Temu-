// Read merchant navigation badges. A collapsed, explicitly identified parent
// disclosure may be temporarily opened and restored. Never follow leaf links,
// open conversations, acknowledge badges, or retain customer/order content.
async function wbReadSidebarBadges(options = {}) {
  const passiveOnly = options?.passiveOnly === true;
  const allowed = /^https:\/\/agentseller(?:-us)?\.temu\.com$/;
  if (!allowed.test(location.origin)) throw Error('非商家后台页面');
  const mall = () => (document.cookie.match(/(?:^|;\s*)mallid=(\d+)(?:;|$)/) || [])[1] || '';
  const startedMall = mall();
  const sourceUrl = location.origin + location.pathname;
  const clean = value => String(value || '').replace(/\s+/g, ' ').trim();
  const visible = (node, ignoreScrollClipping = false) => {
    const rect = node.getBoundingClientRect(), style = getComputedStyle(node);
    if(typeof node.checkVisibility==='function'&&!node.checkVisibility({opacityProperty:true,visibilityProperty:true,checkOpacity:true,checkVisibilityCSS:true}))return false;
    if(!(rect.width > 0 && rect.height > 0 && style.display !== 'none' &&
      style.visibility !== 'hidden' && style.opacity !== '0' && node.getAttribute('aria-hidden') !== 'true'))return false;
    // Height/overflow transitions can keep a hidden child's layout box alive.
    // Such a child is not evidence of either a dot or a clear menu.
    for(let parent=node.parentElement;parent&&parent!==document.body;parent=parent.parentElement) {
      const box=parent.getBoundingClientRect(),p=getComputedStyle(parent);
      const clipsY=/^(hidden|clip|scroll|auto)$/.test(p.overflowY);
      const clipsX=/^(hidden|clip|scroll|auto)$/.test(p.overflowX);
      const ignoreY=ignoreScrollClipping===true&&/^(scroll|auto)$/.test(p.overflowY);
      const ignoreX=ignoreScrollClipping===true&&/^(scroll|auto)$/.test(p.overflowX);
      if(clipsY&&!ignoreY&&(rect.bottom<=box.top||rect.top>=box.bottom))return false;
      if(clipsX&&!ignoreX&&(rect.right<=box.left||rect.left>=box.right))return false;
    }
    return true;
  };
  const safeUrl = value => {
    try { const url = new URL(value, location.href); return allowed.test(url.origin) ? url.origin + url.pathname : sourceUrl; }
    catch { return sourceUrl; }
  };
  const red = value => {
    const match = String(value || '').match(/rgba?\((\d+)[,\s]+(\d+)[,\s]+(\d+)(?:\s*[,/]\s*([\d.]+))?/i);
    return !!match && Number(match[1]) >= 180 && Number(match[2]) < 125 &&
      Number(match[3]) < 125 && (match[4] == null || Number(match[4]) > 0);
  };
  const definitions = [
    {kind:'customer_service', labels:['消费者咨询'], group:'客服中心'},
    {kind:'cancellations', labels:['取消订单'], group:'订单管理'},
    {kind:'refunds', labels:['退货/退款','退货退款','退货 / 退款'], group:'订单管理'},
  ];
  function sidebarRoots() {
    return [...document.querySelectorAll('aside,nav,[role="navigation"],[role="menu"],[class*="sidebar" i],[class*="side-menu" i],[class*="sidemenu" i],[class*="menu" i]')]
      .filter(node => { const r=node.getBoundingClientRect();return visible(node)&&r.left<340&&r.width<=380&&r.height>72; });
  }
  const labelText = node => clean(node.getAttribute('data-report-click-text') || node.innerText || node.textContent)
    .replace(/\s*[（(]?\s*(?:\d+\+?)\s*[）)]?\s*$/, '').trim();
  function findRows(labels) {
      const roots=sidebarRoots();
      const allNodes=[...new Set(roots.flatMap(root=>[...root.querySelectorAll('a[href],[role="menuitem"],button,span,div')]))];
      const declared=allNodes.filter(node=>node.matches('a[data-report-click-text]')&&labels.includes(clean(node.getAttribute('data-report-click-text'))));
      const nodes=(declared.length?declared:allNodes).filter(visible);
      const rows = [];
      for (const node of nodes.filter(node => labels.includes(labelText(node)))) {
        let row=node;
        const anchor=node.closest('a[href],[role="menuitem"],button');
        if(anchor&&roots.some(root=>root.contains(anchor))&&anchor.getBoundingClientRect().height<=72)row=anchor;
        // The marker can be a sibling of the text/anchor within a menu row.
        for(let n=0;n<2;n++) {
          if(row.hasAttribute('aria-expanded')||row.hasAttribute('data-report-click-text')||row.matches('button,[role="button"]'))break;
          const parent=row.parentElement;if(!parent||roots.includes(parent))break;
          if([...parent.querySelectorAll('a[href]')].some(link=>!row.contains(link)))break;
          const r=parent.getBoundingClientRect();
          if(r.height>72||r.width>330||!labels.includes(labelText(parent)))break;
          row=parent;
        }
        if(!rows.includes(row))rows.push(row);
      }
      return rows;
  }
  function sample() {
    function marker(row) {
      let hasDot=false, count=null, lowerBound=false;
      for(const node of [row,...row.querySelectorAll('*')].filter(visible).slice(0,100)) {
        const style=getComputedStyle(node), rect=node.getBoundingClientRect();
        const own=clean(node.innerText||node.textContent);
        const number=own.match(/^(\d{1,7})(\+)?$/);
        const small=rect.width<=64&&rect.height<=30;
        if(number&&small&&(red(style.backgroundColor)||red(style.color))) {
          if(Number(number[1])>0) {count=Math.max(count||0,Number(number[1]));lowerBound=lowerBound||!!number[2];hasDot=true;}
          continue; // A rendered zero badge is never an attention marker.
        }
        if(!own&&rect.width<=28&&rect.height<=28&&red(style.backgroundColor))hasDot=true;
        if(node.localName==='circle'&&rect.width<=14&&rect.height<=14&&red(style.fill))hasDot=true;
        for(const pseudo of ['::before','::after']) {
          const p=getComputedStyle(node,pseudo),w=parseFloat(p.width),h=parseFloat(p.height);
          if(p.content&&p.content!=='none'&&p.content!=='normal'&&p.display!=='none'&&p.visibility!=='hidden'&&p.opacity!=='0'&&
            w>0&&h>0&&w<=28&&h<=28&&red(p.backgroundColor))hasDot=true;
        }
      }
      return {status:hasDot?'attention':'clear',count:hasDot?count:0,countLowerBound:lowerBound,
        targetUrl:safeUrl(row.closest('a[href]')?.href||row.querySelector('a[href]')?.href||sourceUrl)};
    }
    function read(labels) {
      const found=findRows(labels).map(marker);
      return found.find(item=>item.status==='attention')||found[0]||{status:'unknown',count:null,targetUrl:sourceUrl};
    }
    const supportGroup=read(['客服中心']),orderGroup=read(['订单管理']);
    const rows=definitions.map(def=>{
      const leaf=read(def.labels);
      const group=def.kind==='customer_service'&&supportGroup.status==='attention';
      const useGroup=group&&leaf.status!=='attention';
      return {kind:def.kind,...(useGroup?supportGroup:leaf),evidence:useGroup?'group_badge':leaf.status==='unknown'?'not_visible':'leaf'};
    });
    // Exclude 订单列表 badges (e.g. 99+ regular orders) from triggering 订单管理 alerts.
    // Only non-订单列表 order submenus (e.g. 补寄列表/申诉单列表/拒付处理) can trigger order_center.
    const specific=rows.some(row=>['cancellations','refunds'].includes(row.kind)&&row.status==='attention');
    const orderExcluded=new Set(['订单列表','取消订单','退货/退款','退货退款','退货 / 退款']);
    const otherOrderLabels=['补寄列表','申诉单列表','拒付处理','在线下单','订单导出','智能推单'];
    const orderControl=disclosure('订单管理');
    let orderCenter={status:orderGroup.status==='unknown'?'unknown':'clear',count:orderGroup.status==='unknown'?null:0,targetUrl:orderGroup.targetUrl,evidence:'group_badge'};
    if(orderGroup.status==='attention'&&!specific) {
      if(orderControl&&openState(orderControl)&&orderControl.panel) {
        const panelLinks=[...orderControl.panel.querySelectorAll('a[href],[role="menuitem"],a[data-report-click-text]')].filter(visible);
        const otherAttention=panelLinks
          .filter(link=>!orderExcluded.has(labelText(link)))
          .map(marker)
          .find(item=>item.status==='attention');
        if(otherAttention) orderCenter={...otherAttention,evidence:'leaf'};
        else if(panelLinks.length) orderCenter={status:'clear',count:0,targetUrl:orderGroup.targetUrl,evidence:'leaf'};
        else orderCenter={status:'unknown',count:null,targetUrl:orderGroup.targetUrl,evidence:'not_visible'};
      } else {
        const orderList=read(['订单列表']);
        const otherOrder=read(otherOrderLabels);
        if(otherOrder.status==='attention') {
          orderCenter={...otherOrder,evidence:'leaf'};
        } else if(orderList.status==='attention') {
          orderCenter={status:'clear',count:0,targetUrl:orderGroup.targetUrl,evidence:'leaf'};
        } else {
          // A collapsed 订单管理 parent red dot cannot distinguish 订单列表 (99+) from other items;
          // wait for submenu expansion instead of firing false reminders.
          orderCenter={status:'unknown',count:null,targetUrl:orderGroup.targetUrl,evidence:'not_visible'};
        }
      }
    }
    rows.push({kind:'order_center',...orderCenter});
    return rows;
  }
  const unchanged=()=>startedMall&&mall()===startedMall&&sourceUrl===location.origin+location.pathname;
  const deadline=Date.now()+15000;
  let interrupted=false;
  const onInput=event=>{if(event.isTrusted)interrupted=true};
  const inputEvents=['pointerdown','keydown','wheel','touchstart'];
  const pause = async milliseconds => {
    // Timers in a hidden renderer can be throttled for a minute. Keep the
    // sampling delay in the extension worker while observing this same page.
    if (typeof chrome !== 'undefined' && chrome.runtime?.id && chrome.runtime?.sendMessage) {
      const response = await chrome.runtime.sendMessage({type:'WORKBENCH_SIDEBAR_DELAY',milliseconds});
      if (!response?.ok) throw Error('菜单核对后台等待失败');
      return;
    }
    await new Promise(resolve => setTimeout(resolve,milliseconds));
  };
  const assertCurrent=()=>{
    if(!unchanged())throw Error('店铺或页面已变化，红点结果不保存');
    if(interrupted)throw Error('用户正在操作，本轮菜单核对已让行');
    if(Date.now()>deadline)throw Error('菜单自动核对超时，本轮结果不保存');
  };
  const wait=async ms=>{const end=Date.now()+ms;do{await pause(Math.min(80,Math.max(0,end-Date.now())));assertCurrent()}while(Date.now()<end)};
  const stable=async()=>{
    assertCurrent();const first=sample();await wait(1200);const second=sample();
    return second.map((row,index)=>({...row,...(row.status==='clear'&&first[index]?.status!=='clear'?{status:'unknown',count:null,evidence:'unstable'}:{})}));
  };
  // Only a non-navigation disclosure with explicit collapse evidence qualifies.
  // Hidden badges themselves are never read as clear. We open the parent and
  // require two visible observations, exactly as for already expanded menus.
  function shellDisclosures(label) {
    const roots = sidebarRoots();
    const anchors = [...new Set(roots.flatMap(root => [...root.querySelectorAll('a[data-report-click-text]')]))];
    return anchors.filter(row => {
      const panel = row.nextElementSibling;
      return row.getAttribute('data-report-click-text') === label && visible(row,true) &&
        row.getAttribute('href') === '' && !row.closest('form') &&
        row.querySelector('svg[data-testid="beast-core-icon-up"]') &&
        panel?.matches('div[class*="submenu"]') && roots.some(root => root.contains(row) && root.contains(panel));
    }).map(row => ({row, panel:row.nextElementSibling, shell:true, label}));
  }
  function openState(control) {
    if (control.shell) {
      const maxHeight = parseFloat(getComputedStyle(control.panel).maxHeight);
      if (Number.isFinite(maxHeight)) return maxHeight > 0;
      const arrow = control.row.querySelector('svg[data-testid="beast-core-icon-up"]');
      return Boolean(arrow && !/rotate\(180deg\)/.test(arrow.style.transform) && visible(control.panel));
    }
    return control.state ? control.state.getAttribute('aria-expanded') === 'true' : visible(control.panel);
  }
  function toggle(control) {
    if (!control.shell) { control.row.click(); return; }
    // The observed merchant header is an empty-href anchor. Let its React
    // handler receive the click while cancelling the anchor's default action.
    const cancelNavigation = event => event.preventDefault();
    control.row.addEventListener('click', cancelNavigation, true);
    try {
      control.row.querySelector('svg[data-testid="beast-core-icon-up"]').dispatchEvent(
        new MouseEvent('click', {bubbles:true, cancelable:true, view:window}));
    } finally { control.row.removeEventListener('click', cancelNavigation, true); }
  }
  function disclosure(label) {
    const shell = shellDisclosures(label);
    if (shell.length) return shell.length === 1 ? {...shell[0], expanded:openState(shell[0])} : null;
    const matches=findRows([label]).filter(row=>typeof row.click==='function'&&!row.closest('a[href],form')&&!row.querySelector('a[href],input,textarea,select'));
    const controls=matches.map(row=>{
      let state=row;
      for(let depth=0;depth<3&&!state.hasAttribute('aria-expanded');depth++) {
        const parent=state.parentElement;
        if(!parent||sidebarRoots().includes(parent))break;
        state=parent;
      }
      const expanded=state.getAttribute('aria-expanded');
      const controlled=row.getAttribute('aria-controls')||state.getAttribute('aria-controls');
      const panel=controlled?document.getElementById(controlled):row.nextElementSibling;
      if(controlled&&panel&&!sidebarRoots().some(root=>root.contains(row)&&root.contains(panel)))return null;
      const labels=definitions.filter(def=>def.group===label).flatMap(def=>def.labels);
      const ownsPanel=panel&&sidebarRoots().some(root=>root.contains(row)&&root.contains(panel))&&
        [...panel.querySelectorAll('a[href],[role="menuitem"]')].some(node=>labels.includes(labelText(node)));
      if(expanded==='true'||expanded==='false')return {row,state,expanded:expanded==='true',label};
      if(ownsPanel)return {row,state:null,panel,expanded:visible(panel),label};
      return null;
    }).filter(Boolean);
    // Nested caption spans resolve to the same row. Ambiguous controls are not clicked.
    const unique=controls.filter((control,index)=>controls.findIndex(other=>other.row===control.row)===index);
    return unique.length===1?unique[0]:null;
  }
  const settle=async(label,expanded)=>{
    for(let n=0;n<20;n++) {
      await pause(80);
      if(interrupted||!unchanged())return;
      const current=disclosure(label);
      if(current&&openState(current)===expanded)return;
    }
  };
  const owned=[];
  // Accordion headers already open must also be restored if opening one of the
  // target menus closes them. This only records explicit, non-link disclosures.
  const priorExpanded=[...new Set(sidebarRoots().flatMap(root=>[...root.querySelectorAll('[aria-expanded="true"]')]))]
    .filter(node=>typeof node.click==='function'&&visible(node)&&node.getBoundingClientRect().height<=72&&!node.closest('a[href],form')&&!node.querySelector('a[href],input,textarea,select'))
    .map(node=>({node,label:labelText(node)}));
  const shellLabels = new Set(sidebarRoots().flatMap(root => [...root.querySelectorAll('a[data-report-click-text]')])
    .map(row => row.getAttribute('data-report-click-text')));
  for (const label of shellLabels) {
    const controls = shellDisclosures(label);
    if (controls.length === 1 && openState(controls[0])) priorExpanded.push({node:controls[0].row, label, shell:true});
  }
  const scrolls=new Map([...new Set([...sidebarRoots(),document.scrollingElement].filter(Boolean))]
    .map(node=>[node,{node,top:node.scrollTop,left:node.scrollLeft}]));
  function reveal(node) {
    if(!visible(node,true))return;
    for(let parent=node.parentElement;parent&&parent!==document.body;parent=parent.parentElement) {
      const style=getComputedStyle(parent);
      if(!/^(scroll|auto)$/.test(style.overflowY)&&!/^(scroll|auto)$/.test(style.overflowX))continue;
      if(!scrolls.has(parent))scrolls.set(parent,{node:parent,top:parent.scrollTop,left:parent.scrollLeft});
      const box=parent.getBoundingClientRect(),rect=node.getBoundingClientRect();
      const top=box.top+parent.clientTop,left=box.left+parent.clientLeft;
      if(/^(scroll|auto)$/.test(style.overflowY)&&parent.scrollHeight>parent.clientHeight) {
        if(rect.bottom>top+parent.clientHeight)parent.scrollTop+=rect.bottom-top-parent.clientHeight;
        else if(rect.top<top)parent.scrollTop+=rect.top-top;
      }
      if(/^(scroll|auto)$/.test(style.overflowX)&&parent.scrollWidth>parent.clientWidth) {
        if(rect.right>left+parent.clientWidth)parent.scrollLeft+=rect.right-left-parent.clientWidth;
        else if(rect.left<left)parent.scrollLeft+=rect.left-left;
      }
    }
  }
  function shellLeaves(control,labels) {
    if(!control.shell)return [];
    return [...control.panel.querySelectorAll('a[data-report-click-text]')]
      .filter(node=>labels.includes(node.getAttribute('data-report-click-text')));
  }
  inputEvents.forEach(type=>document.addEventListener(type,onInput,true));
  let rows;
  const probe={};
  try {
    rows=await stable();
    const editing=document.activeElement?.matches('input,textarea,select,[contenteditable="true"]');
    if(!editing&&!passiveOnly)for(const group of ['客服中心','订单管理']) {
      const kinds=definitions.filter(def=>def.group===group).map(def=>def.kind);
      if(!rows.some(row=>kinds.includes(row.kind)&&(row.status==='unknown'||row.evidence==='group_badge')))continue;
      const control=disclosure(group);
      const probeKey=group==='客服中心'?'customer_service':'order_center';
      probe[probeKey]=!control?'unrecognized':control.expanded?'already_open':'opened';
      if(!control)continue;
      const labels=definitions.filter(def=>def.group===group).flatMap(def=>def.labels);
      assertCurrent();reveal(control.row);
      if(!control.expanded){owned.push(control);toggle(control);}
      // Lazy children and slide animations are allowed a bounded time to appear.
      for(let n=0;n<20;n++) {
        await wait(80);
        for(const node of shellLeaves(control,labels))reveal(node);
        if(sample().filter(row=>kinds.includes(row.kind)).every(row=>row.status!=='unknown'))break;
      }
      const observed=await stable();
      const leaves=shellLeaves(control,labels);
      probe[probeKey+'_read']={matched:leaves.length,visible:leaves.filter(visible).length,
        selected:findRows(labels).length,status:observed.filter(row=>kinds.includes(row.kind)).map(row=>row.status)};
      rows=rows.map(row=>(kinds.includes(row.kind)||group==='订单管理'&&row.kind==='order_center')?observed.find(item=>item.kind===row.kind):row);
      const current=disclosure(group);
      if(!control.expanded&&current&&openState(current)){assertCurrent();toggle(current);await settle(group,false)}
    }
    assertCurrent();
  } finally {
    // Do not fight an actual user interaction, navigation or shop switch.
    if(!interrupted&&unchanged()) {
      for(const original of owned.slice().reverse()) {
        if(interrupted||!unchanged())break;
        const current=disclosure(original.label);
        if(current&&openState(current)){toggle(current);await settle(original.label,false)}
      }
      for(const original of priorExpanded) {
        if(interrupted||!unchanged())break;
        const node=original.node;
        if (original.shell) {
          const current = disclosure(original.label);
          if (current && !openState(current)) { toggle(current); await settle(original.label,true); }
          continue;
        }
        if(node.isConnected&&visible(node)&&labelText(node)===original.label&&node.getAttribute('aria-expanded')==='false'&&!node.closest('a[href],form')) {
          node.click();await settle(original.label,true);
        }
      }
      if(!interrupted&&unchanged())for(const {node,top,left} of scrolls.values())if(node.isConnected){node.scrollTop=top;node.scrollLeft=left}
    }
    inputEvents.forEach(type=>document.removeEventListener(type,onInput,true));
  }
  assertCurrent();
  return {sourceMallId:startedMall,probe,rows:rows.map(row=>({
    ...row,
    ...(document.readyState!=='complete'?{status:'unknown',count:null,evidence:'loading'}:{}),
    countLowerBound:document.readyState==='complete'&&row.status==='attention'&&row.countLowerBound===true,
    source:'temu_sidebar_badge_v1',sourceUrl,
  }))};
}

const wbSidebarAttempts=new Map();
let wbSidebarCollecting=false;
async function wbCollectSidebarAlerts(tab,identity) {
  if(wbSidebarCollecting||!wbSellerUrl(tab?.url)||wbProductHelper(tab)||!chrome.scripting?.executeScript)return;
  const mall=String(identity?.current_mall_id||'');
  if(!/^\d+$/.test(mall))return;
  const key=tab.id+':'+mall,now=Date.now();
  if(now-(wbSidebarAttempts.get(key)||0)<60000)return;
  wbSidebarAttempts.set(key,now);wbSidebarCollecting=true;
  // Bound this runtime cache when many shops/tabs have been visited.
  for(const [old,at] of wbSidebarAttempts)if(now-at>3600000)wbSidebarAttempts.delete(old);
  try {
    const autoState=(await chrome.storage?.local?.get?.('workbench.auto.v1'))?.['workbench.auto.v1']||{};
    if(autoState.authPaused)return;
    const prevSidebar=(await chrome.storage?.local?.get?.('workbench.sidebar.status.v1'))?.['workbench.sidebar.status.v1']||{};
    const recentFull=prevSidebar.mall_id===mall&&Date.now()-Number(prevSidebar.full_checked_at||0)<15*60000;
    const passiveOnly=Boolean(tab.active&&autoState.silentMode!==false&&recentFull);
    await chrome.storage?.local?.set({'workbench.sidebar.status.v1':{...prevSidebar,mall_id:mall,started_at:Date.now(),error:'',probe:{stage:passiveOnly?'passive':'scanning'}}});
    const result=(await chrome.scripting.executeScript({target:{tabId:tab.id,frameIds:[0]},func:wbReadSidebarBadges,args:[{passiveOnly}]}))[0]?.result;
    if(!result||result.sourceMallId!==mall)return;
    const after=await wbSellerIdentity(await chrome.tabs.get(tab.id));
    if(after.authExpired)await globalThis.wbPauseOnAuthError?.(after);
    if((await globalThis.wbAutoRead?.())?.authPaused)return;
    if(String(after.current_mall_id||'')!==mall)return;
    // In passive foreground mode, keep previously verified clear/attention leaf state rather than overwriting with 'unknown'.
    if(passiveOnly&&!result.rows.some(r=>r.status==='attention')&&result.rows.some(r=>r.status==='unknown')&&recentFull){
      await chrome.storage?.local?.set({...prevSidebar,mall_id:mall,checked_at:Date.now(),error:'',probe:{...result.probe,passive:true}});
      return;
    }
    await wbEnqueue({method:'POST',path:'/api/client/shop-alerts',body:{mall_id:mall,source_mall_id:mall,
      store_name:identity.store_name||'',rows:result.rows}});
    await wbFlush();
    await chrome.storage?.local?.set({'workbench.sidebar.status.v1':{mall_id:mall,checked_at:Date.now(),full_checked_at:passiveOnly?Number(prevSidebar.full_checked_at||0):Date.now(),error:'',probe:result.probe||{}}});
  } finally {wbSidebarCollecting=false;}
}
globalThis.wbCollectSidebarAlerts=wbCollectSidebarAlerts;

// Independent of long-running collection commands and the automatic-update
// toggle: this only observes the navigation of an already open seller tab.
const wbSidebarPollAttempts=new Map();
async function wbSidebarPoll(tab) {
  if((await globalThis.wbAutoRead?.())?.authPaused)return;
  if(!wbSellerUrl(tab?.url)||wbProductHelper(tab))return;
  const now=Date.now();
  if(now-(wbSidebarPollAttempts.get(tab.id)||0)<60000)return;
  wbSidebarPollAttempts.set(tab.id,now);
  for(const [id,at] of wbSidebarPollAttempts)if(now-at>3600000)wbSidebarPollAttempts.delete(id);
  try {
    const identity=await wbSellerIdentity(tab);
    if(identity.authExpired){await globalThis.wbPauseOnAuthError?.(identity);return}
    await wbCollectSidebarAlerts(tab,identity);
  }
  catch(error) {
    await chrome.storage?.local?.set({'workbench.sidebar.status.v1':{checked_at:0,error:String(error.message||error).slice(0,200)}});
    throw error;
  }
}
// MV3 alarms run independently of page-panel mounting and background page
// timers. Keep a bounded number of existing tabs; never create or navigate one.
async function wbSidebarBackgroundPoll() {
  if((await globalThis.wbAutoRead?.())?.authPaused)return;
  const tabs=await chrome.tabs.query({url:['https://agentseller.temu.com/*','https://agentseller-us.temu.com/*']});
  for(const tab of tabs.filter(tab=>tab.status==='complete'&&wbSellerUrl(tab.url)&&!wbProductHelper(tab)).sort((a,b)=>Number(b.active)-Number(a.active)).slice(0,8)) {
    if((await globalThis.wbAutoRead?.())?.authPaused)break;
    await wbSidebarPoll(tab).catch(()=>{});
  }
}
if(chrome.alarms) {
  const ensure=()=>chrome.alarms.create('workbench-sidebar-badges',{periodInMinutes:1});
  chrome.runtime.onInstalled?.addListener(ensure);
  chrome.runtime.onStartup?.addListener(ensure);
  chrome.alarms.onAlarm.addListener(alarm=>{if(alarm.name==='workbench-sidebar-badges')wbSidebarBackgroundPoll().catch(()=>{})});
  ensure();setTimeout(()=>wbSidebarBackgroundPoll().catch(()=>{}),5000);
}
chrome.runtime?.onMessage?.addListener((message,sender,reply)=>{
  if(sender.id===chrome.runtime.id&&sender.frameId===0&&wbSellerUrl(sender.tab?.url)&&message?.type==='WORKBENCH_SIDEBAR_DELAY') {
    if(!Number.isInteger(message.milliseconds)||message.milliseconds<0||message.milliseconds>1200)return false;
    setTimeout(()=>reply({ok:true}),message.milliseconds);
    return true;
  }
  if(sender.id!==chrome.runtime.id||sender.frameId>0||message?.type!=='WORKBENCH_SIDEBAR_TICK')return false;
  wbSidebarPoll(sender.tab).then(()=>reply({ok:true})).catch(error=>reply({ok:false,error:String(error.message||error)}));
  return true;
});
