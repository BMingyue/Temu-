'use client';
import {useCallback,useEffect,useMemo,useState} from 'react';
import {AlertCircle,CheckCircle2,Clock3,Zap} from 'lucide-react';
import {Button} from '@/components/ui/button';
import ProductRuleEditor,{ProductMaintenance} from './product-rule-editor';
import PriceAdjustmentModal,{priceTierLabels,type PriceAdjustmentProduct,type PriceTier} from './price-adjustment-modal';
import {useWorkbenchMode} from './workbench-mode';

import {BatchSelectionTools,useBatchSelection} from './batch-selection';
import CollectorProgress, {useCollectorControl, wakeCollector, mallClient} from './collector-progress';
type Row=Record<string,any>;
const stamp=(value:any)=>value?new Date(value).toLocaleString('zh-CN'):'尚未采集';
const friendlySyncText=(value:any)=>String(value||'')
 .replace(/Failed to fetch/gi,'本地连接短暂中断，待后台自动重试')
 .replace(/本地同步未完成，数据保留待补传：\s*/g,'数据已安全暂存扩展中，待自动补传（')
 .replace(/(数据已安全暂存扩展中，待自动补传（[^）]+)$/,'$1）');
const money=(value:any,currency='CNY')=>value==null||value===''?'待采集':(currency==='CNY'?'¥':currency==='USD'?'$':currency+' ')+Number(value).toFixed(2);
const priceTiers=Object.keys(priceTierLabels) as PriceTier[];
function declaredPriceRange(row:Row){
 if(row.minDeclaredPrice==null||row.maxDeclaredPrice==null)return '待采集';
 const low=money(row.minDeclaredPrice);
 return row.minDeclaredPrice===row.maxDeclaredPrice?low:low+' ～ '+money(row.maxDeclaredPrice);
}
function skcIdsOf(row:Row) {
 const ids=[...(row.skcIds||[]),...(row.skus||[]).map((sku:Row)=>sku?.skcId)];
 return [...new Set(ids.map(id=>String(id??'').trim()).filter(id=>id&&id!=='-'&&id!=='—'))];
}
const fresh=(value:Row)=>value?.stale?'快照较旧':'有效期内快照';
const platformPath=(row:Row):string[]=>Array.isArray(row.platformCategoryPath)?row.platformCategoryPath.map(String).filter(Boolean):[];
const platformLabel=(row:Row)=>platformPath(row).join(' > ')||row.platformCategoryName||(row.platformCategoryId?'类目 ID '+row.platformCategoryId:'');
function platformLeaf(row:Row){
 if(row.platformCategoryConflict)return {key:'conflict',label:'平台类目冲突，待核对'};
 const names=platformPath(row),ids=Array.isArray(row.platformCategoryIds)?row.platformCategoryIds.map(String):[];
 const id=row.platformCategoryId||(names.length&&ids.length===names.length?ids[ids.length-1]:'');
 if(id)return {key:'id:'+id,label:platformLabel(row)||'类目 ID '+id};
 if(names.length)return {key:'path:'+JSON.stringify(names),label:names.join(' > ')};
 return row.platformCategoryName?{key:'name:'+row.platformCategoryName,label:row.platformCategoryName}:{key:'missing',label:'平台类目待采集'};
}
const catalogQueryReady=(version:string)=>{const parts=String(version||'').split('.').map(Number);return parts.length>=3&&parts.every(Number.isInteger)&&(parts[0]>0||parts[1]>20||parts[1]===20&&parts[2]>=11)};
async function api(path:string,body?:Row,signal?:AbortSignal){
 const response=await fetch(path,{cache:'no-store',signal:signal||AbortSignal.timeout(20000),...(body?{method:'POST',headers:{'Content-Type':'application/json','X-Workbench':'local'},body:JSON.stringify(body)}:{})});
 const value=await response.json() as Row;if(!response.ok)throw Error(value.error||'读取失败');return value;
}
export default function ProductStatus({preferredMall='',clientId=''}:{preferredMall?:string;clientId?:string}){
 const {professional}=useWorkbenchMode();
 const [mall,setMall]=useState(preferredMall),[shops,setShops]=useState<Row[]>([]),[data,setData]=useState<Row|null>(null);
 const [query,setQuery]=useState(''),[pool,setPool]=useState('on_sale'),[category,setCategory]=useState(''),[platformCategory,setPlatformCategory]=useState(''),[activity,setActivity]=useState('all'),[boost,setBoost]=useState('all');
 const [joinDates,setJoinDates]=useState<string[]>([]);
 const [joinStart,setJoinStart]=useState(''),[joinEnd,setJoinEnd]=useState('');
 const [showSingleDateNodes,setShowSingleDateNodes]=useState(false);
 const [selectedPriceTiers,setSelectedPriceTiers]=useState<PriceTier[]>([]);
 const [needsAdjustment,setNeedsAdjustment]=useState(false);
 const [minPrice,setMinPrice]=useState(''),[maxPrice,setMaxPrice]=useState('');
 const [priceScope,setPriceScope]=useState<{mall:string; filtered:PriceAdjustmentProduct[]; selected:PriceAdjustmentProduct[]}|null>(null);
 const [error,setError]=useState(''),[message,setMessage]=useState(''),[busy,setBusy]=useState(false);
 const control=useCollectorControl();
 const [reload,setReload]=useState(0);
 const [editingRules,setEditingRules]=useState(false),[editingProduct,setEditingProduct]=useState<Row|null>(null);
 const [batchCategory,setBatchCategory]=useState('');
 useEffect(()=>{if(preferredMall)setMall(preferredMall)},[preferredMall]);
 useEffect(()=>{const controller=new AbortController();api('/api/collector/state',undefined,controller.signal).then(value=>setShops(value.shops||[])).catch(reason=>{if(reason.name!=='AbortError')setError(reason.message)});return()=>controller.abort()},[]);
 useEffect(()=>{
  setData(null);setError('');if(!mall)return;
  const controller=new AbortController();let loading=false;
  const load=async()=>{if(loading||document.hidden)return;loading=true;try{
   const value=await api('/api/features/product-status?'+new URLSearchParams({mall_id:mall}),undefined,controller.signal);
   if(!controller.signal.aborted){setData(value);setError('')}
  }catch(reason:any){if(reason.name!=='AbortError')setError(reason.message)}finally{loading=false}};
  load();const timer=setInterval(load,15000);window.addEventListener('focus',load);
  return()=>{controller.abort();clearInterval(timer);window.removeEventListener('focus',load)};
 },[mall,reload]);
 useEffect(()=>{setMessage('');setEditingRules(false);setEditingProduct(null)},[mall]);
 const clearJoinFilters=useCallback(()=>{setJoinDates([]);setJoinStart('');setJoinEnd('')},[]);
 const clearPriceFilters=useCallback(()=>{
  setSelectedPriceTiers([]);setNeedsAdjustment(false);setMinPrice('');setMaxPrice('');
 },[]);
 useEffect(()=>{
  setCategory('');setPlatformCategory('');setBatchCategory('');
  clearJoinFilters();clearPriceFilters();setShowSingleDateNodes(false);setPriceScope(null);
 },[mall,pool,clearJoinFilters,clearPriceFilters]);
 const categories=useMemo(()=>{
  if(!data||data.mallId!==mall)return [];
  const counts=new Map<string,number>();
  for(const row of data.products||[]){const name=row.categoryName||'未分类';counts.set(name,(counts.get(name)||0)+1)}
  return [...counts].map(([name,count])=>({name,count})).sort((a,b)=>a.name==='未分类'?1:b.name==='未分类'?-1:b.count-a.count||a.name.localeCompare(b.name,'zh-CN'));
 },[data,mall]);
 const platformCategories=useMemo(()=>{
  if(!data||data.mallId!==mall)return [];
  const counts=new Map<string,{key:string;label:string;count:number}>();
  for(const row of data.products||[]){const node=platformLeaf(row),saved=counts.get(node.key);if(saved)saved.count++;else counts.set(node.key,{...node,count:1})}
  return [...counts.values()].sort((a,b)=>Number(['missing','conflict'].includes(a.key))-Number(['missing','conflict'].includes(b.key))||a.label.localeCompare(b.label,'zh-CN'));
 },[data,mall]);
 useEffect(()=>{if(data?.mallId===mall&&category&&!categories.some(item=>item.name===category))setCategory('')},[data,mall,category,categories]);
 useEffect(()=>{if(data?.mallId===mall&&platformCategory&&!platformCategories.some(item=>item.key===platformCategory))setPlatformCategory('')},[data,mall,platformCategory,platformCategories]);
 const candidates=useMemo(()=>{
  if(!data||data.mallId!==mall)return [];
  const source:Row[]=pool==='on_sale'?data.products:pool==='not_on_sale'?data.trash:data.pending;
  const term=query.trim().toLowerCase();
  return (source||[]).filter(row=>(!term||[row.spuId,row.categoryName,platformLabel(row),row.platformCategoryId,...skcIdsOf(row),...(row.skus||[]).flatMap((sku:Row)=>[sku.skuId,sku.skcId,sku.skuCode,sku.specification]),...(row.activityNames||[])].join(' ').toLowerCase().includes(term))&&(pool!=='on_sale'||(!category||(row.categoryName||'未分类')===category)&&(!platformCategory||platformLeaf(row).key===platformCategory)&&(activity==='all'||row.activityStatus===activity)&&(boost==='all'||row.acceleratorSwitchStatus===boost)));
 },[data,mall,pool,category,platformCategory,query,activity,boost]);
 const {joinNodes,missingJoins}=useMemo(()=>{
  const counts=new Map<string,number>();
  let missingJoins=0;
  if(pool==='on_sale')for(const row of candidates){
   if(row.siteJoinDate)counts.set(row.siteJoinDate,(counts.get(row.siteJoinDate)||0)+1);
   else missingJoins++;
  }
  for(const date of joinDates)if(date!=='missing'&&!counts.has(date))counts.set(date,0);
  const joinNodes=[...counts].sort(([a],[b])=>b.localeCompare(a)).map(([date,count])=>({date,count,isBatch:count>=2}));
  return {joinNodes,missingJoins};
 },[candidates,pool,joinDates]);
 const hiddenSingles=joinNodes.filter(node=>node.count===1&&!joinDates.includes(node.date)).length;
 const hasBatchNode=joinNodes.some(node=>node.isBatch);
 const joinRangeActive=Boolean(joinStart||joinEnd);
 const joinTimeActive=Boolean(joinDates.length||joinRangeActive);
 const joinRangeInvalid=Boolean(joinStart&&joinEnd&&joinStart>joinEnd);
 const joinCandidates=useMemo(()=>{
  if(pool!=='on_sale'||!joinTimeActive)return candidates;
  if(joinRangeInvalid)return [];
  return candidates.filter(row=>{
   const date=row.siteJoinDate||'';
   if(joinDates.length&&!joinDates.includes(date||'missing'))return false;
   return !joinRangeActive||Boolean(date&&(!joinStart||date>=joinStart)&&(!joinEnd||date<=joinEnd));
  });
 },[candidates,pool,joinDates,joinStart,joinEnd,joinRangeActive,joinTimeActive,joinRangeInvalid]);
 const low=minPrice.trim()===''?null:Number(minPrice);
 const high=maxPrice.trim()===''?null:Number(maxPrice);
 const invalidPriceFormat=[minPrice,maxPrice].some(value=>
  value.trim()!==''&&(!/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(value.trim())||!Number.isFinite(Number(value))));
 const invalidPriceOrder=low!==null&&high!==null&&low>high;
 const priceFilterActive=Boolean(minPrice||maxPrice||selectedPriceTiers.length||needsAdjustment);
 const {rows,priceTierCounts,needsAdjustmentCount}=useMemo(()=>{
  const priceTierCounts=new Map<PriceTier,number>();
  let needsAdjustmentCount=0;
  if(pool!=='on_sale')return {rows:joinCandidates,priceTierCounts,needsAdjustmentCount};
  const rows:Row[]=[];
  if(!invalidPriceFormat&&!invalidPriceOrder)for(const row of joinCandidates){
   if((low!==null||high!==null)&&(row.minDeclaredPrice==null||row.maxDeclaredPrice==null
      ||(low!==null&&row.maxDeclaredPrice<low)||(high!==null&&row.minDeclaredPrice>high)))continue;
   const tier=row.priceTier as PriceTier;
   const matchesTier=!selectedPriceTiers.length||selectedPriceTiers.includes(tier);
   const shouldAdjust=row.needsPriceAdjustment===true;
   const matchesAdjustment=!needsAdjustment||shouldAdjust;
   if(matchesAdjustment)priceTierCounts.set(tier,(priceTierCounts.get(tier)||0)+1);
   if(matchesTier&&shouldAdjust)needsAdjustmentCount++;
   if(matchesTier&&matchesAdjustment)rows.push(row);
  }
  return {rows,priceTierCounts,needsAdjustmentCount};
 },[joinCandidates,pool,low,high,invalidPriceFormat,invalidPriceOrder,selectedPriceTiers,needsAdjustment]);
 const toggleJoinDate=(date:string)=>setJoinDates(dates=>dates.includes(date)?dates.filter(value=>value!==date):[...dates,date].sort());
 const togglePriceTier=(tier:PriceTier)=>setSelectedPriceTiers(tiers=>tiers.includes(tier)?tiers.filter(value=>value!==tier):[...tiers,tier]);
 const batch=useBatchSelection(rows,JSON.stringify([mall,pool,category,platformCategory,query,activity,boost,
  joinDates,joinStart,joinEnd,selectedPriceTiers,needsAdjustment,minPrice,maxPrice]),row=>String(row.spuId));
 const selected=batch.selectedRows.map(row=>String(row.spuId));
 const canBatch=pool==='on_sale'&&data?.mallId===mall&&!!data?.categoryConfig;
 function openPriceAdjustment(){
  const snapshot=(products:Row[]):PriceAdjustmentProduct[]=>products.map(row=>({
   spuId:String(row.spuId),skus:row.skus||[],priceTier:row.priceTier,priceTierLabel:row.priceTierLabel,
   priceTargetTier:row.priceTargetTier,priceTierReason:row.priceTierReason,matchedPresetName:row.matchedPresetName,
   matchedPresetScope:row.matchedPresetScope,needsPriceAdjustment:row.needsPriceAdjustment,
   priceAdjustSkuCount:row.priceAdjustSkuCount,minDeclaredPrice:row.minDeclaredPrice,maxDeclaredPrice:row.maxDeclaredPrice,
  }));
  setPriceScope({mall,filtered:snapshot(rows),selected:snapshot(batch.selectedRows)});
 }
 async function categorize(){
  if(!data?.categoryConfig||data.mallId!==mall||pool!=='on_sale'||busy||!selected.length)return;
  setBusy(true);setError('');setMessage('');try{
   if(selected.length>500)throw Error('每批最多归类 500 个商品，请减少勾选');
   await api('/api/features/product-rules',{mall_id:mall,revision:data.categoryConfig.revision,action:'products',spuIds:selected,category:batchCategory});
   batch.clear();setMessage(batchCategory?'已将 '+selected.length+' 个商品归类到「'+batchCategory+'」。':'已恢复 '+selected.length+' 个商品自动匹配。');setReload(value=>value+1);
  }catch(reason:any){setError(reason.message)}finally{setBusy(false)}
 }
 const client=mallClient(Object.values(control?.clients || {}),mall,clientId);
 const targetClient=client?.client_id || '';
 const sync=useCallback(async(taskType='product_status')=>{
  if(!mall)return;setBusy(true);setError('');try{
   const value=await api('/api/collector/collect-now',{mall_id:mall,task_type:taskType,...(targetClient?{client_id:targetClient}:{})});
   wakeCollector();setMessage(value.message);setReload(value=>value+1);
  }catch(reason:any){setError(reason.message)}finally{setBusy(false)}
 },[mall,targetClient]);
 const policyEnabled=control?.auto_policies?.[targetClient]?.enabled ?? control?.auto_policies?.['mall:'+mall]?.enabled ?? control?.auto_policies?.default?.enabled ?? client?.auto_state?.enabled;
 const policyInterval=control?.auto_policies?.[targetClient]?.interval_minutes ?? control?.auto_policies?.['mall:'+mall]?.interval_minutes ?? control?.auto_policies?.default?.interval_minutes ?? client?.auto_state?.interval_minutes ?? 60;
 const pendingCommand=control?.commands?.find((row:Row)=>row.mall_id===mall&&['product_status','accelerator_status','full_sync'].includes(row.kind)&&['queued','running'].includes(row.status));
 const lastCommand=control?.commands?.find((row:Row)=>row.mall_id===mall&&['product_status','accelerator_status','full_sync'].includes(row.kind));
 return <div>
   {editingRules&&data?.mallId===mall&&data.categoryConfig&&<div hidden={!professional}><ProductRuleEditor key={mall} mall={mall} config={data.categoryConfig} onSaved={()=>setReload(value=>value+1)} onClose={()=>setEditingRules(false)}/></div>}
   {editingProduct&&data?.mallId===mall&&data.categoryConfig&&<div hidden={!professional}><ProductMaintenance key={mall+'|'+editingProduct.spuId} mall={mall} config={data.categoryConfig} product={editingProduct} onSaved={()=>setReload(value=>value+1)} onClose={()=>setEditingProduct(null)}/></div>}

  <section className="panel">
   <div className="sectionhead"><div><h2>商品状态</h2><p>按平台类目查找在售商品，按商品编号关联活动报名，展开查看每个规格的价格与活动。</p></div><span className="tag green">默认只看在售</span></div>
   <div className="filterbar">
    <select aria-label="商品状态店铺" value={mall} onChange={event=>setMall(event.target.value)}>
     <option value="">选择店铺</option>
     {preferredMall&&!shops.some(shop=>shop.mall_id===preferredMall)&&<option value={preferredMall}>当前浏览器店铺</option>}
     {shops.map(shop=><option key={shop.mall_id} value={shop.mall_id}>{shop.name||shop.mall_id}</option>)}
    </select>
    <Button disabled={!mall||busy||!!pendingCommand||client?.auto_state?.auth_paused} onClick={()=>sync()}>{pendingCommand?.kind==='product_status'?(pendingCommand.status==='running'?'正在采集…':'等待插件领取…'):busy?'请求中…':'立即更新商品＋活动'}</Button>
     <Button variant="outline" disabled={!mall||busy||!!pendingCommand||client?.auto_state?.auth_paused||!!client&&!catalogQueryReady(client.version)} onClick={()=>sync('accelerator_status')}>{pendingCommand?.kind==='accelerator_status'?(pendingCommand.status==='running'?'正在采集加速器…':'加速器等待领取…'):'更新加速器状态'}</Button>
    <Button variant="outline" disabled={!mall} onClick={()=>setReload(value=>value+1)}>刷新本地列表</Button>
     {professional&&<Button variant="outline" disabled={!data?.categoryConfig||data.mallId!==mall} onClick={()=>setEditingRules(value=>!value)}>维护类目与规格</Button>}
    {professional&&client&&<span className="tag">当前浏览器 {client.browser} · 扩展 {client.version}</span>}
   </div>
   {error&&<div className="banner danger"><AlertCircle size={17}/><span>{friendlySyncText(error)}</span></div>}
   {message&&<div className="banner success" role="status"><CheckCircle2 size={17}/><span>{message}</span></div>}
   {client&&!catalogQueryReady(client.version)&&<div className="banner warning"><AlertCircle size={17}/><span>按“流量加速中”标志核对全部在售商品，需要重新加载助手到 0.20.11，并刷新商家后台和工作台。</span></div>}
   {client?.auto_state?.auth_paused&&<p className="panelnote">所选店铺已暂停采集，请重新登录商家后台。</p>}
   {(typeof policyEnabled==='boolean' || lastCommand) && (
    <div className="status-notice-deck">
     {typeof policyEnabled==='boolean'&&(() => {
      const hasErr = Boolean(client?.auto_state?.product_error);
      return (
       <div className={'status-notice-card ' + (hasErr ? 'is-warn' : 'is-ok')} aria-label="自动采集状态">
        <span className="status-notice-icon" aria-hidden="true">
         {hasErr ? <AlertCircle size={16}/> : <CheckCircle2 size={16}/>}
        </span>
        <div className="status-notice-body">
         <div className="status-notice-head">
          <strong>静默自动采集{policyEnabled?'已开启':'已暂停'}</strong>
          <span className={'tag ' + (hasErr ? 'amber' : 'green')}>{hasErr ? '待自动补传' : `每 ${policyInterval} 分钟无感巡航`}</span>
          {client?.auto_state?.product_finished_at && <span className="status-notice-meta"><Clock3 size={12}/>最近完整同步：{stamp(client.auto_state.product_finished_at)}</span>}
          {hasErr && client?.auto_state?.product_retry_at && <span className="status-notice-meta">下次自动重试：{stamp(client.auto_state.product_retry_at)}</span>}
         </div>
         <p className="status-notice-detail">
          {hasErr ? friendlySyncText(client?.auto_state?.product_error) : `手动刷新优先；商家后台在线时每 ${policyInterval} 分钟后台无感更新商品与报名记录`}
         </p>
        </div>
       </div>
      );
     })()}
     {typeof policyEnabled==='boolean'&&(() => {
      const hasErr = Boolean(client?.auto_state?.accelerator_error);
      return (
       <div className={'status-notice-card ' + (hasErr ? 'is-warn' : '')} aria-label="加速器采集状态">
        <span className="status-notice-icon" aria-hidden="true">
         {hasErr ? <AlertCircle size={16}/> : <Zap size={16}/>}
        </span>
        <div className="status-notice-body">
         <div className="status-notice-head">
          <strong>加速器状态同步</strong>
          <span className={'tag ' + (hasErr ? 'amber' : 'green')}>{hasErr ? '暂存待补传' : '自动巡航中'}</span>
          {client?.auto_state?.accelerator_finished_at && <span className="status-notice-meta"><Clock3 size={12}/>最近完成：{stamp(client.auto_state.accelerator_finished_at)}</span>}
         </div>
         <p className="status-notice-detail">
          {hasErr ? friendlySyncText(client?.auto_state?.accelerator_error) : `可随时手动刷新；静默自动采集开启时每 ${policyInterval} 分钟从美国站无感读取`}
         </p>
        </div>
       </div>
      );
     })()}
     {lastCommand && <CollectorProgress key={lastCommand.id} task={pendingCommand || lastCommand} />}
    </div>
   )}
   {professional?<p className="panelnote">批量上品后可主动刷新，手动请求优先于下一阶段的自动采集；已有采集阶段会先完成并显示排队进度。静默自动采集开启且商家后台在线时，商品、报名记录、加速器与流量默认每 60 分钟在后台静音标签页完成巡航（不抢窗口焦点、防休眠节流），失败后按阶梯退避自动重试。页面采集时每 1.5 秒查看进度、每 15 秒读取本地列表，不会触发平台抓取。加速器按商品信息的“流量加速中”标志判断：有标志为已开启，无标志为未开启。商品、活动、加速器及流量标记的数据有效期为 {(data?.freshnessWindowMinutes ?? 720) / 60} 小时；未采集或过期的状态标为待确认，始终保留采集时间。<a className="external" style={{marginLeft:6}} href="https://agentseller-us.temu.com/main/flux-analysis" target="_blank" rel="noreferrer">打开加速器来源页 ↗</a></p>:<p className="panelnote">按类目查商品，展开查看规格与报名。数据未采集或过期时显示“待确认”。</p>}
   {data&&<><div className="metricgrid">
    <div><strong>{data.counts.onSale}</strong><span>在售 SPU</span></div>{professional&&<div><strong>{data.counts.skus}</strong><span>在售规格</span></div>}
    <div><strong>{data.counts.enrolled}</strong><span>有报名记录</span></div>
    <div><strong>{data.counts.acceleratorSwitchEnabled??0} / {data.counts.onSale}</strong><span>加速器已开启</span></div>
    <div><strong>{data.counts.acceleratorSwitchDisabled??0} / {data.counts.onSale}</strong><span>加速器未开启</span></div>
    <div><strong>{data.counts.acceleratorSwitchUnknown??data.counts.onSale} / {data.counts.onSale}</strong><span>加速器待确认</span></div>
   </div><p className="panelnote">商品：{stamp(data.sources.products.captured)}（{fresh(data.sources.products)}） · 活动：{stamp(data.sources.activities.captured)}（{fresh(data.sources.activities)}）{professional&&<> · 加速器：{stamp(data.sources.accelerators?.captured)} · 有效期内已确认开启或未开启 {data.sources.accelerators?.switchFreshProducts??0} / {data.counts.onSale}</>}</p>
   <p className="panelnote" aria-label="平台类目采集覆盖">平台类目已采集 {data.categoryCoverage?.matched??data.products.filter((row:Row)=>!row.platformCategoryConflict&&!!platformLabel(row)).length} / {data.products.length} 个 SPU · 待采集 {data.categoryCoverage?.missing??data.products.filter((row:Row)=>platformLeaf(row).key==='missing').length} · 冲突待核对 {data.categoryCoverage?.conflicts??data.products.filter((row:Row)=>row.platformCategoryConflict).length}。{data.products.some((row:Row)=>!platformLabel(row)&&!row.platformCategoryConflict)&&'请重新加载统一助手到 0.20.13，刷新商家后台和工作台，再点击“立即更新商品＋活动”补采平台类目。'}平台类目缺失的商品仍保留在列表中。</p></>}
  </section>
  <section className="panel">
   <div className="filterbar">
    <Button variant={pool==='on_sale'?'default':'outline'} onClick={()=>setPool('on_sale')}>在售 {data?.counts.onSale??'—'}</Button>
    <Button variant={pool==='not_on_sale'?'default':'outline'} onClick={()=>setPool('not_on_sale')}>垃圾堆 · 不在售 {data?.counts.notOnSale??'—'}</Button>
    {!!data?.counts.unknown&&<Button variant={pool==='unknown'?'default':'outline'} onClick={()=>setPool('unknown')}>状态待确认 {data.counts.unknown}</Button>}
    <input aria-label="搜索商品状态" style={{width:240,maxWidth:'100%'}} placeholder="搜索类目、SPU、SKC、SKU、货号或活动" value={query} onChange={event=>setQuery(event.target.value)}/>
    {pool==='on_sale'&&<>
     <select aria-label="平台类目筛选" style={{width:300,maxWidth:'100%'}} title={platformCategories.find(item=>item.key===platformCategory)?.label||'按商品所属的末级平台类目筛选，保留完整路径区分同名类目'} value={platformCategory} onChange={event=>setPlatformCategory(event.target.value)}><option value="">全部平台类目（{data?.products?.length??0}）</option>{platformCategories.map(item=><option key={item.key} value={item.key}>{item.label}（{item.count}）</option>)}</select>
     <select aria-label="商品类目筛选" style={{width:180,maxWidth:'100%'}} value={category} onChange={event=>setCategory(event.target.value)}><option value="">全部业务类目（{data?.products?.length??0}）</option>{categories.map(item=><option key={item.name} value={item.name}>{item.name}（{item.count}）</option>)}</select>
      <select aria-label="活动状态筛选" value={activity} onChange={event=>setActivity(event.target.value)}><option value="all">全部活动状态</option><option value="enrolled">有报名记录</option><option value="none">当前无生效活动</option><option value="unknown">活动待确认</option></select>
     <select aria-label="加速器状态筛选" value={boost} onChange={event=>setBoost(event.target.value)}><option value="all">全部加速器状态</option><option value="enabled">已开启</option><option value="disabled">未开启</option><option value="unknown">待确认</option></select>
    </>}
   </div>
   {pool==='on_sale'&&data?.mallId===mall&&<fieldset className="site-join-filter" aria-label="加站时间筛选">
    <legend>加站时间 · 智能时间节点（北京时间）</legend>
    <div className="site-join-controls">
     {joinNodes.filter(node=>!hasBatchNode||showSingleDateNodes||node.isBatch||joinDates.includes(node.date)).map(node=>
      <button type="button" className="site-join-chip" data-batch={node.isBatch} key={node.date}
       aria-pressed={joinDates.includes(node.date)} onClick={()=>toggleJoinDate(node.date)}>{node.date}（{node.count}个）</button>)}
     <button type="button" className="site-join-chip" aria-pressed={joinDates.includes('missing')}
      onClick={()=>toggleJoinDate('missing')}>待采集（{missingJoins}个）</button>
     {hasBatchNode&&hiddenSingles>0&&<Button variant="ghost" aria-expanded={showSingleDateNodes}
      onClick={()=>setShowSingleDateNodes(!showSingleDateNodes)}>
      {showSingleDateNodes?'收起单品日期':`展开全部 ${joinNodes.filter(node=>node.count>0).length} 个日期（含单品日期）`}
     </Button>}
    </div>
    <div className="site-join-controls">
     <label>开始日期 <input type="date" value={joinStart} onChange={event=>setJoinStart(event.target.value)}/></label>
     <span aria-hidden="true">～</span>
     <label>结束日期 <input type="date" value={joinEnd} onChange={event=>setJoinEnd(event.target.value)}/></label>
     <Button variant="ghost" disabled={!joinTimeActive} onClick={clearJoinFilters}>清空时间</Button>
     {joinRangeInvalid?<small role="alert">开始日期须早于或等于结束日期。</small>:
      joinRangeActive&&joinDates.length>0&&<small>同时满足所选节点和日期区间的商品才会显示。</small>}
    </div>
    {missingJoins>0&&<small className="panelnote" style={{display:'block',marginTop:6}}>当前有 {missingJoins} 个商品加站时间待采集；扩展重载至 0.27.1 后点击「更新加速器状态」即可从近 1 日 / 近 30 日 / 实时流量页自动补查。</small>}
   </fieldset>}
   {pool==='on_sale'&&data?.mallId===mall&&<fieldset className="site-join-filter" aria-label="价格筛选">
    <legend>价格筛选 · 整款活动/裸跑档位与价格区间</legend>
    <div className="site-join-controls">
     {priceTiers.filter(tier=>tier!=='missing_price'||priceTierCounts.get(tier)||selectedPriceTiers.includes(tier)).map(tier=>
      <button type="button" className="site-join-chip" key={tier} aria-pressed={selectedPriceTiers.includes(tier)}
       onClick={()=>togglePriceTier(tier)}>{priceTierLabels[tier]}（{priceTierCounts.get(tier)||0}个）</button>)}
     <button type="button" className="site-join-chip" aria-pressed={needsAdjustment}
      onClick={()=>setNeedsAdjustment(value=>!value)}>待降价对齐（{needsAdjustmentCount}个）</button>
    </div>
    <div className="site-join-controls">
     <label>最低申报价 <input inputMode="decimal" value={minPrice} onChange={event=>setMinPrice(event.target.value)}/></label>
     <span aria-hidden="true">～</span>
     <label>最高申报价 <input inputMode="decimal" value={maxPrice} onChange={event=>setMaxPrice(event.target.value)}/></label>
     <Button variant="ghost" disabled={!priceFilterActive} onClick={clearPriceFilters}>清空价格</Button>
     {invalidPriceOrder?<small role="alert">最低申报价不能高于最高申报价。</small>:
      invalidPriceFormat&&<small role="alert">请输入有效的非负申报价。</small>}
    </div>
   </fieldset>}
   {pool==='on_sale'&&data?.mallId===mall&&<><p className="panelnote" aria-label="类目筛选结果">当前{category?'「'+category+'」':'全部类目'}{platformCategory?' · '+(platformCategories.find(item=>item.key===platformCategory)?.label||'所选平台类目'):''} · 符合筛选 {rows.length} / {data.products.length} 个 SPU。优先按平台类目归类；本地映射可合并业务类目，人工归类保留优先。缺少平台类目时使用货号或规格规则。{(category||platformCategory||query||activity!=='all'||boost!=='all'||joinTimeActive||priceFilterActive)&&<Button variant="ghost" onClick={()=>{setCategory('');setPlatformCategory('');setQuery('');setActivity('all');setBoost('all');clearJoinFilters();clearPriceFilters()}}>清除筛选</Button>}</p><p className="panelnote" aria-label="筛选商品报名情况">当前筛选：有报名 {rows.filter(row=>row.activityStatus==='enrolled').length} · 当前无生效活动 {rows.filter(row=>row.activityStatus==='none').length} · 待确认 {rows.filter(row=>row.activityStatus==='unknown').length}。报名按同店 SPU、SKC、SKU 编号核对；活动快照较旧时以采集时间为准。</p></>}
   <BatchSelectionTools selection={batch} total={rows.length} label="商品状态" copyFields={[{label:'SPU',value:row=>row.spuId},{label:'SKC',value:row=>skcIdsOf(row)}]} columns={[{label:'SPU',value:row=>row.spuId},{label:'类目',value:row=>row.categoryName},{label:'平台类目',value:row=>platformLabel(row)},{label:'平台类目ID',value:row=>row.platformCategoryId},{label:'归类依据',value:row=>row.categorySourceLabel},{label:'在售状态',value:row=>row.saleStatusLabel},{label:'活动',value:row=>row.activityStatusLabel},{label:'活动名称',value:row=>(row.activityNames||[]).join('；')},{label:'加速器',value:row=>row.acceleratorSwitchStatusLabel},{label:'采集时间',value:row=>stamp(row.freshness?.captured||row.captured)},{label:'加站时间',value:row=>pool==='on_sale'?(row.siteJoinDate||'待采集'):''},{label:'SKC',value:row=>skcIdsOf(row).join('；')}]}/>
   {pool==='on_sale'&&<div className="buttons">
    <Button disabled={!rows.length} onClick={openPriceAdjustment}>
     智能生成调价表格（{selected.length?`已选 ${selected.length}`:`当前筛选 ${rows.length}`} 个 SPU）
    </Button>
   </div>}
   {pool==='on_sale'&&priceScope?.mall===mall&&<PriceAdjustmentModal {...priceScope} onClose={()=>setPriceScope(null)}/>}
   {professional&&pool==='on_sale'&&<>
    <div className="buttons"><select aria-label="批量归类目标" value={batchCategory} disabled={!selected.length||busy||!canBatch} onChange={event=>setBatchCategory(event.target.value)}><option value="">恢复自动匹配</option>{data?.categoryConfig?.rules.map((rule:Row)=><option key={rule.name} value={rule.name}>{rule.name}</option>)}</select><Button disabled={!selected.length||selected.length>500||busy||!canBatch} onClick={categorize}>批量归类（{selected.length}）</Button></div>
    <p className="panelnote">已勾选 {selected.length} 个 SPU，每批最多 500 个。仅维护本地类目，保留已维护规格。切换店铺或筛选条件会清空勾选。</p>
   </>}
    {pool==='not_on_sale'&&<p className="panelnote">显示 SPU、已知 SKC 与不在售状态。未出现在最新完整在售快照中的已知商品归入此处，再次上架后自动回到在售池。</p>}
   {!data?<p>{mall?'正在读取商品状态…':'请先选择店铺。'}</p>:!rows.length?<p>当前筛选没有商品。</p>:<>
    <div className="tablewrap"><table><thead><tr><th>选择</th><th>SPU</th><th>在售状态</th>{pool==='on_sale'?<><th>活动</th><th>流量加速器</th><th>规格与价格</th></>:<th>状态更新时间</th>}</tr></thead><tbody>
    {batch.visibleRows.map(row=>{const skcIds=skcIdsOf(row);return <tr key={row.spuId} data-spu-id={row.spuId} data-category={row.categoryName||undefined} data-batch-selected={batch.isSelected(row)}>
     <td><input className="batch-row-check" type="checkbox" aria-label={`选择商品状态 SPU ${row.spuId}`} checked={batch.isSelected(row)} onChange={event=>batch.toggle(row,event.target.checked)}/></td>
     <td>{row.images?.[0]&&<img className="feature-thumb" src={row.images[0]} alt="" loading="lazy"/>}<div>{row.spuId}</div>{skcIds.length>0&&<small className="panelnote" style={{display:'block',overflowWrap:'anywhere'}}>SKC {skcIds.join(' / ')}</small>}{pool==='on_sale'&&<><span className="tag" title={row.categorySourceLabel}>{row.categoryName||'未分类'}</span><small className="panelnote" style={{display:'block'}}>{row.categorySourceLabel}</small><small className="panelnote" style={{display:'block',maxWidth:300,overflowWrap:'anywhere'}}>{row.platformCategoryConflict?'平台类目冲突，待核对':platformLabel(row)?'平台：'+platformLabel(row):'平台类目待采集'}{row.platformCategoryId?<><br/>类目 ID {row.platformCategoryId}</>:null}</small><small className="site-join-source">加站时间：{row.siteJoinDate||'待采集'}{row.siteJoinDate&&row.siteJoinSourceLabel&&<> · {row.siteJoinSourceLabel}{row.siteJoinConflict&&'，待核对'}</>}</small><Button variant="ghost" onClick={()=>setEditingProduct(row)}>维护商品</Button></>}</td>
     <td><span className={'tag '+(pool==='on_sale'?'green':'')}>{row.saleStatusLabel}</span>{row.freshness?.stale&&<p className="panelnote">在售快照较旧</p>}</td>
     {pool==='on_sale'?<>
      <td><span className={'tag '+(row.activityStatus==='enrolled'?'green':'amber')}>{row.activityStatusLabel}</span>{row.activityNames.map((name:string)=><div key={name}>{name}</div>)}</td>
      <td><span className={'tag '+(row.acceleratorSwitchStatus==='enabled'?'green':'amber')}>{row.acceleratorSwitchStatusLabel||'待确认'}</span>
       {(row.accelerators||[]).map((entry:Row,index:number)=><p className="panelnote" key={index}>{entry.siteName} · {entry.statusLabel}{entry.freshness.stale?'（较旧）':''}<br/>{entry.status==='unknown'&&entry.evidence?<>{entry.evidence}<br/></>:null}{entry.priceKind==='offer'?'开启报价':'开启后价格'}：{money(entry.price,entry.currency)}{entry.skuId?' · SKU '+entry.skuId:''}<br/>{stamp(entry.freshness.captured)}</p>)}
       {!row.accelerators.length&&<p className="panelnote">开启后价格待采集</p>}
      </td>
      <td>{row.priceTierLabel&&<>
       <span className={'tag '+(row.priceTier==='below_bare'?'red':row.priceTier==='activity_eligible'?'green':'amber')}
        title={row.priceTierReason}>{row.priceTierLabel}</span>
       <small className="site-join-source">申报价：{declaredPriceRange(row)}{row.needsPriceAdjustment&&' · 待降价对齐'}</small>
       {row.priceTier==='below_bare'&&<small className="red">整款跳过，待人工处理</small>}
      </>}
      <details><summary>{row.skuCount} 个规格 · 展开</summary>
       {row.matchedPresetName&&<p className="panelnote">价格预设：{row.matchedPresetName}</p>}
       {row.priceTierReason&&<p className="panelnote">{row.priceTierReason}</p>}
       <table><thead><tr><th>规格 / SKU</th><th>申报价</th><th>整款档位 / 标准价</th><th>报名活动与活动价</th><th>开启后价格 / 报价</th></tr></thead><tbody>
        {row.skus.map((sku:Row,skuIndex:number)=><tr key={sku.skcId+'|'+sku.skuId+'|'+skuIndex}><td>{sku.specification||'规格待采集'}{sku.specificationSource==='local_maintenance'&&<small> · 本地维护</small>}{sku.specificationSource==='price_review_record'&&<small> · 核价记录补齐</small>}<br/><small>SKC {sku.skcId}<br/>SKU {sku.skuId||'待确认'}{sku.skuCode?<><br/>{sku.skuCode}</>:null}</small></td><td>{money(sku.declaredPrice,sku.currency)}</td><td>
         {row.priceTierLabel&&<div className={row.priceTier==='below_bare'?'red':undefined}>{row.priceTierLabel}</div>}
         <small>标准活动价：{sku.activityPrice==null?'—':money(sku.activityPrice)}<br/>标准裸跑价：{sku.barePrice==null?'—':money(sku.barePrice)}</small>
        </td><td>
         {sku.activities.length?sku.activities.map((item:Row,index:number)=><div key={index}>{item.activityName||item.activityTypeName||item.enrollId} · {item.siteName||'站点待确认'}<br/>{item.statusLabel} · {money(item.activityPrice,item.currency||'CNY')}<br/><small>{stamp(item.freshness.captured)}{item.freshness.stale?' · 较旧':''}</small></div>):'未读到当前报名记录'}
        </td><td>{row.accelerators.filter((entry:Row)=>entry.skuId===sku.skuId&&entry.price!=null).length?row.accelerators.filter((entry:Row)=>entry.skuId===sku.skuId&&entry.price!=null).map((entry:Row,index:number)=><div key={index}>{entry.siteName} · {money(entry.price,entry.currency)}<br/><small>{entry.priceKind==='offer'?'开启报价':'开启后价格'}{entry.freshness.stale?' · 较旧':''}</small></div>):'待采集'}</td></tr>)}
       </tbody></table>
      </details></td>
     </>:<td>{stamp(row.captured)}</td>}
    </tr>})}
    </tbody></table></div>
    {batch.pageCount>1&&<div className="buttons"><Button variant="outline" aria-label="底部上一页" disabled={batch.page<=1} onClick={()=>batch.setPage(batch.page-1)}>上一页</Button><span>第 {batch.page} / {batch.pageCount} 页 · {batch.pageStart}–{batch.pageEnd} / {batch.totalVisible} 个 SPU</span><Button variant="outline" aria-label="底部下一页" disabled={batch.page>=batch.pageCount} onClick={()=>batch.setPage(batch.page+1)}>下一页</Button></div>}
   </>}
  </section>
  {professional&&<section className="panel"><h3>后续待办</h3><p>逐商品流量诊断与长期跟踪：共同确定指标、采样频率和保存周期后再做。</p><p className="panelnote">后续一键开启加速器将使用这里的商品、活动与实际报价状态。</p></section>}
 </div>;
}
