const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const {mockTrafficBridge,trafficCommands,workbenchAssets}=require('./traffic-workbench-test-fixture.cjs');
const {chromium}=require(process.env.WORKBENCH_TEST_PLAYWRIGHT||'./local_tools/dxm-uploader/_internal/playwright/driver/package');
const testUrl=new URL(process.env.WORKBENCH_TEST_BASE_URL||'http://127.0.0.1:5173/?client_id=ui&mall_id=111&browser=Chrome');
const workbenchVersion=JSON.parse(fs.readFileSync(path.join(__dirname,'workbench-release.json'),'utf8')).version;
const evidence=path.resolve(process.env.WORKBENCH_TEST_EVIDENCE_DIR||path.join(__dirname,'data/verification/20261128-rabbit-guide'));
fs.mkdirSync(evidence,{recursive:true});
const now=new Date().toISOString();
const alert=(id,kind='traffic_attention',patch={})=>({alertKey:kind+':'+id,spuId:String(id),kind,reasons:[kind==='health'?'有活动无加速器':'商品流量待关注'],cleared:false,activityNames:['限时秒杀'],activityStatusLabel:'已报名',acceleratorStatusLabel:'未开启',saleStatusLabel:'在售',...patch});
const coverage=(patch={})=>({total:3,observed:2,fresh:2,attention:1,clear:1,unknown:1,stale:0,...patch});
let health=[alert(101,'health')],traffic=[alert(201,'traffic_attention',{trafficAttentionFromStale:true})],cov=coverage({fresh:0,attention:0,clear:0,unknown:3,stale:1}),gap='3 件红标状态待确认',available=false;
let strategy=[];
let inventoryMonitoring;
const result={at:now,mode:'isolated headless browser; API reads and clear writes mocked; platform requests blocked',sourceSha256:crypto.createHash('sha256').update(fs.readFileSync(path.join(__dirname,'app/patrol.tsx'))).digest('hex'),checks:[],writes:[],errors:[],externalRequests:[]};
const snapshot=mall=>({mallId:mall,generatedAt:now,inventoryMonitoring,health:{items:health,unclearedCount:health.filter(row=>!row.cleared).length,hotUnclearedCount:health.filter(row=>!row.cleared&&row.priority==='hot').length},trafficAttention:{items:traffic,available,gap,unclearedCount:traffic.filter(row=>!row.cleared).length,coverage:cov},
 strategyMonitoring:{items:strategy,unclearedCount:strategy.filter(row=>!row.cleared).length,dualBoostHealthyCount:228,
  counts:{eligible_not_enrolled:strategy.filter(row=>row.categories.includes('eligible_not_enrolled')).length,
   needs_price_adjustment:strategy.filter(row=>row.categories.includes('needs_price_adjustment')).length}},
 window:{active:false,date:'2026-11-01',slot:''},warnModal:health.concat(traffic).some(row=>!row.cleared),forceModal:false});
(async()=>{
 const browser=await chromium.launch({executablePath:process.env.WORKBENCH_TEST_CHROME||path.join(__dirname,'runtime/gpt-chrome/chrome-win64/chrome.exe'),headless:true});
 const page=await browser.newPage({viewport:{width:1540,height:1100},locale:'zh-CN'});
 page.setDefaultTimeout(15000);page.on('pageerror',error=>result.errors.push(error.message));
 await page.addInitScript(()=>{localStorage.setItem('workbench.quickstart.v20261029','seen');window.__copied='';Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async text=>{window.__copied=text;}}});});
 await mockTrafficBridge(page);
 await page.route('**/*',route=>{
  if(new URL(route.request().url()).origin===testUrl.origin)return workbenchAssets(route);
  result.externalRequests.push(route.request().url());return route.abort('blockedbyclient');
 });
 await page.route('**/api/**',async route=>{
  const req=route.request(),url=new URL(req.url()),p=url.pathname;
  if(url.origin!==testUrl.origin){result.externalRequests.push(url.href);return route.abort('blockedbyclient');}
  if(req.method()!=='GET'){
   result.writes.push({path:p,body:req.postDataJSON()});
   if(p!=='/api/patrol/clear')return route.abort('blockedbyclient');
   const body=req.postDataJSON(),row=traffic.concat(health,strategy).find(row=>row.alertKey===body.alert_key&&row.spuId===body.spu_id&&row.kind===body.kind);
   assert(row,'clear must target a fixture alert');row.cleared=true;return route.fulfill({json:{success:true}});
  }
  let data={};
  if(p==='/api/state')data={products:[],scopes:[],entries:[],rules:{},coverage:{},catalog:[],collections:[],traffic:[],traffic_captures:[]};
  else if(p==='/api/health')data={ok:true,version:workbenchVersion};
  else if(p==='/api/collector/control')data={clients:{ui:{client_id:'ui',browser:'Chrome',mall_id:'111',store_name:'预警隔离测试店铺',at:new Date().toISOString(),version:'0.20.15'}},commands:[]};
  else if(p==='/api/collector/state')data={shops:[{mall_id:'111',name:'预警隔离测试店铺'}],records:{},receipts:[],counts:{}};
  else if(p==='/api/patrol/state')data=snapshot(url.searchParams.get('mall_id'));
  return route.fulfill({json:data});
 });
 const section=name=>page.locator('section.panel').filter({has:page.getByRole('heading',{name,exact:true})});
 const refresh=async()=>{await page.getByRole('button',{name:'刷新预警',exact:true}).click();await page.getByRole('button',{name:'刷新预警',exact:true}).waitFor({state:'visible'});};
 const dismiss=async()=>{const button=page.getByRole('button',{name:'知道了',exact:true});if(await button.count())await button.click();};
 try{
  await page.goto(testUrl.href,{waitUntil:'domcontentloaded',timeout:45000});
  await page.locator('.connection.connected').waitFor();
  await page.getByRole('navigation',{name:'工作板块',exact:true}).getByRole('button',{name:'巡店',exact:true}).click();
  await page.getByRole('navigation',{name:'板块工具',exact:true}).getByRole('button',{name:'巡店预警',exact:true}).click();
  await page.getByRole('heading',{name:'商品流量待关注 · 待处理 1',exact:true}).waitFor();
  let trafficPanel=section('商品流量待关注 · 待处理 1');
  assert.equal(await page.getByRole('group',{name:/类目筛选$/}).count(),0);
  assert((await trafficPanel.innerText()).includes('SPU 201'));
  assert(!(await section('健康预警 · 待处理 1').innerText()).includes('SPU 201'));
  assert((await trafficPanel.innerText()).includes('快照较旧'));
  assert(!(await trafficPanel.innerText()).includes('3 件红标状态待确认'));
  assert(await page.locator('.patrol-alert-item').evaluateAll(rows=>rows.every(row=>{
   const style=getComputedStyle(row);
   return style.borderBottomWidth==='1px'&&style.borderInlineStartWidth==='0px'&&style.borderRadius==='0px'&&style.backdropFilter==='none';
  })));
  const footer=page.getByRole('region',{name:'采集与通知设置',exact:true});
  const guide=page.getByRole('dialog',{name:'青瓷玉兔向导 · 快捷搜索'});
  const settings=page.getByRole('dialog',{name:'采集与通知设置',exact:true});
  assert.equal(await footer.count(),0);
  assert((await page.getByRole('alertdialog').innerText()).includes('健康预警 1 条、流量待关注 1 条'));
  await page.keyboard.press('Control+k');
  await guide.getByRole('option',{name:/^采集与通知设置/}).click();
  await settings.getByText('3 件红标状态待确认',{exact:true}).waitFor();
  await settings.getByRole('button',{name:'切换到专业模式',exact:true}).click();
  await settings.getByRole('button',{name:'关闭',exact:true}).click();
  await footer.getByText('3 件红标状态待确认',{exact:true}).waitFor();
  result.checks.push('available=false 时旧快照正例独立显示，普通模式设置弹窗与专业模式底部均显示覆盖详情');
  await page.screenshot({path:path.join(evidence,'separate-partial-alerts.png'),fullPage:false});
  await dismiss();
  await page.getByLabel('选择流量待关注 SPU 201',{exact:true}).check();
  await page.getByRole('group',{name:'流量待关注批量选择',exact:true}).getByRole('button',{name:'复制所选 SPU',exact:true}).click();
  assert.equal(await page.evaluate(()=>window.__copied),'201');
  assert((await page.getByRole('group',{name:'健康预警批量选择',exact:true}).innerText()).includes('已选 0 / 1 条'));
  result.checks.push('流量区独立选择及复制SPU，不污染健康区选择');
  health=[];await refresh();
  const healthPanel=section('健康预警 · 待处理 0');
  await healthPanel.getByText('当前无待处理异常',{exact:true}).waitFor();
  assert.equal(await page.locator('.patrol-product-lists').getAttribute('data-quiet-ledger'),'health');
  assert((await page.getByRole('alertdialog').innerText()).includes('健康预警 0 条、流量待关注 1 条'));
  result.checks.push('只有流量待关注未清时仍弹出非阻塞巡店提醒');
  await dismiss();
  await page.getByLabel('消警备注 201',{exact:true}).fill('已核对流量红标');
  await trafficPanel.getByRole('button',{name:'确认已处理并消警',exact:true}).click();
  await page.getByRole('heading',{name:'商品流量待关注 · 待处理 0',exact:true}).waitFor();
  trafficPanel=section('商品流量待关注 · 待处理 0');
  assert.equal(await trafficPanel.getByRole('article').count(),0);
  await trafficPanel.getByRole('button',{name:'展开查看',exact:true}).click();
  assert.equal(await trafficPanel.getByRole('article').count(),0);
  assert.equal(await trafficPanel.getByText('已消警',{exact:true}).count(),0);
  await trafficPanel.getByText('当前无待处理商品。',{exact:true}).waitFor();
  await trafficPanel.getByRole('button',{name:'收起查看',exact:true}).click();
  assert.equal(await trafficPanel.getByRole('article').count(),0);
  assert.deepEqual(result.writes,[{path:'/api/patrol/clear',body:{mall_id:'111',alert_key:'traffic_attention:201',spu_id:'201',kind:'traffic_attention',note:'已核对流量红标'}}]);
  assert((await page.getByRole('status').filter({hasText:'已重新读取本地库'}).innerText()).includes('清单有变化'));
  assert.equal(await page.getByRole('alertdialog').count(),0);
  // Secondary re-alert for the same SPU must reappear cleanly
  traffic=[alert(201,'traffic_attention',{cleared:false})];await refresh();await dismiss();
  await page.getByRole('heading',{name:'商品流量待关注 · 待处理 1',exact:true}).waitFor();
  trafficPanel=section('商品流量待关注 · 待处理 1');
  assert.equal(await trafficPanel.getByRole('article').count(),1);
  result.checks.push('流量清警直接从列表移除不显示，且出现二次预警时会重新展示并提醒');
  traffic=[];cov=coverage({observed:0,fresh:0,attention:0,clear:0,unknown:3});gap='3 件红标状态待确认';available=false;await refresh();
  trafficPanel=section('商品流量待关注 · 待处理 0');
  await page.getByRole('status').filter({hasText:'3 件红标状态待确认'}).waitFor();
  await trafficPanel.getByText('流量标记尚未完整确认。',{exact:true}).filter({visible:true}).waitFor();
  assert.equal(await page.getByText('当前完整快照暂无流量待关注商品。',{exact:true}).count(),0);
  result.checks.push('全部未知保留待确认，不显示暂无红标');
  cov=coverage({fresh:0,attention:0,clear:0,unknown:3,stale:2});gap='3 件红标状态待确认，其中 2 件已过期';await refresh();
  await page.getByLabel('流量待关注覆盖',{exact:true}).filter({hasText:'含过期 2 件'}).waitFor();
  assert.equal(await page.getByText('当前完整快照暂无流量待关注商品。',{exact:true}).count(),0);
  result.checks.push('过期红标不被解释成无红标');
  cov=coverage({observed:3,fresh:3,attention:0,clear:3,unknown:0});gap='';available=true;await refresh();
  await page.getByText('当前完整快照暂无流量待关注商品。',{exact:true}).filter({visible:true}).waitFor();
  result.checks.push('仅完整新鲜无红标快照才显示暂无');
  traffic=Array.from({length:55},(_,i)=>alert(300+i,'traffic_attention',{skcIds:[String(30300+i)]}));cov=coverage({total:55,observed:55,fresh:55,attention:55,clear:0,unknown:0});await refresh();await dismiss();
  trafficPanel=section('商品流量待关注 · 待处理 55');
  const group=page.getByRole('group',{name:'流量待关注批量选择',exact:true});
  assert.equal(await group.getByText('全选包含当前筛选的所有页',{exact:false}).count(),0);
  await page.getByLabel('选择流量待关注 SPU 300',{exact:true}).check();
  await group.getByRole('button',{name:'仅看所选',exact:true}).click();
  const invert=group.getByRole('button',{name:'反选当前筛选',exact:true});
  await invert.click();
  await group.getByText('已选 54 / 55 条',{exact:true}).waitFor();
  assert.equal(await page.getByLabel('选择流量待关注 SPU 300',{exact:true}).count(),0);
  await group.getByRole('button',{name:'复制所选 SPU',exact:true}).click();
  const invertedIds=(await page.evaluate(()=>window.__copied)).split('\n');
  assert.equal(invertedIds.length,54);
  assert(invertedIds.includes('354')&&!invertedIds.includes('300'));
  await invert.click();
  await group.getByText('已选 1 / 55 条',{exact:true}).waitFor();
  assert(await page.getByLabel('选择流量待关注 SPU 300',{exact:true}).isChecked());
  result.checks.push('仅看所选时跨页反选，复制不含原商品，再次反选恢复原勾选');
  await page.keyboard.press('Control+k');
  const search=guide.getByRole('combobox');
  await search.fill('354');
  await guide.getByRole('option',{name:/^SPU 354/}).waitFor();
  await search.press('Enter');
  await trafficPanel.locator('[data-guide-highlight]').filter({hasText:'SPU 354'}).waitFor();
  assert.equal(await trafficPanel.locator('article').count(),5);
  assert((await group.innerText()).includes('已选 1 / 55 条'));
  await trafficPanel.getByRole('button',{name:'上一页',exact:true}).click();
  await group.getByRole('button',{name:'全选当前筛选（55）',exact:true}).click();
  await group.getByRole('button',{name:'复制所选 SPU',exact:true}).click();
  assert.equal((await page.evaluate(()=>window.__copied)).split('\n').length,55);
  await trafficPanel.getByRole('button',{name:'下一页',exact:true}).click();
  await page.getByLabel('选择流量待关注 SPU 354',{exact:true}).waitFor();
  assert.equal(await trafficPanel.locator('article').count(),5);
  result.checks.push('55条流量红标跨页全选复制，玉兔定位可退出仅看所选并跳到末页，保留此前勾选');
  await page.screenshot({path:path.join(evidence,'traffic-attention.png'),fullPage:false});
  await group.getByLabel('流量待关注每页条数',{exact:true}).selectOption('20');
  await page.keyboard.press('Control+k');
  await search.fill('30354');
  await guide.getByRole('option',{name:/^SPU 354/}).waitFor();
  await search.press('Enter');
  await trafficPanel.locator('[data-guide-highlight]').filter({hasText:'SPU 354'}).waitFor();
  assert.equal(await group.getByLabel('流量待关注页码筛选',{exact:true}).inputValue(),'3');
  assert.equal(await trafficPanel.locator('article').count(),15);
  result.checks.push('玉兔可用 SKC 搜索，按选定的 20 条页长定位到第 3 页');
  traffic=[alert(401)];cov=coverage({total:1,observed:1,fresh:1,attention:1,clear:0,unknown:0});await refresh();await dismiss();
  await page.getByRole('group',{name:'流量待关注批量选择',exact:true}).getByText('已选 0 / 1 条',{exact:true}).waitFor();
  await page.getByLabel('选择流量待关注 SPU 401',{exact:true}).waitFor();
  result.checks.push('清单变更重置流量选择并收回合法页码');

  traffic=[];cov=coverage({total:0,observed:0,fresh:0,attention:0,clear:0,unknown:0});
  strategy=Array.from({length:21},(_,index)=>alert(500+index,'strategy',{
   categories:index===20 ? ['eligible_not_enrolled','needs_price_adjustment'] : ['needs_price_adjustment'],
   reasons:index===20 ? ['可报活动未报名','待调价对齐'] : ['待调价对齐'],
   skcIds:[String(50000+index)],
   strategySummary:index===20 ? '申报 ¥105.00 · 达到 地垫 标准活动价' : '申报 ¥95.00 · 地垫',
  }));
  await refresh();
  const strategyPanel=page.locator('#patrol-strategy');
  assert.equal(await page.locator('.patrol-product-lists + #patrol-strategy').count(),1);
  await strategyPanel.getByText('双扶持正常在跑 228 件 · 可报活动未报名 1 件 · 待调价对齐 21 件',{exact:true}).waitFor();
  assert.equal(await page.getByRole('alertdialog').count(),0);
  const strategyBatch=strategyPanel.getByRole('group',{name:'策略与价格监控批量选择'});
  await strategyBatch.getByLabel('策略与价格监控每页条数',{exact:true}).selectOption('20');
  await strategyBatch.getByRole('button',{name:'下一页',exact:true}).click();
  await strategyBatch.getByRole('button',{name:'复制本页 SPU（1）',exact:true}).click();
  assert.equal(await page.evaluate(()=>window.__copied),'520');
  await strategyBatch.getByRole('button',{name:'复制本页 SKC（1）',exact:true}).click();
  assert.equal(await page.evaluate(()=>window.__copied),'50020');
  const strategyFilters=strategyPanel.getByRole('group',{name:'策略与价格监控筛选'});
  await strategyFilters.getByRole('button',{name:'可报活动未报名（1）',exact:true}).click();
  assert.equal(await strategyPanel.locator('article').count(),1);
  await strategyPanel.getByText('申报 ¥105.00 · 达到 地垫 标准活动价',{exact:true}).waitFor();
  await page.getByLabel('选择策略与价格监控 SPU 520',{exact:true}).check();
  const downloadEvent=page.waitForEvent('download');
  await strategyPanel.getByRole('button',{name:'导出所选 CSV',exact:true}).click();
  const download=await downloadEvent;
  assert.equal(download.suggestedFilename(),'巡店策略与价格监控.csv');
  const csv=fs.readFileSync(await download.path(),'utf8');
  assert.match(csv,/"520","可报活动未报名；待调价对齐"/);
  assert.doesNotMatch(csv,/"500",/);
  await strategyPanel.getByRole('button',{name:'确认已处理并消警',exact:true}).click();
  await strategyPanel.getByText('双扶持正常在跑 228 件 · 可报活动未报名 0 件 · 待调价对齐 20 件',{exact:true}).waitFor();
  assert.equal(await strategyPanel.locator('article').count(),0);
  assert.equal(await strategyPanel.getByText('已消警',{exact:true}).count(),0);
  assert.deepEqual(result.writes.at(-1).body,{mall_id:'111',kind:'strategy',alert_key:'strategy:520',spu_id:'520',note:''});
  assert.equal(await page.getByRole('alertdialog').count(),0);
  result.checks.push('策略待办不触发弹窗，同款合并展示，分类分页复制 SPU/SKC、导出与消警后立即移除');

  health=[alert(601,'health',{skcIds:['60001'],strategySummary:'申报 ¥26.00 · 活动价 ¥22.10 · T恤（利润期）'}),
   alert(602,'health',{skcIds:['60002'],reasons:['无活动却有加速器']})];
  await refresh();await dismiss();
  const filteredHealth=page.locator('#patrol-health');
  const reasonFilters=filteredHealth.getByRole('group',{name:'健康预警原因筛选'});
  await reasonFilters.getByRole('button',{name:'有活动无加速器（1）',exact:true}).click();
  await filteredHealth.getByText('申报 ¥26.00 · 活动价 ¥22.10 · T恤（利润期）',{exact:true}).waitFor();
  assert.equal(await filteredHealth.locator('article').count(),1);
  await filteredHealth.getByRole('button',{name:'复制本页 SKC（1）',exact:true}).click();
  assert.equal(await page.evaluate(()=>window.__copied),'60001');
  await reasonFilters.getByRole('button',{name:'全部（2）',exact:true}).click();
  assert.equal(await filteredHealth.locator('article').count(),2);
  result.checks.push('健康预警按原因筛选，可复制命中商品并展示价格依据');

  const longCategory='小盖毯、午休毯'.repeat(8);
  health=[
   alert(601,'health',{categoryLabel:' T恤 '}),
   alert(602,'health',{categoryName:'地垫'}),
   alert(603,'health',{matchedPresetName:'T恤',platformCategoryName:'男士睡衣、家居服上衣'}),
   alert(604,'health',{categoryLabel:'毛毯',reasons:['无活动却有加速器']}),
  ];
  traffic=[
   alert(801,'traffic_attention',{categoryLabel:'T恤'}),
   alert(802,'traffic_attention',{platformCategoryName:longCategory}),
   alert(803),
  ];
  cov=coverage({total:3,observed:3,fresh:3,attention:3,clear:0,unknown:0});
  strategy=[
   alert(701,'strategy',{categoryLabel:'T恤',categories:['eligible_not_enrolled'],reasons:['可报活动未报名'],skcIds:['70001']}),
   alert(702,'strategy',{categoryLabel:'T恤',categories:['eligible_not_enrolled'],reasons:['可报活动未报名'],skcIds:['70002']}),
   alert(703,'strategy',{categoryLabel:'地垫',categories:['eligible_not_enrolled'],reasons:['可报活动未报名'],skcIds:['70003']}),
   alert(704,'strategy',{categories:['eligible_not_enrolled'],reasons:['可报活动未报名']}),
   alert(705,'strategy',{categoryLabel:'毛毯',categories:['needs_price_adjustment'],reasons:['待调价对齐']}),
  ];
  await refresh();
  await page.getByRole('heading',{name:'健康预警 · 待处理 4',exact:true}).waitFor();
  await dismiss();
  const categoryButtons=group=>group.locator('.category-choice').allTextContents();
  const visibleSpus=panel=>panel.locator('article strong').allTextContents();
  const strategyProductFilters=strategyPanel.getByRole('group',{name:'策略与价格监控类目筛选',exact:true});
  await strategyFilters.getByRole('button',{name:'可报活动未报名（4）',exact:true}).click();
  assert.deepEqual(await categoryButtons(strategyProductFilters),['全部类目（4）','T恤（2）','地垫（1）','未分类（1）']);
  await strategyProductFilters.getByRole('button',{name:'T恤（2）',exact:true}).click();
  assert.deepEqual(await visibleSpus(strategyPanel),['SPU 701','SPU 702']);
  assert.equal(await strategyPanel.getByText('类目：T恤',{exact:false}).count(),2);
  await strategyBatch.getByRole('button',{name:'全选当前筛选（2）',exact:true}).click();
  assert.equal(await strategyPanel.locator('article input:checked').count(),2);
  await strategyBatch.getByRole('button',{name:'复制所选 SPU',exact:true}).click();
  assert.equal(await page.evaluate(()=>window.__copied),'701\n702');
  await strategyBatch.getByRole('button',{name:'复制本页 SKC（2）',exact:true}).click();
  assert.equal(await page.evaluate(()=>window.__copied),'70001\n70002');
  const categoryDownloadEvent=page.waitForEvent('download');
  await strategyPanel.getByRole('button',{name:'导出所选 CSV',exact:true}).click();
  const categoryDownload=await categoryDownloadEvent;
  const [categoryHeader,...categoryRows]=fs.readFileSync(await categoryDownload.path(),'utf8').trim().split('\r\n');
  assert.match(categoryHeader,/"类目"/);
  assert.deepEqual(categoryRows.map(row=>row.match(/^"(\d+)"/)[1]),['701','702']);
  assert(categoryRows.every(row=>row.includes('"T恤"')));
  await strategyProductFilters.getByRole('button',{name:'地垫（1）',exact:true}).click();
  assert.deepEqual(await visibleSpus(strategyPanel),['SPU 701','SPU 702','SPU 703']);
  await strategyProductFilters.getByText('仅看 2 类').waitFor();
  await strategyProductFilters.getByRole('button',{name:'T恤（2）',exact:true}).click();
  assert.deepEqual(await visibleSpus(strategyPanel),['SPU 703']);
  assert.equal(await strategyPanel.locator('article input:checked').count(),0);
  assert(await strategyPanel.getByRole('button',{name:'导出所选 CSV',exact:true}).isDisabled());
  await strategyFilters.getByRole('button',{name:'待调价对齐（1）',exact:true}).click();
  assert.deepEqual(await categoryButtons(strategyProductFilters),['全部类目（1）','毛毯（1）']);
  assert.equal(await strategyProductFilters.getByRole('button',{name:/^全部类目/,pressed:true}).innerText(),'全部类目（1）');
  assert.deepEqual(await visibleSpus(strategyPanel),['SPU 705']);
  result.checks.push('策略原因内重算类目数量，分类全选、复制和 CSV 只包含筛中的商品');

  const healthCategoryFilters=filteredHealth.getByRole('group',{name:'健康预警类目筛选',exact:true});
  const healthButton = name => healthCategoryFilters.getByRole('button', {name, exact:true});
  const excludeHealth = healthButton('排除所选');
  assert(await excludeHealth.isEnabled());
  await healthButton('排除 T恤').click();
  assert.deepEqual(await visibleSpus(filteredHealth), ['SPU 602','SPU 604']);
  await healthButton('排除 地垫').click();
  assert.deepEqual(await visibleSpus(filteredHealth), ['SPU 604']);
  await healthCategoryFilters.getByText('已排除 2 类').waitFor();
  await healthCategoryFilters.screenshot({path:path.join(evidence,'patrol-excluded.png')});
  await healthButton('取消排除 地垫').click();
  await healthButton('取消排除 T恤').click();
  assert.equal(await healthButton('仅看所选').getAttribute('aria-pressed'),'true');
  assert.equal(await filteredHealth.locator('article').count(),4);
  result.checks.push('从全部连续一步排除两类，逐项取消后恢复全部');
  await excludeHealth.click();
  await healthCategoryFilters.getByText('点击下方类目即可排除').waitFor();
  await healthButton('地垫（1）').click();
  await healthButton('毛毯（1）').click();
  assert.deepEqual(await visibleSpus(filteredHealth), ['SPU 601','SPU 603']);
  await healthButton('仅看所选').click();
  assert.deepEqual(await visibleSpus(filteredHealth), ['SPU 602','SPU 604']);
  await reasonFilters.getByRole('button',{name:'有活动无加速器（3）',exact:true}).click();
  assert.deepEqual(await visibleSpus(filteredHealth), ['SPU 602']);
  await reasonFilters.getByRole('button',{name:'全部（4）',exact:true}).click();
  assert.deepEqual(await visibleSpus(filteredHealth), ['SPU 602']);
  result.checks.push('原因切换只剔除失效类目，返回全部后不重新带入旧选择');
  await healthButton('排除 T恤').click();
  assert.deepEqual(await visibleSpus(filteredHealth), ['SPU 602','SPU 604']);
  assert.equal(await healthButton('取消排除 T恤').count(),1);
  await healthButton('全部类目（4）').click();
  result.checks.push('空选切排除、批量反转与从仅看直接排除另一类');
  await healthCategoryFilters.getByRole('button',{name:'T恤（2）',exact:true}).click();
  await filteredHealth.getByRole('button',{name:'全选当前筛选（2）',exact:true}).click();
  await excludeHealth.click();
  assert.deepEqual(await visibleSpus(filteredHealth),['SPU 602','SPU 604']);
  assert.equal(await filteredHealth.locator('article input:checked').count(),0);
  assert.equal(await excludeHealth.getAttribute('aria-pressed'),'true');
  await reasonFilters.getByRole('button',{name:'有活动无加速器（3）',exact:true}).click();
  assert.deepEqual(await visibleSpus(filteredHealth),['SPU 602']);
  await filteredHealth.getByRole('button',{name:'一键去开流量加速器（1）',exact:true}).waitFor();
  await healthButton('仅看所选').click();
  assert.deepEqual(await visibleSpus(filteredHealth),['SPU 601','SPU 603']);
  result.checks.push('排除 T 恤后保留地垫和毛毯、清空勾选，叠加原因后只保留符合的地垫');
  assert.deepEqual(await categoryButtons(healthCategoryFilters),['全部类目（3）','T恤（2）','地垫（1）']);
  assert.equal(await healthButton('T恤（2）').getAttribute('aria-pressed'),'true');
  assert.deepEqual(await visibleSpus(filteredHealth),['SPU 601','SPU 603']);
  assert.equal(await filteredHealth.getByText('类目：T恤',{exact:false}).count(),2);
  assert(await filteredHealth.getByRole('button',{name:'全选当前筛选（2）',exact:true}).isVisible());
  const opensBefore=result.writes.length;
  await filteredHealth.getByRole('button',{name:'一键去开流量加速器（2）',exact:true}).click();
  await page.getByText('已带入 2 个 SPU 并完成查询',{exact:true}).waitFor();
  const picked=filteredHealth.getByLabel('选择健康预警 SPU 603',{exact:true});
  await picked.check();
  await filteredHealth.getByRole('button',{name:'一键去开流量加速器（1）',exact:true}).click();
  await page.getByText('已带入 1 个 SPU 并完成查询',{exact:true}).waitFor();
  await picked.uncheck();
  const bridgeCalls=await trafficCommands(page);
  assert.deepEqual(bridgeCalls.map(call=>call.command),['WORKBENCH_PING','WORKBENCH_OPEN_TRAFFIC_ACCELERATOR','WORKBENCH_PING','WORKBENCH_OPEN_TRAFFIC_ACCELERATOR']);
  const openings=bridgeCalls.filter(call=>call.command==='WORKBENCH_OPEN_TRAFFIC_ACCELERATOR');
  assert.deepEqual(openings.map(call=>call.spuIds),[['601','603'],['603']]);
  assert(openings.every(call=>call.mallId==='111'&&call.bridgeInstance==='traffic-test-bridge'&&!Object.keys(call.extra).length));
  assert.equal(result.writes.length,opensBefore);
  result.checks.push('健康预警优先带入已勾选 SPU，无勾选时带入当前类目内的有活动无加速器商品，桥接无提交');
  await page.keyboard.press('Control+k');
  await search.fill('604');
  await guide.getByRole('option',{name:/^SPU 604/}).waitFor();
  await search.press('Enter');
  await filteredHealth.locator('article[data-guide-highlight]').filter({hasText:'SPU 604'}).waitFor();
  assert.equal(await reasonFilters.getByRole('button',{pressed:true}).innerText(),'全部（4）');
  assert.equal(await healthCategoryFilters.getByRole('button',{name:/^全部类目/,pressed:true}).innerText(),'全部类目（4）');
  result.checks.push('健康原因与类目联动，玉兔可恢复两项筛选以定位隐藏商品');

  trafficPanel=page.locator('#patrol-traffic');
  const trafficCategoryFilters=trafficPanel.getByRole('group',{name:'流量待关注类目筛选',exact:true});
  assert.equal((await categoryButtons(trafficCategoryFilters)).at(-1),'未分类（1）');
  await trafficCategoryFilters.getByRole('button',{name:longCategory+'（1）',exact:true}).click();
  assert.deepEqual(await visibleSpus(trafficPanel),['SPU 802']);
  assert(await trafficPanel.getByText('类目：'+longCategory,{exact:false}).isVisible());
  await trafficCategoryFilters.getByRole('button',{name:'未分类（1）',exact:true}).click();
  assert.deepEqual(await visibleSpus(trafficPanel),['SPU 802','SPU 803']);
  const desktop = page.viewportSize();
  await page.setViewportSize({width:375,height:820});
  await trafficCategoryFilters.screenshot({path:path.join(evidence,'patrol-included-375.png')});
  assert(await trafficCategoryFilters.evaluate(group => group.scrollWidth <= group.clientWidth &&
    group.getBoundingClientRect().right <= innerWidth && document.documentElement.scrollWidth <= innerWidth));
  await page.setViewportSize(desktop);
  await trafficCategoryFilters.getByRole('button',{name:longCategory+'（1）',exact:true}).click();
  assert.deepEqual(await visibleSpus(trafficPanel),['SPU 803']);
  await trafficCategoryFilters.getByRole('button',{name:'排除所选'}).click();
  assert.deepEqual(await visibleSpus(trafficPanel),['SPU 801','SPU 802']);
  await trafficCategoryFilters.getByRole('button',{name:'全部类目（3）'}).click();
  assert.deepEqual(await visibleSpus(trafficPanel),['SPU 801','SPU 802','SPU 803']);
  assert.deepEqual(await visibleSpus(strategyPanel),['SPU 705']);
  result.checks.push('流量类目单独生效，兼容平台类目兜底与混合清单的未分类商品');

  const inventoryRows=Array.from({length:22},(_,index)=>{
   const warehouse=index<21;
   const sku={skuId:String(90100+index),skcId:String(90200+index),skuCode:'W-'+index,specification:'混合色 / L'};
   return alert(9000+index,'inventory',{
    skcIds:[sku.skcId],categoryLabel:warehouse?'T恤':'毛毯',stockTypes:[warehouse?'warehouse':'activity'],
    stockThreshold:17,isHot:index===0,lowStockSkus:warehouse?[{...sku,availableStock:0}]:[],
    lowActivityStockSkus:warehouse?[]:[{...sku,remainingStock:6,activityName:'限时活动'}],
    reasons:[warehouse?'店铺可售库存不足':'活动剩余库存不足'],stockSummary:warehouse?'店铺已售罄':'活动剩余库存不足',
   });
  });
  inventoryMonitoring={items:inventoryRows,unclearedCount:22,warehousePendingCount:21,gap:'',
   stockCoverage:{observedSkus:22,totalSkus:22,missingSkus:0}};
  await refresh();await dismiss();
  const inventoryPanel=page.locator('#patrol-inventory');
  await inventoryPanel.getByRole('heading',{name:'库存补货提醒（库存 < 17）'}).waitFor();
  const inventoryBatch=inventoryPanel.getByRole('group',{name:'库存补货提醒批量选择'});
  await inventoryBatch.getByLabel('库存补货提醒每页条数').selectOption('20');
  await inventoryPanel.getByRole('button',{name:'店铺可售库存 < 17（21）'}).click();
  await inventoryPanel.getByRole('button',{name:'T恤（21）'}).click();
  await inventoryPanel.getByLabel('选择库存补货提醒 SPU 9000').check();
  await inventoryBatch.getByRole('button',{name:'仅看所选',exact:true}).click();
  await page.keyboard.press('Control+k');
  await search.fill('90221');
  await guide.getByRole('option',{name:/^SPU 9021/}).click();
  const locatedInventory=inventoryPanel.locator('article[data-guide-highlight]');
  await locatedInventory.filter({hasText:'SPU 9021'}).waitFor();
  assert(await locatedInventory.locator('details[open]').isVisible());
  assert.equal(await inventoryBatch.getByLabel('库存补货提醒页码筛选').inputValue(),'2');
  await inventoryPanel.getByLabel('选择库存补货提醒 SPU 9021').check();
  const inventoryDownloadEvent=page.waitForEvent('download');
  await inventoryPanel.getByRole('button',{name:'导出所选 CSV',exact:true}).click();
  const inventoryDownload=await inventoryDownloadEvent;
  assert.equal(inventoryDownload.suggestedFilename(),'巡店库存补货提醒.csv');
  const inventoryCsv=fs.readFileSync(await inventoryDownload.path(),'utf8').trim().split('\r\n');
  assert.equal(inventoryCsv.length,2);
  assert.equal(inventoryCsv[0],'"SPU","SKC","类目","爆品标记","缺货明细","状态"');
  assert.match(inventoryCsv[1],/"9021","90221","毛毯",".*","混合色 \/ L · 货号 W-21 · SKU 90121 · 限时活动 · 活动剩 6 件","待处理"/);
  result.checks.push('库存玉兔定位自动解除库存类型、类目及仅看所选并跳至正确页展开 SKU；导出只含选中行、货号与库存明细');
  // Hot-product high-priority alerts & activity stock highlight (warehouse=0, hotActivity=4 must turn cinnabar, never green 0).
  health=[alert(8801,'health',{
   priority:'hot',isHot:true,
   reasons:['爆品流量待关注（疑似平台调价单）','爆品单量下降'],
   hotAlertSummary:'流量待关注，疑似平台调价单；近3天日均 2.0 笔，较前7天日均 5.0 笔下降 60%',
  })];
  traffic=[alert(8801,'traffic_attention',{isHot:true,hotAlertSummary:'流量待关注，疑似平台调价单'})];
  inventoryMonitoring={
   items:[{...inventoryRows[0],spuId:'8802',isHot:true,stockTypes:['activity'],lowStockSkus:[],
    lowActivityStockSkus:[{skuId:'88021',skcId:'88020',skuCode:'HOT-1',specification:'M',remainingStock:4,activityName:'限时活动'}],
    reasons:['活动剩余库存不足 10 件（1 个规格）'],stockSummary:'活动剩余库存不足 10 件（1 个规格）'}],
   unclearedCount:1,warehousePendingCount:0,activityPendingCount:1,hotPendingCount:1,hotActivityPendingCount:1,gap:'',
   stockCoverage:{observedSkus:10,totalSkus:10,missingSkus:0},
  };
  await refresh();await dismiss();
  const invPulse=page.locator('.patrol-pulse-card[aria-controls="patrol-inventory"]');
  assert.equal(await invPulse.getAttribute('data-pulse-tone'),'cinnabar','hot activity low stock turns inventory pulse card cinnabar');
  assert((await invPulse.innerText()).includes('店铺库存待补 0 · 爆品活动库存不足 1 件'));
  const healthPulse=page.locator('.patrol-pulse-card[aria-controls="patrol-health"]');
  assert((await healthPulse.innerText()).includes('含爆品高危 1 件'));
  const hotHealthPanel=section('健康预警 · 待处理 1');
  assert((await hotHealthPanel.innerText()).includes('爆品高危'));
  assert((await hotHealthPanel.innerText()).includes('爆品流量待关注（疑似平台调价单）'));
  assert((await hotHealthPanel.innerText()).includes('较前7天日均 5.0 笔下降 60%'));
  assert.equal(await hotHealthPanel.getByRole('button',{name:'查看全程追踪',exact:true}).count(),1);
  assert((await section('商品流量待关注 · 待处理 1').innerText()).includes('爆品 · 疑似调价单'));
  result.checks.push('爆品高危预警置顶展示、库存总览卡突出爆品活动库存不足且提供查看全程追踪入口');
  const filterLayoutFits=()=>page.locator('#patrol-health,#patrol-traffic,#patrol-strategy,#patrol-inventory').evaluateAll(panels=>
   panels.every(panel=>panel.scrollWidth<=panel.clientWidth&&Array.from(panel.querySelectorAll('.patrol-filters,.patrol-category-filter,.category-choices'))
    .every(group=>group.scrollWidth<=group.clientWidth)));
  assert(await filterLayoutFits(),'desktop patrol filter rows fit within their panels');
  await page.setViewportSize({width:375,height:820});
  await page.waitForFunction(()=>innerWidth===375 && document.documentElement.scrollWidth<=innerWidth);
  for(const preset of ['celadon-soft','ink-night','parchment-warm','moon-ivory']){
   await page.evaluate(preset=>{document.documentElement.dataset.mingyuePreset=preset;},preset);
   const layout=await strategyPanel.evaluate(panel=>({
    fits:panel.scrollWidth<=panel.clientWidth && document.documentElement.scrollWidth<=innerWidth,
    backdrop:getComputedStyle(panel).backdropFilter,
   }));
   assert.deepEqual(layout,{fits:true,backdrop:'none'},preset);
   assert(await filterLayoutFits(),preset+' patrol filter rows overflow at 375px');
  }
  result.checks.push('四面板筛选组桌面和 375px 无横向溢出，策略面板四套护眼主题均无磨砂');
  assert.equal(result.errors.length,0);assert.equal(result.externalRequests.length,0);assert.equal(result.writes.length,2);
  result.passed=true;
 }catch(error){result.passed=false;result.error=error.stack;await page.screenshot({path:path.join(evidence,'failure.png')}).catch(()=>{});throw error;}
 finally{fs.writeFileSync(path.join(evidence,'ui-verification.json'),JSON.stringify(result,null,2));await browser.close();}
 console.log(JSON.stringify({checks:result.checks.length,errors:result.errors.length,external:result.externalRequests.length,writes:result.writes.length}));
})().catch(error=>{console.error(error);process.exit(1)});
