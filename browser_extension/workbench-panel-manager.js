/* Unified visibility control for optional workbench overlays. */
(() => {
  'use strict';
  if (typeof window === 'undefined' || window.__workbenchPanelManager || !/^https:\/\/agentseller(?:-us)?\.temu\.com$/.test(location.origin)) return;
  window.__workbenchPanelManager = true;

  const STORAGE_KEY = 'workbench.panel.visibility.v1';
  const POSITION_KEY = 'workbench.panel.fab.position.v1';
  const ROOT_ID = 'wbPanelManager';
  const PANELS = [
    {key:'daily', label:'每日数据更新', selector:'#wbDailyBar'},
    {key:'enrollment', label:'自动报名状态', selector:'#wbEnrollmentStatus'},
    {key:'activity', label:'活动扫描状态', selector:'#temuActivityEvidenceButton'},
    {key:'price', label:'当前窗口调价', selector:'#wbPriceWindow'},
    {key:'priceReview', label:'上新核价助手', selector:'#wbPriceReview'},
    {key:'flow', label:'流量页本地工具', selector:'#workbench-flow-tools'},
    {key:'traffic', label:'流量加速助手', selector:'[data-traffic-assistant]'},
    {key:'delisting', label:'商品批量下架', selector:'#__batch_delisting_assistant_root__'},
    {key:'sitePublish', label:'商品批量催加站', selector:'#wbSitePublishRoot'},
    {key:'pickup', label:'催揽收助手', selector:'#wbPickupAssistant'},
  ];
  const DEFAULTS = Object.fromEntries(PANELS.map((panel) => [panel.key, false]));
  DEFAULTS.priceReview = null;
  let settings = {...DEFAULTS};

  function managedElements(panel) {
    return [...document.querySelectorAll(panel.selector)].filter((element) => !element.closest?.(`#${ROOT_ID}`));
  }
  function applyPanel(panel) {
    if (panel.key === 'priceReview') {
      const launcher = document.getElementById?.('wbPriceReviewFab');
      if (launcher) {
        if (settings.priceReview === false) launcher.style.setProperty('display', 'none', 'important');
        else launcher.style.removeProperty('display');
      }
    }
    for (const element of managedElements(panel)) {
      const visible = panel.key === 'priceReview'
        ? settings.priceReview !== false && element.dataset.priceReviewOpen === 'true'
        : settings[panel.key] === true;
      if (visible || (panel.key === 'traffic' && element.dataset.trafficRunning === 'true')) {
        if (panel.key === 'traffic' && element.dataset.trafficDismissed === 'true' && !element.dataset.trafficRunning) continue;
        element.style.removeProperty('display');
        element.removeAttribute('data-wb-manager-hidden');
      } else {
        element.style.setProperty('display', 'none', 'important');
        element.setAttribute('data-wb-manager-hidden', 'true');
      }
    }
  }
  function applyAll() { for (const panel of PANELS) applyPanel(panel); }
  async function save() { await chrome.storage.local.set({[STORAGE_KEY]:settings}); }

  const host = document.createElement('div');
  host.id = ROOT_ID;
  host.style.cssText = 'position:fixed;right:18px;bottom:18px;z-index:2147483647;font:13px/1.5 system-ui,"Microsoft YaHei",sans-serif;color:#1f2c36';
  const shadow = host.attachShadow({mode:'open'});
  shadow.innerHTML = `
    <style>
      *{box-sizing:border-box}
      .fab{width:46px;height:46px;border:1px solid #c8a86b;border-radius:50%;background:linear-gradient(145deg,#263a45,#16232c);
        color:#f3e3bd;font:700 14px KaiTi,STKaiti,"Noto Serif SC",serif;cursor:grab;
        box-shadow:inset 0 0 0 3px #16232c,inset 0 0 0 4px #c8a86b,0 5px 14px #16232c45;
        user-select:none;transition:filter 160ms,box-shadow 160ms}
      .fab:hover,.fab[data-wb-dragging]{filter:brightness(1.16)}
      .fab[data-wb-dragging]{box-shadow:inset 0 0 0 3px #16232c,inset 0 0 0 4px #c8a86b,0 8px 20px #16232c55}
      .menu{position:absolute;right:0;bottom:54px;width:250px;max-width:calc(100vw - 16px);max-height:calc(100vh - 16px);
        overflow:auto;padding:12px;border:1px solid #cbb994;border-radius:10px;background:#f8f4ea;color:#1f2c36;box-shadow:0 12px 30px #31291b36}
      .menu[hidden]{display:none}
      .head{display:flex;justify-content:space-between;align-items:center;gap:6px;margin-bottom:7px}
      .head b{font:700 15px KaiTi,STKaiti,"Noto Serif SC",serif}
      .close{border:0;background:transparent;color:#863932;font-size:18px;cursor:pointer}
      .hint{margin:0 0 8px;color:#685942;font-size:11px}
      .item{display:flex;align-items:center;gap:8px;padding:5px 2px;cursor:pointer}
      .item input{width:16px;height:16px;accent-color:#426a5c}
      .actions{display:flex;gap:7px;margin-top:8px;padding-top:9px;border-top:1px solid #dfd2b7}
      .actions button{flex:1;border:1px solid #86443b;border-radius:6px;padding:6px;background:#f1e1d5;color:#75372e;cursor:pointer}
      .actions [data-action="all"]{border-color:#3f6761;background:#304951;color:#f8f4ea}
      .actions button:hover{filter:brightness(1.08)}
      .menu{width:304px;padding:0 14px 12px}
      .menu .head{margin:0 0 10px;padding:10px 0;min-height:48px!important}
      .head b{font:inherit}
      .hint{font-size:12px;color:var(--my-muted);margin:0 0 10px}
      .item{position:relative;padding:8px 10px;border-radius:8px;gap:10px;line-height:1.45}
      .item:hover{background:var(--my-tint)}
      .item:has(:checked){color:var(--my-accent);font-weight:600}
      .item span{order:-1;flex:1}
      .item input{appearance:none;margin:0;width:32px;height:18px;border:1px solid var(--my-line);
        border-radius:12px;background:var(--my-line);cursor:pointer;position:relative}
      .item input::after{content:"";width:12px;height:12px;position:absolute;left:2px;top:2px;
        border-radius:50%;background:var(--my-field);box-shadow:0 1px 3px #17273540}
      .item input:checked{background:var(--my-accent);border-color:var(--my-accent)}
      .item input:checked::after{left:16px}
      .item[data-group]{margin-top:5px;padding-top:10px;border-top:1px solid var(--my-line)}
      .actions{border-color:var(--my-line)}
      .actions button{min-height:34px}
      .fab{display:grid;place-items:center}
      .issue{margin:8px 0 0;font-size:12px;color:var(--my-red)}
      .issue:empty{display:none}
    </style>
    <button class="fab" type="button" title="拖动调整位置；双击恢复右下角；单击展开工具" aria-label="页面工具：可拖动，双击恢复默认位置">工具</button>
    <section class="menu" hidden aria-label="工作台浮层开关">
      <div class="head"><b>明月器匣 · 页面工具</b><button class="close" type="button" title="关闭">×</button></div>
      <p class="hint">拖动标题或悬浮球移位，双击回位</p>
      <div class="items"></div><p class="issue" role="status"></p>
      <div class="actions"><button type="button" data-action="none">全部隐藏</button><button type="button" data-action="all">全部显示</button></div>
    </section>`;
  const fab = shadow.querySelector('.fab');
  const menu = shadow.querySelector('.menu');
  const items = shadow.querySelector('.items');

  for (const panel of PANELS) {
    const label = document.createElement('label');
    label.className = 'item';
    if (['price', 'flow', 'delisting'].includes(panel.key)) label.dataset.group = panel.key;
    label.innerHTML = `<input type="checkbox" data-key="${panel.key}"><span>${panel.label}</span>`;
    label.querySelector('input').addEventListener('change', async (event) => {
      const input = event.currentTarget;
      const issue = shadow.querySelector('.issue');
      issue.textContent = '';
      settings[panel.key] = input.checked;
      if (panel.key === 'traffic' && input.checked) {
        input.disabled = true;
        try {
          const result = await chrome.runtime.sendMessage({type:'WORKBENCH_OPEN_TRAFFIC_ACCELERATOR'});
          if (!result?.ok) throw Error(result?.error || '面板打开失败');
          menu.hidden = true;
        } catch (error) {
          settings.traffic = false;
          input.checked = false;
          issue.textContent = String(error.message || error);
        } finally {
          input.disabled = false;
        }
      }
      applyPanel(panel);
      await save().catch(() => {});
    });
    items.appendChild(label);
  }

  function renderChecks() {
    for (const input of shadow.querySelectorAll('input[data-key]')) {
      input.checked = input.dataset.key === 'priceReview' ? settings.priceReview !== false : settings[input.dataset.key] === true;
    }
  }
  function alignMenu() {
    globalThis.WorkbenchPanelDrag?.alignCard(fab, menu);
  }
  function toggleMenu() {
    menu.hidden = !menu.hidden;
    alignMenu();
  }
  shadow.querySelector('.close').addEventListener('click', () => { menu.hidden = true; });
  shadow.querySelector('[data-action="none"]').addEventListener('click', async () => { settings = Object.fromEntries(PANELS.map((panel) => [panel.key, false])); renderChecks(); applyAll(); await save().catch(() => {}); });
  shadow.querySelector('[data-action="all"]').addEventListener('click', async () => {
    settings = Object.fromEntries(PANELS.map(panel => [panel.key, true]));
    for (const element of document.querySelectorAll('[data-traffic-assistant]')) {
      delete element.dataset.trafficDismissed;
    }
    renderChecks();
    applyAll();
    await save().catch(() => {});
  });

  (document.documentElement || document.body).appendChild(host);
  if (globalThis.WorkbenchPanelDrag) {
    globalThis.WorkbenchPanelDrag.bind(host, {
      handle: fab, buttonHandle: fab, skin:'launcher', key: POSITION_KEY, onClick: toggleMenu, onPosition: alignMenu,
      onReset: () => { menu.hidden = true; },
    });
    globalThis.WorkbenchPanelDrag.bindCard?.(fab, menu, shadow.querySelector('.head'), 'workbench.panel.menu.position.v1');
  } else {
    fab.addEventListener('click', toggleMenu);
  }
  let applyTimer = 0;
  const observer = new MutationObserver((mutations) => {
    if (!mutations.some((mutation) => mutation.addedNodes.length || mutation.attributeName === 'data-price-review-open')) return;
    clearTimeout(applyTimer);
    applyTimer = setTimeout(applyAll, 80);
  });
  observer.observe(document.documentElement, {childList:true, subtree:true, attributes:true, attributeFilter:['data-price-review-open']});
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local' || !changes[STORAGE_KEY]) return;
    const saved = changes[STORAGE_KEY].newValue;
    if (saved && typeof saved === 'object') settings = {...DEFAULTS, ...Object.fromEntries(Object.entries(saved).filter(([key, value]) => key in DEFAULTS && typeof value === 'boolean'))};
    renderChecks();
    applyAll();
  });
  chrome.storage.local.get(STORAGE_KEY).then((stored) => {
    const saved = stored?.[STORAGE_KEY];
    if (saved && typeof saved === 'object') settings = {...DEFAULTS, ...Object.fromEntries(Object.entries(saved).filter(([key, value]) => key in DEFAULTS && typeof value === 'boolean'))};
    renderChecks();
    applyAll();
  }).catch(() => { renderChecks(); applyAll(); });
})();
