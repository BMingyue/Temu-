const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const vm = require('node:vm');

const source = fs.readFileSync('./browser_extension/traffic/rules.js', 'utf8');
const context = {};
vm.createContext(context);
vm.runInContext(source, context);
const rules = context.TrafficRules;

test('normalizes inch dimension unit placement for configured and rendered SKUs', () => {
  assert.equal(rules.spec('40*50in'), '40*50in');
  assert.equal(rules.spec('40in*50in'), '40*50in');
  assert.equal(rules.spec('50英寸×60英寸-法兰绒'), '50*60in-法兰绒');
  assert.equal(rules.spec('60*80in-法兰绒'), '60*80in-法兰绒');
  assert.notEqual(rules.spec('M*L'), 'M*Lin');
});

test('matches the screenshot dimension forms in pricePlan', () => {
  const config = {
    skuRules: [
      {spec: '40*50in', price: '49'},
      {spec: '50*60in', price: '70'},
      {spec: '60*80in', price: '82'}
    ]
  };
  const plan = rules.pricePlan([
    {spec: '60in*80in', daily: 10800, reference: 9644},
    {spec: '50in*60in', daily: 9200, reference: 8216},
    {spec: '40in*50in', daily: 6400, reference: 5715}
  ], config);
  assert.deepEqual(Array.from(plan, item => item.price), ['82.00', '70.00', '49.00']);
});
