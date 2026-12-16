'use client';
import {readDashboard} from './use-collector-poll';
import {batchSearchHint, batchSearchPlaceholder, handleBatchSearchPaste, matchesBatchSearch, parseBatchSearchQuery, skuSearchFields} from './batch-search';
import {useCallback,useEffect,useMemo,useState} from 'react';
import {AlertCircle,CheckCircle2,Clock3,Zap} from 'lucide-react';
import {Button} from '@/components/ui/button';
import ProductRuleEditor,{ProductMaintenance} from './product-rule-editor';
import PriceAdjustmentModal,{isUnjoinedPriceVariant,priceTierLabels,type PriceAdjustmentProduct,type PriceTier} from './price-adjustment-modal';
import {useWorkbenchMode} from './workbench-mode';
import {useTrafficAcceleratorEntry} from './traffic-accelerator-bridge';

import {allCategories, CategorySelect, matchesCategory} from './category-filter';
import {defaultOrderFilter, OrderCountFilter, orderCountLabel, orderRange, type OrderPeriod} from './order-count-filter';
import {BatchSelectionTools,useBatchSelection} from './batch-selection';
import {openProductImagePreview, ProductTitlePreview, sanitizeImageList} from './product-image-preview';
import CollectorProgress, {FullCollectionButton, useCollectorControl, wakeCollector, mallClient} from './collector-progress';
type Row=Record<string,any>;
const trashFilters=[
 {id:'all',label:'全部',countKey:'notOnSale'},
 {id:'manual_delisted',label:'主动下架',countKey:'notOnSaleManual'},
 {id:'platform_vanished',label:'被动下架 · 平台消亡',countKey:'notOnSalePassive'},
 {id:'review_rejected',label:'未加站 · 核价未通过',countKey:'reviewRejected'},
] as const;
type TrashFilter=typeof trashFilters[number]['id'];
const trashTypeOf=(row:Row)=>row.trashType==='platform_vanished'||row.trashType==='review_rejected'?row.trashType:'manual_delisted';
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
export function resolveAutoCollection(policies:Row|undefined, client:Row|undefined, mall:string) {
 const clientPolicy=client?.client_id?policies?.[client.client_id]:undefined;
 const shopPolicy=mall?policies?.['mall:'+mall]:undefined;
 const override=clientPolicy??shopPolicy;
 const policy=override??policies?.default;
 const reported=client?.auto_state;
 const useReport=typeof reported?.enabled==='boolean'&&
  (!override||Number(reported.policy_revision||0)>=Number(policy?.revision||0));
 return {
  enabled:useReport?reported.enabled:policy?.enabled,
  pausedInBrowser:useReport&&reported.enabled===false,
  interval:policy?.interval_minutes??reported?.interval_minutes??60,
 };
}
async function api(path:string,body?:Row,signal?:AbortSignal){
 const response=await fetch(path,{cache:'no-store',signal:signal||AbortSignal.timeout(20000),...(body?{method:'POST',headers:{'Content-Type':'application/json','X-Workbench':'local'},body:JSON.stringify(body)}:{})});
 const value=await response.json() as Row;if(!response.ok)throw Error(value.error||'读取失败');return value;
}
const hasStockAlert = (product: Row) => product.hasLowStock || product.hasLowActivityStock;

function ProductTrackingSummary({product, period}: {product: Row; period: OrderPeriod}) {
 const showStage = ['cold_start', 'growing', 'hot', 'declining'].includes(product.trackingStage);
 return <div className="product-status-tracking">
  {product.isHot && <span className="tag amber">爆品 · {product.hotSource === 'manual' ? '手动' : '自动'}</span>}
  {showStage && !(product.trackingStage === 'hot' && product.isHot) &&
   <span className={'tag ' + (product.trackingStage === 'declining' ? 'red' : 'green')}>{product.trackingStageLabel}</span>}
  <small>{orderCountLabel(period, product[period])}</small>
  {(product.isHot || showStage) && product.avgOrderPrice7d != null &&
   <small>近7日均出单价 {money(product.avgOrderPrice7d)}</small>}
  <small>店铺最低库存 {product.minAvailableStock ?? '待采集'}</small>
  {product.hasLowStock && <span className="tag red">店铺低库存 · {product.lowStockSkus?.length ?? '—'} 个规格</span>}
  {product.hasLowActivityStock && <span className="tag amber">活动剩余库存 &lt; {product.stockThreshold ?? 10} · {product.lowActivityStockSkus?.length ?? '—'} 条</span>}
 </div>;
}

export default function ProductStatus({preferredMall='',clientId='',mode='products',onOpenSync,onOpenProducts,onTrackSpu}:{
 preferredMall?:string;clientId?:string;mode?:'products'|'sync';onOpenSync?:()=>void;onOpenProducts?:()=>void;
 onTrackSpu?:(spu: string, mall: string)=>void;
}){
 const {professional}=useWorkbenchMode();
 const showSync=mode==='sync';
 const [mall,setMall]=useState(preferredMall),[shops,setShops]=useState<Row[]>([]),[data,setData]=useState<Row|null>(null);
 const [query,setQuery]=useState(''),[pool,setPool]=useState('on_sale'),[activity,setActivity]=useState('all'),[boost,setBoost]=useState('all');
 const [trashFilter,setTrashFilter]=useState<TrashFilter>('all');
 const [onlyHot, setOnlyHot] = useState(false);
 const [onlyLowStock, setOnlyLowStock] = useState(false);
 const [joinDates,setJoinDates]=useState<string[]>([]);
 const [joinStart,setJoinStart]=useState(''),[joinEnd,setJoinEnd]=useState('');
 const [showSingleDateNodes,setShowSingleDateNodes]=useState(false);
 const [category,setCategory]=useState(allCategories);
 const [platformCategory,setPlatformCategory]=useState(allCategories);
 const [orderFilter,setOrderFilter]=useState(defaultOrderFilter);
 const orders=useMemo(()=>orderRange(orderFilter),[orderFilter]);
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
 useEffect(()=>{const controller=new AbortController();api('/api/collector/state?dataset=shops',undefined,controller.signal).then(value=>setShops(value.shops||[])).catch(reason=>{if(reason.name!=='AbortError')setError(reason.message)});return()=>controller.abort()},[]);
 useEffect(()=>{
  setData(null);setError('');if(!mall)return;
  const controller = new AbortController();
  const path = '/api/features/product-status?' + new URLSearchParams({mall_id: mall});
  let loading = false;
  let revision = '';
  const load = async () => {
   if (loading || document.hidden) return;
   loading = true;
   try {
    const result = await readDashboard<Row>(path, revision, controller.signal);
    if (controller.signal.aborted) return;
    revision = result.revision;
    if (result.data) setData(result.data);
    setError('');
   } catch (reason) {
    if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : '读取失败');
   } finally {
    loading = false;
   }
  };
  void load();
  const timer = setInterval(load, 15000);
  window.addEventListener('focus', load);
  return () => {
   controller.abort();
   clearInterval(timer);
   window.removeEventListener('focus', load);
  };
 },[mall,reload]);
 useEffect(()=>{setMessage('');setEditingRules(false);setEditingProduct(null)},[mall]);
 useEffect(()=>{setMessage('');setEditingRules(false);setEditingProduct(null);setPriceScope(null)},[mode]);
 const clearJoinFilters=useCallback(()=>{setJoinDates([]);setJoinStart('');setJoinEnd('')},[]);
 const clearPriceFilters=useCallback(()=>{
  setSelectedPriceTiers([]);setNeedsAdjustment(false);setMinPrice('');setMaxPrice('');
 },[]);
 useEffect(()=>{
  setCategory(allCategories);setPlatformCategory(allCategories);setBatchCategory('');
  setOrderFilter(defaultOrderFilter);
  setTrashFilter('all');
  setOnlyHot(false);
  setOnlyLowStock(false);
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
 useEffect(()=>{if(data?.mallId===mall&&category.value&&!categories.some(item=>item.name===category.value))setCategory(allCategories)},[data,mall,category,categories]);
 useEffect(()=>{if(data?.mallId===mall&&platformCategory.value&&!platformCategories.some(item=>item.key===platformCategory.value))setPlatformCategory(allCategories)},[data,mall,platformCategory,platformCategories]);
 const searchQuery=useMemo(()=>parseBatchSearchQuery(query),[query]);
 const candidates=useMemo(()=>{
  if(!data||data.mallId!==mall)return [];
  const source:Row[]=pool==='on_sale'?data.products:pool==='not_on_sale'?data.trash:data.pending;
  return (source||[]).filter(row=>{
   if(pool==='not_on_sale'&&trashFilter!=='all'&&trashTypeOf(row)!==trashFilter)return false;
   if(pool==='on_sale'&&!orders.matches(row[orderFilter.period]))return false;
   if(!matchesBatchSearch(searchQuery,[row.spuId,row.title,row.categoryName,row.matchedPresetName,
    platformLabel(row),row.platformCategoryId,...skcIdsOf(row),...skuSearchFields(row),
    ...(row.activityNames||[]),...(row.tags||[])]))return false;
   return pool!=='on_sale'||matchesCategory(category,row.categoryName||'未分类')
    &&(!onlyHot||row.isHot)&&(!onlyLowStock||hasStockAlert(row))
    &&(!platformCategory.value||matchesCategory(platformCategory,platformLeaf(row).key))
    &&(activity==='all'||row.activityStatus===activity)
    &&(boost==='all'||row.acceleratorSwitchStatus===boost
      ||(boost==='long_term'&&row.longTermBoost===true)
      ||(boost==='standard_enabled'&&row.acceleratorSwitchStatus==='enabled'&&row.acceleratorMode==='standard'));
  });
 },[data,mall,pool,trashFilter,category,platformCategory,orders,orderFilter.period,searchQuery,activity,boost,onlyHot,onlyLowStock]);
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
 const batch=useBatchSelection(rows,JSON.stringify([mall,pool,trashFilter,category,platformCategory,orderFilter,query,activity,boost,
  joinDates,joinStart,joinEnd,selectedPriceTiers,needsAdjustment,minPrice,maxPrice,onlyHot,onlyLowStock]),row=>String(row.spuId));
 const selected=batch.selectedRows.map(row=>String(row.spuId));
 const trafficEntry=useTrafficAcceleratorEntry(!showSync&&pool==='on_sale'&&data?.mallId===mall?mall:'',
  selected.length?selected:rows.filter(row=>row.activityStatus==='enrolled'&&row.acceleratorSwitchStatus!=='enabled')
   .map(row=>String(row.spuId)));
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
 const sync=useCallback(async(taskType: 'product_status' | 'accelerator_status')=>{
  if(!mall)return;setBusy(true);setError('');try{
   const value=await api('/api/collector/collect-now',{mall_id:mall,task_type:taskType,...(targetClient?{client_id:targetClient}:{})});
   wakeCollector();setMessage(value.message);setReload(value=>value+1);
  }catch(reason:any){setError(reason.message)}finally{setBusy(false)}
 },[mall,targetClient]);
 const {enabled:policyEnabled,pausedInBrowser,interval:policyInterval}=resolveAutoCollection(control?.auto_policies,client,mall);
 const pendingCommand=control?.commands?.find((row:Row)=>row.mall_id===mall&&['product_status','accelerator_status','full_sync'].includes(row.kind)&&['queued','running'].includes(row.status));
 const lastCommand=control?.commands?.find((row:Row)=>row.mall_id===mall&&['product_status','accelerator_status','full_sync'].includes(row.kind));
 const progressTask=pendingCommand||lastCommand;
 const autoState=client?.auto_state;
 const snapshotSources=data?.mallId===mall?data?.sources:undefined;
 const productsMs=Date.parse(snapshotSources?.products?.captured||'');
 const activitiesMs=Date.parse(snapshotSources?.activities?.captured||'');
 const snapshotCompleteAt=Number.isFinite(productsMs)&&productsMs>0&&Number.isFinite(activitiesMs)&&activitiesMs>0
  ?Math.min(productsMs,activitiesMs):0;
 const latestCompleteSync=Math.max(Number(autoState?.product_finished_at||0),snapshotCompleteAt);
 const productSyncError=autoState?.product_error;
 const acceleratorError=autoState?.accelerator_error;
 const needsAttention=Boolean(productSyncError)||policyEnabled===false;
 const productError=error?friendlySyncText(error):client?.auto_state?.auth_paused
  ?'所选店铺已暂停采集，请重新登录商家后台。'
  :mall&&control&&!client?'浏览器暂未连接，仍可查看本地商品。':'';
 const coverage=data&&<p className="panelnote" aria-label="平台类目采集覆盖">
  平台类目已采集 {data.categoryCoverage?.matched??data.products.filter((row:Row)=>!row.platformCategoryConflict&&!!platformLabel(row)).length} / {data.products.length} 个 SPU · 待采集 {data.categoryCoverage?.missing??data.products.filter((row:Row)=>platformLeaf(row).key==='missing').length} · 冲突待核对 {data.categoryCoverage?.conflicts??data.products.filter((row:Row)=>row.platformCategoryConflict).length}。
  {showSync&&<>平台类目缺失的商品仍保留在列表中。{data.products.some((row:Row)=>!platformLabel(row)&&!row.platformCategoryConflict)&&'可更新商品＋活动补采。'}</>}
 </p>;
 return <div>
   {editingRules&&data?.mallId===mall&&data.categoryConfig&&<div hidden={!professional}><ProductRuleEditor key={mall} mall={mall} config={data.categoryConfig} onSaved={()=>setReload(value=>value+1)} onClose={()=>setEditingRules(false)}/></div>}
   {editingProduct&&data?.mallId===mall&&data.categoryConfig&&<div hidden={!professional}><ProductMaintenance key={mall+'|'+editingProduct.spuId} mall={mall} config={data.categoryConfig} product={editingProduct} onSaved={()=>setReload(value=>value+1)} onClose={()=>setEditingProduct(null)}/></div>}

  <section className="panel product-status-head">
   <div className="sectionhead">
    <div className="product-status-title">
     <h2>{showSync?'采集状态':'商品状态'}</h2>
     {!showSync&&data&&<p>在售 {data.counts.onSale} · 有报名 {data.counts.enrolled}</p>}
    </div>
    {showSync
     ?onOpenProducts&&<Button variant="ghost" onClick={onOpenProducts}>返回商品状态 →</Button>
     :onOpenSync&&<Button variant="ghost" onClick={onOpenSync}>查看采集状态 →</Button>}
   </div>
   <div className="filterbar">
    <select aria-label="商品状态店铺" value={mall} onChange={event=>setMall(event.target.value)}>
     <option value="">选择店铺</option>
     {preferredMall&&!shops.some(shop=>shop.mall_id===preferredMall)&&<option value={preferredMall}>当前浏览器店铺</option>}
     {shops.map(shop=><option key={shop.mall_id} value={shop.mall_id}>{shop.name||shop.mall_id}</option>)}
    </select>
    {showSync&&<>
     <FullCollectionButton mall={mall} clientId={targetClient} disabled={busy}
      onSubmitted={value=>{setError('');setMessage(value.message || '已提交全量采集');setReload(revision=>revision+1)}}/>
     <Button variant="outline" disabled={!mall||busy||!!pendingCommand||client?.auto_state?.auth_paused} onClick={()=>sync('product_status')}>{pendingCommand?.kind==='product_status'?(pendingCommand.status==='running'?'正在采集商品与活动…':'商品与活动等待领取…'):'仅更新商品＋活动'}</Button>
     <Button variant="outline" disabled={!mall||busy||!!pendingCommand||client?.auto_state?.auth_paused||!!client&&!catalogQueryReady(client.version)} onClick={()=>sync('accelerator_status')}>{pendingCommand?.kind==='accelerator_status'?(pendingCommand.status==='running'?'正在采集加速器…':'加速器等待领取…'):'更新加速器状态'}</Button>
    </>}
    <Button variant="outline" disabled={!mall} onClick={()=>setReload(value=>value+1)}>刷新本地列表</Button>
     {professional&&<Button variant="outline" disabled={!data?.categoryConfig||data.mallId!==mall} onClick={()=>setEditingRules(value=>!value)}>维护类目与规格</Button>}
    {showSync&&client&&<span className="tag">当前浏览器 {client.browser} · 扩展 {client.version||'未上报'}</span>}
   </div>
   {!showSync&&productError&&<p className="panelnote product-status-message" role={error?'alert':'status'}>{productError}</p>}
   {message&&<div className="banner success" role="status"><CheckCircle2 size={17}/><span>{message}</span></div>}
   {showSync&&<>
   {error&&<div className="banner danger" role="alert"><AlertCircle size={17}/><span>{friendlySyncText(error)}</span></div>}
   {client&&!catalogQueryReady(client.version)&&<div className="banner warning"><AlertCircle size={17}/><span>按“流量加速中”标志核对全部在售商品，需要重新加载助手到 0.20.11，并刷新商家后台和工作台。</span></div>}
   {client?.auto_state?.auth_paused&&<p className="panelnote">所选店铺已暂停采集，请重新登录商家后台。</p>}
    <div className="status-notice-deck">
       <div className={'status-notice-card ' + (needsAttention ? 'is-warn' : policyEnabled ? 'is-ok' : '')} aria-label="自动采集状态">
        <span className="status-notice-icon" aria-hidden="true">
         {policyEnabled&&!needsAttention ? <CheckCircle2 size={16}/> : <AlertCircle size={16}/>}
        </span>
        <div className="status-notice-body">
         <div className="status-notice-head">
          <strong>静默自动采集{pausedInBrowser?'已暂停（本浏览器）':policyEnabled===false?'已暂停':policyEnabled?'已开启':'状态未上报'}</strong>
          {policyEnabled&&<span className={'tag ' + (productSyncError ? 'amber' : 'green')}>{productSyncError ? '待自动补传' : `每 ${policyInterval} 分钟无感巡航`}</span>}
          {latestCompleteSync>0 && <span className="status-notice-meta"><Clock3 size={12}/>最近完整同步：{stamp(latestCompleteSync)}</span>}
          {policyEnabled&&productSyncError&&autoState.product_retry_at&&<span className="status-notice-meta">下次自动重试：{stamp(autoState.product_retry_at)}</span>}
         </div>
         <p className="status-notice-detail">
          {policyEnabled===false?'可在扩展或玉兔「采集与通知设置」中重新开启。':policyEnabled?`商家后台在线时每 ${policyInterval} 分钟更新商品与报名记录。`:'等待浏览器上报采集状态。'}
          {productSyncError&&` ${friendlySyncText(productSyncError)}`}
         </p>
        </div>
       </div>
       <div className={'status-notice-card ' + (acceleratorError ? 'is-warn' : '')} aria-label="加速器采集状态">
        <span className="status-notice-icon" aria-hidden="true">
         {acceleratorError ? <AlertCircle size={16}/> : <Zap size={16}/>}
        </span>
        <div className="status-notice-body">
         <div className="status-notice-head">
          <strong>加速器状态同步</strong>
          <span className={'tag ' + (acceleratorError||policyEnabled===false ? 'amber' : policyEnabled?'green':'')}>{acceleratorError ? '暂存待补传' : policyEnabled ? '自动巡航中' : policyEnabled===false?'自动采集已暂停':'等待采集状态'}</span>
          {autoState?.accelerator_finished_at && <span className="status-notice-meta"><Clock3 size={12}/>最近完成：{stamp(autoState.accelerator_finished_at)}</span>}
         </div>
         <p className="status-notice-detail">
          {acceleratorError ? friendlySyncText(acceleratorError) : `可手动刷新；自动采集开启时每 ${policyInterval} 分钟从美国站读取。`}
         </p>
        </div>
       </div>
     {progressTask&&<CollectorProgress key={progressTask.id} task={progressTask} />}
    </div>
   {professional&&<p className="panelnote">手动请求优先于下一阶段的自动采集。商品、活动、加速器及流量标记的数据有效期为 {(data?.freshnessWindowMinutes ?? 720) / 60} 小时，未采集或过期时标为待确认。</p>}
   {data&&<><div className="metricgrid">
    <div><strong>{data.counts.onSale}</strong><span>在售 SPU</span></div>
    <div><strong>{data.counts.enrolled}</strong><span>有报名记录</span></div>
    <div><strong>{data.counts.acceleratorSwitchEnabled??0} / {data.counts.onSale}</strong><span>加速器已开启</span></div>
    <div><strong>{data.counts.acceleratorSwitchDisabled??0} / {data.counts.onSale}</strong><span>加速器未开启</span></div>
    <div><strong>{data.counts.acceleratorSwitchUnknown??data.counts.onSale} / {data.counts.onSale}</strong><span>加速器待确认</span></div>
   </div><p className="panelnote">商品：{stamp(data.sources.products.captured)}（{fresh(data.sources.products)}） · 活动：{stamp(data.sources.activities.captured)}（{fresh(data.sources.activities)}） · 加速器：{stamp(data.sources.accelerators?.captured)}{professional&&<> · 有效期内已确认开启或未开启 {data.sources.accelerators?.switchFreshProducts??0} / {data.counts.onSale}</>}</p>
   {coverage}</>}
   </>}
  </section>
  {!showSync&&<section className="panel product-status-list">
   <div className="filterbar">
    <Button variant={pool==='on_sale'?'default':'outline'} onClick={()=>setPool('on_sale')}>在售 {data?.counts.onSale??'—'}</Button>
    <Button variant={pool==='not_on_sale'?'default':'outline'} onClick={()=>setPool('not_on_sale')}>垃圾堆 · 不在售 {data?.counts.notOnSale??'—'}</Button>
    {!!data?.counts.unknown&&<Button variant={pool==='unknown'?'default':'outline'} onClick={()=>setPool('unknown')}>状态待确认 {data.counts.unknown}</Button>}
    <input aria-label="搜索商品状态" style={{width:240,maxWidth:'100%'}} placeholder={batchSearchPlaceholder} value={query} onChange={event=>setQuery(event.target.value)} onPaste={event => handleBatchSearchPaste(event, query, setQuery)}/>{batchSearchHint(searchQuery) && <small className="panelnote" role="status">{batchSearchHint(searchQuery)}</small>}
    {pool==='on_sale'&&<>
     <button type="button" className="site-join-chip" aria-pressed={onlyHot} onClick={()=>setOnlyHot(!onlyHot)}>
      仅看爆品（{data?.counts.hotProducts ?? 0}）
     </button>
     <button type="button" className="site-join-chip" aria-pressed={onlyLowStock} onClick={()=>setOnlyLowStock(!onlyLowStock)}>
      仅看低库存（{data?.products?.[0]?.stockThreshold != null ? '< ' + data.products[0].stockThreshold : '低于本店阈值'}） · {data?.products?.filter(hasStockAlert).length ?? 0}
     </button>
     <CategorySelect label="平台类目" filter={platformCategory} onChange={setPlatformCategory} width={300}
       title={platformCategories.find(item=>item.key===platformCategory.value)?.label||'按商品所属的末级平台类目筛选，保留完整路径区分同名类目'}>
      <option value="">全部平台类目（{data?.products?.length??0}）</option>
      {platformCategories.map(item=><option key={item.key} value={item.key}>{item.label}（{item.count}）</option>)}
     </CategorySelect>
     <CategorySelect label="商品类目" filter={category} onChange={setCategory} width={180}>
      <option value="">全部业务类目（{data?.products?.length??0}）</option>
      {categories.map(item=><option key={item.name} value={item.name}>{item.name}（{item.count}）</option>)}
     </CategorySelect>
      <select aria-label="活动状态筛选" value={activity} onChange={event=>setActivity(event.target.value)}><option value="all">全部活动状态</option><option value="enrolled">有报名记录</option><option value="none">当前无生效活动</option><option value="unknown">活动待确认</option></select>
     <select aria-label="加速器状态筛选" value={boost} onChange={event=>setBoost(event.target.value)}>
       <option value="all">全部加速器状态</option><option value="enabled">已开启</option>
       <option value="long_term">流量长期加速中</option><option value="standard_enabled">普通流量加速中</option>
       <option value="disabled">未开启</option><option value="unknown">待确认</option>
     </select>
    </>}
   </div>
   {pool==='not_on_sale'&&data?.mallId===mall&&<div className="site-join-controls" role="group" aria-label="下架分类筛选">
    {trashFilters.map(({id,label,countKey})=><button type="button" className="site-join-chip" key={id}
     aria-pressed={trashFilter===id} onClick={()=>setTrashFilter(id)}>
     {label}（{data.counts[countKey]??(data.trash||[]).filter((row:Row)=>id==='all'||trashTypeOf(row)===id).length}）
    </button>)}
   </div>}
   {pool==='on_sale'&&data?.mallId===mall&&
    <OrderCountFilter filter={orderFilter} onChange={setOrderFilter} error={orders.error}/>}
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
    {missingJoins>0&&<small className="panelnote product-filter-hint">{missingJoins} 个商品加站时间待采集，可在「采集状态」更新加速器状态补采。</small>}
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
   {pool==='on_sale'&&data?.mallId===mall&&<div className="product-filter-summary">
    <p className="panelnote" aria-label="类目筛选结果">
     当前{category.value?(category.exclude?'排除':'')+'「'+category.value+'」':'全部类目'}
     {platformCategory.value&&' · '+(platformCategory.exclude?'排除':'')+(platformCategories.find(item=>item.key===platformCategory.value)?.label||'所选平台类目')}
     {' · 符合筛选 '}{rows.length} / {data.products.length} 个 SPU
    </p>
    <p className="panelnote" aria-label="筛选商品报名情况">有报名 {rows.filter(row=>row.activityStatus==='enrolled').length} · 当前无生效活动 {rows.filter(row=>row.activityStatus==='none').length} · 待确认 {rows.filter(row=>row.activityStatus==='unknown').length}</p>
    {(category.value||platformCategory.value||query||orders.active||onlyHot||onlyLowStock||activity!=='all'||boost!=='all'||joinTimeActive||priceFilterActive)&&
     <Button variant="ghost" onClick={()=>{
      setCategory(allCategories);setPlatformCategory(allCategories);setOrderFilter(defaultOrderFilter);
      setOnlyHot(false);setOnlyLowStock(false);setQuery('');setActivity('all');setBoost('all');
      clearJoinFilters();clearPriceFilters();
     }}>清除筛选</Button>}
   </div>}
   <BatchSelectionTools selection={batch} total={rows.length} label="商品状态" copyFields={[{label:'SPU',value:row=>row.spuId},{label:'SKC',value:row=>skcIdsOf(row)}]} columns={[{label:'SPU',value:row=>row.spuId},{label:'类目',value:row=>row.categoryName},{label:'平台类目',value:row=>platformLabel(row)},{label:'平台类目ID',value:row=>row.platformCategoryId},{label:'归类依据',value:row=>row.categorySourceLabel},{label:'在售状态',value:row=>row.saleStatusLabel},{label:'活动',value:row=>row.activityStatusLabel},{label:'活动名称',value:row=>(row.activityNames||[]).join('；')},{label:'加速器',value:row=>row.acceleratorSwitchStatusLabel},{label:'采集时间',value:row=>stamp(row.freshness?.captured||row.captured)},{label:'加站时间',value:row=>pool==='on_sale'?(row.siteJoinDate||'待采集'):''},{label:'SKC',value:row=>skcIdsOf(row).join('；')}]}/>
   {pool==='on_sale'&&<div className="buttons product-list-actions">
    <Button disabled={!rows.length} onClick={openPriceAdjustment}>
     智能生成调价表格（{selected.length?`已选 ${selected.length}`:`当前筛选 ${rows.length}`} 个 SPU）
    </Button>
    <Button variant="outline" disabled={!trafficEntry.count||trafficEntry.opening||data?.mallId!==mall}
     title={trafficEntry.title} onClick={trafficEntry.open}>
     {trafficEntry.opening?'正在打开流量加速器…':`一键去开流量加速器（${trafficEntry.count}）`}
    </Button>
    {professional&&<>
     <select aria-label="批量归类目标" value={batchCategory} disabled={!selected.length||busy||!canBatch} onChange={event=>setBatchCategory(event.target.value)}><option value="">恢复自动匹配</option>{data?.categoryConfig?.rules.map((rule:Row)=><option key={rule.name} value={rule.name}>{rule.name}</option>)}</select>
     <Button disabled={!selected.length||selected.length>500||busy||!canBatch} onClick={categorize}>批量归类（{selected.length}）</Button>
    </>}
   </div>}
   {pool==='on_sale'&&priceScope?.mall===mall&&<PriceAdjustmentModal {...priceScope} onClose={()=>setPriceScope(null)}/>}
   {professional&&pool==='on_sale'&&selected.length>0&&<p className="panelnote">已勾选 {selected.length} 个 SPU。每次最多修改 500 个商品的本地类目，保留已维护规格。</p>}
   {!data?<p>{mall?'正在读取商品状态…':'请先选择店铺。'}</p>:!rows.length?<p>当前筛选没有商品。</p>:<>
    <div className="tablewrap"><table><thead><tr><th>选择</th><th>SPU</th><th>{pool==='not_on_sale'?'下架分类':'在售状态'}</th>{pool==='on_sale'?<><th>活动</th><th>流量加速器</th><th>规格与价格</th></>:<th>状态更新时间</th>}</tr></thead><tbody>
    {batch.visibleRows.map(row=>{
     const skcIds=skcIdsOf(row);
     const previewImages=sanitizeImageList(row.images);
     const rowTitle=String(row.title||('SPU '+row.spuId));
     const passiveTrash=pool==='not_on_sale'&&trashTypeOf(row)==='platform_vanished';
     const rejectedTrash=pool==='not_on_sale'&&trashTypeOf(row)==='review_rejected';
     return <tr key={row.spuId} data-spu-id={row.spuId} data-category={row.categoryName||undefined} data-batch-selected={batch.isSelected(row)}>
     <td><input className="batch-row-check" type="checkbox" aria-label={`选择商品状态 SPU ${row.spuId}`} checked={batch.isSelected(row)} onChange={event=>batch.toggle(row,event.target.checked)}/></td>
     <td>
      {previewImages[0]&&<button type="button" className="product-thumb-preview-btn" style={{width:52,height:52,marginBottom:4}} title="点击查看商品大图" aria-label={`查看 ${rowTitle} 大图`} onClick={()=>openProductImagePreview({title:rowTitle,spuId:String(row.spuId),images:previewImages})}><img className="feature-thumb" src={previewImages[0]} alt="" loading="lazy" referrerPolicy="no-referrer" style={{width:'100%',height:'100%'}}/></button>}
      <div><ProductTitlePreview title={rowTitle} spuId={String(row.spuId)} images={previewImages}>{row.spuId}</ProductTitlePreview></div>
      {row.title&&<small className="panelnote" style={{display:'block',maxWidth:240,overflow:'hidden',textOverflow:'ellipsis',whiteSpace:'nowrap'}} title={row.title}><ProductTitlePreview title={rowTitle} spuId={String(row.spuId)} images={previewImages}>{row.title}</ProductTitlePreview></small>}
      {skcIds.length>0&&<small className="panelnote" style={{display:'block',overflowWrap:'anywhere'}}>SKC {skcIds.join(' / ')}</small>}
      {passiveTrash&&<>
       {row.categoryName&&<small className="site-join-source">类目：{row.categoryName}</small>}
       {row.minDeclaredPrice!=null&&row.maxDeclaredPrice!=null&&<small className="site-join-source">申报价：{declaredPriceRange(row)}</small>}
      </>}
      {pool==='on_sale'&&<>
       <span className="tag" title={row.categorySourceLabel}>{row.categoryName||'未分类'}</span>
       <small className="panelnote" style={{display:'block'}}>{row.categorySourceLabel}</small>
       <small className="panelnote" style={{display:'block',maxWidth:300,overflowWrap:'anywhere'}}>{row.platformCategoryConflict?'平台类目冲突，待核对':platformLabel(row)?'平台：'+platformLabel(row):'平台类目待采集'}{row.platformCategoryId?<><br/>类目 ID {row.platformCategoryId}</>:null}</small>
       <small className="site-join-source">加站时间：{row.siteJoinDate||'待采集'}{row.siteJoinDate&&row.siteJoinSourceLabel&&<> · {row.siteJoinSourceLabel}{row.siteJoinConflict&&'，待核对'}</>}</small>
       <Button variant="ghost" onClick={()=>setEditingProduct(row)}>维护商品</Button>
       <Button variant="ghost" onClick={()=>onTrackSpu?.(String(row.spuId), mall)}>全程追踪</Button>
      </>}
     </td>
     <td><span className={'tag '+(pool==='on_sale'?'green':passiveTrash?'amber':rejectedTrash?'sku-unjoined-label':'')}>
      {pool==='not_on_sale'?(row.trashTypeLabel||(rejectedTrash?'未加站（核价未通过）':passiveTrash?'被动下架（平台消亡）':'主动下架')):row.saleStatusLabel}
     </span>
      {pool==='on_sale' && <ProductTrackingSummary product={row} period={orderFilter.period}/>}
      {passiveTrash&&row.vanishedReason&&<p className="panelnote">{row.vanishedReason}</p>}
      {rejectedTrash&&row.unjoinedReason&&<p className="panelnote">{row.unjoinedReason}</p>}
      {row.freshness?.stale&&<p className="panelnote">在售快照较旧</p>}
     </td>
     {pool==='on_sale'?<>
      <td><span className={'tag '+(row.activityStatus==='enrolled'?'green':'amber')}>{row.activityStatusLabel}</span>{row.activityNames.map((name:string)=><div key={name}>{name}</div>)}</td>
      <td>{row.fluxNewProductPending?<span className="tag amber">新品待出数（刚加站，流量页尚未出数）</span>:<>
       <span className={'tag '+(row.acceleratorSwitchStatus==='enabled'?'green':'amber')}>{row.longTermBoost?'流量长期加速中':row.acceleratorSwitchStatusLabel||'待确认'}</span>
       {row.longTermBoost&&<p className="panelnote">已豁免巡店常规维护预警</p>}
       {(row.accelerators||[]).map((entry:Row,index:number)=><p className="panelnote" key={index}>{entry.siteName} · {entry.statusLabel}{entry.freshness.stale?'（较旧）':''}<br/>{entry.status==='unknown'&&entry.evidence?<>{entry.evidence}<br/></>:null}{entry.priceKind==='offer'?'开启报价':'开启后价格'}：{money(entry.price,entry.currency)}{entry.skuId?' · SKU '+entry.skuId:''}<br/>{stamp(entry.freshness.captured)}</p>)}
       {!row.accelerators.length&&<p className="panelnote">开启后价格待采集</p>}
      </>}</td>
      <td>{row.priceTierLabel&&<>
       <span className={'tag '+(row.priceTier==='below_bare'?'red':
        row.priceTier==='activity_eligible'||row.priceTier==='dual_boost_active'?'green':'amber')}
        title={row.priceTierReason}>{row.priceTierLabel}</span>
       <small className="site-join-source">申报价：{declaredPriceRange(row)}{row.needsPriceAdjustment&&' · 待降价对齐'}</small>
       {row.priceTier==='below_bare'&&<small className="red">整款跳过，待人工处理</small>}
      </>}
      <details><summary>{row.unjoinedSkuCount>0
       ? `${row.activeSkuCount} 个在售规格（另 ${row.unjoinedSkuCount} 个未加站）· 展开`
       : `${row.skuCount} 个规格 · 展开`}</summary>
       {row.matchedPresetName&&<p className="panelnote">价格预设：{row.matchedPresetName}</p>}
       {row.priceTierReason&&<p className="panelnote">{row.priceTierReason}</p>}
       <table><thead><tr><th>规格 / SKU</th><th>申报价</th><th>整款档位 / 标准价</th><th>报名活动与活动价</th><th>开启后价格 / 报价</th></tr></thead><tbody>
        {row.skus.map((sku:Row,skuIndex:number)=>{
         const unjoined=isUnjoinedPriceVariant(sku);
         return <tr key={sku.skcId+'|'+sku.skuId+'|'+skuIndex} className={unjoined?'sku-unjoined':undefined}>
         <td>{sku.specification||'规格待采集'}{sku.specificationSource==='local_maintenance'&&<small> · 本地维护</small>}{sku.specificationSource==='price_review_record'&&<small> · 核价记录补齐</small>}<br/>
          {unjoined&&<><span className="tag sku-unjoined-label">{sku.skuSiteReviewLabel||'核价未通过 · 未加站'}</span><br/></>}
          <small>SKC {sku.skcId}<br/>SKU {sku.skuId||'待确认'}{sku.skuCode?<><br/>{sku.skuCode}</>:null}</small>
         </td><td>{money(sku.declaredPrice,sku.currency)}</td><td>
         {unjoined?<small>未加站，不计入调价与预警</small>:<>
          {row.priceTierLabel&&<div className={row.priceTier==='below_bare'?'red':undefined}>{row.priceTierLabel}</div>}
          <small>标准活动价：{sku.activityPrice==null?'—':money(sku.activityPrice)}<br/>标准裸跑价：{sku.barePrice==null?'—':money(sku.barePrice)}</small>
         </>}
        </td><td>
         {unjoined?'—':sku.activities.length?sku.activities.map((item:Row,index:number)=><div key={index}>{item.activityName||item.activityTypeName||item.enrollId} · {item.siteName||'站点待确认'}<br/>{item.statusLabel} · {money(item.activityPrice,item.currency||'CNY')}<br/><small>{stamp(item.freshness.captured)}{item.freshness.stale?' · 较旧':''}</small></div>):'未读到当前报名记录'}
        </td><td>{unjoined?'—':row.accelerators.filter((entry:Row)=>entry.skuId===sku.skuId&&entry.price!=null).length?row.accelerators.filter((entry:Row)=>entry.skuId===sku.skuId&&entry.price!=null).map((entry:Row,index:number)=><div key={index}>{entry.siteName} · {money(entry.price,entry.currency)}<br/><small>{entry.priceKind==='offer'?'开启报价':'开启后价格'}{entry.freshness.stale?' · 较旧':''}</small></div>):'待采集'}</td></tr>
        })}
       </tbody></table>
      </details></td>
     </>:<td>{stamp(row.captured)}
      {passiveTrash&&<>
       {row.productCreatedDate&&<small className="site-join-source">创建时间：{row.productCreatedDate}</small>}
       {row.siteJoinDate&&<small className="site-join-source">加站时间：{row.siteJoinDate}</small>}
      </>}
     </td>}
    </tr>})}
    </tbody></table></div>
    {batch.pageCount>1&&<div className="buttons"><Button variant="outline" aria-label="底部上一页" disabled={batch.page<=1} onClick={()=>batch.setPage(batch.page-1)}>上一页</Button><span>第 {batch.page} / {batch.pageCount} 页 · {batch.pageStart}–{batch.pageEnd} / {batch.totalVisible} 个 SPU</span><Button variant="outline" aria-label="底部下一页" disabled={batch.page>=batch.pageCount} onClick={()=>batch.setPage(batch.page+1)}>下一页</Button></div>}
   </>}
   {coverage}
  </section>}
 </div>;
}
