const fs = require('node:fs');
const path = require('node:path');

const ORIGIN = 'http://127.0.0.1:5173';
const portable = process.env.WORKBENCH_TEST_PORTABLE_WEB;

async function workbenchAssets(route, upstream) {
  const url = new URL(route.request().url());
  if (portable) {
    const name = url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname.slice(1));
    const root = path.resolve(portable);
    const file = path.resolve(root, name);
    if (!file.startsWith(root + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
      return route.fulfill({status:404,body:''});
    }
    return route.fulfill({path:file});
  }
  if (upstream && upstream !== url.origin) {
    const response = await route.fetch({url:new URL(url.pathname + url.search,upstream).href});
    return route.fulfill({response});
  }
  return route.continue();
}

async function mockTrafficBridge(page) {
  await page.addInitScript(() => {
    window.__trafficBridgeCommands = [];
    window.addEventListener('message',event => {
      const data = event.data;
      if (event.source !== window || data?.source !== 'temu-workbench-web') return;
      window.__trafficBridgeCommands.push(data);
      const meta = {bridgeProtocol:2,bridgeInstance:'traffic-test-bridge'};
      const result = data.command === 'WORKBENCH_PING'
        ? {...meta,ok:true,version:'0.30.0',capabilities:['traffic-accelerator']}
        : {...meta,ok:true,panelOnly:true,mallId:data.mallId,prefilledCount:data.spuIds?.length};
      window.postMessage({source:'temu-workbench-extension',id:data.id,result},location.origin);
    });
  });
}

async function trafficCommands(page) {
  return page.evaluate(() => window.__trafficBridgeCommands.map(({command,mallId,spuIds,bridgeInstance,source,id,...extra}) =>
    ({command,mallId,spuIds,bridgeInstance,extra})));
}

module.exports = {ORIGIN,portable,workbenchAssets,mockTrafficBridge,trafficCommands};
