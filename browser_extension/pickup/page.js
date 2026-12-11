(() => {
  if (globalThis.workbenchPickupPageInstalled) return;
  globalThis.workbenchPickupPageInstalled = true;

  const flow = globalThis.workbenchPickupWorkflow;
  const controls = "button,a,[role=button],[role=tab],[role=combobox],input,select";
  const closedStatus = /^(?:[●•]\s*)?已关闭$/;
  const queryLabel = /^查询$/;
  const emptyLabel = /^(?:暂无(?:工单|数据|记录)|没有(?:工单|数据)|无数据)$/;
  const normalize = value => (value || "").replace(/\s+/g, " ").trim().normalize("NFKC");
  const label = node => normalize(node.innerText ?? node.textContent);
  const all = (selector, root = document) => [...root.querySelectorAll(selector)];
  const matches = (node, pattern) => pattern.test(label(node));
  const visible = node => node?.getClientRects().length && getComputedStyle(node).visibility === "visible" &&
    !node.closest("[hidden],[aria-hidden=true]");
  const enabled = node => visible(node) && !node.closest("[disabled],[aria-disabled=true]") &&
    !/(^|[\s_-])disabled($|[\s_-])/i.test(String(node.className)) && getComputedStyle(node).pointerEvents !== "none";

  function textNodes(pattern, root = document, exactParent = true) {
    const walker = document.createTreeWalker(root.body || root, NodeFilter.SHOW_TEXT);
    const found = new Set();
    while (walker.nextNode()) {
      const node = walker.currentNode.parentElement;
      if (pattern.test(normalize(walker.currentNode.nodeValue)) && visible(node) && (!exactParent || matches(node, pattern))) found.add(node);
    }
    return [...found];
  }

  function control(pattern, root = document) {
    return all(controls, root).find(node => enabled(node) && matches(node, pattern)) ||
      textNodes(pattern, root).map(node => node.closest(controls) || node).find(enabled);
  }

  function exact(value) {
    return new RegExp(`^${normalize(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`);
  }

  async function waitFor(read, error, timeout = 8500) {
    const end = Date.now() + timeout;
    do {
      const result = read();
      if (result) return result;
      await new Promise(resolve => setTimeout(resolve, 100));
    } while (Date.now() < end);
    throw new Error(error);
  }

  function openControl(node) {
    node.scrollIntoView({ block: "nearest", inline: "nearest" });
    node.click();
  }

  function listTable() {
    const rows = all("tr,[role=row]").filter(visible);
    for (const row of rows) {
      const headings = [...row.children].map(label);
      const columns = ["工单号", "工单状态", "工单子状态", "场景", "操作"].map(heading => headings.indexOf(heading));
      if (columns.includes(-1)) continue;
      const table = row.closest("table,[role=table],[role=grid]") || row.parentElement;
      const [number, status, substatus, scene, action] = columns;
      const records = rows.filter(item => item !== row && table.contains(item)).map(item => {
        const cells = item.children;
        const id = cells[number] && label(cells[number]).match(/^\d{8,}(?!\d)/)?.[0];
        return id && {
          id,
          status: cells[status] && label(cells[status]),
          substatus: cells[substatus] && label(cells[substatus]),
          scene: cells[scene] && label(cells[scene]),
          action: cells[action]
        };
      }).filter(Boolean);
      return { table, records };
    }
    return null;
  }

  const eligibleTicket = row => row?.status && !closedStatus.test(row.status) &&
    row.substatus === flow.pending && row.scene === flow.scene;

  const totalPattern = /共(?:计|有)?\s*([\d,]+)\s*(?:条|项)/;
  const nextPattern = /^(?:下一页|下页|next(?: page)?|[›»>])$/i;
  const pageNumber = /^[1-9]\d*$/;
  const pagerLandmark = /pagination|paginator|pager|分页/i;
  const pageSizeControl = 'select,[role=combobox],[aria-haspopup=listbox],[class*="pagesize" i],[class*="page-size" i],[class*="page_size" i]';
  const pageActions = 'button,a,li,[role=button],[tabindex],[title],[aria-label],[class]';
  const namedNext = node => nextPattern.test(normalize(node.getAttribute("aria-label") || node.title)) ||
    /(?:pagination|pager|page)[\w-]*(?:[-_]?next)/i.test(String(node.className));

  function pageNumbers(scope) {
    const nodes = textNodes(pageNumber, scope).filter(node => !node.closest(pageSizeControl));
    const first = nodes.findIndex(node => label(node) === "1");
    return (first < 0 ? nodes : nodes.slice(first)).map(node => {
      const number = Number(label(node));
      let target = node;
      for (let parent = node.parentElement; parent && parent !== scope && Number(label(parent)) === number; parent = parent.parentElement) {
        target = parent;
      }
      return { number, target };
    });
  }

  function footerTotal() {
    const plain = textNodes(totalPattern).at(-1);
    if (plain) return plain;
    for (const start of textNodes(/^共(?:有|计)?$/, document, false)) {
      for (let node = start; node && label(node).length < 32; node = node.parentElement) {
        if (totalPattern.test(label(node))) return node;
      }
    }
    return null;
  }

  function pagerScope(table, totalNode) {
    for (let node = totalNode?.parentElement; node && !node.contains(table); node = node.parentElement) {
      if (pageNumbers(node).some(item => item.number === 1)) return node;
    }
    return all('[aria-label],[class]').find(node =>
      pagerLandmark.test([node.getAttribute("aria-label"), node.className].join(" ")) && !node.contains(table) && visible(node) &&
      (pageNumbers(node).length || all(pageActions, node).some(namedNext)));
  }

  function arrowAfterLast(scope, numbers) {
    if (numbers.length < 2) return null;
    const last = numbers.at(-1).target.getBoundingClientRect();
    const iconControls = all('button,[role=button],a,svg', scope).filter(node => visible(node) && !label(node));
    return iconControls.map(node => node.closest('button,[role=button],a') || node.parentElement).find(node => {
      if (!node || node === scope || !enabled(node)) return false;
      const box = node.getBoundingClientRect();
      return box.left >= last.right - 2 && box.left - last.right < 65 && Math.abs(box.top + box.height / 2 - last.top - last.height / 2) < 12;
    });
  }

  function pagination(table) {
    const totalNode = footerTotal();
    const total = totalNode ? Number(label(totalNode).match(totalPattern)[1].replace(/,/g, "")) : null;
    const scope = pagerScope(table, totalNode);
    if (!scope) return { total, numbers: [] };
    const numbers = pageNumbers(scope);
    const items = all(pageActions, scope).filter(visible);
    const next = items.find(namedNext) || items.find(node => matches(node, nextPattern));
    const current = numbers.find(({ target }) => [target, ...all('[aria-current],[aria-selected],[class]', target)].some(node =>
      node.getAttribute("aria-current") === "page" || node.getAttribute("aria-selected") === "true" ||
      /(?:^|[-_\s])(?:active|current|selected)(?:[-_\s]|$)/i.test(String(node.className))))?.number;
    return { total, next, current, numbers, first: numbers.find(item => item.number === 1)?.target,
      iconNext: next ? null : arrowAfterLast(scope, numbers) };
  }

  function revealPageControls(table) {
    if (!table) return;
    const lastRow = all("tr,[role=row]", table).filter(visible).at(-1);
    (lastRow || table).scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" });
    for (let parent = table.parentElement; parent && parent !== document.body; parent = parent.parentElement) {
      if (/(?:auto|scroll|overlay)/.test(getComputedStyle(parent).overflowY) && parent.scrollHeight > parent.clientHeight) {
        parent.scrollTop = parent.scrollHeight;
      }
    }
  }

  function nextPageControl(page, expected, scanned) {
    const current = page.current || expected;
    const visibleNext = page.numbers.find(item => item.number === current + 1)?.target;
    if (enabled(visibleNext)) return visibleNext;
    const more = page.total > scanned + page.records.length || page.numbers.some(item => item.number > current);
    if (enabled(page.next)) return page.next;
    if (more && enabled(page.iconNext)) return page.iconNext;
    if (more) throw new Error(`工单列表还有下一页，但未能识别页底的第 ${current + 1} 页或下一页箭头。`);
    return null;
  }

  function listSnapshot() {
    if (location.pathname !== flow.listPath || !control(queryLabel) ||
        all("[aria-busy=true],[role=progressbar],[data-loading=true],.ant-spin-spinning").some(visible)) return null;
    const data = listTable();
    if (!data) return textNodes(emptyLabel).length ? { records: [], numbers: [], total: 0, key: "empty", rowsKey: "empty" } : null;
    const { records, table } = data;
    const pager = pagination(table);
    const empty = pager.total === 0 || /暂无(?:工单|数据|记录)|没有(?:工单|数据)|无数据/.test(label(table));
    if (!records.length && !empty) return null;
    const rowsKey = JSON.stringify(records.map(({ id, status, substatus }) => [id, status, substatus]));
    const key = JSON.stringify([pager.current, pager.total, rowsKey]);
    return { ...data, ...pager, key, rowsKey };
  }

  async function readyList(previous, quiet = 450) {
    let lastKey;
    let lastChange = Date.now();
    return waitFor(() => {
      const snapshot = listSnapshot();
      if (!snapshot || snapshot.rowsKey === previous) {
        lastKey = undefined;
        return null;
      }
      if (snapshot.key !== lastKey) {
        lastKey = snapshot.key;
        lastChange = Date.now();
      }
      return Date.now() - lastChange >= quiet ? snapshot : null;
    }, previous ? "翻页后没有读到新工单，请检查页面是否加载完成。" : "找不到工单表格或页面还在加载，请检查登录状态。", 12000);
  }

  async function selectView(view, resetFilters) {
    const pattern = view === "全部" ? /^全部$/ : /^待处理(?:\s*\(\s*\d+\s*\))?$/;
    await waitFor(() => control(pattern), `找不到「${view}」标签。`);
    const reset = resetFilters && control(/^重置$/);
    if (reset) {
      openControl(reset);
      await readyList();
    }
    const tab = await waitFor(() => control(pattern), `找不到「${view}」标签。`);
    openControl(tab);
    await waitFor(() => control(pattern)?.closest("[aria-selected]")?.getAttribute("aria-selected") !== "false", `未能切换到「${view}」。`);
    const query = await waitFor(() => control(queryLabel), "找不到可用的「查询」按钮。");
    openControl(query);
    const page = await readyList(undefined, 750);
    if (page.current > 1) {
      if (!enabled(page.first)) throw new Error("无法回到工单列表第一页。");
      openControl(page.first);
      await readyList(page.rowsKey);
    }
  }

  function sameDetail(id) {
    if (location.pathname !== flow.detailPath || new URL(location.href).searchParams.get("ticketId") !== id) return false;
    const pattern = new RegExp(`^工单号\\s*:?\\s*${id}(?!\\d)`);
    return textNodes(/^工单号\s*:?$/, document, false).some(node => {
      for (let parent = node; parent && label(parent).length <= 55; parent = parent.parentElement) {
        if (matches(parent, pattern)) return true;
      }
      return false;
    }) || textNodes(pattern).length > 0;
  }

  function replyDialog() {
    const field = textNodes(/^处理结果\s*:?$/)[0] || textNodes(/^\*\s*处理结果\s*:?$/)[0];
    for (let scope = field; scope && scope !== document.body; scope = scope.parentElement) {
      if (all("textarea", scope).some(visible) && textNodes(/^提交$/, scope).length) return scope;
    }
    return null;
  }

  function selectField(dialog, field, option) {
    const heading = textNodes(field, dialog)[0];
    const selector = 'select,[role=combobox],[aria-haspopup=listbox],input:not([type=hidden]),button,[class*="selector" i],[class*="selectTrigger" i],[class*="selectValue" i],[class*="selectInput" i]';
    for (let section = heading?.parentElement; section; section = section.parentElement) {
      if (section === dialog || all("textarea", section).some(visible)) break;
      const candidates = all(selector, section).filter(enabled);
      const target = candidates.find(node => node.matches("select,[role=combobox],[aria-haspopup=listbox]")) ||
        candidates.find(node => matches(node, exact(option)) || matches(node, /^请选择/)) || candidates[0];
      if (target) return target;
      const nearby = textNodes(/^(?:请选择.*|不提供退款|已在运输中.*)$/, section).find(enabled);
      if (nearby) return nearby;
    }
    return null;
  }

  function selected(node, value) {
    if (!node) return false;
    if (node instanceof HTMLSelectElement) return label(node.selectedOptions[0] || node) === normalize(value);
    return [node, ...all("input,[title],[aria-label],span", node)].some(item => visible(item) &&
      [label(item), normalize(item.value), normalize(item.title), normalize(item.getAttribute("aria-label"))].includes(normalize(value)));
  }

  const resultField = /^\*?\s*处理结果\s*:?$/;
  const reasonField = /^\*?\s*不支持退款原因\s*:?$/;
  async function choose(dialog, field, value) {
    const node = await waitFor(() => selectField(dialog, field, value), `找不到「${value}」对应的下拉框。`);
    if (selected(node, value)) return;
    if (node instanceof HTMLSelectElement) {
      const option = [...node.options].find(item => label(item) === normalize(value) && !item.disabled);
      if (!option) throw new Error(`下拉框里没有「${value}」。`);
      node.value = option.value;
      node.dispatchEvent(new Event("input", { bubbles: true }));
      node.dispatchEvent(new Event("change", { bubbles: true }));
    } else {
      const prior = new Set(textNodes(exact(value)));
      openControl(node);
      const option = await waitFor(() => {
        const semantic = all("[role=option],[role=menuitem],[role=menuitemradio]").find(item => enabled(item) && matches(item, exact(value)));
        return semantic || textNodes(exact(value)).find(item => !prior.has(item) && enabled(item));
      }, `下拉框里找不到「${value}」。`);
      openControl(option);
    }
    await waitFor(() => selected(selectField(dialog, field, value), value), `未能确认已选中「${value}」。`);
  }

  const closedDetail = () => textNodes(closedStatus).length > 0;
  const pendingDetail = () => textNodes(exact(flow.pending)).length > 0;
  const replies = () => textNodes(/^场景\s*:?$/).length > 0 && textNodes(exact(flow.scene)).length > 0;
  const notices = pattern => textNodes(pattern).filter(node => visible(node));
  const success = /^(?:回复|提交|操作|处理)成功[!。]?$/;
  const failure = /^(?:(?:回复|提交|操作|处理)失败|系统繁忙|请稍后重试).{0,80}$/;
  let attempt;

  const commands = {
    ping: () => true,
    async openTickets() {
      const button = await waitFor(() => control(/^售前\s*\/\s*售后工单(?:\s*\d+)?\s*[›>]?$/), "找不到「售前/售后工单」入口。", 7000);
      openControl(button);
    },
    selectView: ({ view, resetFilters }) => selectView(view, resetFilters),
    async scan({ excluded, scanned, expected }) {
      let page = await readyList();
      const candidate = row => eligibleTicket(row) && !excluded.includes(row.id);
      let entry = page.records.find(candidate);
      if (!entry && page.records.length) {
        revealPageControls(page.table);
        page = await readyList();
        entry = page.records.find(candidate);
      }
      if (page.current && page.current !== expected) throw new Error(`当前显示第 ${page.current} 页，预期是第 ${expected} 页，请重新扫描。`);
      return { id: entry?.id, hasNext: !entry && Boolean(nextPageControl(page, expected, scanned)), page: expected,
        key: page.key, count: page.records.length };
    },
    async next({ key, scanned, expected }) {
      const page = listSnapshot();
      if (!page || page.key !== key) throw new Error("翻页前列表已变化，请重新扫描。");
      const next = nextPageControl(page, expected, scanned);
      if (!next) throw new Error("页底的下一页控件已变化，请重新扫描。");
      openControl(next);
      const updated = await readyList(page.rowsKey);
      if (updated.current && updated.current !== expected + 1) throw new Error(`翻页后显示第 ${updated.current} 页，预期是第 ${expected + 1} 页。`);
    },
    openTicket({ id, checkOnly }) {
      const row = listTable()?.records.find(entry => entry.id === id);
      if (row && (closedStatus.test(row.status) || row.substatus && row.substatus !== flow.pending)) return false;
      if (!eligibleTicket(row)) throw new Error("列表中已找不到符合条件的工单。");
      const button = row?.action && control(/^去处理$/, row.action);
      if (!button) throw new Error("找不到可用的「去处理」按钮。");
      if (!checkOnly) openControl(button);
      return true;
    },
    async prepare({ id }) {
      await waitFor(() => sameDetail(id) && (closedDetail() || replies()), `无法核对工单 ${id} 的页面和「${flow.scene}」场景。`);
      const settled = () => closedDetail() || outcomeStatus(id);
      if (settled()) return { skipped: true };
      if (!pendingDetail()) {
        await waitFor(() => pendingDetail() || settled(), `工单 ${id} 未显示「${flow.pending}」。`);
        if (settled()) return { skipped: true };
      }
      if (!replyDialog()) {
        const button = await waitFor(() => settled() ? true : control(/^回复$/), "找不到「回复」按钮。");
        if (button === true) return { skipped: true };
        openControl(button);
      }
      const dialog = await waitFor(replyDialog, "未打开工单回复窗口。");
      await choose(dialog, resultField, flow.result);
      await choose(dialog, reasonField, flow.reason);
      const remark = await waitFor(() => all("textarea", dialog).find(enabled), "找不到备注输入框。");
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(remark, flow.remark);
      remark.dispatchEvent(new Event("input", { bubbles: true }));
      remark.dispatchEvent(new Event("change", { bubbles: true }));
      await waitFor(() => remark.value === flow.remark && control(/^提交$/, dialog), "备注或提交按钮未就绪。");
      return { skipped: false };
    },
    submit({ id, token }) {
      if (attempt?.token === token) throw new Error(`工单 ${id} 已触发过提交。`);
      if (sameDetail(id) && (closedDetail() || outcomeStatus(id))) return { clicked: false, skipped: true };
      const dialog = replyDialog();
      const button = dialog && control(/^提交$/, dialog);
      if (!(sameDetail(id) && pendingDetail() && replies() && button &&
          selected(selectField(dialog, resultField, flow.result), flow.result) &&
          selected(selectField(dialog, reasonField, flow.reason), flow.reason) &&
          all("textarea", dialog).some(node => visible(node) && node.value === flow.remark))) {
        return { clicked: false };
      }
      attempt = { token, prior: new Set([...notices(success), ...notices(failure)]) };
      openControl(button);
      return { clicked: true };
    },
    outcome({ id, token }) {
      if (attempt?.token === token) {
        const rejected = notices(failure).find(node => !attempt.prior.has(node));
        if (rejected) return { status: "failed", reason: (rejected.innerText ?? rejected.textContent).trim() };
        if (notices(success).some(node => !attempt.prior.has(node))) return { status: "success" };
      }
      return outcomeStatus(id) ? { status: "success" } : null;
    },
    backToList() {
      const link = control(/^工单列表$/);
      if (link) openControl(link);
      return Boolean(link);
    }
  };

  function outcomeStatus(id) {
    const row = location.pathname === flow.listPath && listTable()?.records.find(entry => entry.id === id);
    if (row?.substatus && row.substatus !== flow.pending) return true;
    return sameDetail(id) && !pendingDetail() && !replyDialog() &&
      textNodes(/^(?:平台核实中|待平台(?:处理|核实)|已回复|已关闭|已完成|已处理|处理完成)$/).length > 0;
  }

  chrome.runtime.onMessage.addListener((message, sender, respond) => {
    if (sender.id !== chrome.runtime.id || message?.type !== "WORKBENCH_PICKUP_PAGE" || !Object.hasOwn(commands, message?.pageCommand)) return false;
    Promise.resolve().then(() => commands[message.pageCommand](message)).then(
      value => respond({ ok: true, value }),
      error => respond({ ok: false, error: error.message })
    );
    return true;
  });
})();
