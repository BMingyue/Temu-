const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { test } = require('node:test');
const { chromium } = require(process.env.WORKBENCH_TEST_PLAYWRIGHT ||
  './local_tools/dxm-uploader/_internal/playwright/driver/package');

const us = 'https://agentseller-us.temu.com';
const listPath = '/chat-app/ticket-list';
const detailPath = '/chat-app/ticket-detail?ticketId=12345678';
const list = `<button>待处理</button><button>全部</button><button>查询</button>
<table><tr><th>工单号</th><th>工单状态</th><th>工单子状态</th><th>场景</th><th>操作</th></tr>
<tr><td>12345678</td><td>跟进中</td><td>待商家处理</td><td>催揽收</td>
<td><a href="${detailPath}">去处理</a></td></tr></table>`;
const detail = `<p>工单号: 12345678</p><p>场景</p><p>催揽收</p><p>待商家处理</p>
<div><div><label>处理结果</label><select><option>请选择</option><option>不提供退款</option></select></div>
<div><label>不支持退款原因</label><select><option>请选择</option><option>已在运输中，已催促物流商更新轨迹</option></select></div>
<textarea></textarea><button onclick="sessionStorage.setItem('clicks',Number(sessionStorage.getItem('clicks'))+1);
sessionStorage.setItem('receipt',document.querySelector('textarea').value);
document.getElementById('notice').textContent=sessionStorage.getItem('result') || '提交成功'">提交</button></div>
<p id="notice"></p><a href="${listPath}">工单列表</a>`;

test('pickup toolbox opens without acting, processes a fixture, reports failures and stops', async () => {
  const extension = path.resolve(__dirname, 'browser_extension');
  const context = await chromium.launchPersistentContext('', {
    executablePath: process.env.WORKBENCH_TEST_CHROME || path.join(__dirname, 'runtime/gpt-chrome/chrome-win64/chrome.exe'),
    headless: true,
    args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`,
      '--proxy-server=127.0.0.1:1', '--proxy-bypass-list=<-loopback>'],
  });
  try {
    await context.route('**/*', route => {
      if (!route.request().isNavigationRequest()) return route.abort();
      const url = new URL(route.request().url());
      const html = url.pathname === listPath ? list : url.pathname === '/chat-app/ticket-detail' ? detail : '<main></main>';
      return route.fulfill({ contentType: 'text/html; charset=utf-8', body: html });
    });
    const page = await context.newPage();
    const panel = page.locator('#wbPickupAssistant');
    const manager = page.locator('#wbPanelManager');
    await page.goto('https://agentseller.temu.com/goods/list');
    await manager.locator('.fab').click();
    await manager.getByLabel('催揽收助手').check();
    await panel.getByRole('link', {name:'打开美国站工单列表'}).waitFor();
    assert.equal(await panel.getByText('开始批量处理').isVisible(), false);
    await page.goto(us + listPath);
    const start = panel.getByRole('button', {name:'开始批量处理'});
    await start.waitFor();
    assert.equal(await panel.locator('#progress').isVisible(), false);
    await start.click();
    await panel.getByText('本批催揽收工单已处理完毕。').waitFor({timeout:30000});
    assert.equal(await panel.locator('#submitted').textContent(), '1');
    assert.match(await page.evaluate(() => sessionStorage.getItem('receipt')), /^Your package is in transit now\./);

    await page.evaluate(() => sessionStorage.setItem('result', '提交失败'));
    await start.click();
    await panel.getByText('工单 12345678 · 提交失败').waitFor({timeout:30000});
    const [report] = await Promise.all([page.waitForEvent('download'), panel.getByText('下载报告').click()]);
    assert.match(await fs.readFile(await report.path(), 'utf8'), /成功 0 条，失败 1 条/);

    await page.evaluate(() => sessionStorage.setItem('result', '正在处理'));
    await start.click();
    const reviewed = panel.getByRole('button', {name:'已核对，重新扫描'});
    await reviewed.waitFor({timeout:30000});
    assert.match(await panel.locator('#status').textContent(), /12345678 的提交结果未确认/);
    await page.reload();
    await reviewed.waitFor();
    assert.equal(await page.evaluate(() => sessionStorage.getItem('clicks')), '3');
    await page.evaluate(() => sessionStorage.setItem('result', '提交成功'));
    await reviewed.click();
    await panel.getByText('本批催揽收工单已处理完毕。').waitFor({timeout:30000});
    assert.equal(await page.evaluate(() => sessionStorage.getItem('clicks')), '4');

    await start.click();
    await panel.getByRole('button', {name:'停止处理'}).click();
    await panel.getByText('已停止本批处理。').waitFor();
    await manager.locator('.fab').click();
    await manager.getByRole('button', {name:'全部隐藏'}).click();
    await panel.waitFor({state:'hidden'});
    await manager.getByRole('button', {name:'全部显示'}).click();
    await start.waitFor();
    await page.goto('http://127.0.0.1:5173/');
    assert.equal(await panel.count(), 0);
    assert.equal(await manager.count(), 0);
  } finally {
    await context.close();
  }
});
