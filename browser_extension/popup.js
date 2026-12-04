(() => {
  'use strict';

  const API_BASE = 'http://127.0.0.1:18769';
  const WEB_BASE = 'http://127.0.0.1:5173/';
  const NATIVE_HOST = 'com.mingyue.workbench.control';
  const THEME_KEY = 'mingyue.theme.v1';
  const DEFAULT_THEME = {
    preset: 'celadon-soft',
    brightness: 98,
    warmth: 10,
    ornamentOpacity: 85,
  };

  const versionLine = document.getElementById('version-line');
  const healthBadge = document.getElementById('health-badge');
  const dotWeb = document.getElementById('dot-web');
  const dotApi = document.getElementById('dot-api');
  const textWeb = document.getElementById('text-web');
  const textApi = document.getElementById('text-api');
  const openBtn = document.getElementById('workbench-open');
  const restartBtn = document.getElementById('workbench-restart');
  const actionStatus = document.getElementById('action-status');

  const presetBtns = [...document.querySelectorAll('.preset-btn')];
  const rangeBrightness = document.getElementById('range-brightness');
  const rangeWarmth = document.getElementById('range-warmth');
  const rangeOrnament = document.getElementById('range-ornament');
  const valBrightness = document.getElementById('val-brightness');
  const valWarmth = document.getElementById('val-warmth');
  const valOrnament = document.getElementById('val-ornament');
  const resetThemeBtn = document.getElementById('theme-reset');

  const extVersion = chrome.runtime.getManifest?.()?.version || '0.28.10';
  let currentTheme = { ...DEFAULT_THEME };
  let busyRestart = false;

  function setStatus(text, tone = '') {
    actionStatus.textContent = text;
    actionStatus.className = 'status-line' + (tone ? ' ' + tone : '');
  }

  async function probePorts() {
    let apiOk = false;
    let webOk = false;
    let wbVersion = '';

    await Promise.all([
      fetch(`${API_BASE}/api/health`, { cache: 'no-store', signal: AbortSignal.timeout(2200) })
        .then(async (r) => {
          if (r.ok) {
            const info = await r.json();
            apiOk = Boolean(info?.ok);
            wbVersion = info?.version || '';
          }
        })
        .catch(() => {}),
      fetch(`${WEB_BASE}api/health`, { cache: 'no-store', signal: AbortSignal.timeout(2500) })
        .then((r) => {
          webOk = r.ok;
        })
        .catch(() => {}),
    ]);

    dotWeb.className = 'dot ' + (webOk ? 'ok' : 'err');
    textWeb.textContent = webOk ? '在线' : '未启动';
    dotApi.className = 'dot ' + (apiOk ? 'ok' : 'err');
    textApi.textContent = apiOk ? '在线' : '未启动';

    if (apiOk && webOk) {
      healthBadge.textContent = '运行正常';
      healthBadge.className = 'health-badge online';
    } else if (apiOk || webOk) {
      healthBadge.textContent = '部分异常';
      healthBadge.className = 'health-badge offline';
    } else {
      healthBadge.textContent = '端口未开';
      healthBadge.className = 'health-badge offline';
    }

    versionLine.textContent = wbVersion
      ? `工作台 v${wbVersion} · 扩展 v${extVersion}`
      : `工作台离线 · 扩展 v${extVersion}`;

    return { apiOk, webOk, wbVersion };
  }

  async function openWorkbench() {
    openBtn.disabled = true;
    try {
      const context = await chrome.runtime.sendMessage({ type: 'WORKBENCH_CONTEXT' }).catch(() => ({}));
      const existing = await chrome.tabs.query({ url: ['http://127.0.0.1:5173/*'] });
      if (existing?.length && existing[0]?.id) {
        await chrome.tabs.update(existing[0].id, { active: true });
        if (existing[0].windowId) {
          await chrome.windows.update(existing[0].windowId, { focused: true }).catch(() => {});
        }
        window.close();
        return;
      }
      const url = new URL(WEB_BASE);
      for (const key of ['client_id', 'browser', 'mall_id', 'store_name']) {
        if (context?.[key]) url.searchParams.set(key, context[key]);
      }
      await chrome.tabs.create({ url: url.toString(), active: true });
      window.close();
    } catch (err) {
      setStatus('打开失败：' + String(err?.message || err), 'err');
    } finally {
      openBtn.disabled = false;
    }
  }

  function sendNative(payload) {
    return new Promise((resolve, reject) => {
      if (typeof chrome.runtime?.sendNativeMessage !== 'function') {
        reject(new Error('当前浏览器不支持原生重启通道'));
        return;
      }
      chrome.runtime.sendNativeMessage(NATIVE_HOST, payload, (response) => {
        const lastErr = chrome.runtime.lastError;
        if (lastErr) {
          reject(new Error(lastErr.message || '原生重启通道未响应'));
          return;
        }
        resolve(response || {});
      });
    });
  }

  async function waitForRecovery(timeoutMs = 30000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 1200));
      const st = await probePorts();
      if (st.apiOk && st.webOk) return true;
    }
    return false;
  }

  async function forceRestartWorkbench() {
    if (busyRestart) return;
    busyRestart = true;
    restartBtn.disabled = true;
    openBtn.disabled = true;
    setStatus('正在强制重启本地 5173 与 18769 服务，请稍候…');

    let restarted = false;
    let nativeErr = '';
    try {
      const res = await sendNative({ action: 'force_restart' });
      if (res?.ok) {
        restarted = true;
        await probePorts();
        setStatus(res.message || '明月工作台已强制重启并恢复在线', 'ok');
      } else if (res?.backend_online || res?.frontend_online) {
        setStatus('正在等待端口就绪…');
        restarted = await waitForRecovery(20000);
        if (restarted) setStatus('明月工作台已强制重启并恢复在线', 'ok');
      } else {
        nativeErr = res?.error || '原生重启通道未返回成功状态';
      }
    } catch (err) {
      nativeErr = String(err?.message || err);
    }

    if (!restarted) {
      // Fallback: if 18769 backend is reachable, ask backend to spawn force-restart
      try {
        const resp = await fetch(`${API_BASE}/api/bridge/force-restart`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: '{}',
          signal: AbortSignal.timeout(5000),
        });
        if (resp.ok) {
          setStatus('已通过本地服务发起强制重启，正在等待端口恢复…');
          restarted = await waitForRecovery(28000);
          if (restarted) {
            setStatus('明月工作台已强制重启并恢复在线', 'ok');
          } else {
            setStatus('重启已触发但等待超时，请稍候几秒再点击打开', 'err');
          }
        } else {
          throw new Error(`HTTP ${resp.status}`);
        }
      } catch {
        setStatus(
          nativeErr
            ? `强制重启失败（${nativeErr}）。请重新加载扩展或双击目录内「重启工作台.vbs」。`
            : '本地端口未响应且原生重启通道未连接，请双击工作台目录内「重启工作台.vbs」。',
          'err',
        );
      }
    }

    // Refresh any already-open workbench tabs once recovered
    if (restarted) {
      try {
        const tabs = await chrome.tabs.query({ url: ['http://127.0.0.1:5173/*'] });
        for (const tab of tabs) {
          if (tab?.id) chrome.tabs.reload(tab.id).catch(() => {});
        }
      } catch {}
    }

    busyRestart = false;
    restartBtn.disabled = false;
    openBtn.disabled = false;
  }

  function renderThemeUI(theme) {
    currentTheme = { ...DEFAULT_THEME, ...theme };
    for (const btn of presetBtns) {
      btn.classList.toggle('active', btn.dataset.preset === currentTheme.preset);
    }
    rangeBrightness.value = String(currentTheme.brightness);
    rangeWarmth.value = String(currentTheme.warmth);
    rangeOrnament.value = String(currentTheme.ornamentOpacity);
    valBrightness.textContent = `${currentTheme.brightness}%`;
    valWarmth.textContent = `${currentTheme.warmth}%`;
    valOrnament.textContent = `${currentTheme.ornamentOpacity}%`;
  }

  async function saveTheme(patch) {
    const next = { ...currentTheme, ...patch };
    renderThemeUI(next);
    try {
      await chrome.storage.local.set({ [THEME_KEY]: next });
    } catch {}
  }

  async function loadTheme() {
    try {
      const saved = (await chrome.storage.local.get(THEME_KEY))[THEME_KEY];
      renderThemeUI(saved || DEFAULT_THEME);
    } catch {
      renderThemeUI(DEFAULT_THEME);
    }
  }

  openBtn.addEventListener('click', () => void openWorkbench());
  restartBtn.addEventListener('click', () => void forceRestartWorkbench());

  for (const btn of presetBtns) {
    btn.addEventListener('click', () => {
      const preset = btn.dataset.preset;
      const defaultsForPreset =
        preset === 'ink-night'
          ? { preset, brightness: 100, warmth: 4 }
          : preset === 'parchment-warm'
            ? { preset, brightness: 96, warmth: 24 }
            : preset === 'moon-ivory'
              ? { preset, brightness: 100, warmth: 4 }
              : { preset, brightness: 98, warmth: 10 };
      void saveTheme(defaultsForPreset);
    });
  }

  rangeBrightness.addEventListener('input', () => {
    void saveTheme({ brightness: Number(rangeBrightness.value) });
  });
  rangeWarmth.addEventListener('input', () => {
    void saveTheme({ warmth: Number(rangeWarmth.value) });
  });
  rangeOrnament.addEventListener('input', () => {
    void saveTheme({ ornamentOpacity: Number(rangeOrnament.value) });
  });
  resetThemeBtn.addEventListener('click', () => {
    void saveTheme(DEFAULT_THEME);
  });

  void loadTheme();
  void probePorts();
})();
