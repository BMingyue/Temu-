// Workbench colors for seller-page tools. Only marked extension elements receive these rules.
(() => {
  'use strict';
  if (globalThis.WorkbenchPanelTheme) return;
  const themeKey = 'mingyue.theme.v1';
  const views = new Set();
  const styledRoots = new WeakSet();
  let preset = 'celadon-soft';
  const rules = `
    [data-moon-ui] {
      --my-sheet:#f4f6ef; --my-field:#fcfcf8; --my-tint:#e5ede9; --my-line:#c9d6d0;
      --my-ink:#1e2d39; --my-muted:#556775; --my-accent:#396978; --my-red:#aa3935;
      --my-gold:#c1a164; --my-deep:#1c3144; --my-light:#2b465e;
      --my-title: "STKaiti", "KaiTi", "Noto Serif SC", serif;
      --my-shadow:0 12px 34px #162d4026,0 2px 6px #162d4014;
      color-scheme:light;
      font:13px/1.55 "Microsoft YaHei UI","Microsoft YaHei",system-ui,sans-serif !important;
      font-variant-numeric:tabular-nums;
      color:var(--my-ink) !important;
      overscroll-behavior:contain;
      scrollbar-width:thin;
      scrollbar-color:var(--my-line) transparent;
      accent-color:var(--my-accent);
    }
    [data-moon-preset="parchment-warm"] {
      --my-sheet:#f7f1e4; --my-field:#fffaf0; --my-tint:#efe6d5; --my-line:#d9c9ae;
      --my-ink:#392f27; --my-muted:#695c4d; --my-accent:#536b57;
    }
    [data-moon-preset="moon-ivory"] {
      --my-sheet:#fafaf5; --my-field:#fffffc; --my-tint:#eaf0f1; --my-line:#d2dede;
      --my-ink:#233444; --my-muted:#536875; --my-accent:#3b687d;
    }
    [data-moon-preset="ink-night"] {
      color-scheme:dark;
      --my-sheet:#1d2b37; --my-field:#253746; --my-tint:#304553; --my-line:#455d6b;
      --my-ink:#ebf1f2; --my-muted:#b0c2cc; --my-accent:#92cfc8; --my-red:#ff9b8d;
      --my-light:#385a70; --my-shadow:0 14px 38px #0005;
    }
    [data-moon-ui="window"],[data-moon-ui="traffic"] .panel,main[data-moon-ui="pickup"],
    .bar[data-moon-ui="bar"] {
      color:var(--my-ink) !important;
      background:var(--my-sheet) !important;
      border:1px solid var(--my-line) !important;
      border-radius:14px !important;
      box-shadow:var(--my-shadow) !important;
      box-sizing:border-box;
      overscroll-behavior:contain;
    }
    [data-moon-ui] [data-moon-handle] {
      -webkit-user-select:none;
      touch-action:none;
    }
    [data-moon-handle="title"] {
      box-sizing:border-box;
      display:flex;
      align-items:center;
      gap:9px;
      position:sticky !important;
      top:0;
      z-index:3;
      min-height:38px !important;
      background:var(--my-sheet) !important;
      border-bottom:1px solid var(--my-line) !important;
      color:var(--my-ink) !important;
      font:700 17px/1.4 var(--my-title) !important;
      padding-block:7px !important;
    }
    [data-moon-handle="title"]::before {
      content:""; display:inline-block; flex:0 0 11px; width:11px; height:18px; align-self:center;
      background:radial-gradient(circle,var(--my-accent) 1.25px,transparent 1.55px) 0 0 / 5.5px 6px;
      opacity:.75;
    }
    .wbsp-fab[data-moon-ui="orb"] {font-size:12px !important}
    [data-moon-handle="title"] > :first-child {margin-right:auto}
    [data-moon-handle="title"] :is(h3,strong,.wbsp-title,.bda-title) {
      font:700 17px/1.4 var(--my-title) !important; margin-block:0; color:inherit;
    }
    [data-moon-handle="title"]:hover::before,[data-wb-dragging]::before {opacity:1}
    [data-moon-ui] :is(label,h2,li,pre,.sectionTitle) {color:var(--my-ink) !important}
    [data-moon-ui] :is(.muted,.scope,.hint,.footer,.pr-meta,.sub,.wbsp-note,.bda-note,.stat span,.log small,
      .wbsp-history span,.bda-history span,.grid label,details,#hint) {color:var(--my-muted) !important}
    [data-moon-ui] :where(input:not([type=checkbox],[type=radio]),textarea,select,.logs,.stat,.wbsp-log,.bda-log,button) {
      background:var(--my-field) !important;
      color:var(--my-ink) !important;
      border:1px solid var(--my-line) !important;
      border-radius:8px !important;
      max-width:100%;
    }
    [data-moon-ui] :where(button) {font:600 12px/1.5 "Microsoft YaHei",sans-serif !important;cursor:pointer}
    [data-moon-ui] button:not(:disabled):hover {border-color:var(--my-accent) !important;filter:brightness(1.04)}
    [data-moon-ui] :is(button,input,textarea,select):focus-visible {
      outline:2px solid var(--my-accent) !important;outline-offset:2px;
    }
    [data-moon-ui] :is(.wbsp-primary,.bda-primary,.primary,.pr-primary,#start,#reviewed,[data-quick],[data-fill],[data-action=all]) {
      background:linear-gradient(125deg,var(--my-deep),var(--my-light)) !important;
      border-color:var(--my-light) !important; color:#f8f6ed !important;
    }
    [data-moon-ui] :is(.wbsp-icon-btn,.bda-icon-btn,.pr-close,.close,.tools button) {
      background:transparent !important;border-color:transparent !important;
      min-width:30px;min-height:30px;font-size:18px !important;padding:0 5px !important;
    }
    [data-moon-ui] :is(.wbsp-icon-btn,.bda-icon-btn,.pr-close,.close,.tools button):hover {background:var(--my-tint) !important}
    [data-moon-ui] :is(.wbsp-options,.bda-options,.status,.badge,.wbsp-status,.bda-status,.footer,
      [data-batch-bar],li,.active,#report,#progress:not(.progress)) {
      background:var(--my-tint) !important;border-color:var(--my-line) !important;color:var(--my-ink) !important;
    }
    [data-moon-ui] :is(.stat b,.badge,.log[data-kind=success],a,[data-tone=ok]) {color:var(--my-accent) !important}
    [data-moon-ui] :is(.wbsp-danger,.bda-danger,.danger,#errors,#error,.error,.log[data-kind=failed],
      .log[data-kind=unknown],[data-tone=warning],.pr-msg,[data-batch-status]) {color:var(--my-red) !important}
    [data-moon-ui] [data-tone=warning] {background:var(--my-tint) !important}
    [data-moon-ui] :is(.bda-progress,.wbsp-progress,.progress) {background:var(--my-line) !important}
    [data-moon-ui] :is(.bda-progress,.wbsp-progress)>i,[data-moon-ui] .progress.running::after {background:var(--my-accent) !important}
    [data-moon-ui="orb"], .fab[data-moon-ui="launcher"], [data-moon-ui="launcher"] :is(.pr-fab,.fab) {
      box-sizing:border-box; background:linear-gradient(145deg,var(--my-light),var(--my-deep)) !important;
      border:1px solid var(--my-gold) !important; color:#f9e9c4 !important;
      box-shadow:inset 0 0 0 3px var(--my-deep),inset 0 0 0 4px var(--my-gold),0 5px 14px #17273540 !important;
      font:700 14px/1.22 var(--my-title) !important;
      width:48px !important;height:48px !important;border-radius:50% !important;padding:0 !important;
    }
    [data-moon-ui="orb"]:hover,[data-moon-ui="launcher"] :is(.pr-fab,.fab):hover {filter:brightness(1.14)}
    [data-moon-ui="activity"] {
      background:var(--my-sheet) !important;border:1px solid var(--my-line) !important;
      box-shadow:var(--my-shadow) !important; border-radius:12px !important;
    }
    [data-moon-ui="activity"]::before {content:"⠿";margin-right:8px;color:var(--my-accent)}
    [data-moon-ui="activity"][data-error] {color:var(--my-red) !important}
    .bar[data-moon-ui="bar"] {max-width:calc(100vw - 16px);flex-wrap:wrap;align-items:center}
    [data-moon-ui="bar"] .flow-grip {display:grid;place-items:center;min-width:32px;height:36px;font-size:20px;color:var(--my-accent)}
    [data-moon-ui].wbsp-panel,[data-moon-ui].bda-panel {max-height:min(80vh,850px) !important}
    [data-moon-ui] :is(.wbsp-head,.bda-head) {background:var(--my-tint) !important}
    [data-moon-ui] :is(.wbsp-version,.bda-version) {font:11px/1.5 system-ui !important}
    [data-moon-ui] :is(.wbsp-actions,.bda-actions) {flex-wrap:wrap}
    [data-moon-ui] :is(.wbsp-row,.bda-row) > * {min-width:0}
    [data-moon-ui] :is(.wbsp-log,.bda-log,.logs) {overflow-wrap:anywhere}
    #wbDailyBar[data-moon-ui] button,#wbPriceWindow[data-moon-ui] button {padding:6px 9px}
    #wbPriceWindow[data-moon-ui] [data-drag-handle] {min-width:96px}
    #wbDailyBar[data-moon-ui] strong:first-child,#wbEnrollmentStatus[data-moon-ui] strong:first-child {margin-bottom:7px}
  `;

  function update(theme) {
    preset = theme?.preset || 'celadon-soft';
    for (const view of views) {
      if (view.isConnected) view.dataset.moonPreset = preset;
      else views.delete(view);
    }
  }

  function mount(element, handles, skin) {
    const root = element.shadowRoot || element.getRootNode();
    if (!styledRoots.has(root)) {
      const style = document.createElement('style');
      style.textContent = rules;
      (root.head || root).appendChild(style);
      styledRoots.add(root);
    }
    // Give shadow surfaces local tokens without leaking CSS into the seller page.
    const surface = element.shadowRoot?.querySelector('main, .bar, .fab') || element;
    const view = surface;
    for (const node of new Set([element, view])) {
      node.dataset.moonUi = skin;
      node.dataset.moonPreset = preset;
      views.add(node);
    }
    for (const handle of handles) {
      if (!handle.matches('button,.flow-grip,.footer,.bar')) handle.dataset.moonHandle = 'title';
    }
  }

  const storage = globalThis.chrome?.storage;
  storage?.local.get(themeKey).then(data => update(data[themeKey])).catch(() => {});
  storage?.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes[themeKey]) update(changes[themeKey].newValue);
  });
  globalThis.WorkbenchPanelTheme = {mount};
})();
