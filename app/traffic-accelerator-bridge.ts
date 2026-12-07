import {useEffect,useRef,useState} from 'react';
import {mingyueToast} from './mingyue-motion';

export type ExtensionReply = {
  ok?: boolean;
  error?: string;
  code?: string;
  retryable?: boolean;
  version?: string;
  capabilities?: string[];
  message?: string;
  panelOnly?: boolean;
  mallId?: string;
  prefilledCount?: number;
  bridgeProtocol?: number;
  bridgeVersion?: string;
  bridgeInstance?: string;
};
export type ExtensionCommand = 'WORKBENCH_PING' | 'WORKBENCH_OPEN_TRAFFIC_ACCELERATOR';
type RequestOptions = {timeoutMs?:number; bridgeInstance?:string; mallId?:string; spuIds?:string[]};
export class ExtensionConnectionError extends Error {
  constructor(message:string,public code:string){super(message);this.name='ExtensionConnectionError';}
}
export const isCurrentBridge=(reply:ExtensionReply)=>reply.bridgeProtocol===2&&typeof reply.bridgeInstance==='string'&&reply.bridgeInstance.length>0;

// A reloaded extension can leave an invalidated legacy listener in this page.
// Only a valid reply from the current bridge may settle a directed request.
export function extensionRequest(command:ExtensionCommand,signal:AbortSignal,{timeoutMs=5000,bridgeInstance,mallId,spuIds}:RequestOptions={}):Promise<ExtensionReply>{
 return new Promise((resolve,reject)=>{
  if(signal.aborted){reject(new ExtensionConnectionError('页面已关闭','ABORTED'));return;}
  if(window.location.origin!=='http://127.0.0.1:5173'){
   reject(new ExtensionConnectionError('请使用启动器打开 http://127.0.0.1:5173，再连接统一工作台插件。','UNSUPPORTED_ORIGIN'));return;
  }
  const id=crypto.randomUUID();
  let unavailable:ExtensionReply|undefined;
  const cleanup=()=>{clearTimeout(timer);window.removeEventListener('message',receive);signal.removeEventListener('abort',abort);};
  const abort=()=>{cleanup();reject(new ExtensionConnectionError('页面已关闭','ABORTED'));};
  const receive=(event:MessageEvent)=>{
   if(event.source!==window||event.origin!==window.location.origin||event.data?.source!=='temu-workbench-extension'||event.data?.id!==id)return;
   const result=event.data.result as ExtensionReply|undefined;
   if(!result||typeof result!=='object')return;
   // Invalid old contexts may answer first, including old replies without a code.
   const invalid=result.code==='EXTENSION_CONTEXT_INVALIDATED'||(!result.ok&&/插件连接已失效|Extension context invalidated/i.test(result.error||''));
   if(invalid){unavailable=result;return;}
   if(bridgeInstance&&result.bridgeInstance!==bridgeInstance&&!(result.code==='BRIDGE_GENERATION_CHANGED'&&isCurrentBridge(result)))return;
   if(command==='WORKBENCH_PING'&&result.ok&&!isCurrentBridge(result)){unavailable={...result,code:'BRIDGE_UPDATE_REQUIRED'};return;}
   cleanup();resolve(result);
  };
  const timer=setTimeout(()=>{
   cleanup();
   if(command==='WORKBENCH_OPEN_TRAFFIC_ACCELERATOR'){
    reject(new ExtensionConnectionError('尚未收到面板打开确认。请先查看卖家标签页；页面会自动恢复连接，不会自动重复打开或启动任务。','OPEN_TIMEOUT'));return;
   }
   const detail=unavailable?.code==='BRIDGE_UPDATE_REQUIRED'
    ?'插件已响应，此页面的连接仍待更新。请将统一助手更新并重载到 0.30.0，本页会自动重连；也可从统一助手弹窗打开面板。'
    :unavailable?'此页面的旧插件连接已失效，正在自动重新连接。若尚未升级，请更新并重载统一助手 0.30.0；也可从统一助手弹窗打开面板。'
    :'尚未收到此页面的插件响应，正在自动重试。请确认工作台和商家后台位于同一浏览器资料，也可从统一助手弹窗打开面板。';
   reject(new ExtensionConnectionError(detail,unavailable?.code||'BRIDGE_TIMEOUT'));
  },timeoutMs);
  window.addEventListener('message',receive);signal.addEventListener('abort',abort,{once:true});
  window.postMessage({source:'temu-workbench-web',id,command,...(bridgeInstance?{bridgeInstance}:{}),
   ...(mallId?{mallId}:{}),...(spuIds?.length?{spuIds}:{})},window.location.origin);
 });
}

export async function checkTrafficAcceleratorBridge(signal:AbortSignal){
 const result=await extensionRequest('WORKBENCH_PING',signal);
 if(!result.ok||!result.capabilities?.includes('traffic-accelerator')||!isCurrentBridge(result)){
  throw new ExtensionConnectionError(result.error||'当前插件尚未提供可用的面板连接，请使用随包统一助手；页面会继续尝试重连。',result.code||'CAPABILITY_MISSING');
 }
 return result;
}

export async function openTrafficAcceleratorForMall(
 signal:AbortSignal,mallId:string,spuIds?:string[],checkBridge=checkTrafficAcceleratorBridge,
){
 if(!/^[1-9]\d{0,39}$/.test(mallId))throw new ExtensionConnectionError('请先在工作台顶部选择当前浏览器店铺，再打开该店的流量加速器面板。','INVALID_MALL_SCOPE');
 const bridge=await checkBridge(signal);
 const result=await extensionRequest('WORKBENCH_OPEN_TRAFFIC_ACCELERATOR',signal,
  {timeoutMs:spuIds?.length?90000:45000,bridgeInstance:bridge.bridgeInstance,mallId,spuIds});
 if(!result.ok)throw new ExtensionConnectionError(result.error||'面板打开失败，请确认已登录 Temu 美国站卖家后台。',result.code||'OPEN_FAILED');
 if(result.panelOnly!==true)throw new ExtensionConnectionError('未取得仅打开面板的确认，请查看卖家标签页后核对。','PANEL_NOT_CONFIRMED');
 if(result.mallId!==mallId)throw new ExtensionConnectionError('未取得所选店铺的面板确认，请核对卖家店铺后再操作。','MALL_NOT_CONFIRMED');
 if(spuIds?.length&&result.prefilledCount!==spuIds.length){
  throw new ExtensionConnectionError('已打开面板，SPU 查询尚未确认。请查看卖家标签页，并确认扩展已更新至 0.30.0。','PREFILL_NOT_CONFIRMED');
 }
 return result;
}

export function useTrafficAcceleratorEntry(mallId:string,spuIds:string[]){
 const [opening,setOpening]=useState(false);
 const request=useRef<AbortController|null>(null);
 const scope=useRef(mallId);
 scope.current=mallId;
 useEffect(()=>{
  setOpening(false);
  return ()=>{request.current?.abort();request.current=null;};
 },[mallId]);
 const valid=[...new Set(spuIds.filter(id=>/^[1-9]\d{0,39}$/.test(id)))];
 const targets=valid.slice(0,500);
 const count=targets.length;
 const title=!count?'当前范围没有可带入的 SPU':valid.length>count?'每次带入前 500 个 SPU':'打开 Temu 流量分析页并带入 SPU 查询';
 async function open(){
  if(!mallId||!count||request.current)return;
  const controller=new AbortController();
  request.current=controller;
  setOpening(true);
  try{
   await openTrafficAcceleratorForMall(controller.signal,mallId,targets,async signal=>{
    const bridge=await checkTrafficAcceleratorBridge(signal);
    if(scope.current!==mallId)throw new ExtensionConnectionError('工作台店铺范围已变化，请在当前范围重新打开面板。','SCOPE_CHANGED');
    return bridge;
   });
   if(!controller.signal.aborted&&scope.current===mallId)mingyueToast({title:'已带入 '+count+' 个 SPU 并完成查询',description:'请在 Temu 流量加速助手核对后启动。',tone:'jade',seal:'流'});
  }catch(error){
   if(!controller.signal.aborted&&scope.current===mallId)mingyueToast({title:'流量加速器打开失败',description:error instanceof Error?error.message:'请重新检测扩展连接。',tone:'cinnabar',seal:'流'});
  }finally{
   if(request.current===controller){request.current=null;setOpening(false);}
  }
 }
 return {count,opening,title,open};
}
