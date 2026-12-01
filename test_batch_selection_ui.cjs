const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {chromium}=require(process.env.WORKBENCH_TEST_PLAYWRIGHT||'./local_tools/dxm-uploader/_internal/playwright/driver/package');
const evidence=path.resolve(process.env.WORKBENCH_TEST_EVIDENCE_DIR||path.join(__dirname,'data/verification/20261029-batch-selection'));
fs.mkdirSync(evidence,{recursive:true});
const shops=[{mall_id:'111',name:'测试甲店'},{mall_id:'222',name:'测试乙店'}];
const now=new Date().toISOString();
const alerts=Array.from({length:55},(_,i)=>({alertKey:'a'+i,spuId:String(1000+(i===1?0:i)),skcIds:[String(4000+i)],kind:'health',reasons:['测试原因'+i],cleared:false,activityNames:['测试活动'],acceleratorStatusLabel:'未开启'}));
let currentProductCount=45;
const productSkc=(mall,index)=>String(Number(mall)*1000+Math.floor(index/2));
const products=(mall,count)=>Array.from({length:count},(_,i)=>{
 const skcId=productSkc(mall,i);
 return {spuId:String(Number(mall)*100+i),categoryName:'测试类目',categorySourceLabel:'测试规则',saleStatusLabel:'在售',activityStatus:'none',activityStatusLabel:'无活动',activityNames:[],acceleratorSwitchStatus:i%2?'enabled':'disabled',acceleratorSwitchStatusLabel:i%2?'已开启':'未开启',accelerators:[],skuCount:1,
  skcIds:i%2?[skcId,'','—']:undefined,skus:[{skcId,skuId:'sku'+i,activities:[]}],captured:now};
});
const compactProducts=(mall,count,offset)=>Array.from({length:count},(_,i)=>({
 spuId:String(Number(mall)*100+i),skcIds:[String(Number(mall)*1000+offset+i)],saleStatusLabel:'待核对',captured:now
}));
const collectorProducts=Array.from({length:60},(_,i)=>({_mall_id:'111',_key:'p'+i,spuId:String(2000+Math.floor(i/2)),skcId:'s'+i,skuId:String(3000+i),skuCode:'货号'+i,declaredPrice:20,_captured:now}));
const rootState={products:[{product_id:'8800',title:'复盘测试',shop:'测试甲店',site:'美国',currency:'USD',level:'SPU',skcIds:['8850'],impressions:10,reason:'测试'}],scopes:[],entries:[],rules:{},coverage:{},catalog:[{spu:'9001',skc:'9101',title:'目录测试甲',shop:'测试甲店',site:'美国',category:'毛毯',status:'异常',variants:[{sku:'9201',issue:'待补资料',size:'40×50'}]},{spu:'9002',skc:'9102',title:'目录测试乙',shop:'测试乙店',site:'美国',category:'毛毯',status:'在售',variants:[]}],collections:[],traffic:[{product_id:'8001',skcIds:['8101','8102'],title:'流量测试甲',shop:'测试甲店',site:'美国',date:'2026-10-29',impressions:10},{product_id:'8002',skc:'8102',title:'流量测试乙',shop:'测试甲店',site:'美国',date:'2026-10-29',impressions:20},{product_id:'8001',skcIds:['8201'],title:'流量乙店',shop:'测试乙店',site:'美国',date:'2026-10-29',impressions:30}],traffic_captures:[]};
const activityRows=[{spuId:'5001',skcId:'5101',skuId:'5201',specification:'40×50',dailyPrice:20,precheck:{categoryMatched:true,status:'needs_adjustment',priceState:'needs_adjustment',priceStateLabel:'两档均不符',blockedReasons:[],pendingReasons:[]}},{spuId:'5001',skcId:'5101',skuId:'5202',specification:'50×60',dailyPrice:25,precheck:{categoryMatched:true,status:'needs_adjustment',priceState:'needs_adjustment',priceStateLabel:'两档均不符',blockedReasons:[],pendingReasons:[]}},{spuId:'5002',skcId:'5102',skuId:'5203',specification:'40×50',dailyPrice:20,precheck:{categoryMatched:true,status:'ready',priceState:'ready',priceStateLabel:'可报名',eligible:true,blockedReasons:[],pendingReasons:[]}}];
const result={at:now,mode:'isolated headless browser; all API reads mocked; all writes blocked',checks:[],writes:[],errors:[]};
(async()=>{
 const browser=await chromium.launch({executablePath:process.env.WORKBENCH_TEST_CHROME||'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true});
 const page=await browser.newPage({viewport:{width:1500,height:1100},locale:'zh-CN'});
 page.setDefaultTimeout(20000);
 page.on('pageerror',error=>result.errors.push(error.message));
 await page.addInitScript(()=>{localStorage.setItem('workbench.quickstart.v20261029','seen'); window.__copied='';window.__copyFail=false;Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async text=>{if(window.__copyFail)throw Error('denied');window.__copied=text;}}});});
 await page.route('**/api/**',async route=>{
  const request=route.request(),u=new URL(request.url()),p=u.pathname;
  if(request.method()!=='GET'){result.writes.push(p);return route.abort('blockedbyclient');}
  let data={};
  if(p==='/api/state')data=rootState;
  else if(p==='/api/health')data={ok:true,version:'2026.10.29.1'};
  else if(p==='/api/collector/control')data={clients:{ui:{client_id:'ui',browser:'Chrome',mall_id:'111',store_name:'测试甲店',at:new Date().toISOString(),version:'0.20.11'}},commands:[]};
  else if(p==='/api/patrol/state')data={mallId:u.searchParams.get('mall_id'),generatedAt:now,health:{items:alerts,unclearedCount:55},trafficAttention:{items:alerts.slice(0,2),available:true,gap:''},window:{active:false,date:'2026-10-29',slot:'afternoon'},forceModal:false};
  else if(p==='/api/features/product-status'){const mall=u.searchParams.get('mall_id');data={mallId:mall,products:products(mall,currentProductCount),trash:compactProducts(mall,3,900),pending:compactProducts(mall,2,950),categoryConfig:{rules:[{name:'测试类目'}],revision:1},counts:{onSale:currentProductCount,notOnSale:3,unknown:2,skus:0,enrolled:0},sources:{products:{captured:now},activities:{captured:now},accelerators:{captured:now}}};}
  else if(p==='/api/collector/state')data={shops,records:{products:collectorProducts,orders:[{_mall_id:'111',_key:'o1',orderSn:'ORDER-1',skuId:'SKU-1',_captured:now}],returns:[{_mall_id:'111',_key:'r1',afterSalesSn:'RETURN-1',orderSn:'ORDER-2',productSkuId:'SKU-2',productSkcId:'RETURN-SKC',_captured:now}],flow:[],activities:[],shipping:[],ads:[]},receipts:[],counts:{products:60,orders:1,returns:1},record_limit:200};
  else if(p==='/api/sync-audit')data={items:[]};
  else if(p==='/api/daily')data={has_collector_receipt:true,today:'2026-10-29',counts:{pending:2},tasks:[{key:'t1',title:'待办甲',shop:'测试甲店',site:'美国',product_id:'6001',skcIds:['6101'],status:'pending',evidence:'待核对',action:'测试行动'},{key:'t2',title:'待办乙',shop:'测试乙店',site:'美国',product_id:'6002',skc:'6102',status:'pending',evidence:'待核对',action:'测试行动'}],freshness:[]};
  else if(p==='/api/collector/daily-audit')data={latest:{_mall_id:u.searchParams.get('mall_id'),captured_at:now,status:'finished',steps:[],traffic:{},consultations:{},orders:{overdue_shipments:[{parent_order_sn:'P1',order_sn:'O1',elapsed_hours:80,actual_ship_time:now}],logistics_exceptions:[{parent_order_sn:'P2',order_sn:'O2',reason:'测试异常'}],cancelled_orders:[{parent_order_sn:'P3',order_sn:'O3',status:'已取消'}]}}};
  else if(p==='/api/patrol/traffic-compare')data={times:['12:00'],series:u.searchParams.get('dates').split(',').map(date=>({date,aligned:{metrics:{impressionCount:100,clickCount:20,orderPayOrderNum:5},captured_at:now},points:[{metrics:{impressionCount:100,clickCount:20,orderPayOrderNum:5}}]}))};
  else if(p==='/api/activity-jobs/state')data={shops,activity_settings:{category:'毛毯',size_prices:{}},default_config:{category:'毛毯',size_prices:{}},price_presets:[],active_preset:'毛毯',evidence:[{id:'ev1',mall_id:'111',campaign_id:'camp1',captured:now,payload:{campaign_name:'测试活动',evaluated_candidates:activityRows,unresolved_candidates:[{spuId:'5003',skcId:'5103',specification:'40×60',resolutionError:'SKU 待核对'}]}}]};
  else if(p==='/api/activity-enrollment/state')data={batches:[],clients:[]};
  else if(p==='/api/features/zero-sales')data={safe:true,candidateCount:2,items:[{spuId:'7001',skcId:'7101',skuIds:['7201','7202'],skuCount:2,firstSeenLocal:'2026-10-01',reason:'测试无销量'},{spuId:'7002',skcId:'7102',skuIds:['7203'],skuCount:1,firstSeenLocal:'2026-10-01',reason:'测试无销量'}]};
  else if(p==='/api/features/promotion-audit')data={mallId:u.searchParams.get('mall_id'),pricePresetAvailable:false,issues:[{spuId:'7001',skcId:'7101',skuId:'7201',issue:'缺价格'}],activitySafetyPreview:[{spuId:'7001',skcId:'7101',skuId:'7201',status:'pending'}],acceleratorPreview:[{spuId:'7001',skcId:'7101',skuId:'7201',status:'pending',discountRate:0.75}]};
  return route.fulfill({json:data});
 });
 const group=name=>page.getByRole('group',{name:name+'批量选择',exact:true});
 const copyText=()=>page.evaluate(()=>window.__copied);
 const go=async(section,tool)=>{await page.getByRole('navigation',{name:'工作板块',exact:true}).getByRole('button',{name:section,exact:true}).click();await page.getByRole('navigation',{name:'板块工具',exact:true}).getByRole('button',{name:tool,exact:true}).click();};
 async function selectAll(label,total){const g=group(label);await g.getByRole('button',{name:`全选当前筛选（${total}）`,exact:true}).click();await g.getByText(`已选 ${total} / ${total} 条`,{exact:true}).waitFor();return g;}
 async function expectCopy(toolbar,name,values){
  const button=toolbar.getByRole('button',{name,exact:true});
  await button.click();
  await button.and(toolbar.locator('button[data-copied="true"]')).waitFor();
  assert.equal(await copyText(),values.join('\n'));
 }
 async function verifySkcCopy(label,total,pageIds,selectedIds=pageIds){
  await expectCopy(group(label),`复制本页 SKC（${pageIds.length}）`,pageIds);
  const toolbar=await selectAll(label,total);
  await expectCopy(toolbar,'复制所选 SKC',selectedIds);
 }
 try{
  await page.goto(process.env.WORKBENCH_TEST_BASE_URL||'http://127.0.0.1:5173/?client_id=ui&mall_id=111&browser=Chrome',{waitUntil:'domcontentloaded',timeout:45000});
  await page.locator('.connection.connected').waitFor();
  let g=await selectAll('健康预警',55);assert.equal(await page.getByLabel('选择健康预警 SPU 1054',{exact:true}).count(),0);
  await g.getByRole('button',{name:'复制所选 SPU',exact:true}).click();assert.equal((await copyText()).split('\n').length,54);assert((await copyText()).includes('1054'));
  result.checks.push('巡店55条跨分页全选，复制54个去重SPU包含第2页');
  await g.getByRole('button',{name:'查看所选（55）',exact:true}).click();let dialog=page.getByRole('dialog',{name:'健康预警所选清单',exact:true});await dialog.waitFor();assert.equal(await dialog.locator('tbody tr').count(),55);
  await dialog.getByRole('button',{name:'复制所选表格',exact:true}).click();assert((await copyText()).startsWith('SPU\t原因\t状态'));await page.keyboard.press('Escape');await dialog.waitFor({state:'hidden'});
  await g.getByRole('button',{name:'清空选择',exact:true}).click();await page.getByLabel('选择健康预警 SPU 1002',{exact:true}).check();await g.getByRole('button',{name:'仅看所选',exact:true}).click();assert.equal(await page.getByLabel('选择健康预警 SPU 1000',{exact:true}).count(),0);
  result.checks.push('巡店所选预览55行、复制Excel表格、Escape关闭、仅看所选');
  await g.getByRole('button',{name:'显示全部筛选结果',exact:true}).click();
  await verifySkcCopy('健康预警',55,alerts.slice(0,50).flatMap(row=>row.skcIds),alerts.flatMap(row=>row.skcIds));
  await verifySkcCopy('流量待关注',2,['4000','4001']);
  result.checks.push('健康预警、流量待关注分别复制本页和所选 SKC');
  await go('维护','商品状态');g=await selectAll('商品状态',45);await g.getByRole('button',{name:'复制所选 SPU',exact:true}).click();assert.equal((await copyText()).split('\n').length,45);
  await page.getByLabel('加速器状态筛选',{exact:true}).selectOption('enabled');await group('商品状态').getByText('已选 0 / 22 条',{exact:true}).waitFor();
  await page.getByLabel('加速器状态筛选',{exact:true}).selectOption('all');await group('商品状态').getByText('已选 0 / 45 条',{exact:true}).waitFor();
  await page.getByLabel('加速器状态筛选',{exact:true}).selectOption('enabled');await group('商品状态').getByText('已选 0 / 22 条',{exact:true}).waitFor();
  result.checks.push('筛选往返不会恢复旧选择，所选预览随范围重置');
  await selectAll('商品状态',22);await page.getByLabel('商品状态店铺',{exact:true}).selectOption('222');await group('商品状态').getByText('已选 0 / 22 条',{exact:true}).waitFor();await selectAll('商品状态',22);await group('商品状态').getByRole('button',{name:'复制所选 SPU',exact:true}).click();assert((await copyText()).split('\n').every(id=>Number(id)>=22200));
  await page.getByRole('button',{name:'垃圾堆 · 不在售 3',exact:true}).click();g=await selectAll('商品状态',3);await g.getByRole('button',{name:'复制所选 SPU',exact:true}).click();assert.equal((await copyText()).split('\n').length,3);
  await verifySkcCopy('商品状态',3,['222900','222901','222902']);
  await page.getByLabel('搜索商品状态',{exact:true}).fill('222901');
  await g.getByText('已选 0 / 1 条',{exact:true}).waitFor();
  await expectCopy(g,'复制本页 SKC（1）',['222901']);
  await page.getByLabel('搜索商品状态',{exact:true}).clear();
  await page.getByRole('button',{name:'状态待确认 2',exact:true}).click();
  await verifySkcCopy('商品状态',2,['222950','222951']);
  result.checks.push('商品状态筛选清选择、切店无串号、垃圾堆和待确认均可复制 SKC');
  await page.getByRole('button',{name:'在售 45',exact:true}).click();await page.getByLabel('加速器状态筛选',{exact:true}).selectOption('all');await selectAll('商品状态',45);currentProductCount=44;await page.getByRole('button',{name:'刷新本地列表',exact:true}).click();await group('商品状态').getByText('已选 0 / 44 条',{exact:true}).waitFor();
  result.checks.push('刷新后清单ID范围改变立即清除旧选择');
  currentProductCount=115;
  await page.getByRole('button',{name:'刷新本地列表',exact:true}).click();
  g=group('商品状态');
  const pageSize=g.getByLabel('商品状态每页条数',{exact:true});
  const pageNumber=g.getByLabel('商品状态页码筛选',{exact:true});
  const productChecks=page.getByRole('checkbox',{name:/^选择商品状态 SPU /});
  const pageIds=(start,end)=>({
   spu:Array.from({length:end-start},(_,index)=>String(22200+start+index)),
   skc:[...new Set(Array.from({length:end-start},(_,index)=>productSkc('222',start+index)))],
  });
  await g.getByText('已选 0 / 115 条',{exact:true}).waitFor();
  assert.equal(await pageSize.inputValue(),'50');
  assert.equal(await productChecks.count(),50);
  assert.deepEqual(await pageNumber.locator('option').allTextContents(),['第 1 / 3 页（1–50）','第 2 / 3 页（51–100）','第 3 / 3 页（101–115）']);
  for(const [index,start,end] of [[1,0,50],[2,50,100],[3,100,115]]){
   if(index===2)await g.getByRole('button',{name:'下一页',exact:true}).click();
   if(index===3)await pageNumber.selectOption('3');
   const {spu,skc}=pageIds(start,end);
   assert.equal(await pageNumber.inputValue(),String(index));
   assert.equal(await productChecks.count(),spu.length);
   await expectCopy(g,`复制本页 SPU（${spu.length}）`,spu);
   await expectCopy(g,`复制本页 SKC（${skc.length}）`,skc);
   await g.getByText(`已复制第 ${index} 页的 ${skc.length} 个 SKC，每行一个，已去重。`,{exact:true}).waitFor();
   assert.equal(await page.locator('input.batch-row-check:checked').count(),0);
  }
  result.checks.push('115 条商品默认 50 条每页，三页均无需勾选即可精确、去重地复制 SPU / SKC');
  await page.evaluate(()=>window.__copyFail=true);
  await g.getByRole('button',{name:'复制本页 SKC（8）',exact:true}).click();
  dialog=page.getByRole('dialog',{name:'商品状态所选清单',exact:true});
  await dialog.waitFor();
  assert.equal(await dialog.locator('tbody tr').count(),15);
  const manual=dialog.getByLabel('商品状态所选编号',{exact:true});
  assert.equal(await manual.inputValue(),pageIds(100,115).skc.join('\n'));
  await dialog.getByRole('button',{name:'SPU',exact:true}).click();
  assert.equal(await manual.inputValue(),pageIds(100,115).spu.join('\n'));
  await dialog.getByRole('button',{name:'SKC',exact:true}).click();
  assert.equal(await manual.inputValue(),pageIds(100,115).skc.join('\n'));
  await page.keyboard.press('Escape');
  await dialog.waitFor({state:'hidden'});
  await page.evaluate(()=>window.__copyFail=false);
  result.checks.push('零勾选复制第 3 页 SKC 失败后，弹窗保留实际 15 行，可切换 SPU / SKC 手动复制');
  await page.getByRole('button',{name:'底部上一页',exact:true}).click();
  assert.equal(await pageNumber.inputValue(),'2');
  await g.getByRole('button',{name:'上一页',exact:true}).click();
  assert.equal(await pageNumber.inputValue(),'1');
  await productChecks.first().check();
  await pageNumber.selectOption('2');
  await g.getByRole('button',{name:'只选本页（50）',exact:true}).click();
  await g.getByText('已选 50 / 115 条',{exact:true}).waitFor();
  assert.equal(await page.locator('input.batch-row-check:checked').count(),50);
  await page.getByRole('button',{name:'智能生成调价表格（已选 50 个 SPU）',exact:true}).waitFor();
  await expectCopy(g,'复制所选 SPU',pageIds(50,100).spu);
  await expectCopy(g,'复制所选 SKC',pageIds(50,100).skc);
  await g.getByRole('button',{name:'仅看所选',exact:true}).click();
  assert.equal(await pageNumber.inputValue(),'1');
  assert.equal(await productChecks.count(),50);
  await g.getByRole('button',{name:'显示全部筛选结果',exact:true}).click();
  assert.equal(await pageNumber.inputValue(),'1');
  assert.equal(await productChecks.first().isChecked(),false);
  result.checks.push('上下分页联动，只选本页替换旧选择、调价表显示 50 个、切换仅看所选回到第一页');
  for(const [size,rows,pages] of [['20',20,6],['100',100,2],['200',115,1],['0',115,1],['50',50,3]]){
   await pageSize.selectOption(size);
   assert.equal(await pageNumber.inputValue(),'1');
   assert.equal(await pageNumber.locator('option').count(),pages);
   assert.equal(await productChecks.count(),rows);
   if(pages===1)assert.deepEqual(await pageNumber.locator('option').allTextContents(),['第 1 / 1 页（1–115）']);
  }
  await pageSize.selectOption('20');
  await pageNumber.selectOption('4');
  await page.getByLabel('搜索商品状态',{exact:true}).fill('222055');
  await g.getByText('已选 0 / 2 条',{exact:true}).waitFor();
  assert.equal(await pageSize.inputValue(),'20');
  assert.equal(await pageNumber.inputValue(),'1');
  await page.getByLabel('搜索商品状态',{exact:true}).clear();
  await pageNumber.selectOption('6');
  await page.getByLabel('商品状态店铺',{exact:true}).selectOption('111');
  await page.getByLabel('选择商品状态 SPU 11100',{exact:true}).waitFor();
  assert.equal(await pageSize.inputValue(),'20');
  assert.equal(await pageNumber.inputValue(),'1');
  result.checks.push('全套页长与范围标签准确，搜索和切店清空选择并回首页，保留页长');
  currentProductCount=4021;
  await page.getByRole('button',{name:'刷新本地列表',exact:true}).click();
  await g.getByText('已选 0 / 4021 条',{exact:true}).waitFor();
  assert.equal(await pageNumber.locator('option').count(),200);
  const jump=g.getByRole('spinbutton',{name:'商品状态跳转页码',exact:true});
  await jump.fill('200');
  await jump.press('Enter');
  assert.equal(await pageNumber.inputValue(),'200');
  assert.equal(await productChecks.count(),20);
  await g.getByRole('button',{name:'下一页',exact:true}).click();
  assert.equal(await pageNumber.inputValue(),'201');
  assert.equal(await productChecks.count(),20);
  await g.getByRole('button',{name:'下一页',exact:true}).click();
  assert.equal(await pageNumber.inputValue(),'202');
  assert.equal(await productChecks.count(),1);
  result.checks.push('202 页时下拉保持 200 个选项，页码直达和末页翻页准确');
  currentProductCount=44;
  await go('维护','采集任务中心');
  await page.keyboard.press('Control+k');
  await page.getByRole('option',{name:/^切换到专业模式/}).click();
  await page.locator('.stats button').filter({hasText:'商品目录'}).click();g=await selectAll('商品目录',60);await g.getByRole('button',{name:'复制所选 SPU',exact:true}).click();assert.equal((await copyText()).split('\n').length,30);await g.getByRole('button',{name:'复制所选 SKU',exact:true}).click();assert.equal((await copyText()).split('\n').length,60);
  await verifySkcCopy('商品目录',60,collectorProducts.slice(0,50).map(row=>row.skcId),collectorProducts.map(row=>row.skcId));
  await page.getByLabel('选择扩展店铺',{exact:true}).selectOption('222');await group('商品目录').getByText('已选 0 / 0 条',{exact:true}).waitFor();await page.getByLabel('选择扩展店铺',{exact:true}).selectOption('111');await page.locator('.stats button').filter({hasText:'退货退款'}).click();g=await selectAll('退货退款',1);await g.getByRole('button',{name:'复制所选 订单号',exact:true}).click();assert.equal(await copyText(),'ORDER-2');
  await verifySkcCopy('退货退款',1,['RETURN-SKC']);
  result.checks.push('采集明细60行复制SPU/SKU/SKC去重、跨店排除、退货订单号及旧版 productSkcId 复制');
  await go('维护','活动作业');g=await selectAll('活动核价',2);await g.getByRole('button',{name:'复制所选 SKU',exact:true}).click();assert.equal(await copyText(),'5201\n5202\n5203');await g.getByRole('button',{name:'复制所选 SPU',exact:true}).click();assert.equal(await copyText(),'5001\n5002');await verifySkcCopy('活动核价',2,['5101','5102']);
  await verifySkcCopy('可报名商品',1,['5102']);
  await group('可报名商品').getByRole('button',{name:'清空选择',exact:true}).click();
  await page.getByRole('button',{name:'生成一键报名预览（1 个商品）',exact:true}).waitFor();
  await page.getByText('未通过 / 待核对（1）',{exact:true}).click();
  await verifySkcCopy('待核对活动商品',1,['5103']);
  await page.getByText('读取详情',{exact:true}).click();
  await verifySkcCopy('活动采集待核对',1,['5103']);await page.getByLabel('搜索 SKU 或尺寸',{exact:true}).fill('5001');await group('活动核价').getByText('已选 0 / 1 条',{exact:true}).waitFor();
  result.checks.push('活动核价、可报名商品及待核对明细均可复制 SKC，清空复制选择保留报名勾选');
  await go('巡店','日常巡检');g=await selectAll('今日待办',2);await g.getByRole('button',{name:'复制所选 SPU',exact:true}).click();assert.equal(await copyText(),'6001\n6002');await verifySkcCopy('今日待办',2,['6101','6102']);await page.getByText('查看异常订单明细',{exact:true}).click();g=await selectAll('异常订单',3);await g.getByRole('button',{name:'复制所选 子订单号',exact:true}).click();assert.equal(await copyText(),'O1\nO2\nO3');g=await selectAll('流量对比',1);await g.getByRole('button',{name:'查看所选（1）',exact:true}).click();dialog=page.getByRole('dialog',{name:'流量对比所选清单',exact:true});await dialog.getByRole('button',{name:'复制所选表格',exact:true}).click();assert((await copyText()).includes('商品曝光量\t商品点击量\t支付订单数'));await page.keyboard.press('Escape');
  result.checks.push('每日待办SPU、3类异常订单批量复制、流量对比复制Excel');
  await go('维护','运营辅助');await page.getByRole('button',{name:'开始核查',exact:true}).click();g=await selectAll('零销量候选',2);await g.getByRole('button',{name:'复制所选 SKU',exact:true}).click();assert.equal(await copyText(),'7201\n7202\n7203');await verifySkcCopy('零销量候选',2,['7101','7102']);await page.getByRole('button',{name:'读取本地活动数据',exact:true}).click();await verifySkcCopy('活动数据问题',1,['7101']);
  await page.getByText('查看多活动最低安全价预览',{exact:true}).click();
  await verifySkcCopy('活动安全价',1,['7101']);
  await verifySkcCopy('加速器资格预览',1,['7101']);await page.getByLabel('运营辅助店铺',{exact:true}).selectOption('222');assert.equal(await group('零销量候选').count(),0);assert.equal(await group('活动数据问题').count(),0);
  result.checks.push('零销量SKU展开复制、活动问题批量选择、切店隐藏旧分析');
  await go('维护','辅助与设置');await page.getByRole('button',{name:'历史商品目录',exact:true}).click();g=await selectAll('商品目录',2);await g.getByRole('button',{name:'复制所选 SPU',exact:true}).click();assert.equal(await copyText(),'9001\n9002');await verifySkcCopy('商品目录',2,['9101','9102']);await page.getByLabel('搜索店铺商品状态',{exact:true}).fill('9101');await group('商品目录').getByText('已选 0 / 1 条',{exact:true}).waitFor();await selectAll('商品目录',1);await page.evaluate(()=>window.__copyFail=true);await group('商品目录').getByRole('button',{name:'复制所选 SKC',exact:true}).click();dialog=page.getByRole('dialog',{name:'商品目录所选清单',exact:true});await dialog.waitFor();
  const catalogManual=dialog.getByLabel('商品目录所选编号',{exact:true});
  assert.equal(await catalogManual.inputValue(),'9101');
  await dialog.getByRole('button',{name:'SPU',exact:true}).click();assert.equal(await catalogManual.inputValue(),'9001');await page.keyboard.press('Escape');await page.evaluate(()=>window.__copyFail=false);
  result.checks.push('历史目录复制/搜索复位，剪贴板拒绝后显示手动复制清单');
  await go('维护','辅助与设置');await page.getByRole('button',{name:'历史页面快照',exact:true}).click();g=await selectAll('商品流量',2);await g.getByRole('button',{name:'复制所选 SPU',exact:true}).click();assert.equal(await copyText(),'8002\n8001');await verifySkcCopy('商品流量',2,['8102','8101']);
  const flowSearch=page.getByLabel('搜索流量商品',{exact:true});
  await flowSearch.fill('8101');await g.getByText('已选 0 / 1 条',{exact:true}).waitFor();
  await expectCopy(g,'复制本页 SKC（2）',['8101','8102']);
  await flowSearch.clear();await page.getByLabel('流量店铺',{exact:true}).selectOption('测试乙店 · 美国');await group('商品流量').getByText('已选 0 / 1 条',{exact:true}).waitFor();
  await verifySkcCopy('商品流量',1,['8201']);
  result.checks.push('历史流量按当前排序复制 SPU / SKC，支持 SKC 搜索，切店使用对应店铺编号');
  assert.equal(result.writes.length,0);assert.equal(result.errors.length,0);await page.screenshot({path:path.join(evidence,'history-flow.png'),fullPage:false});
  await go('维护','辅助与设置');
  await page.getByRole('button',{name:'CSV 经营复盘',exact:true}).click();
  await verifySkcCopy('CSV商品复盘',1,['8850']);
  result.checks.push('CSV 经营复盘的 SPU 聚合记录可复制本页和所选 SKC');
  await go('维护','商品状态');await selectAll('商品状态',44);await page.screenshot({path:path.join(evidence,'product-status.png'),fullPage:false});
  await go('巡店','巡店预警');await selectAll('健康预警',55);await page.screenshot({path:path.join(evidence,'patrol.png'),fullPage:false});
  assert.equal(result.writes.length,0);assert.equal(result.errors.length,0);result.passed=true;
 }catch(error){result.passed=false;result.error=error.stack;await page.screenshot({path:path.join(evidence,'failure.png')}).catch(()=>{});throw error;}
 finally{fs.writeFileSync(path.join(evidence,'ui-verification.json'),JSON.stringify(result,null,2));await browser.close();}
})().then(()=>console.log(JSON.stringify({checks:result.checks.length,errors:result.errors.length,writes:result.writes.length})))
 .catch(error=>{console.error(error);process.exit(1)});
