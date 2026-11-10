const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {chromium}=require('./local_tools/dxm-uploader/_internal/playwright/driver/package');
const source=fs.readFileSync(path.join(__dirname,'gpt_chrome_extension/content.js'),'utf8');
const code=source.replace('module.exports={','module.exports={prepareUpload,activateUploadControl,');
const task={job_id:'abcdef1234567890abcdef1234567890',workflow_mode:'single_image_chat_v1',step_number:1,step_token:'prepare-token',step_phase:'ready',attachments:[{name:'template.png',type:'image/png',base64:'AA=='},{name:'print.png',type:'image/png',base64:'AQ=='}]};
const fourInputs='<input id="one" type="file" accept="image/*"><input id="chosen" type="file" multiple accept="image/*"><input id="video" type="file" multiple accept="image/*,video/*"><input id="generic" type="file" multiple>';
const html=(unique=false)=>'<form><textarea id="prompt-textarea" data-version="A"></textarea>'+(unique?'<input id="chosen" type="file" multiple accept="image/*">':fourInputs)+'<button id="add" type="button" data-composer-navigation-target="add-context" aria-label="添加文件等内容">+</button></form>';
const result={mode:'fresh isolated headless fixtures; no live browser/profile/backend; accelerated fixture clock except the real React case',source_sha256:crypto.createHash('sha256').update(source).digest('hex'),checks:[],network_requests:0,page_errors:[]};
(async()=>{
 const browser=await chromium.launch({executablePath:process.env.WORKBENCH_TEST_CHROME||path.join(__dirname,'runtime/gpt-chrome/chrome-win64/chrome.exe'),headless:true});
 const page=await browser.newPage();page.on('pageerror',e=>result.page_errors.push(e.message));
 await page.route('**/*',route=>{if(route.request().url().startsWith('https://prepare-fixture.invalid/'))return route.fulfill({contentType:'text/html',body:'<!doctype html><html><body></body></html>'});result.network_requests++;return route.abort()});
 async function load(mode='none',unique=false,slow=false){
  await page.goto('https://prepare-fixture.invalid/start');await page.setContent(html(unique));
  await page.evaluate(({mode,slow})=>{
   window.module={exports:{}};window.__now=0;window.__sleeps=[];window.__events=[];window.__changes=0;window.__nativeClicks=0;window.__posts=[];window.__mutationAt=null;window.__result=null;
   window.chrome={runtime:{getManifest:()=>({version:'fixture'}),sendMessage:async m=>{window.__posts.push(m);return {ok:true,value:{ok:true}}}}};
   const nativeTimer=setTimeout.bind(window);Date.now=()=>window.__now;
   const replace=()=>{const box=document.getElementById('prompt-textarea'),control=document.getElementById('add');box.replaceWith(box.cloneNode(true));control.replaceWith(control.cloneNode(true));window.__mutationAt=window.__now};
   window.__before=()=>{if(mode==='microtask-hydrate')queueMicrotask(replace)};
   window.setTimeout=(callback,delay,...args)=>{window.__sleeps.push(delay);return nativeTimer(()=>{
    window.__now+=delay;
    if(mode==='churn'&&delay===200)replace();
    if(window.__sleeps.length===2){
     if(mode==='hydrate')replace();
     else if(mode==='enable')document.getElementById('add').disabled=false;
     else if(mode==='draft')document.getElementById('prompt-textarea').value='foreign fixture draft';
     else if(mode==='attachment'){const card=document.createElement('div');card.dataset.testid='composer-attachment';card.title='foreign.png';document.querySelector('form').append(card)}
     else if(mode==='task')window.__task.step_token='other-token';
     else if(mode==='route')history.pushState({},'', '/other-chat');
    }
    callback(...args);
   },slow?10:1)};
   if(mode==='disabled'||mode==='enable')document.getElementById('add').disabled=true;
   document.addEventListener('pointerdown',event=>{
    if(!event.target.matches('#add'))return;window.__events.push({type:'pointerdown',at:window.__now,disabled:event.target.disabled});
    if(mode==='after-node')queueMicrotask(()=>document.getElementById('prompt-textarea').replaceWith(document.getElementById('prompt-textarea').cloneNode(true)));
    if(mode==='after-draft')queueMicrotask(()=>document.getElementById('prompt-textarea').value='foreign fixture draft');
    if(mode==='after-task')queueMicrotask(()=>window.__task.step_token='other-token');
    if(mode==='after-route')queueMicrotask(()=>history.pushState({},'', '/other-chat'));
    document.getElementById('chosen').click();
   });
   document.getElementById('chosen').addEventListener('click',()=>window.__nativeClicks++);
   document.getElementById('chosen').addEventListener('change',event=>{
    window.__changes++;for(const file of event.target.files){const card=document.createElement('div');card.dataset.testid='composer-attachment';card.title=file.name;card.textContent=file.name;document.querySelector('form').append(card)}
   });
  },{mode,slow});
  await page.addScriptTag({content:code});
 }
 async function attach(current=task){return page.evaluate(async value=>{
  window.__task=value;window.__before();let error=null;try{await module.exports.attach(value)}catch(e){error={message:e.message,code:e.code}}
  return {error,now:window.__now,events:window.__events,nativeClicks:window.__nativeClicks,changes:window.__changes,files:document.getElementById('chosen').files.length,posts:window.__posts.length,mutationAt:window.__mutationAt,sleeps:window.__sleeps};
 },current)}
 function noSelection(value){assert.equal(value.files,0);assert.equal(value.changes,0);assert.equal(value.posts,0)}
 async function check(name,fn){await fn();result.checks.push(name)}
 try{
  for(const mode of ['microtask-hydrate','hydrate'])await check(mode+' resets preparation stability before a single owned action',async()=>{
   await load(mode);const v=await attach();assert.equal(v.error,null);assert.equal(v.files,2);assert.equal(v.changes,1);assert.equal(v.nativeClicks,1);assert.equal(v.events.length,1);assert(v.events[0].at-v.mutationAt>=1000);assert.equal(v.events[0].disabled,false);
  });
  await check('a temporarily disabled original control becomes ready before any activation',async()=>{await load('enable');const v=await attach();assert.equal(v.error,null);assert.equal(v.events.length,1);assert(v.events[0].at>=1400);assert.equal(v.events[0].disabled,false)});
  for(const mode of ['disabled','churn'])await check(mode+' remains bounded by the original 30000ms deadline with no actions',async()=>{
   await load(mode);const v=await attach();assert.equal(v.error.code,'workflow_attachment_not_ready');assert.match(v.error.message,/30 秒/);assert.equal(v.now,30000);assert.equal(v.events.length,0);assert.equal(v.nativeClicks,0);noSelection(v);
  });
  for(const [mode,reason] of [['draft',/其他草稿/],['attachment',/已有附件/],['task',/本步骤身份/],['route',/聊天页面/]])await check(mode+' during preparation stops without resetting task identity or authority',async()=>{
   await load(mode);const v=await attach();assert.equal(v.error.code,'workflow_attachment_not_ready');assert.match(v.error.message,reason);assert.equal(v.now,400);assert.equal(v.events.length,0);assert.equal(v.nativeClicks,0);noSelection(v);
  });
  await check('trusted user interaction cancels preparation and cannot lend file authority',async()=>{
   await load('disabled',false,true);await page.evaluate(value=>{window.__task=value;module.exports.attach(value).then(()=>window.__result={ok:true},e=>window.__result={message:e.message,code:e.code,now:window.__now,events:window.__events,files:document.getElementById('chosen').files.length,changes:window.__changes,posts:window.__posts.length})},task);
   await page.waitForFunction(()=>window.__sleeps.length>=2);await page.keyboard.press('Escape');await page.waitForFunction(()=>window.__result);const v=await page.evaluate(()=>window.__result);assert.equal(v.code,'workflow_upload_interrupted');assert(v.now<30000);assert.equal(v.events.length,0);noSelection(v);
  });
  for(const [mode,reason] of [['after-node',/原 GPT 输入框已移除/],['after-draft',/其他草稿/],['after-task',/本步骤身份/],['after-route',/聊天页面/]])await check(mode+' after owned capture still rejects before file assignment',async()=>{
   await load(mode);const v=await attach();assert.equal(v.error.code,'workflow_attachment_not_ready');assert.match(v.error.message,reason);assert.equal(v.events.length,1);assert.equal(v.nativeClicks,1);noSelection(v);
  });
  await check('the frozen preparation context cannot silently accept a replacement editor',async()=>{
   await load();const v=await page.evaluate(async value=>{const prepared=await module.exports.prepareUpload(value);const box=document.getElementById('prompt-textarea');box.replaceWith(box.cloneNode(true));try{await module.exports.activateUploadControl(prepared.control,value,prepared);return {ok:true}}catch(e){return {message:e.message,code:e.code,events:window.__events,nativeClicks:window.__nativeClicks,files:document.getElementById('chosen').files.length,changes:window.__changes,posts:window.__posts.length}}},task);assert.match(v.message,/原 GPT 输入框已从页面移除/);assert.equal(v.events.length,0);assert.equal(v.nativeClicks,0);noSelection(v);
  });
  await check('a unique local file input still requires stable preparation and supports two attachments',async()=>{await load('none',true);const v=await attach();assert.equal(v.error,null);assert.equal(v.files,2);assert.equal(v.changes,1);assert.equal(v.events.length,0);assert.equal(v.nativeClicks,0);assert(v.now>=3000)});
  await check('single-source edit keeps one exact source attachment and its existing readiness checks',async()=>{await load('none',true);const v=await attach({...task,workflow_input_mode:'single_source_edit',attachments:[task.attachments[0]]});assert.equal(v.error,null);assert.equal(v.files,1);assert.equal(v.changes,1);assert.equal(v.events.length,0)});
  await check('multiple logical editors are never treated as one prepared composer',async()=>{await load();await page.locator('form').evaluate(form=>form.append(document.createElement('textarea')));const v=await attach();assert.match(v.error.message,/多个输入框/);assert.equal(v.events.length,0);noSelection(v)});
  await check('multiple marked upload entries never grant preparation ownership',async()=>{await load();await page.locator('#add').evaluate(button=>button.after(button.cloneNode(true)));const v=await attach();assert.match(v.error.message,/入口不唯一/);assert.equal(v.events.length,0);noSelection(v)});
  await check('a remove-only attachment control with zero card and image evidence blocks preparation',async()=>{
   await load();await page.locator('form').evaluate(form=>form.insertAdjacentHTML('beforeend','<button type="button" aria-label="移除“foreign-fixture.png”"></button>'));
   const state=await page.evaluate(value=>module.exports.attachmentState(value),task);assert.equal(state.rawImages,0);assert.equal(state.rawThumbnails,0);assert.equal(state.uniqueAttachments,0);
   const v=await attach();assert.equal(v.error.code,'workflow_attachment_not_ready');assert.match(v.error.message,/已有附件/);assert.equal(v.events.length,0);assert.equal(v.nativeClicks,0);noSelection(v);
  });
  await check('history, dialog, overlay and hidden remove controls do not become current composer attachment evidence',async()=>{
   for(const extra of ['<div data-message-author-role="assistant"><button type="button" aria-label="Remove foreign.png"></button></div>','<div role="dialog"><button type="button" title="DELETE foreign.png"></button></div>','<div data-composer-overlay-floating-ui="true"><button type="button" aria-label="删除 foreign.png"></button></div>','<button type="button" hidden aria-label="移除 foreign.png"></button>','<span role="button" style="display:none" title="remove foreign.png"></span>']){
    await load();await page.locator('form').evaluate((form,extra)=>form.insertAdjacentHTML('beforeend',extra),extra);const v=await attach();assert.equal(v.error,null);assert.equal(v.files,2);assert.equal(v.changes,1);assert.equal(v.events.length,1);
   }
  });
  const store=path.join(__dirname,'node_modules/.pnpm'),esbuild=require(path.join(store,fs.readdirSync(store).find(n=>n.startsWith('esbuild@')),'node_modules/esbuild'));
  const react=esbuild.buildSync({stdin:{contents:`import React,{useState,useRef,useEffect} from 'react';import {createRoot} from 'react-dom/client';const h=React.createElement;function App(){const [version,setVersion]=useState('A'),[files,setFiles]=useState([]),input=useRef(null);useEffect(()=>{window.__hydrate=()=>setVersion('B')},[]);useEffect(()=>{if(version==='B')window.__hydrationAt=performance.now()},[version]);return h('form',null,h('textarea',{id:'prompt-textarea',key:'editor-'+version,'data-version':version}),h('input',{type:'file',accept:'image/*'}),h('input',{id:'chosen',type:'file',multiple:true,accept:'image/*',ref:input,onClick:()=>window.__nativeClicks++,onChange:e=>{window.__changes++;setFiles([...e.target.files].map(f=>f.name))}}),h('input',{type:'file',multiple:true}),h('button',{key:'control-'+version,id:'add',type:'button','data-composer-navigation-target':'add-context','aria-label':'添加文件等内容',onPointerDown:()=>{window.__events.push({version,at:performance.now()});input.current.click()}},'+'),...files.map(name=>h('div',{'data-testid':'composer-attachment',title:name,key:name},name)))}createRoot(document.getElementById('react-root')).render(h(App));`,resolveDir:__dirname,sourcefile:'upload-prepare-react-fixture.js'},bundle:true,write:false,platform:'browser',format:'iife',define:{'process.env.NODE_ENV':'"production"'}}).outputFiles[0].text;
  await check('real React hydration replaces editor and entry during preparation, then the stable new pair captures normally',async()=>{
   await page.goto('https://prepare-fixture.invalid/react');await page.setContent('<div id="react-root"></div>');await page.evaluate(()=>{window.module={exports:{}};window.__events=[];window.__changes=0;window.__nativeClicks=0;window.chrome={runtime:{getManifest:()=>({version:'fixture'}),sendMessage:async()=>({ok:true,value:{ok:true}})}}});await page.addScriptTag({content:react});await page.waitForFunction(()=>window.__hydrate&&document.querySelector('#prompt-textarea'));await page.addScriptTag({content:code});
   const v=await page.evaluate(async value=>{setTimeout(()=>window.__hydrate(),250);let error=null;try{await module.exports.attach(value)}catch(e){error=e.message}return {error,events:window.__events,hydrationAt:window.__hydrationAt,files:document.getElementById('chosen').files.length,changes:window.__changes,nativeClicks:window.__nativeClicks}},task);assert.equal(v.error,null);assert.equal(v.events.length,1);assert.equal(v.events[0].version,'B');assert(v.events[0].at-v.hydrationAt>=1000);assert.equal(v.files,2);assert.equal(v.changes,1);assert.equal(v.nativeClicks,1);
  });
  assert.equal(result.network_requests,0);assert.deepEqual(result.page_errors,[]);result.passed=true;
 }catch(e){result.passed=false;result.error=String(e.stack||e);throw e}
 finally{const directory=path.join(__dirname,'data/verification/20261104-upload-prepare');fs.mkdirSync(directory,{recursive:true});fs.writeFileSync(path.join(directory,'result.json'),JSON.stringify(result,null,2));await browser.close()}
 console.log(JSON.stringify({passed:result.passed,checks:result.checks.length,source_sha256:result.source_sha256,network_requests:result.network_requests,page_errors:result.page_errors.length}));
})().catch(e=>{console.error(e);process.exitCode=1});
