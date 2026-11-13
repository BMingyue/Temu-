const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),crypto=require('node:crypto');
const {chromium}=require('./local_tools/dxm-uploader/_internal/playwright/driver/package');
const content=fs.readFileSync(path.join(__dirname,'gpt_chrome_extension/content.js'),'utf8'),worker=fs.readFileSync(path.join(__dirname,'gpt_chrome_extension/service-worker.js'),'utf8');
const kind='attachment-observation-tick',extensionId='fixture-extension';
const sender={id:extensionId,frameId:0,url:'https://chatgpt.com/c/fixture',tab:{id:7,url:'https://chatgpt.com/c/fixture'}};
function workerHarness(manual=false){
 const timers=[],listeners=[],effects=[];let listener;
 const empty={addListener(){},removeListener(){}};
 const chrome={runtime:{id:extensionId,onMessage:{addListener(fn){listener=fn}},onInstalled:empty,onStartup:empty},storage:{local:{async get(){return {}},async set(){},async remove(){}}},downloads:{onCreated:empty,onChanged:empty},alarms:{create(){},onAlarm:empty},tabs:new Proxy({},{get:(_target,name)=>(...args)=>{effects.push([name,...args]);throw Error('Fixture forbids tab effects')}})};
 const context={chrome,URL,Promise,Date,AbortController,navigator:{userAgent:'Chrome/156'},crypto:{randomUUID:()=> 'fixture-worker'},createWorkbenchPairing:()=>({getToken:async()=> 'fixture-token'}),setTimeout:manual?(fn,ms)=>{timers.push({fn,ms});return timers.length}:setTimeout,clearTimeout:manual?()=>{}:clearTimeout,fetch:()=>{effects.push(['fetch']);throw Error('Fixture forbids network')}};
 context.globalThis=context;vm.runInNewContext(worker,context);
 return {timers,effects,dispatch(message= {type:kind},from=sender){let reply;const promise=new Promise(resolve=>reply=resolve);const pending=listener(message,from,reply);return {pending,promise}},direct:(message,from,reply)=>listener(message,from,reply)};
}
const result={mode:'fresh isolated DOM plus independent extension-worker VM; no live profile, network, backend or send actions',content_sha256:crypto.createHash('sha256').update(content).digest('hex'),worker_sha256:crypto.createHash('sha256').update(worker).digest('hex'),checks:[],network_requests:0,page_errors:[],send_clicks:0};
async function check(name,fn){await fn();result.checks.push(name)}
const task={job_id:'abcdef1234567890abcdef1234567890',workflow_mode:'single_image_chat_v1',step_number:3,step_token:'tick-step-three',step_phase:'ready',prompt:'fixture-own-marker prompt',prompt_marker:'fixture-own-marker',attachments:[{name:'01-template.png',type:'image/png',base64:'AA=='},{name:'02-main.png',type:'image/png',base64:'AQ=='}]};
const names=task.attachments.map((item,index)=>task.job_id.slice(0,12)+'-s3-a'+(index+1)+'-'+item.name);
const picture=color=>'data:image/svg+xml;base64,'+Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><rect width="64" height="64" fill="${color}"/></svg>`).toString('base64');
const file=(name,index=0)=>`<div class="file"><button type="button" aria-haspopup="dialog" aria-label="${name}"><img width="64" height="64" alt="Image" src="${picture(index?'blue':'red')}"></button><button type="button" data-remove="true" aria-label="移除“${name}”">x</button></div>`;
const compact=(name,index=0)=>file(name,index).replace(/width="64" height="64"/g,'width="16" height="16"');
const fixture=content.replace('module.exports={',`module.exports={releaseIsolatedWorkflow,attachmentPresence,attachmentObservationTick,attachmentSourceIdentity,fixtureReceipt:(task,change={})=>{const scope=attachmentScope();selectedAttachments={key:attachmentKey(task),scope,box:composer(),form:composer().closest('form'),names:referenceItems(task).map(item=>uploadName(task,item)),emptyBeforeSelection:true,at:Date.now(),...change}},`)
 .replace("if(!composerText().trim()&&!attachmentPresence()){location.href='https://chatgpt.com/';return}","if(!composerText().trim()&&!attachmentPresence()){window.__wentHome=true;return}");
assert.notEqual(fixture,content);
(async()=>{
 await check('worker rejects invalid origins, extension IDs, frames, tab IDs and caller-controlled fields without timers',async()=>{
  const h=workerHarness(true),bad=[null,{}, {...sender,id:'other-extension'}, {...sender,frameId:1}, {...sender,frameId:undefined}, {...sender,tab:undefined},...[-1,NaN,Infinity,0.5].map(id=>({...sender,tab:{...sender.tab,id}})),...['http://chatgpt.com/','https://chatgpt.com.evil/','https://chatgpt.com:8443/','https://u:p@chatgpt.com/','chrome-extension://fixture-extension/'].map(url=>({...sender,url})),{...sender,tab:{...sender.tab,url:'https://example.invalid/'}}];
  for(const from of bad){const v=h.dispatch({type:kind},from);assert.equal(v.pending,false);assert.equal((await v.promise).ok,false)}
  for(const extra of [{duration:0},{url:'https://example.invalid/'},{script:'arbitrary'},{dom:'arbitrary'}]){const v=h.dispatch({type:kind,...extra});assert.equal(v.pending,false);assert.equal((await v.promise).ok,false)}
  assert.equal(h.timers.length,0);assert.deepEqual(h.effects,[]);
 });
 await check('worker waits exactly its fixed 500ms and rejects duplicate inflight requests per tab',async()=>{
  const h=workerHarness(true),first=h.dispatch();assert.equal(first.pending,true);assert.equal(h.timers.length,1);assert.equal(h.timers[0].ms,500);
  const duplicate=h.dispatch();assert.equal(duplicate.pending,false);assert.equal((await duplicate.promise).ok,false);assert.equal(h.timers.length,1);
  const secondTab=h.dispatch({type:kind},{...sender,tab:{...sender.tab,id:8}});assert.equal(secondTab.pending,true);assert.equal(h.timers.length,2);
  h.timers[0].fn();assert.deepEqual(JSON.parse(JSON.stringify(await first.promise)),{ok:true,type:kind,tick_ms:500});h.timers[1].fn();await secondTab.promise;
  const again=h.dispatch();assert.equal(again.pending,true);h.timers[2].fn();await again.promise;assert.deepEqual(h.effects,[]);
 });
 await check('a closed response channel cannot retain an inflight tick',async()=>{
  const h=workerHarness(true);assert.equal(h.direct({type:kind},sender,()=>{throw Error('closed channel')}),true);h.timers[0].fn();const again=h.dispatch();assert.equal(again.pending,true);h.timers[1].fn();await again.promise;assert.deepEqual(h.effects,[]);
 });
 const h=workerHarness(),browser=await chromium.launch({executablePath:process.env.WORKBENCH_TEST_CHROME||path.join(__dirname,'runtime/gpt-chrome/chrome-win64/chrome.exe'),headless:true}),page=await browser.newPage();
 page.on('pageerror',e=>result.page_errors.push(e.message));
 await page.exposeFunction('__workerTick',message=>h.dispatch(message).promise);
 await page.route('**/*',route=>{if(route.request().url().startsWith('https://chatgpt.com/c/fixture'))return route.fulfill({contentType:'text/html',body:'<!doctype html><html><body></body></html>'});result.network_requests++;return route.abort()});
 async function load(html=names.map(file).join(''),mode='worker'){
  await page.goto('https://chatgpt.com/c/fixture');await page.setContent(`<form><div id="tray">${html}</div><textarea id="prompt-textarea"></textarea><button type="button" data-testid="send-button" onclick="window.__sends++">Send</button></form>`);
  await page.evaluate(mode=>{
   window.module={exports:{}};window.__sends=0;window.__removed=0;window.__isolates=0;window.__wentHome=false;window.__timers=[];window.__nativeTimeout=setTimeout.bind(window);window.__nativeInterval=setInterval.bind(window);
   Object.defineProperty(document,'visibilityState',{configurable:true,get:()=> 'hidden'});
   window.chrome={runtime:{getManifest:()=>({version:'fixture'}),sendMessage:message=>{if(message.type==='attachment-observation-tick'){if(mode==='invalid')return Promise.resolve({ok:true,type:message.type,tick_ms:0});if(mode==='lost')return new Promise(()=>{});if(mode==='reject')return Promise.reject(Error('fixture-private-error'));return window.__workerTick(message)}if(message.type==='isolate-runner'){window.__isolates++;return Promise.resolve({ok:true})}throw Error('Fixture forbids API messages')}}};
   document.addEventListener('click',event=>{const remove=event.target.closest('[data-remove]');if(remove){window.__removed++;remove.closest('.file')?.remove();window.__onRemove?.(window.__removed)}});
  },mode);
  await page.addScriptTag({content:fixture});await page.waitForFunction(()=>[...document.images].every(image=>image.complete));
 }
 async function receipt(current=task,change={}){await page.evaluate(({current,change})=>module.exports.fixtureReceipt(current,change),{current,change})}
 async function wait(timeout=3500,current=task){return page.evaluate(async({timeout,current})=>{const start=performance.now();try{const state=await module.exports.waitAttachments(current,timeout);return {ok:true,elapsed:performance.now()-start,state}}catch(e){return {ok:false,elapsed:performance.now()-start,message:e.message,code:e.code}}},{timeout,current})}
 const stats=value=>JSON.parse(value.message.match(/采样 (\{[^}]+\})/)[1]);
 try{
  await check('independent worker tick observes real DOM for at least 2s while page 500ms timers are delayed 90s',async()=>{
   await load();await receipt();await page.evaluate(()=>{window.setTimeout=(fn,ms,...args)=>{window.__timers.push(ms);return window.__nativeTimeout(fn,ms===500?90000:ms,...args)}});const v=await wait();assert.equal(v.ok,true);assert(v.elapsed>=2000&&v.elapsed<6500);assert.equal(v.state.exactNamedImages,2);assert.deepEqual(await page.evaluate(()=>window.__timers.filter(ms=>ms===500)),[]);
  });
  await check('the original absolute deadline forbids success before 2s or after the budget',async()=>{
   await load();await receipt();const v=await wait(1400);assert.equal(v.ok,false);assert(v.elapsed>=1400&&v.elapsed<3000);const s=stats(v);assert(s.ready>=2);assert(s.max_gap_ms>=450);assert(s.background===s.poll);assert(s.overshoot_ms>=0);assert.equal(s.operation_error,0);assert(!v.message.includes('abcdef')&&!v.message.includes('data:'));
  });
  await check('the default 120s deadline is rechecked after a late reply with only one positive observation',async()=>{
   await load();await receipt();await page.evaluate(()=>{
    const bar=document.createElement('span');bar.setAttribute('role','progressbar');bar.style.cssText='display:block;width:40px;height:20px';document.querySelector('form').append(bar);
    const original=window.chrome.runtime.sendMessage;window.__wall=0;Date.now=()=>window.__wall;
    window.chrome.runtime.sendMessage=message=>original(message).then(reply=>{if(message.type==='attachment-observation-tick'){window.__wall+=90000;bar.remove()}return reply});
   });
   const v=await page.evaluate(async value=>{try{await module.exports.waitAttachments(value);return {ok:true}}catch(e){return {ok:false,message:e.message,clock:Date.now()}}},task);
   assert.equal(v.ok,false);assert.equal(v.clock,180000);const s=stats(v);assert.equal(s.poll,2);assert.equal(s.ready,1);assert.equal(s.max_gap_ms,90000);assert.equal(s.elapsed_ms,180000);assert.equal(s.overshoot_ms,60000);
  });
  await check('invalid, rejected, missing and lost runtime replies conservatively sleep instead of spinning',async()=>{
   for(const mode of ['invalid','reject','missing','lost']){await load(undefined,mode);if(mode==='missing')await page.evaluate(()=>delete window.chrome.runtime.sendMessage);const v=await wait(650);assert.equal(v.ok,false);assert(v.elapsed>=650&&v.elapsed<3500);assert(stats(v).poll<=3);assert.equal(stats(v).identity_change,0)}
  });
  await check('a layout exception gets fixed operation classification without raw exception text',async()=>{
   await load();await receipt();await page.evaluate(()=>window.__nativeTimeout(()=>{document.querySelector('img').getBoundingClientRect=()=>{throw Error('private-source-url-and-text')}},700));const v=await wait();assert.equal(v.ok,false);assert.match(v.message,/附件状态检查异常/);assert(!v.message.includes('private-source'));assert.equal(stats(v).operation_error,1);
  });
  await check('a temporary upload interruption still resets the full 2s stability window',async()=>{
   await load();await receipt();await page.evaluate(()=>{const bar=document.createElement('span');bar.setAttribute('role','progressbar');bar.style.cssText='display:block;width:40px;height:20px';window.__nativeTimeout(()=>document.querySelector('form').append(bar),700);window.__nativeTimeout(()=>bar.remove(),1300)});const v=await wait(2600);assert.equal(v.ok,false);assert(stats(v).uploading>=1);assert(stats(v).not_ready>=1);assert.match(v.message,/连续稳定时间不足/);
  });
  await check('named and receipt-backed unnamed blob source churn still resets identity and refuses sending',async()=>{
   for(const mode of ['named','unnamed','compact']){await load(mode==='compact'?names.map(compact).join(''):undefined);await receipt();await page.evaluate(unnamed=>{if(unnamed)document.querySelectorAll('[aria-haspopup="dialog"]').forEach(b=>b.removeAttribute('aria-label'));window.__churn=window.__nativeInterval(()=>document.querySelectorAll('img').forEach((image,index)=>{image.src=URL.createObjectURL(new Blob([`<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><rect width="64" height="64" fill="${index?'blue':'red'}"/></svg>`],{type:'image/svg+xml'}))}),200)},mode==='unnamed');const v=await wait(2600);await page.evaluate(()=>clearInterval(window.__churn));assert.equal(v.ok,false);assert(stats(v).identity_change>=2);assert.match(v.message,/连续稳定时间不足/)}
  });
  await check('parent filename metadata is attributes-only, unique and does not change raw or card counts',async()=>{
   await load();const s=await page.evaluate(value=>module.exports.attachmentState(value),task);assert.equal(s.ready,true);assert.equal(s.exactNamedImages,2);assert.equal(s.namedImages,2);assert.equal(s.uniqueAttachments,2);assert.equal(s.rawImages,2);assert.equal(s.rawThumbnails,0);
   await load(names.map((name,index)=>file(name,index).replace(`aria-label="${name}"`,`data-file-name="${name}"`)).join(''));assert.equal((await page.evaluate(value=>module.exports.attachmentState(value),task)).exactNamedImages,2);
  });
  await check('multiple images, wrong names, nearest wrong button and bare item names do not supply exact parent ownership',async()=>{
   await load(`<button type="button" aria-haspopup="dialog" aria-label="${names.join(' ')}"><img width="64" height="64" alt="Image" src="${picture('red')}"><img width="64" height="64" alt="Image" src="${picture('blue')}"></button>`);let s=await page.evaluate(value=>module.exports.attachmentState(value),task);assert.equal(s.ready,false);assert.equal(s.exactNamedImages,0);assert.equal(s.uniqueAttachments,2);
   for(const wrong of ['foreign.png',names[1].replace('-s3-','-s2-')]){await load(file(names[0])+file(wrong,1).replace('alt="Image"',`alt="${task.attachments[1].name}"`));s=await page.evaluate(value=>module.exports.attachmentState(value),task);assert.equal(s.ready,false)}
   await load(task.attachments.map((a,i)=>file(a.name,i)).join(''));s=await page.evaluate(value=>module.exports.attachmentState(value),task);assert.equal(s.ready,true);assert.equal(s.exactNamedImages,0);
   await load(`<button type="button" aria-haspopup="dialog" aria-label="${names[0]}"><span role="button"><img width="64" height="64" alt="Image" src="${picture('red')}"></span></button>`);s=await page.evaluate(value=>module.exports.attachmentState(value),task);assert.equal(s.ready,false);assert.equal(s.exactNamedImages,0);
  });
  await check('outside-scope, history, dialog, overlay and parent text never donate attachment filename metadata',async()=>{
   await load(`<button type="button" aria-haspopup="dialog" aria-label="${names[0]}"><div id="local"><img width="64" height="64" alt="Image" src="${picture('red')}"></div></button>`);const outside=await page.evaluate(()=>module.exports.composerAttachmentSnapshot(document.querySelector('#local')));assert.equal(outside.cards.length,1);assert(!outside.cards[0].text.includes(names[0]));
   for(const wrapper of ['<div data-message-author-role="assistant">','<div role="dialog">','<div data-composer-overlay-floating-ui="true">']){await load(wrapper+names.map(file).join('')+'</div>');const s=await page.evaluate(value=>module.exports.attachmentState(value),task);assert.equal(s.ready,false);assert.equal(s.exactNamedImages,0)}
   await load(names.map((name,i)=>file('',i).replace('aria-label=""',`aria-label="" data-note="${name}"`).replace('<img',`${name}<img`)).join(''));assert.equal((await page.evaluate(value=>module.exports.attachmentState(value),task)).ready,false);
  });
  await check('compact file buttons need this exact receipt and parent full names while raw counts stay unchanged',async()=>{
   const duplicateSuffix=names[1].replace(/\.png$/,'(1).png');await load(compact(names[0])+compact(duplicateSuffix,1));let s=await page.evaluate(value=>module.exports.attachmentState(value),task);assert.equal(s.ready,false);assert.equal(s.rawImages,0);assert.equal(s.rawThumbnails,0);assert.equal(s.uniqueAttachments,2);assert.equal(await page.evaluate(()=>module.exports.attachmentPresence()),true);
   await receipt();s=await page.evaluate(value=>module.exports.attachmentState(value),task);assert.equal(s.ready,true);assert.equal(s.exactNamedImages,2);assert.equal(s.rawImages,0);assert.equal(s.uniqueAttachments,2);const v=await wait();assert.equal(v.ok,true);assert(v.elapsed>=2000);await page.evaluate(value=>module.exports.releaseIsolatedWorkflow(value),task);assert.equal(await page.evaluate(()=>window.__removed),2);assert.equal(await page.evaluate(()=>window.__wentHome),true);
  });
  await check('compact receipts reject wrong step, expiry, future time, nonempty selection and replacement composer',async()=>{
   for(const mode of ['key','expired','future','empty','box']){await load(names.map(compact).join(''));await receipt(task,mode==='key'?{key:'foreign'}:mode==='expired'?{at:Date.now()-700000}:mode==='future'?{at:Date.now()+700000}:mode==='empty'?{emptyBeforeSelection:false}:{});if(mode==='box')await page.locator('textarea').evaluate(box=>box.replaceWith(box.cloneNode(true)));const s=await page.evaluate(value=>module.exports.attachmentState(value),task);assert.equal(s.ready,false,mode);await page.evaluate(value=>module.exports.releaseIsolatedWorkflow(value),task);assert.equal(await page.evaluate(()=>window.__removed),0,mode);assert.equal(await page.evaluate(()=>window.__isolates),1,mode)}
  });
  await check('foreign, duplicated, unnamed or bare-parent compact files never disappear from the rejection chain',async()=>{
   for(const html of [names.map(compact).join('')+compact('foreign.png'),names.map(file).join('')+compact('foreign.png'),compact(names[0])+compact('foreign.png',1),compact(names[0])+compact(names[0],1),names.map((name,i)=>compact('',i).replace('alt="Image"',`alt="${name}"`)).join(''),task.attachments.map((a,i)=>compact(a.name,i).replace('alt="Image"',`alt="${names[i]}"`)).join('')]){await load(html);await receipt();const s=await page.evaluate(value=>module.exports.attachmentState(value),task);assert.equal(s.ready,false);await page.evaluate(value=>module.exports.releaseIsolatedWorkflow(value),task);assert.equal(await page.evaluate(()=>window.__removed),0);assert.equal(await page.evaluate(()=>window.__wentHome),false)}
   await load(compact(names[0]).replace(`aria-label="${names[0]}"`,`aria-label="${names[0]}" title="${task.attachments[1].name}"`)+compact(names[1],1));await receipt();assert.equal((await page.evaluate(value=>module.exports.attachmentState(value),task)).ready,false);
  });
  await check('zero-size, multi-image, outside-scope and excluded compact previews grant no evidence; legacy state keeps its old size path',async()=>{
   for(const html of [names.map(compact).join('').replace(/width="16"/g,'width="0"'),`<button type="button" aria-haspopup="dialog" aria-label="${names[0]}"><img width="16" height="16" src="${picture('red')}"><img width="16" height="16" src="${picture('blue')}"></button>`,...['<div data-message-author-role="assistant">','<div role="dialog">','<div data-composer-overlay-floating-ui="true">'].map(wrapper=>wrapper+names.map(compact).join('')+'</div>')]){await load(html);await receipt();assert.equal((await page.evaluate(value=>module.exports.attachmentState(value),task)).ready,false)}
   await load(names.map(compact).join(''));const snapshot=await page.evaluate(()=>module.exports.composerAttachmentSnapshot(document.querySelector('form'),false));assert.equal(snapshot.cards.length,0);assert.equal(snapshot.imageCount,0);const legacy={job_id:task.job_id,reference:{name:task.attachments[0].name},template_archive:{name:'bundle.zip'}};assert.equal((await page.evaluate(value=>module.exports.attachmentState(value),legacy)).ready,false);
   await load(`<button type="button" aria-haspopup="dialog" aria-label="${names[0]}"><div id="local"><img width="16" height="16" alt="Image" src="${picture('red')}"></div></button>`);assert.equal((await page.evaluate(()=>module.exports.composerAttachmentSnapshot(document.querySelector('#local')))).cards.length,0);
   await load(names.map((name,i)=>`<div data-testid="composer-attachment" title="${name}">${compact(name,i).replace(`aria-label="移除“${name}”"`,`aria-label="Remove ${name}"`)}</div>`).join(''));await receipt();const s=await page.evaluate(value=>module.exports.attachmentState(value),task);assert.equal(s.ready,true);assert.equal(s.uniqueAttachments,2);assert.equal(s.rawImages,0);assert.equal(s.rawThumbnails,2);
  });
  await check('cleanup removes both exact owned files, including the remaining one, without unrelated controls',async()=>{
   await load(`<button type="button" data-unrelated="true" aria-label="Remove ${names[1]}">Unrelated</button>`+names.map(file).join(''));await receipt();await page.evaluate(value=>module.exports.releaseIsolatedWorkflow(value),task);const v=await page.evaluate(()=>({removed:window.__removed,home:window.__wentHome,isolates:window.__isolates,unrelated:!!document.querySelector('[data-unrelated]')}));assert.deepEqual(v,{removed:2,home:true,isolates:0,unrelated:true});
  });
  await check('single-source edit metadata and strict cleanup keep exactly one source attachment',async()=>{
   const one={...task,workflow_input_mode:'single_source_edit',attachments:[task.attachments[0]]};await load(file(names[0]));await receipt(one);const s=await page.evaluate(value=>module.exports.attachmentState(value),one);assert.equal(s.ready,true);assert.equal(s.exactNamedImages,1);await page.evaluate(value=>module.exports.releaseIsolatedWorkflow(value),one);assert.equal(await page.evaluate(()=>window.__removed),1);assert.equal(await page.evaluate(()=>window.__wentHome),true);
  });
  await check('cleanup refuses absent, wrong-step, nonempty-before, expired, replaced-composer or bare-name receipts',async()=>{
   for(const mode of ['absent','key','emptyBeforeSelection','expired','box','bare']){await load(mode==='bare'?task.attachments.map((a,i)=>file(a.name,i)).join(''):undefined);if(mode!=='absent')await receipt(task,mode==='key'?{key:'other-step'}:mode==='emptyBeforeSelection'?{emptyBeforeSelection:false}:mode==='expired'?{at:Date.now()-700000}:{});if(mode==='box')await page.locator('#prompt-textarea').evaluate(box=>box.replaceWith(box.cloneNode(true)));await page.evaluate(value=>module.exports.releaseIsolatedWorkflow(value),task);const v=await page.evaluate(()=>({removed:window.__removed,isolates:window.__isolates,home:window.__wentHome}));assert.deepEqual(v,{removed:0,isolates:1,home:false},mode)}
  });
  await check('cleanup refuses extra, duplicate, uploading, unloaded and foreign-draft attachments before any removal',async()=>{
   for(const mode of ['extra','duplicate','uploading','unloaded','draft']){await load(mode==='extra'?names.map(file).join('')+file('foreign.png'):mode==='duplicate'?file(names[0])+file(names[0],1):undefined);await receipt();await page.evaluate(mode=>{if(mode==='draft')document.querySelector('textarea').value='foreign draft';if(mode==='unloaded')Object.defineProperty(document.querySelector('img'),'complete',{get:()=>false});if(mode==='uploading'){const bar=document.createElement('span');bar.setAttribute('role','progressbar');bar.style.cssText='display:block;width:40px;height:20px';document.querySelector('form').append(bar)}},mode);await page.evaluate(value=>module.exports.releaseIsolatedWorkflow(value),task);assert.equal(await page.evaluate(()=>window.__removed),0,mode);assert.equal(await page.evaluate(()=>window.__isolates),1,mode)}
  });
  await check('foreign attachment or foreign draft injected after the first removal stops cleanup immediately',async()=>{
   for(const mode of ['attachment','compact','draft','source']){await load(mode==='compact'?names.map(compact).join(''):undefined);await receipt();await page.evaluate(({mode,task,foreign})=>{if(mode==='draft')document.querySelector('textarea').value=task.prompt;window.__onRemove=count=>{if(count!==1)return;if(mode==='draft')document.querySelector('textarea').value='foreign draft';else if(mode==='attachment'||mode==='compact')document.querySelector('#tray').insertAdjacentHTML('beforeend',foreign);else document.querySelector('img').src='data:image/svg+xml;base64,'+btoa('<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><rect width="64" height="64" fill="green"/></svg>')}},{mode,task,foreign:mode==='compact'?compact('foreign.png'):file('foreign.png')});await page.evaluate(value=>module.exports.releaseIsolatedWorkflow(value),task);const v=await page.evaluate(()=>({removed:window.__removed,isolates:window.__isolates,home:window.__wentHome,draft:document.querySelector('textarea').value,remaining:document.querySelectorAll('.file').length}));assert.equal(v.removed,1);assert.equal(v.isolates,1);assert.equal(v.home,false);if(mode==='draft')assert.equal(v.draft,'foreign draft');if(mode==='attachment'||mode==='compact')assert.equal(v.remaining,2)}
  });
  result.send_clicks=await page.evaluate(()=>window.__sends);assert.equal(result.send_clicks,0);assert.equal(result.network_requests,0);assert.deepEqual(result.page_errors,[]);assert.deepEqual(h.effects,[]);result.passed=true;
 }catch(error){result.passed=false;result.error=error.stack;throw error}
 finally{const out=path.join(__dirname,'data/verification/20261104-attachment-tick');fs.mkdirSync(out,{recursive:true});fs.writeFileSync(path.join(out,'result.json'),JSON.stringify(result,null,2));await browser.close()}
 console.log(JSON.stringify({passed:result.passed,checks:result.checks.length,content_sha256:result.content_sha256,worker_sha256:result.worker_sha256,network_requests:result.network_requests,send_clicks:result.send_clicks,page_errors:result.page_errors.length}));
})().catch(error=>{console.error(error);process.exitCode=1});
