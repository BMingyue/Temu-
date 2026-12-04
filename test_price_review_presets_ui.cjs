const assert = require('node:assert/strict');
const {test} = require('node:test');
const {chromium} = require(process.env.WORKBENCH_TEST_PLAYWRIGHT || './local_tools/dxm-uploader/_internal/playwright/driver/package');

const base = new URL(process.env.WORKBENCH_TEST_BASE_URL || 'http://127.0.0.1:5173/?client_id=ui&mall_id=111&browser=Chrome');
const shops = [{mall_id:'111',name:'验收店铺'},{mall_id:'222',name:'另一家店'}];
const legacy = {name:'测试地垫',scope:'shop',updated:'legacy-revision',config:{
  category:'地垫', discount_rate:'0.75',size_prices:{'60.21×39.86cm':{floor:'52.00'}},
}};
const shirt = {floor:'18.00',activity_price:'30.00',target_daily:'30.00'};
const profit = {name:'利润期',activity_price:'26.00',floor:'22.00'};
const blanket = {
  '60×80in':{floor:'80.00',activity_price:'107.00',target_daily:'107.00'},
  '50×60in':{floor:'74.00',activity_price:'98.00',target_daily:'98.00'},
  '40×50in':{floor:'56.00',activity_price:'75.00',target_daily:'75.00'},
};

test('price review presets editor supports shared templates, store overrides, restores and legacy previews', async () => {
  const browser = await chromium.launch({
    executablePath:process.env.WORKBENCH_TEST_CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true,
  });
  const page = await browser.newPage({viewport:{width:1440,height:1000},locale:'zh-CN'});
  const errors = [];
  try {
    const writes = [];
    const unexpected = [];
    const shared = new Map();
    const local = new Map([[legacy.name,legacy]]);
    let active = legacy.name;
    let revision = 0;
    page.setDefaultTimeout(15000);
    page.on('pageerror',error => errors.push(error.message));
    await page.addInitScript(() => localStorage.setItem('workbench.quickstart.v20261029','seen'));
    await page.route('**/*',route => new URL(route.request().url()).origin === base.origin ? route.continue() : route.abort());
    await page.route('**/api/**',async route => {
      const request = route.request();
      const url = new URL(request.url());
      const path = url.pathname;
      if (url.origin !== base.origin) return route.abort();
      if (request.method() === 'POST' && ['/api/price-review/preset','/api/price-review/preset/delete'].includes(path)) {
        const body = request.postDataJSON();
        writes.push({path,body,marker:request.headers()['x-workbench']});
        const target = body.scope === 'shared' ? shared : local;
        if (path.endsWith('/delete')) {
          const deleted = target.delete(body.preset_name);
          return route.fulfill({json:{ok:true,deleted,scope:body.scope,preset_name:body.preset_name}});
        }
        const saved = {name:body.preset_name,scope:body.scope,updated:'revision-' + (++revision), config:body.config};
        target.set(saved.name,saved);
        if (saved.scope === 'shop') active = saved.name;
        return route.fulfill({json:{ok:true,preset_name:saved.name,scope:saved.scope,active_preset:saved.name,
          preset_updated:saved.updated,config:saved.config}});
      }
      if (request.method() !== 'GET') {
        unexpected.push({method:request.method(),path});
        return route.abort();
      }
      if (path === '/api/price-review/state') {
        const mall = url.searchParams.get('mall_id') || '';
        const effective = new Map(shared);
        if (mall === '111') for (const [name,preset] of local) effective.set(name,{...preset,has_shared_base:shared.has(name)});
        return route.fulfill({json:{ok:true,mall_id:mall,shops,groups:[],counts:{},active_preset:mall ? active : '',
          price_presets:[...effective.values()],shared_presets:[...shared.values()],
          observed_categories:mall ? ['定制男装','小盖毯、午休毯'] : ['定制男装','小盖毯、午休毯','门口地垫']}});
      }
      const responses = {
        '/api/health':{ok:true,version:'2026.11.26.1'},
        '/api/state':{products:[],scopes:[],entries:[],rules:{},coverage:{},catalog:[],collections:[],traffic:[],traffic_captures:[]},
        '/api/collector/state':{shops,records:{},receipts:[],counts:{}},
        '/api/collector/control':{clients:{},commands:[],auto_policies:{},task_summary:{},active_tasks:[],task_runs:[]},
        '/api/image-studio/status':{online:false},
      };
      return route.fulfill({json:responses[path] || {}});
    });

    await page.goto(base.href,{waitUntil:'domcontentloaded',timeout:45000});
    await page.locator('.connection.connected').waitFor();
    await page.locator('.workbench-simple').waitFor();
    await page.getByRole('navigation',{name:'工作板块',exact:true}).getByRole('button',{name:'上新',exact:true}).click();
    await page.getByRole('navigation',{name:'板块工具',exact:true}).getByRole('button',{name:'上新核价分类',exact:true}).click();
    await page.getByRole('button',{name:/^切换本机店铺/}).click();
    await page.getByRole('button',{name:'查看全部店铺汇总',exact:true}).click();
    const editor = page.locator('section.panel').filter({has:page.getByRole('heading',{name:'核价价格预设管理',exact:true})});
    const button = name => editor.getByRole('button',{name,exact:true});
    const field = name => editor.getByLabel(name,{exact:true});
    const loaded = (scope,name) => field('载入已有预设').selectOption(JSON.stringify([scope,name]));
    const status = text => editor.getByRole('status').getByText(text,{exact:true}).waitFor();

    await field('保存范围').waitFor();
    assert.deepEqual(
      await page.locator('main section.panel > .sectionhead h2, main section.panel > h2').allTextContents(),
      ['核价价格预设管理','核价档位汇总','核价记录','核价策略速查'],
    );
    const toggleRecords = page.getByRole('button',{name:'展开核价记录',exact:true});
    assert.equal(await toggleRecords.getAttribute('aria-expanded'),'false');
    assert.equal(await page.getByLabel('搜索核价记录',{exact:true}).count(),0);
    await toggleRecords.click();
    await page.getByLabel('搜索核价记录',{exact:true}).waitFor();
    const collapseRecords = page.getByRole('button',{name:'收起核价记录',exact:true});
    assert.equal(await collapseRecords.getAttribute('aria-expanded'),'true');
    await collapseRecords.click();
    assert.equal(await page.getByLabel('搜索核价记录',{exact:true}).count(),0);

    assert.equal(await field('保存范围').inputValue(),'shared');
    assert.equal(await field('保存范围').locator('option').count(),1);
    await button('预填 T恤（全规格 30 / 18）').click();
    assert.equal(await field('定价方式').inputValue(),'uniform');
    assert.equal(await field('活动价格（元）').inputValue(),'30.00');
    assert.equal(await field('裸跑价格（元）').inputValue(),'18.00');
    assert.equal(await field('档位名称 1').inputValue(),profit.name);
    assert.equal(await field('活动申报价 1').inputValue(),profit.activity_price);
    assert.equal(await field('活动底线价 1').inputValue(),profit.floor);
    await field('参考原申报价（可选）').fill('40');
    assert.match(await field('全规格还价预演').textContent(),/第 1 轮 ¥35.00 · 第 2 轮 ¥31.00 · 第 3 轮 ¥19.00/);

    await button('预填 毛毯（107/80 · 98/74 · 75/56）').click();
    assert.equal(await field('档位名称 1').count(),0);
    await field('参考原申报价（可选）').fill('120');
    for (const [index,[spec,prices]] of Object.entries(Object.entries(blanket))) {
      assert.equal(await field('核价规格 ' + (Number(index) + 1)).inputValue(),spec);
      assert.equal(await field('活动价格 ' + (Number(index) + 1)).inputValue(),prices.activity_price);
      assert.equal(await field('裸跑价格 ' + (Number(index) + 1)).inputValue(),prices.floor);
    }
    assert.deepEqual((await editor.locator('tbody tr').nth(1).locator('td').allTextContents()).slice(3,7),
      ['¥98.00','¥115.00','¥99.00','¥75.00']);
    await button('预填 地垫（4 尺寸参考）').click();
    assert.equal(await field('档位名称 1').count(),0);
    assert.deepEqual(await editor.locator('tbody input[aria-label^="核价规格"]').evaluateAll(inputs => inputs.map(input => input.value)),
      ['60×40cm','80×50cm','90×60cm','120×45cm']);

    await button('预填 T恤（全规格 30 / 18）').click();
    await field('预设名称').fill('T恤·样例');
    await button('添加附加活动档').click();
    await field('档位名称 2').fill('旺季');
    await field('活动申报价 2').fill('29');
    await field('活动底线价 2').fill('24');
    const peak = {name:'旺季',activity_price:'29.00',floor:'24.00'};
    await button('定制男装').click();
    await button('小盖毯、午休毯').click();
    assert.equal(await button('小盖毯、午休毯').getAttribute('aria-pressed'),'true');
    await button('定制男装').click();
    assert.equal(await button('定制男装').getAttribute('aria-pressed'),'false');
    await field('活动价格（元）').fill('17.99');
    await button('保存并生效').click();
    await editor.getByRole('alert').getByText(/活动价格须为正数/).waitFor();
    assert.equal(writes.length,0);
    await field('活动价格（元）').fill('30');
    await button('保存并生效').click();
    await status('全店通用模板已保存。');
    assert.deepEqual(writes[0],{path:'/api/price-review/preset',marker:'local',body:{
      mall_id:'',scope:'shared',preset_name:'T恤·样例',preset_updated:null,config:{category:'T恤',discount_rate:'0.75',
        category_match:{keywords:['男装T恤','女装T恤','T恤','短袖T恤','t-shirt','tshirt','tee','小盖毯、午休毯'],platform_category_ids:[]},
        size_prices:{'全部规格':shirt},extra_activity_tiers:[profit,peak]},
    }});

    await button('一键保存 T恤＋毛毯 为全店通用模板').click();
    await status('已保存全店通用模板 T恤、毛毯。');
    assert.deepEqual(writes.slice(1,3).map(({body}) => [body.scope,body.mall_id,body.preset_name,body.preset_updated,body.config.size_prices]),
      [['shared','','T恤',null,{'全部规格':shirt}],['shared','','毛毯',null,blanket]]);
    assert.deepEqual(writes.slice(1,3).map(({body}) => body.config.extra_activity_tiers),[[profit],[]]);
    await button('一键保存 T恤＋毛毯 为全店通用模板').waitFor({state:'hidden'});

    await page.getByLabel('店铺',{exact:true}).selectOption('111');
    await field('活动折扣').fill('0.7325');
    await editor.getByText('¥70.99',{exact:true}).waitFor();
    assert.equal(await field('活动价格 1').inputValue(),'');
    await loaded('shared','T恤');
    assert.equal(await field('活动申报价 1').inputValue(),'26.00');
    await button('移除附加活动档 1').click();
    assert.equal(await field('档位名称 1').count(),0);
    await field('保存范围').selectOption('shop');
    await field('裸跑价格（元）').fill('19');
    await button('保存并生效').click();
    await status('本店价格预设已保存并生效。');
    assert.deepEqual(writes[3].body,{mall_id:'111',scope:'shop',preset_name:'T恤',preset_updated:shared.get('T恤').updated,
      config:{...shared.get('T恤').config,size_prices:{'全部规格':{...shirt,floor:'19.00'}},extra_activity_tiers:[]}});

    const restore = button('移除本店覆盖（恢复使用通用模板）');
    page.once('dialog',dialog => dialog.dismiss());
    await restore.click();
    assert.equal(writes.length,4);
    page.once('dialog',dialog => dialog.accept());
    await restore.click();
    await status('已移除本店覆盖，恢复使用全店通用模板。');
    assert.deepEqual(writes[4],{path:'/api/price-review/preset/delete',marker:'local',body:{scope:'shop',mall_id:'111',preset_name:'T恤'}});
    assert.equal(await field('裸跑价格（元）').inputValue(),'18.00');
    assert.equal(await field('档位名称 1').inputValue(),'利润期');

    await loaded('shared','T恤·样例');
    assert.equal(await field('档位名称 2').inputValue(),'旺季');
    page.once('dialog',dialog => dialog.accept());
    await button('删除该预设').click();
    await status('已删除预设。');
    assert.deepEqual(writes[5],{path:'/api/price-review/preset/delete',marker:'local',body:{scope:'shared',mall_id:'',preset_name:'T恤·样例'}});
    assert.equal(writes.length,6);
    assert.deepEqual(errors,[]);
    assert.deepEqual(unexpected,[]);
  } catch (error) {
    const text = await page.locator('main').innerText({timeout:1000}).catch(() => '工作台页面未渲染');
    console.error(JSON.stringify({pageErrors:errors,workbench:text.slice(-2200)}));
    throw error;
  } finally {
    await browser.close();
  }
});
