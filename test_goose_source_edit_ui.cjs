const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('./local_tools/dxm-uploader/_internal/playwright/driver/package');
const evidence = path.join(__dirname, 'data/verification/20261104-goose-polyester-ui');
fs.mkdirSync(evidence, { recursive: true });
const source = 'D:\\Desktop\\绗缝门廊鹅';
const output = 'D:\\Desktop\\涤纶门廊鹅';
const gooseId = 'goose-polyester-convert-v1';
const sweater = {
  id: 'sweater-front-back-fix-v1', label: '毛衣正背面 · 半高领与面料细节局部修复',
  description: '只修改主画面领口与火焰圈内细节；右侧五个小圆窗保持原样。',
  prompt: 'SWEATER_LOCAL_EDITS', source_names: ['01-main.png', '02-back.png'],
};
const goose = {
  id: gooseId, label: '门廊鹅 · 绗缝/PVC转涤纶（一图一输出）',
  description: '保留鹅本体、原款图案、场景与版式，衣裙和帽饰改为薄涤纶布和平面印花。',
  scan_mode: 'images', source_names: [], default_source_folder: '', default_output_folder: '',
  scan_description: '扫描当前目录及一级子目录中的 PNG、JPG、JPEG、WebP 原图，支持任意文件名和完整拼版。',
  prompt: 'GOOSE_POLYESTER_FLAT_PRINT',
};
const items = ['direct-uuid.png', '1/ChatGPT Image source.jpg', '2/pvc-source.webp'].map((name, index) => ({
  path: source + '\\' + name.replaceAll('/', '\\'), relative_path: name,
  product_folder: name.includes('/') ? name.split('/')[0] : '绗缝门廊鹅',
  source_name: name.split('/').at(-1), sha256: String(index).repeat(64),
  folder_signature: String(index + 4).repeat(64),
}));
const result = {
  at: new Date().toISOString(), mode: 'isolated headless browser, all API writes intercepted',
  checks: [], requests: [], unexpected_writes: [], page_errors: [],
};
(async () => {
  const browser = await chromium.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
  const page = await browser.newPage({ viewport: { width: 1440, height: 1100 }, locale: 'zh-CN' });
  page.setDefaultTimeout(20000);
  page.on('pageerror', error => result.page_errors.push(error.message));
  let failNext = false;
  try {
    await page.route('**/api/**', async route => {
      const request = route.request(), url = new URL(request.url());
      if (request.method() === 'GET') {
        if (url.pathname === '/api/image-jobs/source-edit-presets') return route.fulfill({ json: { presets: [sweater, goose] } });
        if (url.pathname === '/api/image-jobs') return route.fulfill({ json: { jobs: [], summary: { total_jobs: 0 } } });
        return route.continue();
      }
      const body = request.postDataJSON();
      result.requests.push({ path: url.pathname, body, header: request.headers()['x-workbench'] });
      if (url.pathname === '/api/image-jobs/source-edit-scan') {
        assert.equal(body.preset_id, gooseId);
        return route.fulfill({ json: {
          ok: true, source_folder: body.source_folder, items,
          skipped: [{ folder: 'duplicate', reason: '同名输出冲突，已排除' }],
          folder_count: 3, file_count: items.length,
        } });
      }
      if (url.pathname === '/api/image-jobs/source-edit-prepare') {
        if (failNext) {
          failNext = false;
          return route.fulfill({ status: 409, json: { error: '原图在扫描后发生变化，请重新扫描' } });
        }
        return route.fulfill({ json: {
          ok: true, batch_no: 'EDIT-GOOSE-UI', prepared_count: body.items.length, queued_count: body.items.length,
          jobs: body.items.map((item, index) => ({ id: String(index).padStart(32, '0'), title: item.relative_path,
            source_relative_path: item.relative_path, result_folder: output + '\\' + item.product_folder })),
          skipped: [], errors: [], message: '已排队一图一输出转换任务',
        } });
      }
      result.unexpected_writes.push({ path: url.pathname, body });
      return route.abort('blockedbyclient');
    });
    await page.goto('http://127.0.0.1:5173/', { waitUntil: 'domcontentloaded', timeout: 45000 });
    await page.locator('.connection.connected').waitFor();
    const modes = page.getByRole('group', { name: '工作模式', exact: true });
    await modes.getByRole('button', { name: '普通模式', exact: true }).click();
    await page.getByRole('button', { name: '上新', exact: true }).click();
    await page.getByRole('button', { name: 'GPT 批量生图', exact: true }).click();
    await page.getByRole('button', { name: '原图一对一修复', exact: true }).click();
    const panel = page.getByRole('region', { name: '原图一对一修复', exact: true });
    await panel.getByRole('option', { name: goose.label, exact: true }).waitFor({ state: 'attached' });
    assert.equal(await panel.getByLabel('待修图片所在目录', { exact: true }).inputValue(), 'D:\\Desktop\\毛衣1027-半高领修复');
    await panel.getByLabel('待修图片所在目录', { exact: true }).fill('D:\\Desktop\\毛衣自选源');
    await panel.getByLabel('修复成品保存目录', { exact: true }).fill('D:\\Desktop\\毛衣自选输出');
    await panel.getByLabel('修改任务模板', { exact: true }).selectOption(gooseId);
    await panel.getByRole('heading', { name: '门廊鹅转涤纶 · 一图一输出', exact: true }).waitFor();
    assert.equal(await panel.getByLabel('原图所在目录', { exact: true }).inputValue(), '');
    assert.equal(await panel.getByLabel('涤纶成品保存目录', { exact: true }).inputValue(), '');
    assert(await panel.getByRole('button', { name: '扫描待转换图片', exact: true }).isDisabled());
    assert((await panel.innerText()).includes('薄涤纶布和平面印花'));
    assert((await panel.innerText()).includes('一级子目录'));
    assert(!(await panel.innerText()).includes('正面与背面'));
    assert(!(await panel.innerText()).includes('01-main.png'));
    result.checks.push('普通模式可选门廊鹅预设，首次目录为空，显示独立转换说明，无毛衣正背面规则');

    await panel.getByLabel('原图所在目录', { exact: true }).fill(source);
    await panel.getByLabel('涤纶成品保存目录', { exact: true }).fill(output);
    await panel.getByRole('button', { name: '扫描待转换图片', exact: true }).click();
    await panel.getByRole('heading', { name: '待转换 3 张 · 已选 0 张', exact: true }).waitFor();
    assert.deepEqual(result.requests.at(-1).body, { source_folder: source, preset_id: gooseId });
    assert(await panel.getByRole('button', { name: '开始选中的 0 张转换', exact: true }).isDisabled());
    assert.equal(await panel.getByRole('checkbox', { name: /选择转换/ }).count(), 3);
    assert.equal(await panel.getByRole('cell', { name: '涤纶材质', exact: true }).count(), 3);
    assert.equal(await panel.getByRole('cell', { name: '背面', exact: true }).count(), 0);
    await panel.getByRole('button', { name: '仅选第一张试跑', exact: true }).click();
    assert.equal(await panel.getByRole('checkbox', { name: '选择转换 direct-uuid.png', exact: true }).isChecked(), true);
    assert.equal(await panel.getByRole('checkbox', { name: '选择转换 1/ChatGPT Image source.jpg', exact: true }).isChecked(), false);
    await panel.screenshot({ path: path.join(evidence, 'goose-simple.png') });
    await panel.getByRole('button', { name: '开始选中的 1 张转换', exact: true }).click();
    await panel.getByText('已排队一图一输出转换任务', { exact: true }).waitFor();
    assert.deepEqual(result.requests.at(-1), {
      path: '/api/image-jobs/source-edit-prepare', header: 'local', body: {
        source_folder: source, output_folder: output, preset_id: gooseId, items: [items[0]],
        prompt: goose.prompt, browsers: ['chrome'], start: true,
      },
    });
    await panel.getByRole('heading', { name: '待转换 3 张 · 已选 0 张', exact: true }).waitFor();
    result.checks.push('普通模式扫描任意文件名/根图/子目录图，默认不选，仅选一张携带SHA与目录签名完整提交，成功后移除选择');

    await panel.getByRole('button', { name: '选择全部待转换图', exact: true }).click();
    await panel.getByLabel('修改任务模板', { exact: true }).selectOption(sweater.id);
    assert.equal(await panel.getByLabel('待修图片所在目录', { exact: true }).inputValue(), 'D:\\Desktop\\毛衣自选源');
    assert.equal(await panel.getByLabel('修复成品保存目录', { exact: true }).inputValue(), 'D:\\Desktop\\毛衣自选输出');
    assert.equal(await panel.getByRole('heading', { name: /待转换 3 张/ }).count(), 0);
    await panel.getByLabel('修改任务模板', { exact: true }).selectOption(gooseId);
    assert.equal(await panel.getByLabel('原图所在目录', { exact: true }).inputValue(), source);
    assert.equal(await panel.getByLabel('涤纶成品保存目录', { exact: true }).inputValue(), output);
    assert.equal(await panel.getByRole('heading', { name: /待转换 3 张/ }).count(), 0);
    assert(await panel.getByRole('button', { name: '开始选中的 0 张转换', exact: true }).isDisabled());
    result.checks.push('切换预设清除旧扫描/选择，毛衣与鹅目录各自保留，不能把旧扫描提交给新预设');

    await modes.getByRole('button', { name: '专业模式', exact: true }).click();
    await panel.getByText('查看／编辑本次材质转换提示词', { exact: true }).click();
    assert.equal(await panel.getByLabel('门廊鹅材质转换提示词', { exact: true }).inputValue(), goose.prompt);
    await panel.getByLabel('门廊鹅材质转换提示词', { exact: true }).fill('CUSTOM_POLYESTER_PROMPT');
    await panel.getByRole('button', { name: '扫描待转换图片', exact: true }).click();
    await panel.getByRole('heading', { name: '待转换 3 张 · 已选 0 张', exact: true }).waitFor();
    await panel.getByRole('button', { name: '选择全部待转换图', exact: true }).click();
    await panel.getByRole('checkbox', { name: '材质转换使用 Chrome', exact: true }).uncheck();
    assert(await panel.getByRole('button', { name: '开始选中的 3 张转换', exact: true }).isDisabled());
    await panel.getByRole('checkbox', { name: '材质转换使用 Chrome', exact: true }).check();
    await panel.getByText('查看排除项（1）', { exact: true }).click();
    assert((await panel.innerText()).includes('同名输出冲突'));
    await modes.getByRole('button', { name: '普通模式', exact: true }).click();
    assert(await panel.getByRole('button', { name: '开始选中的 3 张转换', exact: true }).isEnabled());
    await panel.getByRole('button', { name: '开始选中的 3 张转换', exact: true }).click();
    await panel.getByRole('heading', { name: '待转换 3 张 · 已选 0 张', exact: true }).waitFor();
    assert.equal(result.requests.at(-1).body.prompt, 'CUSTOM_POLYESTER_PROMPT');
    assert.deepEqual(result.requests.at(-1).body.items, items);
    result.checks.push('专业模式提示词/浏览器/排除明细可用，切普通保留自定义提示词与选图，完整多图提交仍一图一任务');

    await modes.getByRole('button', { name: '专业模式', exact: true }).click();
    await panel.getByText('查看／编辑本次材质转换提示词', { exact: true }).click();
    await panel.getByRole('button', { name: '恢复材质转换提示词', exact: true }).click();
    assert.equal(await panel.getByLabel('门廊鹅材质转换提示词', { exact: true }).inputValue(), goose.prompt);
    await panel.getByRole('button', { name: '仅选第一张试跑', exact: true }).click();
    failNext = true;
    await panel.getByRole('button', { name: '开始选中的 1 张转换', exact: true }).click();
    await panel.getByRole('alert').getByText('原图在扫描后发生变化，请重新扫描', { exact: true }).waitFor();
    await panel.screenshot({ path: path.join(evidence, 'goose-professional.png') });
    await panel.getByLabel('原图所在目录', { exact: true }).fill(source + '-new');
    assert.equal(await panel.getByRole('heading', { name: /待转换 3 张/ }).count(), 0);
    assert(await panel.getByRole('button', { name: '开始选中的 0 张转换', exact: true }).isDisabled());
    result.checks.push('恢复内置提示词，源图变化错误保留核对提示，改源目录使扫描失效');
    assert.equal(result.unexpected_writes.length, 0);
    assert.equal(result.page_errors.length, 0);
    result.passed = true;
  } catch (error) {
    result.passed = false; result.error = error.stack;
    await page.screenshot({ path: path.join(evidence, 'failure.png') }).catch(() => {});
    throw error;
  } finally {
    fs.writeFileSync(path.join(evidence, 'ui-verification.json'), JSON.stringify(result, null, 2));
    await browser.close();
  }
})().catch(error => { console.error(error); process.exit(1); });
