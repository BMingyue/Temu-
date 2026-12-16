const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {test} = require('node:test');
const {chromium} = require(process.env.WORKBENCH_TEST_PLAYWRIGHT ||
  './local_tools/dxm-uploader/_internal/playwright/driver/package');

test('promotion picker only selects the unique US option in the regional menu', async t => {
  const browser = await chromium.launch({
    executablePath:process.env.WORKBENCH_TEST_CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe',
    headless:true,
  });
  t.after(() => browser.close());
  const page = await browser.newPage({serviceWorkers:'block'});
  const source = readFileSync('browser_extension/content.js','utf8');
  const start = source.indexOf('async function wbSelectAdsUs(');
  const end = source.indexOf('chrome.runtime.onMessage.addListener',start);
  assert.ok(start>0 && end>start);
  // Intercept every request. No live ad account or network access is needed.
  await page.route('**/*', route => route.fulfill({contentType:'text/html',body:'<body></body>'}));
  await page.goto('https://ads.temu.com/ad-list.html?wb_auto_ads=owned');
  await page.addScriptTag({content:source.slice(start,end)});
  const switchShop=mode=>page.evaluate(async mode=>{
    const steps=[];
    window.wait=async()=>{};
    window.chrome.runtime={};
    window.chrome.runtime.sendMessage=async message=>{
      steps.push(message.type);
      if(mode==='drift')document.querySelector('#target').textContent='另一店';
      return {success:mode!=='clear-failed'};
    };
    document.body.innerHTML='<header><span id="account">原店</span></header>'+
      '<div id="accountMenu" hidden><div><span>原店</span><div><span id="open">切换</span></div></div><span>退出登录</span></div>'+
      '<div id="shops" hidden><div>切换店铺</div><div><span>原店</span><span>半托管</span></div>'+
      '<div><span id="target">任务店</span><span>半托管</span><span id="select">切换</span></div></div>';
    const shops=document.querySelector('#shops');
    if(mode==='duplicate')shops.insertAdjacentHTML('beforeend','<div><span>任务店</span><span>切换</span></div>');
    const accountMenu=document.querySelector('#accountMenu');
    document.querySelector('#account').onclick=()=>{accountMenu.hidden=false;steps.push('account')};
    document.querySelector('#open').onclick=()=>{accountMenu.hidden=true;shops.hidden=false;steps.push('list')};
    document.querySelector('#select').onclick=()=>steps.push('switch');
    try{
      await wbSelectAdsShop({tabId:5,payload:{mallId:'123',currentName:'原店',targetName:'任务店',marker:mode==='foreign'?'other':'owned'}});
      return {steps,ok:true};
    }catch(error){return {steps,ok:false,message:error.message}}
  },mode);
  assert.deepEqual(await switchShop('ok'),{steps:['account','list','CLEAR_CAPTURED_REQUEST','switch'],ok:true});
  for(const mode of ['foreign','drift','duplicate','clear-failed']){
    const result=await switchShop(mode);
    assert.ok(!result.ok && !result.steps.includes('switch'),mode);
  }
  const run = mode => page.evaluate(async mode=>{
    const steps=[];
    window.wait=async()=>{};
    window.chrome.runtime={sendMessage:async message=>{
      steps.push(message.type);
      return {success:mode!=='clear-failed'};
    }};
    document.body.innerHTML =
      '<header><div id="region"><span>当前区域</span><span>:</span><span id="current"></span></div></header>' +
      '<form><label><input type="radio" id="campaign">美国</label></form>' +
      '<div id="menu" hidden><label><input type="radio" id="us">美国</label>' +
      '<label><input type="radio">全球（除美国,欧区）</label><label><input type="radio">欧区</label></div>';
    const menu=document.querySelector('#menu');
    const region=document.querySelector('#region');
    const current=document.querySelector('#current');
    current.textContent=mode==='us'?'美国':mode==='eu'?'欧区':'全球（除美国,欧区）';
    if(mode==='duplicate')menu.insertAdjacentHTML('beforeend','<label><input type="radio">美国</label>');
    if(mode==='disabled')document.querySelector('#us').disabled=true;
    region.onclick=()=>{menu.hidden=false;steps.push('open')};
    document.querySelector('#us').onclick=()=>steps.push('select US');
    document.querySelector('#campaign').onclick=()=>steps.push('wrong target');
    try{
      await wbSelectAdsUs({tabId:5,payload:{mallId:'123',marker:mode==='foreign'?'other':'owned'}});
      return {steps,ok:true};
    }catch(error){return {steps,ok:false,message:error.message}}
  },mode);
  assert.deepEqual(await run('global'),{steps:['open','CLEAR_CAPTURED_REQUEST','select US'],ok:true});
  assert.deepEqual(await run('us'),{steps:[],ok:true});
  for(const mode of ['foreign','eu','disabled','duplicate','clear-failed']){
    const result=await run(mode);
    assert.equal(result.ok,false,mode);
    assert.ok(!result.steps.includes('select US') && !result.steps.includes('wrong target'),mode);
  }
});
