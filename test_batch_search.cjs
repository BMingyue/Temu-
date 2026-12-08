const assert = require('node:assert/strict');
const {test} = require('node:test');
const {
  parseBatchSearchQuery, matchesBatchSearch, handleBatchSearchPaste, batchSearchHint,
} = require('./app/batch-search.ts');

test('codes split on spaces or explicit spreadsheet and punctuation separators', () => {
  const spaces = parseBatchSearchQuery(' 4506853193 47252480022 50602633487 ');
  assert.deepEqual(spaces, {
    mode: 'batch', raw: '4506853193 47252480022 50602633487',
    tokens: ['4506853193', '47252480022', '50602633487'], rawTokens: 3,
  });
  for (const separator of ['\r\n', '\n', '\t', ',', '，', '、', ';', '；', '|', ' ']) {
    const result = parseBatchSearchQuery(['SKC12345', 'SKU-001', 'sku-001'].join(separator));
    assert.equal(result.mode, 'batch');
    assert.equal(result.rawTokens, 3);
    assert.deepEqual(result.tokens, ['skc12345', 'sku-001']);
    assert.equal(batchSearchHint(result), '已识别 2 个批量编码');
    assert.equal(matchesBatchSearch(result, [null, 'item SKU-001']), true);
    assert.equal(matchesBatchSearch(result, [undefined, 0, 'unknown']), false);
  }
  assert.equal(matchesBatchSearch(spaces, [null, 47252480022]), true);
});

test('natural queries match a full phrase within a single field', () => {
  for (const title of ['Unisex T-Shirt', 'Christmas Blanket', '玫瑰 花园', 'Blanket 2026']) {
    assert.equal(parseBatchSearchQuery(title).mode, 'single');
    assert.equal(matchesBatchSearch(title, [title.toUpperCase() + ' in Green']), true);
    assert.equal(matchesBatchSearch(title, title.split(' ')), false);
    assert.equal(batchSearchHint(title), '');
  }
  assert.deepEqual(parseBatchSearchQuery('  '), {mode: 'empty', raw: '', tokens: []});
  assert.equal(matchesBatchSearch('', []), true);
});

test('paste normalizes Excel rows and replaces the selected range', () => {
  let prevented = 0;
  let value = '';
  const event = {
    currentTarget: {selectionStart: 4, selectionEnd: 7},
    clipboardData: {getData: () => '4506853193\r\n\t47252480022\nSKU-001,SKC12345'},
    preventDefault: () => prevented++,
  };
  handleBatchSearchPaste(event, 'ABC XXX DEF', next => { value = next; });
  assert.equal(prevented, 1);
  assert.equal(value, 'ABC 4506853193 47252480022 SKU-001,SKC12345 DEF');
  event.clipboardData.getData = () => 'ABC123,DEF456';
  handleBatchSearchPaste(event, '', () => assert.fail('single-line paste is native'));
  assert.equal(prevented, 1);
});
