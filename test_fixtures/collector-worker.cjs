const fs = require('node:fs');
const vm = require('node:vm');

exports.loadCookieReader = context => {
  const sync = fs.readFileSync('browser_extension/workbench-sync.js','utf8');
  vm.runInContext(sync.slice(sync.indexOf('async function wbSellerMallCookie'),sync.indexOf('async function wbSellerIdentity')),context);
};

// Product-only harnesses use their existing simulated tab registry with the
// same worker lifecycle functions as the extension background.
exports.loadWorkerFunctions = context => {
  exports.loadCookieReader(context);
  const background = fs.readFileSync('browser_extension/workbench-auto.js','utf8');
  const start = background.indexOf('async function wbReleaseStageWorker');
  const end = background.indexOf('async function wbAutoTick',start);
  const usOriginLine = background.match(/^const WB_US_SELLER_ORIGIN=.*;$/m)[0];
  vm.runInContext(usOriginLine+'\n'+background.slice(start,end), context);
};

// Isolated cadence/range tests substitute the owned tab without simulating
// all of Chrome's lifecycle events. Ownership and cookies have separate tests.
exports.installFlowTab = (context, origin) => {
  const tab = {id:2, url:origin+'/main/flux-analysis?wb_auto_flow=test',status:'complete'};
  context.wbStageWorker = async state => (state.worker={id:tab.id, origin,param:'wb_auto_flow',marker:'test',mall:'123'});
  context.wbProductGuard = async () => tab;
  context.wbCheckWorker = async () => tab;
  context.wbReleaseStageWorker = async state => {state.worker=null};
};
