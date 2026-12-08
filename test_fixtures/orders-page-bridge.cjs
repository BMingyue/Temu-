const {readFileSync} = require('node:fs');
const vm = require('node:vm');

const source = readFileSync(require.resolve('../browser_extension/page-bridge.js'), 'utf8');
const usOrigin = 'https://agentseller-us.temu.com';
const sellerPage = usOrigin + '/mmsos/orders.html?wb_auto_orders=worker';
const pricePath = '/bg-visage-agent-seller/product/sku/supplierPrice/batchQueryByOrder';

// Run the MAIN-world commands against an in-memory seller page with synthetic
// responses and timers. Keep the delays visible to tests of the retry policy.
function pageBridge(respond, pageUrl = sellerPage) {
  const requests = [], messages = [], delays = [];
  let listener;
  const page = {
    URL, TextEncoder, performance,
    AbortSignal:{timeout:ms => ({ms})},
    location:new URL(pageUrl), document:{cookie:'mallid=123'},
    XMLHttpRequest:class {},
    DOMParser:class {
      parseFromString(html) {
        const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(match => ({textContent:match[1]}));
        return {scripts};
      }
    },
    setTimeout:(callback,delay) => {delays.push(delay); queueMicrotask(callback);},
    addEventListener:(type,callback) => {if (type === 'message') listener = callback;},
    postMessage:message => messages.push(message),
    fetch:async (url,options) => {
      const request = {url,origin:new URL(url,page.location.href).origin,headers:options.headers,
        body:options.body && JSON.parse(options.body),signal:options.signal};
      requests.push(request);
      const result = await respond(request,page);
      const status = result.status ?? 200;
      return {ok:status >= 200 && status < 300,status,url:result.url || new URL(url,pageUrl).href,
        text:async () => result.html ?? JSON.stringify(result.json)};
    },
  };
  page.window = page;
  vm.createContext(page);
  vm.runInContext(source,page);
  const run = async (command,payload) => {
    await listener({source:vm.runInContext('window',page),data:{source:'mingyue-workbench-extension',id:'test',command,payload}});
    return JSON.parse(JSON.stringify(messages.findLast(message => message.result).result));
  };
  return {run,requests,messages,delays};
}

const batchResponse = (...groups) => ({json:{success:true,result:{querySupplierPriceByOrderRespList:groups}}});
const group = (parentOrderSn,orders) => ({parentOrderSn,supplierPriceWithSubOrderRespList:
  Object.entries(orders).map(([orderSn,entries]) => ({orderSn,productSkuSupplierPriceRespList:entries}))});

module.exports = {pageBridge,batchResponse,group,pricePath,usOrigin,sellerPage};
