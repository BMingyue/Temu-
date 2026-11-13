const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {chromium}=require('./local_tools/dxm-uploader/_internal/playwright/driver/package');
const source=fs.readFileSync(path.join(__dirname,'gpt_chrome_extension/content.js'),'utf8');
const task={job_id:'abcdef1234567890abcdef1234567890',workflow_mode:'single_image_chat_v1',step_number:4,step_token:'fresh-four',step_phase:'ready',prompt_marker:'WBSTEP-fixture-four',prompt:'fixture prompt',attachments:[{name:'template.png',type:'image/png',base64:'AA=='},{name:'main.png',type:'image/png',base64:'AQ=='}]};
const result={source_sha256:crypto.createHash('sha256').update(source).digest('hex'),checks:[],network_requests:0,page_errors:[],send_clicks:0};
(async()=>{
 const browser=await chromium.launch({executablePath:path.join(__dirname,'runtime/gpt-chrome/chrome-win64/chrome.exe'),headless:true});
 const page=await browser.newPage();page.on('pageerror',e=>result.page_errors.push(e.message));
 await page.route('**/*',route=>{if(route.request().url().startsWith('https://retry-fixture.invalid/'))return route.fulfill({contentType:'text/html',body:'<!doctype html><html><body></body></html>'});result.network_requests++;return route.abort()});
 async function load(mode='good',one=false){
  await page.goto('https://retry-fixture.invalid/start');await page.setContent('<form><textarea id="prompt-textarea"></textarea><input id="chosen" type="file" accept="image/*" multiple><button type="button" aria-label="添加文件等内容">+</button><div id="tray"></div></form>');
  await page.evaluate(({mode})=>{
   window.module={exports:{}};window.__now=0;window.__changes=0;window.__removed=0;window.__posts=[];window.__mutated=false;window.__task=null;window.__sends=0;window.__began=0;
   const native=setTimeout.bind(window);Date.now=()=>window.__now;
   window.setTimeout=(fn,ms,...args)=>native(()=>{window.__now+=ms;window.__tick();fn(...args)},0);
   const remove=(name)=>{const button=document.createElement('button');button.type='button';button.setAttribute('aria-label','移除“'+name+'”');button.addEventListener('click',()=>{window.__removed++;button.remove();if(mode==='inject-after-first'&&window.__removed===1)document.getElementById('tray').append(remove('foreign.png'));if(mode==='draft-after-first'&&window.__removed===1)document.querySelector('textarea').value='foreign draft'});return button};
   window.__tick=()=>{
    const age=window.__now-window.__began;
    if(window.__changes&&age>=110000&&mode!=='uploading')document.getElementById('bar')?.remove();
    if(window.__changes===1&&age>=115000&&!window.__mutated){
     window.__mutated=true;const tray=document.getElementById('tray'),box=document.getElementById('prompt-textarea');
     if(mode==='foreign')tray.lastElementChild.setAttribute('aria-label','移除“foreign.png”');
     if(mode==='generic')tray.lastElementChild.setAttribute('aria-label','Remove');
     if(mode==='extra')tray.append(remove('foreign.png'));
     if(mode==='hidden-extra'){const b=remove('foreign.png');b.hidden=true;tray.append(b)}
     if(mode==='duplicate')tray.lastElementChild.setAttribute('aria-label',tray.firstElementChild.getAttribute('aria-label'));
     if(mode==='draft')box.value='foreign draft';
     if(mode==='remount')box.replaceWith(box.cloneNode(true));
     if(mode==='scope'){const form=box.closest('form');form.replaceWith(form.cloneNode(true))}
     if(mode==='token')window.__task.step_token='changed-token';
     if(mode==='route')history.pushState({},'', '/other');
     if(mode==='sent'){const turn=document.createElement('div');turn.setAttribute('data-message-author-role','user');turn.textContent=window.__task.prompt_marker;document.body.append(turn)}
     if(mode==='phase')window.__task.step_phase='sent';
     if(mode==='quota'){const alert=document.createElement('div');alert.setAttribute('role','alert');alert.textContent='You have reached the image generation limit';tray.append(alert)}
     if(mode==='unexpected-card'){const card=document.createElement('div');card.dataset.testid='composer-attachment';tray.append(card)}
     if(mode==='expired')window.__now+=700000;
     if(mode==='future')module.exports.fixtureReceipt().at=Date.now()+700000;
    }
   };
   window.chrome={runtime:{getManifest:()=>({version:'fixture'}),sendMessage:async message=>{
    if(message.type==='attachment-observation-tick'){await new Promise(resolve=>native(()=>{window.__now+=500;window.__tick();resolve()},0));return {ok:true,type:message.type,tick_ms:500}}
    assertMessage(message);window.__posts.push(message);
    if(message.body?.message?.includes('唯一一次重选')&&mode==='ownership-reject')return {ok:false,error:'旧页面已失去任务所有权'};
    if(message.body?.message?.includes('唯一一次重选')&&mode==='duplicate-ack')return {ok:true,value:{ok:true,duplicate:true}};
    return {ok:true,value:{ok:true}};
   }}};
   function assertMessage(message){if(message.type!=='api'||message.path!=='/update'||message.body.event!=='progress')throw Error('Unexpected API action')}
   document.querySelector('input').addEventListener('change',event=>{
    window.__changes++;window.__began=window.__now;const tray=document.getElementById('tray');tray.replaceChildren();
    const ready=window.__changes>1&&mode!=='second-timeout';
    for(const [index,file]of [...event.target.files].entries()){
     if(ready){const card=document.createElement('div');card.dataset.testid='composer-attachment';card.title=file.name;const img=document.createElement('img');img.width=64;img.height=64;img.src='data:image/svg+xml;base64,'+btoa('<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><rect width="64" height="64" fill="red"/></svg>');card.append(img);tray.append(card)}
     else tray.append(remove(file.name));
    }
    if(!ready){const bar=document.createElement('span');bar.id='bar';bar.setAttribute('role','progressbar');bar.style.cssText='display:block;width:20px;height:20px';tray.append(bar)}
   });
   document.querySelector('form').addEventListener('submit',event=>{event.preventDefault();window.__sends++});
  },{mode});
  const code=source.replace('module.exports={','module.exports={retryOwnedUpload,fixtureReceipt:()=>selectedAttachments,');await page.addScriptTag({content:code});
  const current=one?{...task,workflow_input_mode:'single_source_edit',attachments:[task.attachments[0]]}:structuredClone(task);
  return current;
 }
 async function run(mode='good',one=false,change={}){const current={...await load(mode,one),...change};return page.evaluate(async current=>{window.__task=current;let error=null;try{await module.exports.attach(current)}catch(e){error={message:e.message,code:e.code,timedout:e.uploadWaitTimedOut}}return {error,changes:window.__changes,removed:window.__removed,posts:window.__posts,sends:window.__sends,now:window.__now,remaining:document.querySelectorAll('#tray button').length}},current)}
 async function check(name,fn){await fn();result.checks.push(name)}
 try{
  await check('same-attempt remove-only upload timeout clears exact own placeholders and selects once more before strict ready',async()=>{const v=await run();assert.equal(v.error,null);assert.equal(v.changes,2);assert.equal(v.removed,2);assert.equal(v.sends,0);assert.equal(v.posts.filter(p=>p.body.message?.includes('唯一一次重选')).length,1);assert(v.now>=124000)});
  await check('single-source edit preserves the same ownership and strict image readiness',async()=>{const v=await run('good',true);assert.equal(v.error,null);assert.equal(v.changes,2);assert.equal(v.removed,1);assert.equal(v.sends,0)});
  for(const mode of ['foreign','generic','extra','hidden-extra','duplicate','draft','remount','scope','token','route','sent','phase','quota','unexpected-card','expired','future','uploading'])await check(mode+' cannot authorize removal or another file selection',async()=>{const v=await run(mode);assert(v.error,mode);assert.equal(v.removed,0,mode);assert.equal(v.changes,1,mode);assert.equal(v.sends,0,mode)});
  await check('a missing workflow marker or unsupported attachment count never grants cleanup',async()=>{for(const change of [{prompt_marker:''},{attachments:[...task.attachments,{...task.attachments[0],name:'third.png'}]}]){const v=await run('good',false,change);assert(v.error);assert.equal(v.removed,0);assert.equal(v.changes,1)}});
  await check('backend ownership rejection prevents even the first removal',async()=>{const v=await run('ownership-reject');assert.match(v.error.message,/所有权/);assert.equal(v.removed,0);assert.equal(v.changes,1)});
  await check('a completed-job duplicate acknowledgment does not grant cleanup authority',async()=>{const v=await run('duplicate-ack');assert(v.error);assert.equal(v.removed,0);assert.equal(v.changes,1)});
  for(const mode of ['inject-after-first','draft-after-first'])await check(mode+' stops cleanup before removing the second file',async()=>{const v=await run(mode);assert(v.error);assert.equal(v.removed,1);assert.equal(v.changes,1);assert.equal(v.sends,0)});
  await check('a second upload timeout never performs a third selection or more cleanup',async()=>{const v=await run('second-timeout');assert(v.error);assert.equal(v.error.timedout,true);assert.equal(v.changes,2);assert.equal(v.removed,2);assert.equal(v.sends,0);assert.match(v.error.message,/未形成可验证预览/)});
  await check('trusted interaction after selection revokes the same-attempt receipt',async()=>{
   const current=await load();await page.evaluate(current=>{window.__task=current;window.__done=null;module.exports.attach(current).then(()=>window.__done={ok:true},e=>window.__done={error:e.message,changes:window.__changes,removed:window.__removed})},current);
   await page.waitForFunction(()=>window.__changes===1&&window.__now-window.__began>1000);await page.keyboard.press('Escape');await page.waitForFunction(()=>window.__done);const v=await page.evaluate(()=>window.__done);assert(v.error);assert.equal(v.changes,1);assert.equal(v.removed,0);
  });
  assert.equal(result.network_requests,0);assert.deepEqual(result.page_errors,[]);result.passed=true;
 }catch(error){result.passed=false;result.error=error.stack;throw error}
 finally{const out=path.join(__dirname,'data/verification/20261104-upload-retry');fs.mkdirSync(out,{recursive:true});fs.writeFileSync(path.join(out,'result.json'),JSON.stringify(result,null,2));await browser.close()}
 console.log(JSON.stringify({passed:result.passed,checks:result.checks.length,source_sha256:result.source_sha256,network_requests:result.network_requests,page_errors:result.page_errors.length}));
})().catch(error=>{console.error(error);process.exitCode=1});
