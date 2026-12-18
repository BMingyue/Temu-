(() => {
  const usSite = location.origin === "https://agentseller-us.temu.com";
  if ((!usSite && location.origin !== "https://agentseller.temu.com") || document.getElementById("wbPickupAssistant")) return;
  const host = document.createElement("div");
  host.id = "wbPickupAssistant";
  host.style.cssText = "display:none!important;position:fixed;left:18px;bottom:68px;z-index:2147483645";
  const shadow = host.attachShadow({ mode: "open" });
  shadow.innerHTML = `<style>
  :host {
    color-scheme: light;
    font: 13px/1.5 "Microsoft YaHei UI", "Segoe UI", sans-serif;
    color: #132d29;
    background: #f5f8f6;
  }

  [hidden] { display: none !important; }
  #open-us { color: #116958; }
  main { box-sizing: border-box; width: min(326px, calc(100vw - 16px)); max-height: calc(100vh - 16px); overflow: auto; padding: 16px; background: #f8f4ea; border-radius: 9px; box-shadow: 0 5px 20px #31291b36; border-top: 3px solid #116958; }
  h1 { margin: 0; font-size: 20px; font-weight: 700; }
  h2 { margin: 0 0 5px; font-size: 14px; }
  p { margin: 0; }
  .scope { margin: 4px 0 16px; color: #50635e; }
  section { margin-bottom: 12px; padding: 11px 12px; border: 1px solid #d2ded8; border-radius: 8px; background: #fff; }
  .counts { display: flex; gap: 18px; }
  .counts strong { margin-left: 3px; font-variant-numeric: tabular-nums; }
  #status { margin-top: 6px; overflow-wrap: anywhere; }
  #error { margin: 0 0 10px; color: #9e351b; overflow-wrap: anywhere; }
  button { width: 100%; min-height: 40px; padding: 8px; border: 1px solid transparent; border-radius: 7px; background: #116958; color: #fff; font: inherit; font-weight: 650; cursor: pointer; }
  button:hover { background: #0a5345; }
  button:disabled { opacity: .65; cursor: default; }
  button:focus-visible { outline: 2px solid #13785f; outline-offset: 2px; }
  #stop { border-color: #b8cec4; background: #fff; color: #163e35; }
  #report-details { max-height: 150px; overflow-y: auto; padding-left: 18px; margin: 8px 0; overflow-wrap: anywhere; }
  #report-details li + li { margin-top: 5px; }
  #download-report { min-height: 32px; margin-top: 10px; border-color: #b8cec4; background: #fff; color: #163e35; }
  #hint { margin-top: 9px; color: #50635e; font-size: 12px; }
  </style>
  <main>
      <h1>催揽收助手</h1>
      <p class="scope">美国站 · 待商家处理的催揽收工单</p>

      <a id="open-us" href="https://agentseller-us.temu.com/chat-app/ticket-list" target="_blank" rel="noopener" hidden>打开美国站工单列表</a>
      <section id="progress" aria-label="处理进度" hidden>
        <div class="counts">
          <span>已提交 <strong id="submitted">0</strong></span>
          <span>已跳过 <strong id="skipped">0</strong></span>
        </div>
        <p id="status" role="status"></p>
      </section>
      <section id="report" aria-labelledby="report-title" hidden>
        <h2 id="report-title">本批处理报告</h2>
        <p id="report-summary"></p>
        <ul id="report-details" hidden></ul>
        <button id="download-report" type="button">下载报告</button>
      </section>
      <p id="error" role="alert" hidden></p>

      <button id="start" type="button">开始批量处理</button>
      <button id="stop" type="button" hidden>停止处理</button>
      <button id="reviewed" type="button" hidden>已核对，重新扫描</button>
      <p id="hint">逐条提交「不提供退款」及指定备注。</p>
    </main>`;
  (document.documentElement || document.body).appendChild(host);
  const byId = id => shadow.getElementById(id);
  globalThis.WorkbenchPanelDrag.bind(host, {
    handle: shadow.querySelector("h1"), skin:"pickup",
    key: "workbench.pickup.panel.position.v1"
  });
  if (!usSite) {
    byId("start").hidden = true;
    byId("hint").hidden = true;
    byId("open-us").hidden = false;
    return;
  }

  const storageKey = "workbench.pickup.run.v1";
  const buttons = ["start", "stop", "reviewed"];
  let busy = false;
  let reportText = "";
  let currentRun;
  function renderReport(run) {
    const failures = run?.failed || [];
    const review = run?.status === "review";
    const interrupted = run?.status === "error";
    const show = run?.status !== "running" && Boolean(failures.length || review || interrupted);
    byId("report").hidden = !show;
    if (!show) {
      reportText = "";
      return;
    }
    const summary = `成功 ${run.submitted.length} 条，失败 ${failures.length} 条${review ? "，待核对 1 条" : ""}。`;
    const details = failures.map(({ id, reason }) => `工单 ${id} · ${reason}`);
    if (review || interrupted) details.push(run.message);
    byId("report-summary").textContent = summary;
    const list = byId("report-details");
    list.replaceChildren(...details.map(detail => {
      const item = document.createElement("li");
      item.textContent = detail;
      return item;
    }));
    list.hidden = !details.length;
    reportText = ["Temu 催揽收处理报告", summary, "", ...details].join("\r\n");
  }

  function render(run, message = "") {
    const running = run?.status === "running";
    const review = run?.status === "review";
    byId("progress").hidden = !run;
    byId("submitted").textContent = run?.submitted.length ?? 0;
    byId("skipped").textContent = run?.skipped.length ?? 0;
    if (byId("status").textContent !== run?.message) byId("status").textContent = run?.message || "";
    byId("start").hidden = running || review;
    byId("stop").hidden = !running;
    byId("stop").textContent = run?.stopRequested ? "正在停止" : "停止处理";
    byId("reviewed").hidden = !review;
    byId("hint").textContent = review ? "请在 Temu 工单详情核对处理结果，再重新扫描。" :
      "逐条提交「不提供退款」及指定备注。";
    byId("error").textContent = message;
    byId("error").hidden = !message;
    renderReport(run);
    for (const id of buttons) byId(id).disabled = busy || (id === "stop" && Boolean(run?.stopRequested));
  }

  async function handle(command) {
    if (busy) return;
    busy = true;
    render(currentRun);
    let message = "";
    try {
      const response = await chrome.runtime.sendMessage({ type: "WORKBENCH_PICKUP_CONTROL", command });
      if (!response?.ok) throw new Error(response?.error || "扩展暂时无法连接，请重试。");
    } catch (error) {
      message = error.message;
    } finally {
      busy = false;
      render(currentRun, message);
    }
  }

  for (const id of buttons) {
    byId(id).addEventListener("click", event => {
      if (event.isTrusted) void handle(id);
    });
  }
  byId("download-report").addEventListener("click", () => {
    if (!reportText) return;
    const url = URL.createObjectURL(new Blob(["\uFEFF", reportText], { type: "text/plain;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = "Temu催揽收处理报告.txt";
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });

  let receivedChange = false;
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local" || !changes[storageKey]) return;
    receivedChange = true;
    currentRun = changes[storageKey].newValue;
    render(currentRun);
  });
  chrome.storage.local.get(storageKey).then(stored => {
    if (receivedChange) return;
    currentRun = stored[storageKey];
    render(currentRun);
  }).catch(error => render(currentRun, error.message));
})();
