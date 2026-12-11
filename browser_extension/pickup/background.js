(() => {
  const flow = globalThis.workbenchPickupWorkflow;
  const watchdog = "workbench.pickup.watchdog";
  const storageKey = "workbench.pickup.run.v1";
  const ready = chrome.storage.local.get(storageKey).then(({ [storageKey]: saved }) => {
    if (saved) run = { failed: [], ...saved };
  });
  const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
  let run;
  let runner;
  let writes = Promise.resolve();

  function save(patch) {
    Object.assign(run, patch);
    const snapshot = structuredClone(run);
    writes = writes.catch(() => {}).then(async () => {
      await chrome.storage.local.set({ [storageKey]: snapshot });
    });
    return writes;
  }

  function address(tab) {
    const value = tab?.pendingUrl || tab?.url;
    try {
      const url = new URL(value);
      return url.origin === flow.origin ? url : null;
    } catch {
      return null;
    }
  }

  function at(tab, path, id) {
    const url = address(tab);
    return url?.pathname === path && (!id || url.searchParams.get("ticketId") === id);
  }

  async function tabInRun() {
    const tab = await chrome.tabs.get(run.tabId).catch(() => null);
    if (!tab) throw new Error("工单标签页已关闭。");
    if (!address(tab)) throw new Error("当前标签页已离开 Temu 美国站，请确认登录后再运行。");
    return tab;
  }

  function send(pageCommand, args = {}) {
    return chrome.tabs.sendMessage(run.tabId, { type: "WORKBENCH_PICKUP_PAGE", pageCommand, ...args }, { frameId: 0 });
  }

  async function connect() {
    const end = Date.now() + 12000;
    do {
      const tab = await tabInRun();
      if (tab.status === "complete") {
        if ((await send("ping").catch(() => null))?.ok) return;
        await chrome.scripting.executeScript({ target: { tabId: run.tabId }, files: ["pickup/workflow.js", "pickup/page.js"] }).catch(() => {});
        if ((await send("ping").catch(() => null))?.ok) return;
      }
      await delay(200);
    } while (Date.now() < end && !run.stopRequested);
    throw new Error("Temu 页面还未就绪，请刷新页面后重试。");
  }

  async function page(command, args, canNavigate = false) {
    await connect();
    if (run.stopRequested && command !== "outcome") throw new Error("已停止。");
    let reply;
    try {
      reply = await send(command, args);
    } catch (error) {
      if (canNavigate) return undefined;
      throw error;
    }
    if (!reply?.ok) throw new Error(reply?.error || "页面没有返回操作结果。");
    return reply.value;
  }

  async function waitRoute(path, { id, previous, timeout = 12000 } = {}) {
    const end = Date.now() + timeout;
    do {
      const tab = await chrome.tabs.get(run.tabId).catch(() => null);
      if (at(tab, path, id)) return tab;
      if (previous) {
        const tabs = await chrome.tabs.query({ windowId: run.windowId });
        const opened = tabs.filter(item => !previous.has(item.id) && at(item, path, id));
        const child = opened.find(item => item.openerTabId === run.tabId) || (opened.length === 1 ? opened[0] : null);
        if (child) {
          await save({ tabId: child.id });
          return child;
        }
      }
      if (!tab || run.stopRequested) break;
      await delay(250);
    } while (Date.now() < end);
    return null;
  }

  async function openRoute(path, command, id) {
    const tabs = await chrome.tabs.query({ windowId: run.windowId });
    const previous = new Set(tabs.map(tab => tab.id));
    const opened = await page(command, { id }, true);
    if (opened === false) return false;
    return waitRoute(path, { id, previous, timeout: 5000 });
  }

  async function navigate(url, path) {
    if (run.stopRequested) throw new Error("已停止。");
    await tabInRun();
    await chrome.tabs.update(run.tabId, { url });
    const tab = await waitRoute(path);
    if (!tab) throw new Error("Temu 工单页面未打开，请检查登录状态。");
    return tab;
  }

  async function enterList() {
    let tab = await tabInRun();
    if (at(tab, flow.listPath)) return tab;
    if (!at(tab, flow.detailPath)) {
      if (!at(tab, flow.ordersPath)) await navigate(flow.origin + flow.ordersPath, flow.ordersPath);
      tab = await openRoute(flow.listPath, "openTickets").catch(error => {
        if (run.stopRequested) throw error;
        return null;
      });
      if (tab) return tab;
    }
    return navigate(flow.origin + flow.listPath, flow.listPath);
  }

  async function returnToList() {
    let tab = await tabInRun();
    if (at(tab, flow.listPath)) return tab;
    if (at(tab, flow.detailPath)) tab = await openRoute(flow.listPath, "backToList");
    if (at(tab, flow.listPath)) return tab;
    return navigate(run.listUrl || flow.origin + flow.listPath, flow.listPath);
  }

  async function selectList(view, tab) {
    await page("selectView", { view, resetFilters: run.step === "entry" });
    await save({ step: "scan", view, listUrl: address(tab).href, detailId: null, pages: [], scanned: 0,
      message: `正在「${view}」查找催揽收工单。` });
  }

  async function confirmOutcome(id) {
    const end = Date.now() + 14000;
    do {
      const tab = await chrome.tabs.get(run.tabId).catch(() => null);
      if (!tab || !address(tab)) return null;
      const response = await send("outcome", { id, token: run.submissionToken }).catch(() => null);
      if (response?.ok && response.value) return response.value;
      await delay(200);
    } while (Date.now() < end);
    return null;
  }

  async function recordOutcome() {
    const id = run.detailId;
    const result = await confirmOutcome(id);
    if (result?.status === "success") {
      await save({ step: "return", submitted: [...run.submitted, id], message: `工单 ${id} 已提交，正在刷新「${run.view}」。` });
      return;
    }
    if (result?.status === "failed") {
      await failTicket(result.reason);
      return;
    }
    await save({ status: "review", message: `工单 ${id} 的提交结果未确认，请先在 Temu 核对。` });
  }

  function failTicket(reason) {
    return save({ step: "return", failed: [...run.failed, { id: run.detailId, reason }],
      message: `工单 ${run.detailId} 处理失败，正在查找下一条。` });
  }

  async function processRun() {
    try {
      while (run.status === "running") {
        if (run.step === "submitting") {
          await recordOutcome();
          continue;
        }
        if (run.stopRequested) {
          await save({ status: "stopped", message: "已停止本批处理。" });
          return;
        }
        switch (run.step) {
          case "entry":
            await selectList("待处理", await enterList());
            break;
          case "return":
            await selectList(run.view, await returnToList());
            break;
          case "scan": {
            const excluded = [...run.submitted, ...run.skipped, ...run.failed.map(ticket => ticket.id)];
            const paging = { expected: run.pages.length + 1, scanned: run.scanned };
            const { id, key, page: number, hasNext, count } = await page("scan", { excluded, ...paging });
            if (id) {
              await save({ step: "detail", detailId: id, message: `正在处理工单 ${id}。` });
            } else if (hasNext) {
              if (run.pages.includes(key)) throw new Error("工单列表翻页后回到了已查看的页面，请检查分页。");
              await page("next", { key, ...paging });
              await save({ pages: [...run.pages, key], scanned: run.scanned + count,
                message: `正在查看「${run.view}」${number ? `第 ${number + 1} 页` : "下一页"}。` });
            } else if (run.view === "待处理") {
              if (run.failed.length) {
                await save({ status: "done", message: "「待处理」还有催揽收工单处理失败，请查看报告。" });
              } else {
                await selectList("全部", await tabInRun());
              }
            } else {
              await save({ status: "done", message: run.failed.length ? "本批处理已结束，请查看失败报告。" :
                run.submitted.length ? "本批催揽收工单已处理完毕。" : "没有找到需要回复的催揽收工单。" });
            }
            break;
          }
          case "detail": {
            try {
              await processTicket();
            } catch (error) {
              if (run.stopRequested || run.step === "submitting") throw error;
              await failTicket(error.message);
            }
            break;
          }
          default:
            throw new Error("无法识别本批处理的进度，请重新开始。");
        }
      }
    } catch (error) {
      if (run.step === "submitting") {
        await save({ status: "review", message: `工单 ${run.detailId} 的提交结果未确认，请先在 Temu 核对。` });
      } else {
        await save({ status: run.stopRequested ? "stopped" : "error", message: run.stopRequested ? "已停止本批处理。" : error.message });
      }
    } finally {
      if (run.status !== "running") await chrome.alarms.clear(watchdog);
    }
  }

  async function processTicket() {
    const id = run.detailId;
    if (!at(await tabInRun(), flow.detailPath, id)) {
      const detail = await openRoute(flow.detailPath, "openTicket", id);
      let eligible = detail !== false;
      if (eligible && !detail) {
        if (!at(await tabInRun(), flow.listPath)) throw new Error("工单详情页未打开。");
        eligible = await page("openTicket", { id, checkOnly: true });
        if (eligible) await navigate(`${flow.origin}${flow.detailPath}?ticketId=${id}&from=list`, flow.detailPath);
      }
      if (!eligible) {
        await save({ step: "scan", skipped: [...run.skipped, id], detailId: null });
        return;
      }
    }
    const prepared = await page("prepare", { id });
    if (prepared.skipped) {
      await save({ step: "return", skipped: [...run.skipped, id] });
      return;
    }
    if (run.stopRequested) return;
    const token = crypto.randomUUID();
    await save({ step: "submitting", submissionToken: token, message: `正在提交工单 ${id}。` });
    if (run.stopRequested) {
      await save({ step: "detail" });
      return;
    }
    // This checkpoint survives navigation and worker restarts. An interrupted click is verified, never replayed.
    const submitted = await send("submit", { id, token }).catch(() => null);
    if (submitted?.ok && submitted.value?.clicked === false) {
      if (submitted.value.skipped) {
        await save({ step: "return", skipped: [...run.skipped, id] });
        return;
      }
      await save({ step: "detail" });
      throw new Error("提交前的字段核对未通过，请检查回复窗口。");
    }
  }

  function launch() {
    if (run?.status === "running" && !runner) runner = processRun().finally(() => { runner = null; });
  }

  async function panelCommand(command, sourceTab) {
    await ready;
    if (command === "stop" && run?.status === "running") await save({ stopRequested: true });
    if (command === "start" || command === "reviewed") {
      if (run?.status === "running" || runner) return run;
      if (run?.status === "review" && command !== "reviewed") return run;
      const tab = await chrome.tabs.get(sourceTab.id);
      if (!address(tab)) throw new Error("请先打开已登录的 Temu 美国站卖家后台。");
      if (run?.status === "running" || runner) return run;
      run = { tabId: tab.id, windowId: tab.windowId, status: "running", step: "entry", stopRequested: false,
        submitted: [], failed: [], skipped: [], pages: [], message: "正在打开售前/售后工单。" };
      await save({});
      await chrome.alarms.create(watchdog, { periodInMinutes: 0.5 });
    }
    launch();
    return run;
  }

  chrome.runtime.onMessage.addListener((message, sender, respond) => {
    if (message?.type !== "WORKBENCH_PICKUP_CONTROL" || sender.id !== chrome.runtime.id ||
        sender.frameId !== 0 || !sender.tab || !address({ url: sender.url }) ||
        !["start", "stop", "reviewed"].includes(message.command)) return false;
    panelCommand(message.command, sender.tab).then(value => respond({ ok: true, value }), error => respond({ ok: false, error: error.message }));
    return true;
  });

  chrome.alarms.onAlarm.addListener(alarm => {
    if (alarm.name === watchdog) ready.then(launch);
  });

  chrome.runtime.onStartup.addListener(() => {
    ready.then(async () => {
      if (run?.status !== "running") return;
      const submitting = run.step === "submitting";
      await save({ status: submitting ? "review" : "stopped", message: submitting ?
        `浏览器已重启，请核对工单 ${run.detailId} 的提交结果。` : "浏览器已重启，请重新开始扫描。" });
    });
  });
})();
