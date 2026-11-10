const assert = require('node:assert/strict');
const {test} = require('node:test');
const fs = require('node:fs');
const vm = require('node:vm');

const autoSource = fs.readFileSync('./browser_extension/workbench-auto.js', 'utf8');
const workerSource = fs.readFileSync('./browser_extension/service-worker.js', 'utf8');

test('automatic collector retries a transient closed tab message channel', async () => {
  let attempts = 0;
  const alarms = {create() {}, onAlarm:{addListener() {}}};
  const chrome = {
    runtime:{id:'extension',onInstalled:{addListener() {}},onStartup:{addListener() {}},onMessage:{addListener() {}}},
    alarms,
    storage:{local:{get:async()=>({}),set:async()=>{}}},
    tabs:{
      get:async id=>({id,status:'complete'}),
      sendMessage:async()=>{
        attempts += 1;
        if (attempts === 1) throw Error('A listener indicated an asynchronous response by returning true, but the message channel closed before a response was received');
        return {success:true,rows:[]};
      },
      query:async()=>[]
    }
  };
  const context = {chrome,Date,URL,Intl,Promise,Error,setTimeout,clearTimeout,crypto:require('node:crypto').webcrypto,
    wbSellerUrl:()=>true,wbProductHelper:()=>false};
  vm.createContext(context);
  vm.runInContext(autoSource + ';globalThis.runCall=wbAutoCall;', context);
  const result = await context.runCall(7, 'PRODUCTS', {mallId:'123'});
  assert.deepEqual(result, {success:true,rows:[]});
  assert.equal(attempts, 2);
});

test('manual TAB_MESSAGE retries after a transient receiving-end disconnect', async () => {
  const listeners = {};
  let attempts = 0;
  const chrome = {
    runtime:{onInstalled:{addListener() {}},onStartup:{addListener() {}},onMessage:{addListener(fn){listeners.message = fn;}}},
    tabs:{
      onUpdated:{addListener() {}},onRemoved:{addListener() {}},
      get:async id=>({id,status:'complete'}),
      sendMessage:async()=>{
        attempts += 1;
        if (attempts === 1) throw Error('Could not establish connection. Receiving end does not exist.');
        return {success:true};
      },
      query:async()=>[]
    },
    webRequest:{onBeforeRequest:{addListener() {}},onBeforeSendHeaders:{addListener() {}}}
  };
  vm.runInNewContext(workerSource, {chrome,URL,TextDecoder,Date,Map,Set,Promise,Error,setTimeout,clearTimeout});
  const response = await new Promise((resolve, reject) => {
    try {
      const returned = listeners.message({type:'TAB_MESSAGE',tabId:9,message:{type:'TEMU_COLLECT',command:'PRODUCTS'}}, {id:'extension'}, resolve);
      assert.equal(returned, true);
    } catch (error) { reject(error); }
  });
  assert.deepEqual(response, {success:true});
  assert.equal(attempts, 2);
});
