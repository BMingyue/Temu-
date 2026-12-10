const assert=require('node:assert/strict');
const {test,before,after}=require('node:test');
const {spawnSync}=require('node:child_process');
const fs=require('node:fs');
const path=require('node:path');
const {chromium}=require('./local_tools/dxm-uploader/_internal/playwright/driver/package');
const rules=fs.readFileSync('./browser_extension/traffic/rules.js','utf8');
const adapter=fs.readFileSync('./browser_extension/traffic/adapter.js','utf8');
const identityReader=fs.readFileSync('./browser_extension/traffic/identity-reader.js','utf8');
const legacyRevision=spawnSync('git',['show','d44082a:browser_extension/traffic/adapter.js'],
  {cwd:__dirname,encoding:'utf8',windowsHide:true});
let browser;
before(async()=>{browser=await chromium.launch({executablePath:process.env.WORKBENCH_TEST_CHROME||path.resolve('runtime/gpt-chrome/chrome-win64/chrome.exe'),headless:true});});
after(async()=>{await browser?.close();});

test('drawer identity accepts another category only when the SPU matches',async()=>{
  const h=await fixture();
  try{
    await h.page.evaluate(()=>{
      const drawer=document.createElement('section');
      drawer.innerHTML='<div>SPU ID：1001</div><div class="goodsItem">类目：地垫</div>';
      document.body.append(drawer);
      TrafficDOM.verifyIdentity(drawer,{id:'1001',category:'毛毯'});
      let mismatch=false;
      try{TrafficDOM.verifyIdentity(drawer,{id:'1002',category:'地垫'});}catch{mismatch=true;}
      if(!mismatch)throw Error('different SPU was accepted');
    });
  }finally{await h.close();}
});
async function fixture(options={},source=adapter){
  const context=await browser.newContext({viewport:{width:1000,height:700}});
  await context.route('**/*',route=>route.abort());
  const page=await context.newPage();
  await page.setContent(`<!doctype html><html><body>
    <div id="wbDailyBar" data-wb-manager-hidden="true" style="display:none!important"><div>${options.busy?'正在采集商品':'自动更新已开启'}</div><button>暂停自动更新</button></div>
    <div id="thirdPartyToolbar"><button>暂停自动更新</button></div>
    <button id="native">平台目标控件</button><button id="disabledNative" disabled>禁用目标</button>
    <button id="hiddenNative" style="display:none">隐藏目标</button>
    <div data-traffic-assistant style="position:fixed;inset:0;z-index:2147483647;background:#fff8"><button id="assistantButton">助手控件</button></div>
  </body></html>`);
  await page.evaluate(options=>{
    window.__calls=[];window.__domClicks=0;window.__nativeClicks=0;window.__enabled=options.enabled!==false;
    for(const button of document.querySelectorAll('#wbDailyBar button,#thirdPartyToolbar button'))button.onclick=()=>{window.__domClicks++};
    document.getElementById('native').onclick=()=>{window.__nativeClicks++};
    if(options.fastTimeout){const original=setTimeout;window.setTimeout=(fn,ms,...args)=>original(fn,ms===5000?15:ms,...args);}
    if(!options.noRuntime)window.chrome={runtime:{sendMessage:async message=>{
      window.__calls.push(message);
      if(options.reject)throw Error('Extension context invalidated.');
      if(options.hang)return await new Promise(()=>{});
      if(options.invalid)return {enabled:'false'};
      if(message.type==='WORKBENCH_AUTO_STATUS'){
        const state={enabled:window.__enabled};
        if(options.dropAfterStatus)delete window.chrome.runtime;
        return state;
      }
      if(message.type==='WORKBENCH_AUTO_ENABLE'){
        if(!options.ignoreEnable&&!(options.refuseRestore&&message.enabled))window.__enabled=message.enabled;
        if(options.hangOnPause&&!message.enabled)return await new Promise(()=>{});
        return {enabled:window.__enabled};
      }
      throw Error('unexpected command');
    }}};
  },options);
  await page.addScriptTag({content:rules});await page.addScriptTag({content:source});
  return {page,close:()=>context.close()};
}
test('hidden daily update bar reproduces the old zero-start error before platform reads',
  {skip:legacyRevision.status!==0&&'pre-fix revision is unavailable in this checkout'},async()=>{
  const h=await fixture({},legacyRevision.stdout);
  try{
    const result=await h.page.evaluate(async()=>{
      try{await TrafficDOM.pauseUpdater();return {error:''}}catch(error){return {error:error.message,rects:document.querySelector('#wbDailyBar button').getClientRects().length,calls:__calls,clicks:__domClicks}}
    });
    assert.equal(result.error,'目标控件已消失或不可用');assert.equal(result.rects,0);
    assert.deepEqual(result.calls,[]);assert.equal(result.clicks,0);
  }finally{await h.close();}
});
test('hidden own bar and unrelated toolbar are never clicked while scheduler state is paused and restored',async()=>{
  const h=await fixture();
  try{
    const result=await h.page.evaluate(async()=>{
      const paused=await TrafficDOM.pauseUpdater(),afterPause=__enabled;
      await TrafficDOM.restoreUpdater();await TrafficDOM.restoreUpdater();
      return {paused,afterPause,enabled:__enabled,calls:__calls,clicks:__domClicks};
    });
    assert.equal(result.paused,true);assert.equal(result.afterPause,false);assert.equal(result.enabled,true);assert.equal(result.clicks,0);
    assert.deepEqual(result.calls,[{type:'WORKBENCH_AUTO_STATUS'},{type:'WORKBENCH_AUTO_ENABLE',enabled:false},{type:'WORKBENCH_AUTO_STATUS'},
      {type:'WORKBENCH_AUTO_STATUS'},{type:'WORKBENCH_AUTO_ENABLE',enabled:true},{type:'WORKBENCH_AUTO_STATUS'}]);
  }finally{await h.close();}
});
test('already paused state is not changed or restored',async()=>{
  const h=await fixture({enabled:false});
  try{
    const result=await h.page.evaluate(async()=>{const paused=await TrafficDOM.pauseUpdater();await TrafficDOM.restoreUpdater();return {paused,enabled:__enabled,calls:__calls,clicks:__domClicks}});
    assert.equal(result.paused,false);assert.equal(result.enabled,false);assert.equal(result.clicks,0);
    assert.deepEqual(result.calls,[{type:'WORKBENCH_AUTO_STATUS'}]);
  }finally{await h.close();}
});
test('unavailable, malformed and timed-out scheduler responses stop explicitly without DOM fallback',async()=>{
  for(const options of [{noRuntime:true},{reject:true},{invalid:true},{hang:true,fastTimeout:true},{dropAfterStatus:true}]){
    const h=await fixture(options);
    try{
      const result=await h.page.evaluate(async()=>{try{await TrafficDOM.pauseUpdater();return {error:''}}catch(error){return {error:error.message,enabled:__enabled,calls:__calls,clicks:__domClicks}}});
      assert.match(result.error,/自动更新/);assert.match(result.error,/连接|状态|超时/);
      assert.equal(result.enabled,true);assert.equal(result.clicks,0);assert.ok(!result.calls.some(call=>call.type==='WORKBENCH_AUTO_ENABLE'));
    }finally{await h.close();}
  }
});
test('unknown pause outcome stays paused without an automatic recovery write and failed restore stays explicit',async()=>{
  for(const options of [{hangOnPause:true,fastTimeout:true},{refuseRestore:true}]){
    const h=await fixture(options);
    try{
      const result=await h.page.evaluate(async()=>{
        let pauseError='',restoreError='';
        try{await TrafficDOM.pauseUpdater()}catch(error){pauseError=error.message}
        try{await TrafficDOM.restoreUpdater()}catch(error){restoreError=error.message}
        return {pauseError,restoreError,enabled:__enabled,calls:__calls,clicks:__domClicks};
      });
      assert.equal(result.enabled,false);assert.equal(result.clicks,0);
      if(options.hangOnPause){
        assert.match(result.pauseError,/超时/);assert.equal(result.restoreError,'');
        assert.ok(!result.calls.some(call=>call.type==='WORKBENCH_AUTO_ENABLE'&&call.enabled));
      }else{
        assert.equal(result.pauseError,'');assert.match(result.restoreError,/恢复自动更新未生效/);
      }
      assert.ok(result.calls.every(call=>['WORKBENCH_AUTO_STATUS','WORKBENCH_AUTO_ENABLE'].includes(call.type)));
    }finally{await h.close();}
  }
});
test('failed pause acknowledgement and an active collector never proceed as if preparation succeeded',async()=>{
  for(const options of [{ignoreEnable:true},{busy:true}]){
    const h=await fixture(options);
    try{
      const result=await h.page.evaluate(async()=>{try{await TrafficDOM.pauseUpdater();return {error:''}}catch(error){return {error:error.message,enabled:__enabled,calls:__calls,clicks:__domClicks}}});
      assert.match(result.error,/暂停|采集/);assert.equal(result.enabled,true);assert.equal(result.clicks,0);
      if(options.busy)assert.ok(!result.calls.some(call=>call.type==='WORKBENCH_AUTO_ENABLE'));
    }finally{await h.close();}
  }
});
test('overlay occlusion does not alter visibility guards or permit hidden, disabled, detached and own controls',async()=>{
  const h=await fixture();
  try{
    const result=await h.page.evaluate(()=>{
      const target=document.getElementById('native'),rect=target.getBoundingClientRect();
      const covered=document.elementFromPoint(rect.left+rect.width/2,rect.top+rect.height/2)!==target;
      const errors=[];
      TrafficDOM.click(target);
      for(const id of ['disabledNative','hiddenNative','assistantButton']){try{TrafficDOM.click(document.getElementById(id))}catch(error){errors.push(error.message)}}
      const detached=document.createElement('button');try{TrafficDOM.click(detached)}catch(error){errors.push(error.message)}
      return {covered,visible:TrafficDOM.visible(target),clicks:__nativeClicks,errors};
    });
    assert.equal(result.covered,true);assert.equal(result.visible,true);assert.equal(result.clicks,1);
    assert.equal(result.errors.length,4);assert.ok(result.errors.every(error=>error==='目标控件已消失或不可用'));
  }finally{await h.close();}
});

const trafficOrigin = 'https://agentseller-us.temu.com';
const trafficPath = '/main/flux-analysis';
const listPath = '/api/flow/analysis/list';
const submitPath = '/api/flow/accelerator/fixture-submit';
const submitApi = '/api/kiana/marvel-mms/cyborg/increase/flow/submitIncreaseFlowPriceInfo';
const spuId = '1001';
const product = {id:spuId, goodsId:'2001'};
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

async function outcomeFixture({
  submit = {success:true}, list = {success:true, result:{pageItems:[]}}, earlyObserver = false, listStatus
} = {}) {
  const context = await browser.newContext();
  const requests = [];
  const initialPath = earlyObserver ? '/main/other' : trafficPath;
  try {
    if (earlyObserver) await context.addInitScript({content:identityReader});
    await context.route('**/*', async route => {
      const request = route.request();
      const url = new URL(request.url());
      if (url.origin !== trafficOrigin) return route.abort();
      if (url.pathname === initialPath && request.method() === 'GET') {
        return route.fulfill({contentType:'text/html', body:`<!doctype html><meta charset="utf-8">
          <script>const cachedFetch = window.fetch; const observerAtStartup = window.__mingyueTrafficObserverV1;</script>
          <section id="drawer" role="dialog"><h2>流量加速器</h2><div>SPU ID：1001</div><button>立即加速</button></section>
          <div id="confirmation" role="dialog"><h2>确认选择?</h2><button>确认</button></div>
          <div id="toasts"></div><table><tbody id="rows"></tbody></table>`});
      }
      if (request.method() !== 'POST') return route.abort();
      const seen = {path:url.pathname, body:request.postData(), headers:request.headers()};
      requests.push(seen);
      if (url.pathname === listPath) {
        if (listStatus === 0) return route.abort();
        return route.fulfill({status:listStatus ?? 200, json:typeof list === 'function' ? await list() : list});
      }
      if (![submitPath, submitApi].includes(url.pathname)) return route.fulfill({json:{success:true}});
      if (url.searchParams.has('offline')) return route.abort('failed');
      if (url.searchParams.has('badJson')) return route.fulfill({contentType:'application/json', body:'{'});
      if (url.searchParams.has('status')) return route.fulfill({status:Number(url.searchParams.get('status'))});
      return route.fulfill({json:typeof submit === 'function' ? submit(url) : submit});
    });
    const page = await context.newPage();
    await page.goto(trafficOrigin + initialPath);
    await page.evaluate(() => {
      document.cookie = 'mallid=1234; path=/';
      window.events = {submissions:[], verify:[], verification:[]};
      document.addEventListener('traffic-submit-result-v1', event => events.submissions.push(event.detail));
      document.addEventListener('traffic-verify-active-v1', event => events.verify.push(event.detail));
      document.addEventListener('traffic-verify-active-response-v1', event => events.verification.push(event.detail));
      window.toast = (message, {hidden = false} = {}) => {
        const el = document.createElement('div');
        el.className = 'toast';
        el.style.opacity = hidden ? '0' : '1';
        el.innerHTML = `<span>${message}</span>`;
        document.querySelector('#toasts').append(el);
        return el;
      };
      window.closeWindows = () => document.querySelectorAll('#drawer,#confirmation').forEach(el => el.remove());
    });
    if (!earlyObserver) await page.addScriptTag({content:identityReader});
    await page.addScriptTag({content:rules});
    await page.addScriptTag({content:adapter});
    const start = (item = product, options) => page.evaluate(({item, options}) => {
      window.tracker = TrafficDOM.outcomeTracker(item, options);
      tracker.arm();
    }, {item, options});
    const read = () => page.evaluate(() => tracker.read());
    return {page, requests, start, read, close:() => context.close()};
  } catch (error) {
    await context.close();
    throw error;
  }
}

test('reused Toast captures new success text while a visible or faded prior Toast contributes no evidence', async () => {
  const h = await outcomeFixture();
  try {
    for (const hidden of [false, true]) {
      await h.page.evaluate(hidden => { window.reused = toast('流量加速成功', {hidden}); }, hidden);
      await h.start();
      assert.equal(await h.read(), null);
      await h.page.evaluate(() => {
        const icon = document.createElement('i');
        icon.textContent = 'ico';
        reused.append(icon);
      });
      assert.equal(await h.read(), null, 'incidental content cannot refresh a stale success');
      await h.page.evaluate(() => {
        reused.firstElementChild.replaceChildren(document.createTextNode('流量加速成功'));
        reused.style.opacity = '1';
      });
      assert.deepEqual(await h.read(), {kind:'success', message:'流量加速成功'});
      await h.page.evaluate(() => { tracker.close(); reused.remove(); });
    }
    await h.page.evaluate(() => { window.reused = toast('流量加速成功'); });
    await h.start();
    await h.page.evaluate(() => { reused.style.opacity = '0'; });
    await h.page.evaluate(() => { reused.style.opacity = '1'; });
    assert.equal((await h.read()).kind, 'success', 'the same Toast can reappear after fading out');
  } finally { await h.close(); }
});

test('a 20ms Toast is captured by the observer without polling', async () => {
  const h = await outcomeFixture();
  try {
    await h.start(null);
    await h.page.evaluate(async () => {
      const el = toast('✔ 开启成功！');
      await new Promise(resolve => setTimeout(resolve, 20));
      el.remove();
    });
    assert.deepEqual(await h.read(), {kind:'success', message:'✔ 开启成功！'});
  } finally { await h.close(); }
});

test('the real duplicate-price warning in an unmarked floating layer is a failed result', async () => {
  const h = await outcomeFixture();
  try {
    await h.page.evaluate(() => toast('流量加速成功'));
    await h.start();
    await h.page.evaluate(() => {
      const el = document.createElement('aside');
      el.style.cssText = 'position:fixed;top:0;z-index:100';
      el.textContent = 'SPU已在调价中，请勿重复操作';
      document.body.append(el);
    });
    await h.page.waitForFunction(() => tracker.read()?.kind === 'failed');
    assert.deepEqual(await h.read(), {kind:'failed', message:'SPU已在调价中，请勿重复操作'});
  } finally { await h.close(); }
});

test('a matching page fetch confirms success after both windows close and the failure grace period ends', async () => {
  const h = await outcomeFixture({submit:{success:true, errorCode:null, errorMsg:null}});
  try {
    await h.start();
    const payload = await h.page.evaluate(async path => {
      const request = new Request(path, {method:'POST', body:JSON.stringify({spuId:1001})});
      return (await fetch(request)).json();
    }, submitPath);
    assert.deepEqual(payload, {success:true, errorCode:null, errorMsg:null}, 'the page can still read the original response');
    await h.page.waitForFunction(() => events.submissions.length === 1);
    assert.equal(await h.read(), null);
    await h.page.evaluate(() => document.querySelectorAll('[role="dialog"] button').forEach(button => { button.disabled = true; }));
    assert.equal(await h.read(), null, 'disabled controls do not count as closed windows');
    await h.page.evaluate(() => document.querySelector('#confirmation').remove());
    await wait(280);
    assert.equal(await h.read(), null, 'closing only the confirmation is insufficient');
    await h.page.evaluate(() => document.querySelector('#drawer').remove());
    assert.equal(await h.read(), null, 'wait for a possible delayed failure');
    await h.page.waitForFunction(() => tracker.read()?.kind === 'success');
    assert.deepEqual(await h.read(), {kind:'success', message:'流量加速成功（接口已确认）'});
    assert.equal(h.requests.length, 1);
  } finally { await h.close(); }
});

test('closing without a receipt and two negative single-SPU checks leaves the outcome unresolved', async () => {
  const h = await outcomeFixture({list:{success:true, result:{pageItems:[
    {productId:11001, flowGrowStatus:1, siteId:100, siteName:'美国站'},
    {productId:1001, flowGrowStatus:0, siteId:100, siteName:'美国站'},
    {productId:1001, flowGrowStatus:1, siteId:200, siteName:'加拿大站'},
    {productId:1001, status:1, siteId:100, siteName:'美国站'}
  ]}}});
  try {
    await h.start();
    await h.page.evaluate(() => { closeWindows(); tracker.read(); });
    assert.equal(await h.read(), null);
    await h.page.waitForFunction(() => { tracker.read(); return events.verification.length === 2; }, null, {timeout:12000});
    assert.equal(await h.read(), null);
    assert.deepEqual(await h.page.evaluate(() => events.verification.map(result => result.active)), [false, false]);
    assert.equal(h.requests.length, 2);
    for (const request of h.requests) {
      assert.equal(request.path, listPath);
      assert.equal(request.headers.mallid, '1234');
      assert.equal(request.headers['content-type'], 'application/json;charset=UTF-8');
      assert.deepEqual(JSON.parse(request.body), {pageSize:20, pageNumber:1, timeDimension:1, productIdList:[1001], siteIdList:[100], flowGrowStatus:1});
    }
    assert.deepEqual(await h.page.evaluate(() => events.submissions), []);
    await h.page.evaluate(() => tracker.close());
  } finally { await h.close(); }
});

test('an exact active SPU in the read-only response attributes success to the list', async () => {
  const h = await outcomeFixture({list:{success:true, result:{total:1, pageItems:[{productId:1001, flowGrowStatus:1, siteId:100, siteName:'美国站'}]}}});
  try {
    await h.start();
    await h.page.evaluate(() => {
      const base = document.createElement('base');
      base.href = 'https://fixture.example/';
      document.head.append(base);
      closeWindows();
      tracker.read();
    });
    assert.equal(await h.read(), null);
    await h.page.waitForFunction(() => tracker.read()?.kind === 'success', null, {timeout:6000});
    assert.deepEqual(await h.read(), {kind:'success', message:'流量加速成功（列表已确认开启中）'});
    assert.deepEqual(h.requests.map(request => request.path), [listPath]);
  } finally { await h.close(); }
});

test('a visible and unique active product row without an enable button resolves before a status request', async () => {
  const h = await outcomeFixture();
  try {
    await h.start();
    await h.page.evaluate(() => {
      closeWindows();
      tracker.read();
      document.querySelector('#rows').innerHTML = '<tr><td>SPU ID：1001</td><td><span>流量加速中</span><button disabled>立即开启</button></td></tr>' +
        '<tr><td>SPU ID：1001</td><td>流量加速中</td></tr><tr><td>SPU ID：11001</td><td>流量加速中</td></tr>';
    });
    await wait(2550);
    assert.equal(await h.read(), null, 'duplicate SPU rows cannot confirm success');
    await h.page.evaluate(() => document.querySelector('#rows tr:nth-child(2)').remove());
    assert.equal(await h.read(), null, 'an existing enable control blocks confirmation even when disabled');
    await h.page.evaluate(() => document.querySelector('#rows button').remove());
    assert.deepEqual(await h.read(), {kind:'success', message:'流量加速成功（列表已确认开启中）'});
    assert.ok(h.requests.length <= 1, 'a settled DOM row does not issue another status request');
  } finally { await h.close(); }
});

test('a failure Toast after a successful interface receipt stays ambiguous', async () => {
  const h = await outcomeFixture();
  try {
    await h.start();
    await h.page.evaluate(async path => { await fetch(path, {method:'POST', body:'{"goodsId":2001}'}); closeWindows(); }, submitPath);
    await h.page.waitForFunction(() => events.submissions.length === 1);
    assert.equal(await h.read(), null);
    await h.page.evaluate(() => toast('开启失败，请勿重复操作'));
    assert.deepEqual(await h.read(), {kind:'ambiguous', message:'接口成功但页面出现失败提示'});
  } finally { await h.close(); }
});

test('XHR classifies errors and the observer ignores requests outside the current submission', async () => {
  const h = await outcomeFixture({submit:{success:false, error_msg:'  平台拒绝开启  '}});
  try {
    await h.page.evaluate(() => {
      window.fetchObserver = fetch;
      window.xhrObserver = XMLHttpRequest.prototype.send;
    });
    await h.page.addScriptTag({content:identityReader});
    assert.equal(await h.page.evaluate(() => fetchObserver === fetch && xhrObserver === XMLHttpRequest.prototype.send), true);
    await h.page.evaluate(async path => { await fetch(path, {method:'POST', body:'{"spuId":1001}'}); }, submitPath);
    await h.start();
    await h.page.evaluate(async ({submitPath, listPath}) => {
      await Promise.all([
        fetch(listPath, {method:'POST', body:'{"spuId":1001}'}),
        fetch(submitPath, {method:'POST', body:'{"spuId":110010}'}),
        fetch(submitPath + '?id=1001'),
        fetch('https://agentseller.temu.com' + submitPath, {method:'POST', body:'{"spuId":1001}'})
      ].map(request => request.catch(() => {})));
    }, {submitPath, listPath});
    assert.deepEqual(await h.page.evaluate(() => events.submissions), []);
    const response = await h.page.evaluate(path => new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', path);
      xhr.responseType = 'json';
      xhr.onload = () => resolve(xhr.response);
      xhr.onerror = reject;
      xhr.send(new URLSearchParams({goodsId:'2001'}));
    }), submitPath);
    assert.deepEqual(response, {success:false, error_msg:'  平台拒绝开启  '});
    await h.page.waitForFunction(() => events.submissions.length === 1);
    assert.deepEqual(await h.read(), {kind:'failed', message:'平台拒绝开启'});
    await h.page.evaluate(() => tracker.close());
    await h.page.evaluate(async path => { await fetch(path, {method:'POST', body:'{"spuId":1001}'}); }, submitPath);
    assert.equal(await h.page.evaluate(() => events.submissions.length), 1);
  } finally { await h.close(); }
});

test('isolated-world arming works with the collector and another fetch/XHR wrapper in either order', async () => {
  const pageBridge = fs.readFileSync('./browser_extension/page-bridge.js', 'utf8');
  for (const collectorFirst of [true, false]) {
    const h = await outcomeFixture({submit:{success:true, error_code:1000000, error_msg:'  '}});
    try {
      // A reload clears the fixture's initial observer so the wrappers can be installed in both orders.
      await h.page.reload();
      await h.page.evaluate(() => {
        window.calls = {fetch:0, open:0, send:0};
        const count = (owner, method, label = method) => {
          const below = owner[method];
          owner[method] = function (...args) {
            calls[label]++;
            return Reflect.apply(below, this, args);
          };
        };
        count(window, 'fetch');
        count(XMLHttpRequest.prototype, 'open');
        count(XMLHttpRequest.prototype, 'send');
      });
      if (collectorFirst) await h.page.addScriptTag({content:pageBridge});
      await h.page.addScriptTag({content:identityReader});
      if (!collectorFirst) await h.page.addScriptTag({content:pageBridge});

      const cdp = await h.page.context().newCDPSession(h.page);
      const {frameTree} = await cdp.send('Page.getFrameTree');
      const {executionContextId} = await cdp.send('Page.createIsolatedWorld', {frameId:frameTree.frame.id, worldName:'traffic-test'});
      const isolated = async expression => {
        const reply = await cdp.send('Runtime.evaluate', {expression, contextId:executionContextId, returnByValue:true, awaitPromise:true});
        assert.equal(reply.exceptionDetails, undefined, reply.result.description);
        return reply.result.value;
      };
      await isolated(`${rules}\n${adapter}\nwindow.tracker = TrafficDOM.outcomeTracker(${JSON.stringify(product)}); tracker.arm();`);
      await h.page.evaluate(async path => {
        window.receipts = [];
        document.addEventListener('traffic-submit-result-v1', event => receipts.push(event.detail.kind));
        const body = '{"spuId":1001}';
        await Promise.all([
          fetch(path, {method:'POST', body}).then(response => response.json()),
          new Promise((resolve, reject) => {
            const xhr = new XMLHttpRequest();
            xhr.open('POST', path);
            xhr.onload = () => resolve(JSON.parse(xhr.responseText));
            xhr.onerror = reject;
            xhr.send(body);
          })
        ]);
        document.querySelectorAll('#drawer,#confirmation').forEach(el => el.remove());
      }, submitPath);
      await h.page.waitForFunction(() => receipts.length === 2);
      assert.deepEqual(await h.page.evaluate(() => receipts), ['success', 'success']);
      assert.deepEqual(await h.page.evaluate(() => calls), {fetch:1, open:1, send:1});
      assert.equal(await isolated('tracker.read()'), null);
      await wait(280);
      assert.deepEqual(await isolated('tracker.read()'), {kind:'success', message:'流量加速成功（接口已确认）'});
      await isolated('tracker.close()');
    } finally { await h.close(); }
  }
});

test('matching 429, 5xx and network errors remain fatal after submission', async () => {
  const h = await outcomeFixture();
  try {
    for (const [query, status] of [['status=429', 429], ['status=502', 502], ['offline=1', 0]]) {
      await h.start();
      await h.page.evaluate(async path => {
        try { await fetch(path, {method:'POST', body:'{"spuId":1001}'}); } catch {}
      }, `${submitPath}?${query}`);
      await h.page.waitForFunction(() => tracker.read()?.kind === 'fatalServer');
      assert.deepEqual(await h.read(), {kind:'fatalServer', message:'HTTP ' + status});
      await h.page.evaluate(() => tracker.close());
    }
  } finally { await h.close(); }
});

test('document_start cached fetch works across SPA navigation and submitIncreaseFlowPriceInfo edge cases', async () => {
  const h = await outcomeFixture({
    earlyObserver:true,
    submit:url => {
      const kind = url.searchParams.get('case');
      if (kind === 'nestedFail') return {success:true, errorCode:1000000, result:{success:false, errorMsg:'调价冲突'}};
      if (kind === 'okMsg') return {success:true, errorCode:1000000, errorMsg:'成功', result:{errorMsg:'ok'}};
      return {success:true, errorCode:1000000};
    }
  });
  try {
    assert.equal(await h.page.evaluate(() => observerAtStartup), true);
    await h.page.evaluate(() => history.pushState({}, '', '/main/flux-analysis'));
    await h.start(product, {skuIds:['9001', '9002']});
    await h.page.evaluate(async api => {
      const readOnly = [
        '/api/kiana/marvel-mms/cyborg/increase/flow/queryIncreaseFlowPriceInfo',
        '/api/kiana/marvel-mms/cyborg/increase/flow/batchQueryIncreaseFlowPriceInfo',
        '/api/kiana/marvel-mms/cyborg/increase/flow/queryFlowPredByPrice',
        '/api/flow/analysis/goods/detail'
      ];
      for (const path of readOnly) await cachedFetch(path, {method:'POST', body:'{"productId":1001,"skuId":9001}'});
      await cachedFetch(api, {method:'POST', body:'{"productId":99999,"skuId":9001}'});
    }, submitApi);
    assert.deepEqual(await h.page.evaluate(() => events.submissions), []);

    await h.page.evaluate(async api => {
      await cachedFetch(api + '?case=nestedFail', {method:'POST', body:'{"skuPriceList":[{"skuId":9001}]}'});
    }, submitApi);
    await h.page.waitForFunction(() => tracker.read()?.kind === 'failed');
    assert.deepEqual(await h.read(), {kind:'failed', message:'调价冲突'});
    await h.page.evaluate(() => { tracker.close(); events.submissions.length = 0; });

    await h.start(product, {skuIds:['9001', '9002']});
    await h.page.evaluate(async api => {
      await cachedFetch(api + '?case=okMsg', {method:'POST', body:'{"skuPriceList":[{"skuId":9001}]}'});
      closeWindows();
    }, submitApi);
    await h.page.waitForFunction(() => tracker.read()?.kind === 'success');
    assert.deepEqual(await h.read(), {kind:'success', message:'流量加速成功（接口已确认）'});
    const debug = await h.page.evaluate(() => TrafficDOM.diagnostics().lastOutcomeDebug);
    assert.equal(debug.networkKind, 'success');
    assert.equal(debug.networkPath, submitApi);
    assert.equal(debug.windowsClosed, true);
    await h.page.evaluate(() => tracker.close());
  } finally { await h.close(); }
});

test('delayed analytics indexing confirms on the 3rd single-SPU read-only verification', async () => {
  let calls = 0;
  const h = await outcomeFixture({
    list:() => {
      calls++;
      if (calls < 3) return {success:true, result:{total:0, pageItems:[]}};
      return {success:true, result:{total:1, pageItems:[{productId:1001, flowGrowStatus:1, siteId:100, siteName:'美国站'}]}};
    }
  });
  try {
    await h.start();
    await h.page.evaluate(() => { closeWindows(); tracker.read(); });
    await h.page.waitForFunction(() => tracker.read()?.kind === 'success', null, {timeout:16000});
    assert.equal(calls, 3);
    assert.deepEqual(await h.read(), {kind:'success', message:'流量加速成功（列表已确认开启中）'});
    await h.page.evaluate(() => tracker.close());
  } finally { await h.close(); }
});

test('searchControls accepts both 用 and 请 placeholder variants', async () => {
  for (const placeholder of ['多个查询用空格或逗号依次输入', '多个查询请空格或逗号依次输入']) {
    const h = await fixture();
    try {
      const found = await h.page.evaluate(ph => {
        const box = document.createElement('div');
        box.className = 'filters';
        box.innerHTML = '<span>商品ID查询</span><select><option value="spu" selected>SPU</option><option value="skc">SKC</option></select><input /><button>查询</button>';
        box.querySelector('input').placeholder = ph;
        document.body.append(box);
        const c = TrafficDOM.searchControls();
        return {ph:c.input.placeholder, btn:c.button.textContent.trim(), type:c.type.value};
      }, placeholder);
      assert.deepEqual(found, {ph:placeholder, btn:'查询', type:'spu'});
    } finally { await h.close(); }
  }
});

test('old success notices and retained closed windows use the actual visibility of their layers', async () => {
  const h = await outcomeFixture();
  try {
    const before = await h.page.evaluate(() => {
      toast('开启失败，请勿重复操作');
      const none = TrafficDOM.hasVisibleSuccessNotice();
      window.oldNotice = toast('流量加速成功');
      return [none, TrafficDOM.hasVisibleSuccessNotice()];
    });
    assert.deepEqual(before, [false, true]);
    await h.start();
    const result = await h.page.evaluate(() => {
      oldNotice.style.opacity = '0';
      document.querySelector('#drawer').style.transform = 'translateX(120vw)';
      const confirm = document.querySelector('#confirmation');
      confirm.querySelector('button').disabled = true;
      tracker.read();
      const disabledOpen = !tracker.debug().windowsClosed;
      confirm.setAttribute('aria-hidden','true');
      const offscreenOpen = TrafficDOM.overlayOpen(document.querySelector('#drawer')) && TrafficDOM.overlayOpen(confirm);
      document.querySelector('#drawer').style.opacity = '0';
      confirm.style.opacity = '0';
      const outcome = tracker.read();
      return {disabledOpen, offscreenOpen, closed:tracker.debug().windowsClosed, notice:TrafficDOM.hasVisibleSuccessNotice(),
        outcome, drawer:!!TrafficDOM.drawer(), confirmation:!!TrafficDOM.confirmation()};
    });
    assert.deepEqual(result, {disabledOpen:true,offscreenOpen:true,closed:true,notice:false,outcome:null,drawer:false,confirmation:false});
  } finally { await h.close(); }
});

test('request counts, safe response fields and form, binary and nested product correlation', async () => {
  const h = await outcomeFixture({submit:{success:true, code:200, message:'操作成功', customerPrivateField:'secret-shop'}});
  try {
    await h.start(product,{skuIds:['9001']});
    const initial = await h.page.evaluate(() => tracker.debug());
    assert.equal(initial.observerAck, true);
    assert.equal(initial.lastBodyMatched, null);
    const traces = await h.page.evaluate(async api => {
      const samples = [];
      async function post(url, body, options = {}) {
        const count = events.submissions.length;
        await fetch(url, {method:'POST', body, ...options}).then(response => response.text());
        await new Promise(resolve => setTimeout(resolve, 20));
        samples.push({count:events.submissions.length - count, debug:tracker.debug()});
      }
      await post('/api/flow/analysis/list', '{"productId":1001}');
      const relative = '..' + api;
      const binary = new TextEncoder().encode('{"details":[{"product_id":"1001","productSkuId":"9001"}]}');
      await post(new URL(relative, location.href), binary.buffer);
      const form = new FormData();
      form.append('details[0][skuId]','9001');
      await post(api, form);
      await post(api, new URLSearchParams({payload:'{"nested":[{"goodsId":2001}]}'}));
      await post(api, new Blob(['{"skuIds":["9001"]}']));
      for (const body of ['{}','{"amount":1001}','{"goodsId":"1001"}','{"productId":1001,"skuId":9002}',
        '{"details":[{"productId":"1001"},{"productId":"1002"}]}','{"payload":"{\"spuId\":11001}"}']) {
        await post(api, body);
      }
      await post(api, '{"productId":1001}', {headers:{mallid:'9999'}});
      return samples;
    }, submitApi);
    assert.equal(traces[0].debug.seenPostCount, 1);
    assert.equal(traces[0].debug.matchedSubmitCount, 0);
    for (const trace of traces.slice(1,5)) {
      assert.equal(trace.count, 1);
      assert.equal(trace.debug.lastBodyMatched, true);
      assert.equal(trace.debug.lastPathKind, 'knownSubmitPath');
      assert.deepEqual(trace.debug.lastResKeys,['success','code','message']);
      assert.equal(trace.debug.lastResSuccess,true);
      assert.equal(trace.debug.lastResCode,'200');
      assert.equal(trace.debug.lastResHasMsg,true);
    }
    for (const trace of traces.slice(5,-1)) {
      assert.equal(trace.count, 0);
      assert.equal(trace.debug.lastDropReason, 'body_mismatch');
    }
    assert.equal(traces.at(-1).count, 0);
    assert.equal(traces.at(-1).debug.lastDropReason, 'mall_mismatch');
    assert.equal(traces.at(-1).debug.matchedSubmitCount, traces.length - 1);
    assert.doesNotMatch(JSON.stringify(traces), /secret-shop|customerPrivateField|操作成功|9001/);
  } finally { await h.close(); }
});

test('known receipt requires true success, approved codes and messages, and no nested failure', async () => {
  const responses = [
    [{success:true, errorCode:'200', msg:'  提交成功  '},'none','success'],
    [{success:true, code:'', message:'流量加速成功，可在“查看详情-近期流量加速效果”中查看明细'},'none','success'],
    [{success:false, errorCode:200},'success_false','failed'],
    [{success:'true', code:200},'success_false',null],
    [{code:200},'success_false',null],
    [{success:true, code:'secret-code', errorCode:0},'code_mismatch',null],
    [{success:true, message:'提交成功，但处理失败'},'msg_mismatch',null],
    [{success:true, errorCode:200, result:{success:false}},'nested_fail','failed'],
    [{success:true, result:{data:[{failedList:[{}]}]}},'nested_fail','failed'],
    [{success:true, result:{failCount:1}},'nested_fail','failed'],
    [{success:true, data:{productId:1002}},'body_mismatch',null],
    [{success:true, result:{mallId:'9999'}},'mall_mismatch',null],
    [{success:true, errorCode:500, message:'系统繁忙，请稍后再试'},'msg_mismatch','server_error'],
    [{success:true, errorCode:1000000, errorMsg:'请求成功', result:{productId:null, goodsId:'', mallId:null, label:'[美国站] 流量加速'}},'none','success']
  ];
  const h = await outcomeFixture({submit:url => responses[Number(url.searchParams.get('i'))][0]});
  try {
    for (const [i,[,reason,kind]] of responses.entries()) {
      await h.start();
      const actual = await h.page.evaluate(async ({api,i}) => {
        events.submissions.length = 0;
        await fetch(new Request(api + '?i=' + i,{method:'POST',body:'{"spuId":"1001"}'})).then(r => r.text());
        await new Promise(resolve => setTimeout(resolve, 30));
        const result = {debug:tracker.debug(), kind:events.submissions[0]?.kind || null};
        tracker.close();
        return result;
      }, {api:submitApi,i});
      assert.equal(actual.kind,kind, 'response ' + i);
      assert.equal(actual.debug.lastDropReason,reason, 'response ' + i);
      assert.equal(actual.debug.lastStatus,200);
    }
    await h.start();
    await h.page.evaluate(async api => {
      await fetch(api + '?i=9',{method:'POST',body:'{"spuId":1001}'}).then(r => r.text());
      toast('流量加速成功');
    }, submitApi);
    await h.page.waitForFunction(() => tracker.read()?.kind === 'ambiguous');
  } finally { await h.close(); }
});

test('invalid JSON and a non-success HTTP status remain unresolved and identify the filter in diagnostics', async () => {
  const h = await outcomeFixture();
  try {
    for (const [query,reason,status] of [['badJson=1','json_parse',200],['status=403','non_200',403]]) {
      await h.start();
      await h.page.evaluate(async api => {
        await fetch(api,{method:'POST',body:'{"spuId":1001}'}).then(r => r.text());
      }, submitApi + '?' + query);
      await h.page.waitForFunction(reason => tracker.debug().lastDropReason === reason, reason);
      assert.equal(await h.read(), null);
      assert.equal(await h.page.evaluate(() => tracker.debug().lastStatus), status);
      await h.page.evaluate(() => tracker.close());
    }
  } finally { await h.close(); }
});

test('same-origin flow query and single-SPU verification failures surface as service errors', async () => {
  await Promise.all([[429,false], [503,true], [0,true]].map(async ([status,verify]) => {
    const h = await outcomeFixture({listStatus:status});
    try {
      await h.start();
      if (verify) await h.page.evaluate(() => { closeWindows(); tracker.read(); });
      else await h.page.evaluate(async path => { await fetch(path,{method:'POST',body:'{"productId":1002}'}); }, listPath);
      await h.page.waitForFunction(() => tracker.read()?.kind === 'fatalServer', null, {timeout:6500});
      assert.equal((await h.read()).message, 'HTTP ' + status);
      assert.deepEqual(h.requests.map(req => req.path),[listPath]);
      const debug = await h.page.evaluate(() => tracker.debug());
      assert.equal(debug.lastStatus,status);
      assert.equal(debug.networkKind,'server_error');
    } finally { await h.close(); }
  }));
});

test('diagnostic export contains only structural counts and whitelisted receipt classifications', async () => {
  const h = await outcomeFixture();
  try {
    await h.start();
    const output = await h.page.evaluate(() => {
      const price = document.createElement('section');
      price.innerHTML='<div class="flux-shift-table_skuItem__test">秘密规格 $128.99</div>';
      document.querySelector('#drawer').append(price);
      document.querySelector('#rows').innerHTML='<tr data-row-key="秘密店名"><td>SPU ID：87654321</td><td>秘密店名</td></tr>';
      const report = TrafficDOM.diagnostics();
      return {report,receipt:tracker.debug()};
    });
    assert.equal(output.report.rowCount,1);
    assert.deepEqual(output.report.lastOutcomeDebug,output.receipt);
    assert.doesNotMatch(JSON.stringify(output),/秘密|128\.99|87654321|<tr|<div|mallid/i);
  } finally { await h.close(); }
});
