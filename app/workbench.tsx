'use client';
import {batchSearchHint, batchSearchPlaceholder, handleBatchSearchPaste, matchesBatchSearch, parseBatchSearchQuery, skuSearchFields} from './batch-search';
import { useState, useEffect, useLayoutEffect, useCallback, useMemo, useRef, type CSSProperties, type ReactNode } from 'react';
import {
  PackageCheck,
  Settings2,
  Upload,
  ArrowUpRight,
  AlertCircle,
  Layers,
  ListChecks,
  PanelLeftClose,
  PanelLeftOpen,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import Catalog from './catalog';
import Traffic from './traffic';
import Collector from './collector';
import Patrol, {type PatrolGuideActions, type PatrolGuideEntry, type PatrolSummary} from './patrol';
import ImageStudio from './image-studio';
import ImageStamp from './image-stamp';
import FileTools from './file-tools';
import MoreTools from './more-tools';
import Qualification from './qualification';
import TrafficDashboard from './traffic-dashboard';
import PriceReview from './price-review';
import Delisting from './delisting';
import FeatureCenter from './feature-center';
import ProductStatus from './product-status';
import ProductTracking from './product-tracking';
import TrafficAccelerator from './traffic-accelerator';
import SilentCollectorBar from './silent-collector-bar';
import CollectorProgress, {FullCollectionButton, fullCollectionTask, useCollectorControl} from './collector-progress';
import MingyueSnowfall, {type SnowDensity} from './mingyue-snowfall';
import MingyueScenery from './mingyue-scenery';
import {RabbitGuide, RabbitStage, useMingyueDialog} from './mingyue-rabbit';
import { WorkbenchModeProvider, useWorkbenchMode } from './workbench-mode';
import {BatchSelectionTools, useBatchSelection} from './batch-selection';
import { sections, tools as nav, sectionForTab } from './workbench-navigation';
import { applyMingyueTheme, loadSavedMingyueTheme, transitionMingyueTheme, type MingyuePresetId } from './mingyue-theme-sync';
import { MingyueToaster, mingyueToast } from './mingyue-motion';
import { ProductImageLightbox } from './product-image-preview';
import { loadMingyueSoundEnabled, playMingyueSound, setMingyueSoundEnabled } from './mingyue-sound';
import workbenchRelease from '../workbench-release.json';
type Row = Record<string, any>;
const SNOW_DENSITY_KEY = 'mingyue.snow.density.v1';
const HEARTBEAT_EXPIRY_MS = 120_000;
type ShopClient = {
  client_id: string;
  mall_id?: string;
  store_name?: string;
  browser?: string;
  at?: string;
  version?: string;
  auto_state?: {auth_paused?: boolean};
};
type StoredShop = {mall_id: string; name: string; captured?: string};
type SelectedShop = {kind: 'client'; client_id: string; mall_id: string; store_name: string; browser?: string}
  | {kind: 'stored'; mall_id: string; store_name: string}
  | {kind: 'all'};
type ShopContext = Omit<ShopClient, 'client_id'> & {client_id?: string};

function WorkspaceStoreRow({mall, clientId, shopSwitcher, children}: {
  mall: string;
  clientId: string;
  shopSwitcher: ReactNode;
  children: ReactNode;
}) {
  const control = useCollectorControl();
  const [detailsMall, setDetailsMall] = useState('');
  const task = fullCollectionTask(control?.commands || [], mall);
  const expanded = Boolean(task && detailsMall === mall);

  return <>
    <div className="workspace-store-row">
      {children}
      <div className="workspace-store-actions">
        <FullCollectionButton mall={mall} clientId={clientId}/>
        {task && <Button type="button" variant="outline" size="sm"
          aria-expanded={expanded} aria-controls="workspace-collection-progress"
          onClick={() => setDetailsMall(expanded ? '' : mall)}>
          {expanded ? '收起采集进度' : '查看采集进度'}
        </Button>}
        {shopSwitcher}
      </div>
    </div>
    {task && <div id="workspace-collection-progress" hidden={!expanded}>
      {expanded && <CollectorProgress key={task.id} task={task}/>}
    </div>}
  </>;
}

const heartbeatLabels = {
  online: '店铺已连接 · 心跳正常',
  paused: '账号已掉线 · 已暂停',
  offline: '未连接店铺 · 无心跳',
};
function heartbeatStatus(client: ShopContext | undefined, now: number): keyof typeof heartbeatLabels {
  if (client?.auto_state?.auth_paused) return 'paused';
  return now - Date.parse(client?.at || '') <= HEARTBEAT_EXPIRY_MS ? 'online' : 'offline';
}
function currentBrowser() {
  const agent = navigator.userAgent;
  if (/Edg\//.test(agent)) return 'Edge';
  if (/OPR\//.test(agent)) return 'Opera';
  if (/Firefox\//.test(agent)) return 'Firefox';
  if (/Chrome\//.test(agent)) return 'Chrome';
  return /Safari\//.test(agent) ? 'Safari' : '';
}
const sectionIcons = { patrol: ListChecks, maintenance: Settings2, launch: PackageCheck };
const fields: Record<string, string> = {
  date: '日期',
  product_id: '商品ID',
  title: '商品标题',
  category: '品类',
  impressions: '曝光次数',
  clicks: '点击次数',
  orders: '订单数',
  units: '销售件数',
  settlement: '结算收入',
  goods_cost: '商品成本合计',
  fulfillment: '履约成本合计',
  ads: '广告费',
  refund_loss: '退款损失',
  other_cost: '其他成本合计',
};
const fmt = (v: any, d = 0) =>
  v == null
    ? '—'
    : Number(v).toLocaleString('zh-CN', { maximumFractionDigits: d });
const today = () => new Date().toLocaleDateString('sv-SE');
async function api(path: string, body?: any): Promise<Row> {
  const request = () =>
    fetch(
      '/api/' + path,
      body
        ? {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'X-Workbench': 'local',
            },
            body: JSON.stringify(body),
          }
        : { cache: 'no-store', signal: AbortSignal.timeout(10000) },
    );
  let r: Response;
  try {
    r = await request();
    if (!body && (!r.ok || !r.headers.get('content-type')?.includes('application/json'))) {
      await new Promise((resolve) => setTimeout(resolve, 800));
      r = await request();
    }
  } catch {
    throw Error('本地数据服务暂时没有响应，正在自动重连');
  }
  const text = await r.text();
  let v: Row = {};
  if (text.trim()) {
    try {
      v = JSON.parse(text) as Row;
    } catch {
      throw Error(`本地数据服务返回格式异常（HTTP ${r.status}），正在自动重连`);
    }
  }
  if (!r.ok) throw Error(v.error || `本地数据服务暂时不可用（HTTP ${r.status}）`);
  if (!text.trim()) throw Error('本地数据服务返回了空内容，正在自动重连');
  return v;
}
function Select({ value, onChange, children, ...p }: any) {
  return (
    <select {...p} value={value} onChange={(e) => onChange(e.target.value)}>
      {children}
    </select>
  );
}
function Field({ name, children }: any) {
  return (
    <label className="field">
      <span>{name}</span>
      {children}
    </label>
  );
}
function Empty({ title, detail, children }: any) {
  return (
    <div className="empty">
      <Layers size={34} />
      <h3>{title}</h3>
      <p>{detail}</p>
      {children}
    </div>
  );
}
export default function Workbench() {
  return <WorkbenchModeProvider><WorkbenchContent /></WorkbenchModeProvider>;
}
function WorkbenchContent() {
  const {professional} = useWorkbenchMode();
  const [tab, updateTab] = useState('patrol'),
    [state, setState] = useState<Row | null>(null),
    [message, setMessage] = useState(''),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false);
  const [restarting, setRestarting] = useState(false);
  const [serverVersion, setServerVersion] = useState('');
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [studioOnline, setStudioOnline] = useState<boolean | null>(null);
  const [clockText, setClockText] = useState('');
  const [patrolSummary, setPatrolSummary] = useState<PatrolSummary | null>(null);
  const [guideOpen, setGuideOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [guideTarget, setGuideTarget] = useState<{mallId: string; entry: PatrolGuideEntry} | null>(null);
  const [trackingFocus, setTrackingFocus] = useState<{mall: string; spu: string} | null>(null);
  const consumeTrackingFocus = useCallback(() => setTrackingFocus(null), []);
  const patrolGuide = useRef<PatrolGuideActions>(null);
  const sectionNavRef = useRef<HTMLElement>(null);
  const toolNavRef = useRef<HTMLElement>(null);
  const [sectionPill, setSectionPill] = useState({ top: 0, height: 0 });
  const [toolPill, setToolPill] = useState({ top: 0, height: 0, visible: false });
  const setTab = useCallback((next: string) => {
    updateTab(next);
    setMessage('');
    try { window.scrollTo(0, 0); } catch {}
  }, []);
  const sectionId = sectionForTab(tab);
  const currentSection = sections.find(section => section.id === sectionId)!;
  const currentTool = nav.find(tool => tool.id === tab);
  const isStudioPage = tab === 'images';
  useEffect(() => {
    applyMingyueTheme(loadSavedMingyueTheme());
    const onThemeMessage = (event: MessageEvent) => {
      if (event.source !== window || event.origin !== window.location.origin) return;
      const data = event.data;
      if (data?.source === 'temu-workbench-extension' && data?.event === 'MINGYUE_THEME_SYNC' && data.theme) {
        applyMingyueTheme(data.theme);
      }
    };
    window.addEventListener('message', onThemeMessage);
    return () => window.removeEventListener('message', onThemeMessage);
  }, []);
  useEffect(() => {
    try {
      const qTab = new URLSearchParams(window.location.search).get('tab');
      if (qTab && nav.some((item) => item.id === qTab)) {
        updateTab(qTab);
      }
    } catch {}
  }, []);
  useLayoutEffect(() => {
    const syncSection = () => {
      const box = sectionNavRef.current;
      const activeBtn = box?.querySelector<HTMLButtonElement>('button.active');
      if (activeBtn) {
        setSectionPill({ top: activeBtn.offsetTop, height: activeBtn.offsetHeight });
      }
    };
    const syncTool = () => {
      const box = toolNavRef.current;
      const activeBtn = box?.querySelector<HTMLButtonElement>('button[aria-current="page"]');
      setToolPill(previous => activeBtn
        ? { top: activeBtn.offsetTop, height: activeBtn.offsetHeight, visible: true }
        : previous.visible ? { ...previous, visible: false } : previous);
    };
    syncSection();
    syncTool();
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => { syncSection(); syncTool(); }) : null;
    if (ro && sectionNavRef.current) ro.observe(sectionNavRef.current);
    if (ro && toolNavRef.current) ro.observe(toolNavRef.current);
    return () => ro?.disconnect();
  }, [sectionId, tab, patrolSummary?.shopPending]);
  useEffect(() => {
    const updateClock = () => {
      try {
        setClockText(
          new Date().toLocaleTimeString('zh-CN', {
            timeZone: 'Asia/Shanghai',
            hour12: false,
            hour: '2-digit',
            minute: '2-digit',
          }),
        );
      } catch {}
    };
    updateClock();
    const timer = window.setInterval(updateClock, 15000);
    return () => window.clearInterval(timer);
  }, []);
  useEffect(() => {
    let active = true;
    const probeStudio = async () => {
      if (document.hidden) return;
      try {
        const res = await fetch('/api/image-studio/status', { cache: 'no-store', signal: AbortSignal.timeout(4000) });
        if (active && res.ok) {
          const val = (await res.json()) as Row;
          setStudioOnline(Boolean(val.online));
        }
      } catch {}
    };
    void probeStudio();
    const timer = window.setInterval(probeStudio, 20000);
    document.addEventListener('visibilitychange', probeStudio);
    return () => { active = false; window.clearInterval(timer); document.removeEventListener('visibilitychange', probeStudio); };
  }, []);
  useEffect(() => {
    let active = true;
    const check = async () => {
      if (document.hidden) return;
      try {
        const response = await fetch('/api/health', { cache: 'no-store' });
        const health = await response.json() as Row;
        if (active && response.ok) setServerVersion(health.version || '旧版（未标识版本）');
      } catch {}
    };
    void check();
    const timer = window.setInterval(check, 30000);
    document.addEventListener('visibilitychange', check);
    return () => { active = false; window.clearInterval(timer); document.removeEventListener('visibilitychange', check); };
  }, []);
  const [homeClient, setHomeClient] = useState<ShopClient | null>(null);
  const [clients, setClients] = useState<Record<string, ShopClient>>({});
  const [storedShops, setStoredShops] = useState<StoredShop[]>([]);
  const [selectedShop, setSelectedShop] = useState<SelectedShop | null>(null);
  const [shopSwitcherOpen, setShopSwitcherOpen] = useState(false);
  const [shopAnchor, setShopAnchor] = useState({top: 80, right: 16});
  const shopSwitcher = useMingyueDialog(shopSwitcherOpen);
  const shopSwitcherButton = useRef<HTMLButtonElement>(null);
  const [heartbeatNow, setHeartbeatNow] = useState(Date.now);
  const [moonlight, setMoonlight] = useState(false);
  const [snowDensity, setSnowDensity] = useState<SnowDensity>('medium');
  const [soundEnabled, setSoundEnabled] = useState(false);
  const shopNames = new Map(storedShops.map(shop => [shop.mall_id, shop.name]));
  const browserShops = Object.values(clients).filter(
    (client): client is ShopClient & {mall_id: string} => Boolean(client.mall_id),
  );
  for (const client of browserShops) {
    if (client.store_name && !shopNames.get(client.mall_id)) shopNames.set(client.mall_id, client.store_name);
  }
  const selectedClient = selectedShop?.kind === 'client' ? clients[selectedShop.client_id] : undefined;
  const selectedClientMatches = selectedShop?.kind === 'client' && selectedClient?.mall_id === selectedShop.mall_id;
  const selectedMall = selectedShop?.kind === 'all' ? '' : selectedShop?.mall_id || homeClient?.mall_id;
  const preferredContext = selectedShop ? (selectedClientMatches ? selectedClient : undefined) : homeClient;
  const onlineForSelectedMall = browserShops
    .filter(client => client.mall_id === selectedMall && heartbeatStatus(client, heartbeatNow) === 'online')
    .sort((a,b) => Date.parse(b.at || '') - Date.parse(a.at || ''))[0];
  const activeShopContext: ShopContext = selectedShop?.kind === 'all' ? {}
    : onlineForSelectedMall && heartbeatStatus(preferredContext || undefined, heartbeatNow) !== 'online'
      ? onlineForSelectedMall
      : preferredContext || {mall_id:selectedMall, store_name:shopNames.get(selectedMall || '') || selectedShop?.store_name, browser:'本地记录'};
  const scopeMall = activeShopContext.mall_id || '';
  const scopeClientId = activeShopContext.client_id || '';
  const storeName = activeShopContext.store_name || shopNames.get(scopeMall) || '';
  const scopeKey = JSON.stringify([scopeMall, scopeClientId]);
  const currentPatrol = patrolSummary?.mallId === scopeMall ? patrolSummary : null;
  const shopAlertCount = currentPatrol?.shopPending ?? 0;
  const browserMallIds = new Set(browserShops.map(client => client.mall_id));
  const localShops = storedShops.filter(shop => !browserMallIds.has(shop.mall_id));
  browserShops.sort((left, right) =>
    Number(heartbeatStatus(right, heartbeatNow) === 'online') - Number(heartbeatStatus(left, heartbeatNow) === 'online')
    || Number(right.client_id === homeClient?.client_id) - Number(left.client_id === homeClient?.client_id)
    || (right.at || '').localeCompare(left.at || ''),
  );
  function chooseShop(shop: SelectedShop | null) {
    setSelectedShop(shop);
    setTrackingFocus(null);
    setGuideTarget(null);
    setMessage('');
    setShopSwitcherOpen(false);
    const label = shop?.kind === 'all' ? '全部店铺汇总'
      : shop?.store_name || homeClient?.store_name || homeClient?.mall_id || '本浏览器店铺';
    mingyueToast({title: '已切换店铺', description: label, tone: 'celadon', seal: '店'});
  }
  function openTracking(mall: string, spu = '') {
    if (mall && mall !== scopeMall) {
      setSelectedShop({kind: 'stored', mall_id: mall, store_name: shopNames.get(mall) || mall});
      setGuideTarget(null);
    }
    setTrackingFocus(spu ? {mall, spu} : null);
    setTab('product-tracking');
  }
  function openShopSwitcher() {
    const anchor = shopSwitcherButton.current?.getBoundingClientRect();
    setShopAnchor({
      top: anchor ? Math.max(12, Math.min(anchor.bottom + 8, window.innerHeight - 240)) : 80,
      right: anchor ? Math.max(12, window.innerWidth - anchor.right) : 16,
    });
    setShopSwitcherOpen(true);
  }
  const browserShopOptions = browserShops.map(client => {
    const mallId = client.mall_id;
    const label = client.store_name || shopNames.get(mallId) || mallId;
    const home = client.client_id === homeClient?.client_id;
    const current = scopeClientId === client.client_id && scopeMall === mallId;
    const status = heartbeatStatus(client, heartbeatNow);
    const browser = client.browser || '浏览器';
    return {
      id: 'client:' + client.client_id, label, browser, status,
      detail: [browser, home && '本浏览器', current && '当前查看', heartbeatLabels[status]].filter(Boolean).join(' · '),
      home, current, select: () => chooseShop(home ? null : {
        kind: 'client', client_id: client.client_id, mall_id: mallId, store_name: label, browser,
      }),
    };
  });
  const localShopOptions = localShops.map(shop => {
    const current = scopeMall === shop.mall_id && !scopeClientId;
    const date = Date.parse(shop.captured || '');
    const captured = Number.isFinite(date) ? new Date(date).toLocaleDateString('zh-CN') : '';
    const label = shop.name || shop.mall_id;
    return {
      id: 'stored:' + shop.mall_id, label, captured, current,
      detail: ['本地记录', captured, current && '当前查看'].filter(Boolean).join(' · '),
      select: () => chooseShop({kind: 'stored', mall_id: shop.mall_id, store_name: label}),
    };
  });
  const otherShopCount = browserShopOptions.filter(shop => !shop.home).length + localShopOptions.length;
  useEffect(() => {
    setSoundEnabled(loadMingyueSoundEnabled());
    const syncSound = () => setSoundEnabled(loadMingyueSoundEnabled());
    window.addEventListener('storage', syncSound);
    return () => window.removeEventListener('storage', syncSound);
  }, []);
  useEffect(() => {
    try {
      const saved = localStorage.getItem(SNOW_DENSITY_KEY);
      if (saved === 'light' || saved === 'medium' || saved === 'calm') setSnowDensity(saved);
    } catch {}
  }, []);
  function chooseSnowDensity(next: SnowDensity, label: string) {
    setSnowDensity(next);
    try { localStorage.setItem(SNOW_DENSITY_KEY, next); } catch {}
    mingyueToast({title: label, tone: 'celadon', seal: '雪'});
  }
  function chooseTheme(preset: MingyuePresetId, label: string) {
    transitionMingyueTheme({...loadSavedMingyueTheme(), preset});
    mingyueToast({title: label, tone: 'celadon', seal: '月'});
    playMingyueSound('jade');
  }
  function chooseMoonlight(enabled: boolean) {
    setMoonlight(enabled);
    mingyueToast({title: enabled ? '朗月清辉' : '暖烛柔光', tone: 'gold', seal: '月'});
  }
  function chooseSound(enabled: boolean) {
    const saved = setMingyueSoundEnabled(enabled);
    setSoundEnabled(saved);
    if (enabled && saved) playMingyueSound('jade');
    mingyueToast({
      title: saved !== enabled ? '微音效设置未能保存' : saved ? '已开启东方微音效' : '已关闭东方微音效',
      tone: 'celadon', seal: '音',
    });
  }
  function openCollectorSettings() {
    setSettingsOpen(true);
  }
  async function restartWorkbench() {
    if (
      restarting ||
      !window.confirm(
        '确定重启工作台？请先保存未保存的设置，并停止正在运行的采集、生图等任务。重启会短暂断开本地服务并刷新页面，不会清除已保存的数据，也不会重启 Chrome 扩展。',
      )
    )
      return;
    setRestarting(true);
    setError('');
    setMessage('正在重启工作台，请勿重复点击…');
    try {
      const response = await fetch('/api/workbench/restart', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Workbench': 'local' },
        body: JSON.stringify({ confirm: 'restart-workbench' }),
        signal: AbortSignal.timeout(10000),
      });
      if (response.status === 404)
        throw Error(
          '旧服务尚未支持重启按钮。首次请双击工作台文件夹内“重启工作台.vbs”，之后即可使用此按钮。',
        );
      if (!response.ok) throw Error('重启请求未成功，请稍后再试');
      const before = (await response.json()) as Row;
      const deadline = Date.now() + 90000;
      while (Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 1500));
        try {
          const r = await fetch('/api/health', {
            cache: 'no-store',
            signal: AbortSignal.timeout(2500),
          });
          const health = (await r.json()) as Row;
          if (
            r.ok &&
            health.ok &&
            health.instance_id &&
            health.instance_id !== before.instance_id
          ) {
            window.location.reload();
            return;
          }
        } catch {}
      }
      throw Error(
        '90 秒内未确认服务重启完成。请使用“重启工作台.vbs”恢复；不要连续重复点击。',
      );
    } catch (e: any) {
      setMessage('');
      setError(e.message);
    } finally {
      setRestarting(false);
    }
  }
  const [filters, setFilters] = useState({
      shop: '',
      site: '',
      currency: '',
      level: '',
      start: '',
      end: '',
    }),
    [search, setSearch] = useState('');
  const [source, setSource] = useState({ name: '', text: '' }),
    [preview, setPreview] = useState<Row | null>(null),
    [mapping, setMapping] = useState<Record<string, string>>({}),
    [checked, setChecked] = useState<Row | null>(null);
  const [context, setContext] = useState({
    shop: '',
    site: '',
    currency: '',
    level: 'SKU',
    date: '',
  });
  const [review, setReview] = useState<Row>({
    title: '',
    product_id: '',
    shop: '',
    site: '',
    date: today(),
    action: '主图测试',
    notes: '',
    followup: '',
  });
  const [ruleDraft, setRuleDraft] = useState<Row>({
    min_impressions: 1000,
    min_clicks: 30,
    ctr: 1,
    order_ratio: 2,
  });
  const stateRequest = useRef(0);
  const load = useCallback(async () => {
    const request = ++stateRequest.current;
    const s = await api('state?' + new URLSearchParams(filters));
    if (request !== stateRequest.current) return;
    setState(s);
    setError('');
  }, [filters]);
  useEffect(() => {
    load().catch((e) => setError('本地数据服务未连接：' + e.message));
    const tick = () => {
      if (!document.hidden) {
        load().catch((e) => setError('本地数据服务未连接：' + e.message));
      }
    };
    const timer = setInterval(tick, 15000);
    document.addEventListener('visibilitychange', tick);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', tick);
    };
  }, [load]);
  useEffect(() => {
    const browser = currentBrowser();
    const storageKey = 'workbench.browser.context.v1';
    const q = new URLSearchParams(window.location.search);
    const queryBrowser = q.get('browser') || '';
    const fromQuery = q.get('client_id') && (!queryBrowser || queryBrowser === browser)
      ? { client_id: q.get('client_id')!, browser: queryBrowser || browser, mall_id: q.get('mall_id') || '', store_name: q.get('store_name') || '' }
      : null;
    let saved: ShopClient | null = null;
    try { saved = JSON.parse(localStorage.getItem(storageKey) || 'null') as ShopClient | null; } catch {}
    const sameBrowserSaved = saved?.browser === browser ? saved : null;
    let fallback = fromQuery || sameBrowserSaved;
    if (fromQuery && sameBrowserSaved?.client_id === fromQuery.client_id) {
      fallback = { ...fromQuery, mall_id: fromQuery.mall_id || sameBrowserSaved.mall_id, store_name: fromQuery.store_name || (fromQuery.mall_id === sameBrowserSaved.mall_id ? sameBrowserSaved.store_name : '') };
    }
    let client = String(fallback?.client_id || '');
    if (fallback) setHomeClient(fallback);
    let pending: AbortController | undefined;
    async function pollControl(signal: AbortSignal) {
      const response = await fetch('/api/collector/control', {signal, cache: 'no-store'});
      if (!response.ok) return;
      const control = await response.json() as {clients?: Record<string, ShopClient>};
      if (signal.aborted) return;
      const connected = control.clients || {};
      const now = Date.now();
      setClients(connected);
      setHeartbeatNow(now);
      let live = client ? connected[client] : undefined;
      if (live?.browser && live.browser !== browser) live = undefined;
      // A paused binding still owns this shop. Only a unique, fresh client
      // from the current browser can replace a stale or missing binding.
      if (heartbeatStatus(live, now) === 'offline') {
        const candidates = Object.values(connected)
          .filter(item => item.client_id && item.browser === browser && heartbeatStatus(item, now) === 'online' &&
            (!fallback?.mall_id || item.mall_id === fallback.mall_id));
        if (candidates.length === 1) live = candidates[0];
      }
      if (!live) return;
      if (live.mall_id && !live.store_name && fallback?.mall_id === live.mall_id) {
        live = {...live, store_name:fallback.store_name};
      }
      client = live.client_id;
      fallback = live;
      setHomeClient(live);
      try {
        localStorage.setItem(storageKey, JSON.stringify({client_id: client, browser, mall_id: live.mall_id, store_name: live.store_name}));
      } catch {}
    }
    async function pollStoredShops(signal: AbortSignal) {
      const response = await fetch('/api/collector/state?mall_id=__none__&dataset=shops', {signal, cache: 'no-store'});
      if (!response.ok) return;
      const data = await response.json() as {shops?: StoredShop[]};
      if (!signal.aborted) setStoredShops(data.shops || []);
    }
    const poll = async () => {
      if (document.hidden || pending) return;
      const request = new AbortController();
      pending = request;
      const timeout = window.setTimeout(() => request.abort(), 10_000);
      try {
        await Promise.allSettled([pollControl(request.signal), pollStoredShops(request.signal)]);
      } finally {
        window.clearTimeout(timeout);
        pending = undefined;
      }
    };
    const updateClock = () => { if (!document.hidden) setHeartbeatNow(Date.now()); };
    const onVisibility = () => { updateClock(); void poll(); };
    onVisibility();
    const pollTimer = window.setInterval(poll, 15_000);
    const clockTimer = window.setInterval(updateClock, 10_000);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      pending?.abort();
      window.clearInterval(pollTimer);
      window.clearInterval(clockTimer);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, []);
  useEffect(() => {
    setFilters((value) => ({
      ...value,
      shop: storeName,
    }));
  }, [scopeMall, storeName]);
  useEffect(() => {
    if (state?.rules) setRuleDraft(state.rules);
  }, [state?.rules]);
  useEffect(() => {
    const registry = (
      document as Document & {
        modelContext?: {
          registerTool: (tool: any, options: any) => void | Promise<void>;
        };
      }
    ).modelContext;
    if (!registry?.registerTool) return;
    const life = new AbortController();
    try {
      Promise.resolve(
        registry.registerTool(
          {
            name: 'read_operations_state',
            title: '读取本地经营复盘',
            description:
              '只读返回当前筛选范围内已导入的商品诊断、日期覆盖和观察线，不采集商家后台。',
            inputSchema: {
              type: 'object',
              properties: {},
              additionalProperties: false,
            },
            annotations: { readOnlyHint: true, untrustedContentHint: true },
            execute: async (input: unknown) => {
              if (
                !input ||
                typeof input !== 'object' ||
                Object.keys(input).length
              )
                throw Error('不接受额外参数');
              const r = await api('state?' + new URLSearchParams(filters));
              return {
                products: r.products,
                coverage: r.coverage,
                rules: r.rules,
              };
            },
          },
          { signal: life.signal },
        ),
      ).catch(() => {});
    } catch {}
    return () => life.abort();
  }, [filters]);
  async function act(fn: () => Promise<void>) {
    setBusy(true);
    setError('');
    setMessage('');
    try {
      await fn();
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  async function save(kind: string, payload: Row, id?: string) {
    await api('entry', { kind, payload, id });
    setMessage('已保存到本机');
    await load();
  }
  const entries = (kind: string) =>
    (state?.entries || []).filter((r: Row) => r.kind === kind);
  const products: Row[] = state?.products || [],
    scopes: Row[] = state?.scopes || [];
  const spuTitles = useMemo(() => {
    const titles = new Map<string, string>();
    if (scopeMall && storeName) {
      for (const row of state?.products || []) {
        if (row.level === 'SPU' && row.shop === storeName && row.product_id && row.title) {
          titles.set(String(row.product_id), String(row.title));
        }
      }
    }
    return titles;
  }, [state?.products, scopeMall, storeName]);
  const csvQuery = parseBatchSearchQuery(search);
  const shown = products.filter(r => matchesBatchSearch(csvQuery, [
    r.title, r.product_id, r.spuId, r.skc, r.sku, ...(r.skcIds || []), ...skuSearchFields(r),
  ]));
  const csvSelection = useBatchSelection<Row>(shown, JSON.stringify([scopeMall, filters, search]), r=>[r.shop,r.site,r.currency,r.level,r.product_id].join('|'));
  const currencies = [...new Set(products.map((r) => r.currency))],
    levels = [...new Set(products.map((r) => r.level))];
  const total = (k: string) =>
    products.length && products.every((r) => r[k] != null)
      ? products.reduce((s, r) => s + r[k], 0)
      : null;
  const stats = [
    ['已导入商品', products.length || null, '按店铺、站点与层级区分'],
    [
      '订单数',
      levels.length > 1 ? null : total('orders'),
      levels.length > 1 ? '混合 SKU / SPU，不相加' : '当前已导入范围',
    ],
    [
      '结算收入',
      currencies.length > 1 || levels.length > 1 ? null : total('settlement'),
      currencies.length === 1 ? currencies[0] : '不同币种不相加',
    ],
    [
      '贡献结余',
      currencies.length > 1 || levels.length > 1 ? null : total('contribution'),
      '收入减已填成本，非财务净利润',
    ],
  ];
  const formInput = (
    obj: Row,
    set: (v: Row) => void,
    key: string,
    label: string,
    type = 'text',
  ) => (
    <Field name={label} key={key}>
      <Input
        type={type}
        value={obj[key] || ''}
        onChange={(e) => set({ ...obj, [key]: e.target.value })}
      />
    </Field>
  );
  async function readFile(file?: File) {
    if (!file) return;
    await act(async () => {
      const bytes = await file.arrayBuffer();
      let text = new TextDecoder('utf-8').decode(bytes);
      if (text.includes('\ufffd'))
        text = new TextDecoder('gb18030').decode(bytes);
      setSource({ name: file.name, text });
      const p = await api('preview', { text });
      setPreview(p);
      setMapping(p.mapping);
      setChecked(null);
    });
  }
  const heartbeat = heartbeatStatus(activeShopContext, heartbeatNow);
  const authPaused = heartbeat === 'paused';
  const heartbeatAt = Date.parse(activeShopContext.at || '');
  const heartbeatAge = heartbeatNow - heartbeatAt;
  const heartbeatTime = Number.isFinite(heartbeatAt)
    ? new Date(heartbeatAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })
    : '';
  const heartbeatTitle = authPaused
    ? '检测到 Temu 登录失效，请重新登录商家后台'
    : heartbeat === 'online'
      ? `已收到浏览器助手心跳 · 最近 ${heartbeatTime}（${Math.max(0, Math.floor(heartbeatAge / 1000))} 秒前）${activeShopContext.version ? ` · ${activeShopContext.version}` : ''}`
      : `超过 120 秒未收到浏览器助手心跳，请确认 Temu 商家后台已打开且扩展正常运行${heartbeatTime ? ` · 上次 ${heartbeatTime}` : ''}`;
  const displayShop = selectedShop?.kind === 'all' ? '全部店铺汇总' : storeName || scopeMall || '等待识别店铺';
  const collectorBar = scopeClientId && scopeMall && heartbeat !== 'offline' ? <SilentCollectorBar
    key={scopeKey} mallId={scopeMall} storeName={storeName} clientId={scopeClientId}
  /> : null;
  const showInlineCollector = professional && !settingsOpen &&
    !['patrol', 'product-tracking', 'product-status', 'product-sync', 'analysis'].includes(tab);
  return (
    <>
      <div className="mingyue-eyecare-lift" aria-hidden="true" />
      <div className="mingyue-eyecare-veil" aria-hidden="true" />
      <div className="mingyue-eyecare-warm" aria-hidden="true" />
      <div className="ambient-backdrop" aria-hidden="true">
        <div className="ambient-custom-bg" />
        <div className="ambient-orb" />
        <img
          src="/assets/mingyue/bg-snow-landscape.webp"
          alt=""
          className="ambient-snow-landscape"
          decoding="async"
        />
        <MingyueScenery paused={isStudioPage} />
        <MingyueSnowfall paused={isStudioPage} density={snowDensity} />
      </div>
      <div className="mingyue-feedback-layer">
        <RabbitGuide open={guideOpen} onOpenChange={setGuideOpen} summary={currentPatrol}
          storeName={storeName || scopeMall} authPaused={authPaused} moonlight={moonlight} density={snowDensity}
          soundEnabled={soundEnabled} onSound={chooseSound}
          version={workbenchRelease.version} shopOptions={[...browserShopOptions, ...localShopOptions]} onShopSwitcher={openShopSwitcher}
          onSettings={openCollectorSettings} onNavigate={setTab} onLocate={entry => {
            setGuideTarget({mallId: scopeMall, entry: {...entry}});
            setTab('patrol');
          }}
          onTheme={chooseTheme}
          onDensity={chooseSnowDensity} onMoonlight={chooseMoonlight}
          onCollect={() => patrolGuide.current?.collect() ?? Promise.resolve('巡店正在加载，请稍后重试。')}
          onRefresh={async () => {
            const [workbench, patrol] = await Promise.allSettled([load(), patrolGuide.current?.refresh()]);
            const workbenchMessage = workbench.status === 'fulfilled' ? '全站数据已刷新。' : '全站数据刷新失败。';
            const patrolMessage = patrol.status === 'fulfilled' ? patrol.value || '' : '巡店预警刷新失败。';
            return workbenchMessage + patrolMessage;
          }}
          onRestart={() => { if (!busy) void restartWorkbench(); }} />
        <MingyueToaster />
        <ProductImageLightbox />
      </div>
      <div
        className={
          'shell ' +
          (professional ? 'workbench-professional' : 'workbench-simple') +
          (sidebarCollapsed ? ' sidebar-collapsed' : '')
        }
      >
        <aside className="sidebar">
          <div className="brand">
            <span className="brandmark cinnabar-seal" aria-hidden="true">月</span>
            <strong>明月工作台</strong>
          </div>
          <div className="navcaption">工作板块</div>
          <nav className="section-navigation" aria-label="工作板块" ref={sectionNavRef}>
            <span
              className="nav-glide-pill"
              aria-hidden="true"
              style={{
                transform: `translateY(${sectionPill.top}px)`,
                height: sectionPill.height || undefined,
                opacity: sectionPill.height ? 1 : 0,
              }}
            />
            {sections.map(section => {
              const Icon = sectionIcons[section.id];
              return <button key={section.id} aria-label={section.title} aria-current={sectionId === section.id ? 'page' : undefined} className={sectionId === section.id ? 'active' : ''} onClick={() => setTab(section.first)}>
                <Icon size={20}/>
                <span style={{flex: 1, minWidth: 0}}><strong>{section.title}</strong><small>{section.detail}</small></span>
                {section.id === 'patrol' && shopAlertCount > 0 && (
                  <span className="sidebar-badge-dot" aria-hidden="true">{shopAlertCount}</span>
                )}
              </button>;
            })}
          </nav>
          <div className="navcaption tool-caption">{currentSection.title}工具</div>
          <nav className="tool-navigation" aria-label="板块工具" ref={toolNavRef}>
            <span
              className="tool-glide-pill"
              aria-hidden="true"
              style={{
                transform: `translateY(${toolPill.top}px)`,
                height: toolPill.height || undefined,
                opacity: toolPill.visible ? 1 : 0,
              }}
            />
            {nav.filter(tool=>tool.section===sectionId && !('extra' in tool)).map(({id, title}) => (
              <button
                key={`${sectionId}:${id}`}
                className={tab === id ? 'active' : ''}
                aria-current={tab === id ? 'page' : undefined}
                onClick={() => setTab(id)}
              >
                {title}
              </button>
            ))}
          </nav>
          <RabbitStage open={guideOpen} onOpen={() => setGuideOpen(true)} moonlight={moonlight}
            summary={currentPatrol} authPaused={authPaused} />
          <div className="sidebottom">
            <div className="sidebottom-row">
              <span className="sidebottom-status">
                <span className={'connection ' + (state ? 'connected' : '')} />
                {state ? '本地服务已连接' : '等待本地数据服务'}
              </span>
              {clockText && <span className="sidebottom-clock">{clockText}</span>}
            </div>
            <button
              type="button"
              className="sidebottom-studio"
              onClick={() => setTab('images')}
              title="点击直达上新工作台画布"
            >
              <span>
                <span className={'mini-dot ' + (studioOnline ? 'online' : '')} />
                上新工作台 · 18030
              </span>
              <strong>{studioOnline ? '在线' : studioOnline === false ? '离线' : '…'}</strong>
            </button>
          </div>
        </aside>
        <main className={isStudioPage ? 'is-studio-page' : tab === 'patrol' ? 'is-patrol-page' : ''}>
          <header>
            <div className="header-left">
              <button
                type="button"
                className="sidebar-toggle-btn"
                onClick={() => setSidebarCollapsed((v) => !v)}
                aria-label={sidebarCollapsed ? '展开左侧导航栏' : '收起左侧导航栏'}
                title={sidebarCollapsed ? '展开左侧导航栏' : '收起左侧导航栏'}
              >
                {sidebarCollapsed ? <PanelLeftOpen size={16} /> : <PanelLeftClose size={16} />}
              </button>
              <div>
                <span className="eyebrow">
                  {currentSection.title} › {currentTool?.title || '辅助与设置'}
                </span>
                <h1>{currentTool?.title || '辅助与设置'}</h1>
              </div>
            </div>
          </header>
          {serverVersion && serverVersion !== workbenchRelease.version && (
            <div className="banner warning" role="alert">
              页面版本 {workbenchRelease.version}，后台服务版本 {serverVersion}。请先结束正在运行的任务，再从玉兔向导选择“重启工作台”加载更新。
            </div>
          )}
          <section className={'workspace-context-card' + (tab === 'patrol' ? ' is-patrol' : '')} aria-label="当前店铺与静默采集">
            <WorkspaceStoreRow mall={scopeMall} clientId={scopeClientId} shopSwitcher={
              <Button
                ref={shopSwitcherButton}
                variant="outline"
                size="sm"
                aria-haspopup="dialog"
                aria-expanded={shopSwitcherOpen}
                onClick={openShopSwitcher}
              >
                切换本机店铺{otherShopCount > 0 && ` (${otherShopCount})`}
              </Button>
            }>
              <div className="workspace-store-title">
                <span className="store-monogram" aria-hidden="true">
                  {displayShop.slice(0, 1)}
                </span>
                {selectedShop?.kind !== 'all' && <span className="tag green">{activeShopContext.browser || '浏览器'}</span>}
                <strong>{displayShop}</strong>
                {selectedShop?.kind !== 'all' && <span
                  className={`store-heartbeat-badge is-${heartbeat}`}
                  data-heartbeat-status={heartbeat}
                  title={heartbeatTitle}
                  role="status"
                >
                  <span className="store-heartbeat-dot" aria-hidden="true" />
                  {heartbeatLabels[heartbeat]}
                </span>}
                {selectedClientMatches && <span className="store-view-label">跨浏览器查看</span>}
                {selectedShop && <button type="button" className="shop-return" onClick={() => chooseShop(null)}>回本店</button>}
              </div>
            </WorkspaceStoreRow>
            {showInlineCollector && collectorBar}
          </section>
          <dialog ref={shopSwitcher} className="shop-switcher-dialog" aria-labelledby="shop-switcher-title"
            style={{'--shop-anchor-top': `${shopAnchor.top}px`, '--shop-anchor-right': `${shopAnchor.right}px`} as CSSProperties}
            onCancel={event => {event.preventDefault(); setShopSwitcherOpen(false);}}
            onClick={event => {if (event.target === event.currentTarget) setShopSwitcherOpen(false);}}>
            {shopSwitcherOpen && <div className="shop-switcher-sheet">
              <div className="shop-switcher-heading">
                <h2 id="shop-switcher-title">切换本机店铺</h2>
                <button type="button" autoFocus className="rabbit-dialog-close" onClick={() => setShopSwitcherOpen(false)}>关闭</button>
              </div>
              <section aria-label="本机浏览器店铺">
                <h3>本机浏览器店铺</h3>
                {browserShopOptions.length ? browserShopOptions.map(shop => <button type="button" key={shop.id}
                  className="shop-switcher-item" aria-current={shop.current || undefined} onClick={shop.select}>
                  <strong>{shop.label}</strong><span className="tag">{shop.browser}</span>
                  <small className={`shop-switcher-status is-${shop.status}`} data-heartbeat-status={shop.status}>
                    <i className="store-heartbeat-dot" aria-hidden="true" />{heartbeatLabels[shop.status]}
                  </small>
                  {(shop.home || shop.current) && <small>{[shop.home && '本浏览器', shop.current && '当前查看'].filter(Boolean).join(' · ')}</small>}
                </button>) : <p>尚无已识别的浏览器店铺</p>}
              </section>
              <section aria-label="本地已采集店铺">
                <h3>本地已采集店铺</h3>
                {localShopOptions.length ? localShopOptions.map(shop => <button type="button" key={shop.id}
                  className="shop-switcher-item" aria-current={shop.current || undefined} onClick={shop.select}>
                  <strong>{shop.label}</strong>
                  <small>{shop.captured ? `最近采集 ${shop.captured}` : '采集日期未记录'}</small>
                  {shop.current && <small>当前查看</small>}
                </button>) : <p>暂无其他店铺的采集记录</p>}
              </section>
              <div className="shop-switcher-actions">
                {selectedShop && <button type="button" className="shop-return" onClick={() => chooseShop(null)}>回到本浏览器店铺</button>}
                <button type="button" className="shop-return" onClick={() => chooseShop({kind: 'all'})}>查看全部店铺汇总</button>
              </div>
            </div>}
          </dialog>
          <Patrol
            key={scopeKey}
            preferredMall={scopeMall}
            collectorVersion={activeShopContext.version || ''}
            collectorClientId={scopeClientId}
            collectorAuthPaused={authPaused}
            collectorBar={collectorBar}
            active={tab === 'patrol'}
            onTrackSpu={spu => openTracking(scopeMall, spu)}
            onOpen={() => setTab('patrol')}
            onPatrolSummary={setPatrolSummary}
            settingsOpen={settingsOpen}
            onCloseSettings={() => setSettingsOpen(false)}
            guideActions={patrolGuide}
            guideTarget={guideTarget?.mallId === scopeMall ? guideTarget.entry : null}
            spuTitles={spuTitles}
          />
          <div key={isStudioPage ? tab : tab + scopeKey} className="view-stage">
        {tab === 'product-tracking' && <ProductTracking mall={scopeMall} clientId={scopeClientId}
          focusSpu={trackingFocus?.mall === scopeMall ? trackingFocus.spu : undefined}
          onFocusConsumed={consumeTrackingFocus} />}
        {tab === 'analysis' && (
          <TrafficDashboard
            onOpenTracking={mall => openTracking(mall)}
            open={setTab}
            preferredMall={scopeMall}
            preferredStore={storeName}
            preferredClient={scopeClientId}
          />
        )}
        {tab === 'qualification' && <Qualification />}
        {tab === 'price-review' && <PriceReview preferredMall={scopeMall} />}
        {tab === 'traffic-accelerator' && (selectedShop && scopeMall ? (
          <div className="banner">
            <span>打开加速器面板需要在所选店铺所在的浏览器操作。{storeName || scopeMall} 的采集记录可在采集状态中查看。</span>
            <Button variant="outline" onClick={() => setTab('product-sync')}>查看采集状态</Button>
          </div>
        ) : <TrafficAccelerator preferredMall={scopeMall} preferredStore={storeName} />)}
        {(tab === 'product-status' || tab === 'product-sync') && (
          <ProductStatus
            onTrackSpu={(spu, mall) => openTracking(mall, spu)}
            mode={tab === 'product-sync' ? 'sync' : 'products'}
            preferredMall={scopeMall}
            clientId={scopeClientId}
            onOpenSync={() => setTab('product-sync')}
            onOpenProducts={() => setTab('product-status')}
          />
        )}
        {tab === 'features' && <FeatureCenter preferredMall={scopeMall} open={setTab} />}
        {tab === 'delisting' && <Delisting />}
        {tab === 'more' && <MoreTools open={setTab} />}
        {error && (
          <div role="alert" className="banner danger">
            <AlertCircle size={18} />
            {error}
          </div>
        )}
        {message && (
          <div role="status" className="banner success">
            {message}
          </div>
        )}
        {tab === 'overview' && (
          <div className="banner">
            <span>
              此处仅分析手工导入的
              CSV。查看插件刚同步的实时与每日曝光，请进入经营数据接入。
            </span>
            <Button onClick={() => setTab('collector')}>
              查看最新后台数据
            </Button>
          </div>
        )}
        {tab === 'overview' && !!state?.catalog?.length && (
          <div className="banner success">
            <span>
              已保存 {state.catalog.length}{' '}
              款商品历史状态。当前为部分快照，包含待核对的加站异常。
            </span>
            <Button variant="outline" onClick={() => setTab('catalog')}>
              查看商品状态
            </Button>
          </div>
        )}
        {tab === 'collector' && <>
          {!professional && !settingsOpen && collectorBar}
          <div className="shop-scoped-collector"><Collector
            preferredMall={scopeMall}
            onReview={(r) => {
              setReview({ ...review, ...r });
              setTab('reviews');
            }}
          /></div>
        </>}
        {tab === 'traffic' && (
          <Traffic
            rows={state?.traffic || []}
            captures={state?.traffic_captures || []}
            onReview={(r) => {
              setReview({
                ...review,
                title: r.title,
                product_id: r.product_id,
                shop: r.shop,
                site: r.site,
                notes: r.date + '：' + r.reason + '。' + r.action,
              });
              setTab('reviews');
            }}
          />
        )}
        {tab === 'catalog' && (
          <Catalog
            records={state?.catalog || []}
            collections={state?.collections || []}
            onReview={(r) => {
              setReview({
                ...review,
                title: r.title,
                product_id: r.spu,
                shop: r.shop,
                site: r.site,
                action: '上架阻塞处理',
                notes: '平台状态：' + r.status + '；待办：' + r.todo,
              });
              setTab('reviews');
            }}
          />
        )}
        {tab === 'overview' && (
          <>
            <div className="filterbar">
              {[
                ['shop', '全部店铺'],
                ['site', '全部站点'],
                ['currency', '全部币种'],
                ['level', '全部层级'],
              ].map(([key, label]) => (
                <Select
                  key={key}
                  aria-label={label}
                  value={(filters as Row)[key]}
                  onChange={(v: string) => setFilters({ ...filters, [key]: v })}
                >
                  <option value="">{label}</option>
                  {[...new Set(scopes.map((s) => s[key]))].map((v) => (
                    <option key={v}>{v}</option>
                  ))}
                </Select>
              ))}
              <Input
                aria-label="开始日期"
                type="date"
                value={filters.start}
                onChange={(e) =>
                  setFilters({ ...filters, start: e.target.value })
                }
              />
              <span>至</span>
              <Input
                aria-label="结束日期"
                type="date"
                value={filters.end}
                onChange={(e) =>
                  setFilters({ ...filters, end: e.target.value })
                }
              />
            </div>
            <div className="banner">
              <AlertCircle size={18} />
              <span>
                {state?.fact_count
                  ? '汇总只覆盖已导入记录，不代表后台全量。缺失值显示为 —，不能视为零。'
                  : '还没有导入经营数据。先连接一份报表，再开始判断款式表现。'}{' '}
                <button className="textlink" onClick={() => setTab('data')}>
                  查看数据范围 →
                </button>
              </span>
            </div>
            <div className="stats">
              {stats.map(([title, value, detail]) => (
                <div className="stat" key={String(title)}>
                  <span>{title}</span>
                  <strong>{fmt(value, 2)}</strong>
                  <small>{detail}</small>
                </div>
              ))}
            </div>
            <section className="panel">
              <div className="sectionhead">
                <div>
                  <h2>今天先处理这些款</h2>
                  <p>先看数据和样本，再决定改图、检查价格或继续观察。</p>
                </div>
                <span className="tag">{products.length} 个商品</span>
              </div>
              <div className="tabletools">
                <Input
                  aria-label="搜索商品"
                  placeholder={batchSearchPlaceholder}
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                 onPaste={event => handleBatchSearchPaste(event, search, setSearch)}/>{batchSearchHint(csvQuery) && <small className="panelnote" role="status">{batchSearchHint(csvQuery)}</small>}
              </div>
              <BatchSelectionTools selection={csvSelection} total={shown.length} label="CSV商品复盘" copyFields={[{label:'商品ID',value:r=>r.product_id},{label:'SKC',value:r=>r.skcIds||[]}]} columns={[{label:'商品ID',value:r=>r.product_id},{label:'标题',value:r=>r.title},{label:'店铺',value:r=>r.shop},{label:'曝光',value:r=>r.impressions},{label:'订单',value:r=>r.orders},{label:'观察结果',value:r=>r.reason},{label:'SKC',value:r=>(r.skcIds||[]).join('；')}]} />
              {shown.length ? (
                <div className="tablewrap">
                  <table>
                    <thead>
                      <tr>
                        <th>选择</th>
                        <th>商品 / 店铺</th>
                        <th>曝光</th>
                        <th>点击率</th>
                        <th>订单</th>
                        <th>贡献结余</th>
                        <th>观察结果</th>
                        <th>建议动作</th>
                        <th />
                      </tr>
                    </thead>
                    <tbody>
                      {csvSelection.visibleRows.map((r) => (
                        <tr
                          key={[
                            r.shop,
                            r.site,
                            r.currency,
                            r.level,
                            r.product_id,
                          ].join('|')}
                        >
                          <td><input type="checkbox" aria-label={'选择复盘商品 '+r.product_id} checked={csvSelection.isSelected(r)} onChange={e=>csvSelection.toggle(r,e.target.checked)} /></td>
                          <td>
                            <strong>{r.title || r.product_id}</strong>
                            <small>
                              {r.shop} · {r.site} · {r.level} {r.product_id}
                            </small>
                            <small>
                              已记录 {r.days} 日 · {r.currency}
                            </small>
                          </td>
                          <td>{fmt(r.impressions)}</td>
                          <td>{r.ctr == null ? '—' : fmt(r.ctr, 2) + '%'}</td>
                          <td>{fmt(r.orders)}</td>
                          <td className={r.contribution < 0 ? 'negative' : ''}>
                            {fmt(r.contribution, 2)}
                          </td>
                          <td>
                            <span
                              className={
                                'tag ' +
                                (r.reason === '贡献亏损'
                                  ? 'red'
                                  : r.reason === '继续观察'
                                    ? 'green'
                                    : 'amber')
                              }
                            >
                              {r.reason}
                            </span>
                          </td>
                          <td className="actioncell">{r.action}</td>
                          <td>
                            <Button
                              variant="ghost"
                              onClick={() => {
                                setReview({
                                  ...review,
                                  title: r.title || r.product_id,
                                  product_id: r.product_id,
                                  shop: r.shop,
                                  site: r.site,
                                });
                                setTab('reviews');
                              }}
                            >
                              记录
                            </Button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <Empty
                  title={
                    products.length ? '没有匹配的商品' : '从一份真实报表开始'
                  }
                  detail="导入每日曝光、点击和订单数据，工作台会给出可追踪的观察建议。"
                >
                  <Button onClick={() => setTab('data')}>
                    <Upload size={16} />
                    导入第一份报表
                  </Button>
                </Empty>
              )}
            </section>
            <div className="twocol">
              <section className="panel">
                <div className="sectionhead">
                  <h2>一款商品的工作流</h2>
                </div>
                {[
                  ['patrol', '01', '巡店预警', '实时红点 Windows 通知与健康异常核对'],
                  [
                    'images',
                    '02',
                    '上新工作台',
                    '直达 18030 生图画布，完成洗图、生图与创意裂变',
                  ],
                  ['reviews', '03', '数据复盘', '记录动作，再看后续变化'],
                ].map(([id, n, title, detail]) => (
                  <button
                    className="flowrow"
                    key={id}
                    onClick={() => setTab(id)}
                  >
                    <b>{n}</b>
                    <span>
                      <strong>{title}</strong>
                      <small>{detail}</small>
                    </span>
                    <ArrowUpRight size={18} />
                  </button>
                ))}
              </section>
              <section className="panel">
                <div className="sectionhead">
                  <h2>连接状态</h2>
                </div>
                {[
                  [
                    '商家后台静默采集',
                    '已升级无感巡航 · 在任务中心查看回执',
                    'green',
                  ],
                  ['Windows 红点实时通知', '未处理每 10 分钟自动重推', 'green'],
                  ['本地报表导入', '可使用', 'green'],
                  ['18030 上新工作台画布', '点击上新即可直达', 'green'],
                ].map(([label, status, color]) => (
                  <div className="statusrow" key={label}>
                    <span>{label}</span>
                    <span className={'tag ' + color}>{status}</span>
                  </div>
                ))}
                <p className="panelnote">
                  经营数据通过 Temu 数据采集助手扩展接入。金额与成本可通过 CSV
                  补充。报活动、改价与上架结果以平台为准。
                </p>
              </section>
            </div>
          </>
        )}
        {tab === 'data' && (
          <>
            <section className="panel">
              <div className="sectionhead">
                <div>
                  <h2>导入每日商品报表</h2>
                  <p>
                    分次导入流量、订单与成本；同键合并，已有值以本次非空值更新。
                  </p>
                </div>
                <span className="tag green">本地保存</span>
              </div>
              <div className="importdrop">
                <Upload size={26} />
                <strong>选择后台导出的 CSV 文件</strong>
                <p>
                  每行一个商品的一天。Excel 请先另存为 CSV，商品ID保留文本格式。
                </p>
                <input
                  aria-label="选择 CSV 文件"
                  type="file"
                  accept=".csv,text/csv"
                  onChange={(e) => readFile(e.target.files?.[0])}
                />
              </div>
              <div className="formgrid">
                {[
                  ['shop', '店铺名称'],
                  ['site', '站点（例如 US）'],
                  ['currency', '币种（USD / CNY）'],
                ].map(([k, v]) =>
                  formInput(
                    context,
                    (obj) => {
                      setContext(obj as any);
                      setChecked(null);
                    },
                    k,
                    v,
                  ),
                )}
                <Field name="商品层级">
                  <Select
                    value={context.level}
                    onChange={(v: string) => {
                      setContext({ ...context, level: v });
                      setChecked(null);
                    }}
                  >
                    <option>SKU</option>
                    <option>SPU</option>
                  </Select>
                </Field>
                <Field name="单日日期（无日期列时）">
                  <Input
                    type="date"
                    value={context.date}
                    onChange={(e) => {
                      setContext({ ...context, date: e.target.value });
                      setChecked(null);
                    }}
                  />
                </Field>
              </div>
              {preview && (
                <>
                  <div className="sectionhead">
                    <h3>
                      {source.name} · {preview.count} 行
                    </h3>
                    <span>请核对对应字段</span>
                  </div>
                  <div className="mapping">
                    {Object.entries(fields).map(([k, v]) => (
                      <Field name={v} key={k}>
                        <Select
                          value={mapping[k] || ''}
                          onChange={(val: string) => {
                            setMapping({ ...mapping, [k]: val });
                            setChecked(null);
                          }}
                        >
                          <option value="">不导入 / 缺失</option>
                          {preview.headers.map((h: string) => (
                            <option key={h}>{h}</option>
                          ))}
                        </Select>
                      </Field>
                    ))}
                  </div>
                  <div className="banner">
                    <AlertCircle size={18} />
                    <span>
                      金额须为当前币种、当前商品当天合计。销售额不能映射为结算收入，单件成本须先换算。区间合计不能当作日数据。
                    </span>
                  </div>
                  <div className="buttons">
                    <Button
                      variant="outline"
                      disabled={busy}
                      onClick={() =>
                        act(async () =>
                          setChecked(
                            await api('preview', {
                              ...source,
                              mapping,
                              context,
                            }),
                          ),
                        )
                      }
                    >
                      检查并预览
                    </Button>
                    <Button
                      disabled={busy || !checked || checked.error_count > 0}
                      onClick={() =>
                        act(async () => {
                          const r = await api('import', {
                            ...source,
                            mapping,
                            context,
                          });
                          setMessage(
                            `已导入 ${r.rows} 行：新增 ${r.added} 行，合并 ${r.updated} 行`,
                          );
                          setChecked(null);
                          await load();
                        })
                      }
                    >
                      确认写入本机
                    </Button>
                  </div>
                  {checked && (
                    <div className="preview">
                      <p>
                        {checked.error_count
                          ? `发现 ${checked.error_count} 行问题，未写入数据`
                          : `检查通过，${checked.count} 行可导入`}
                      </p>
                      {checked.errors?.map((e: Row) => (
                        <p className="negative" key={e.row}>
                          第 {e.row} 行：{e.reason}
                        </p>
                      ))}
                      <div className="tablewrap">
                        <table>
                          <thead>
                            <tr>
                              <th>日期</th>
                              <th>商品ID</th>
                              <th>标题</th>
                              <th>曝光</th>
                              <th>点击</th>
                              <th>订单</th>
                            </tr>
                          </thead>
                          <tbody>
                            {checked.sample.map((r: Row) => (
                              <tr key={r.date + r.product_id}>
                                <td>{r.date}</td>
                                <td>{r.product_id}</td>
                                <td>{r.title}</td>
                                <td>{fmt(r.impressions)}</td>
                                <td>{fmt(r.clicks)}</td>
                                <td>{fmt(r.orders)}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  )}
                </>
              )}
            </section>
            <section className="panel">
              <div className="sectionhead">
                <h2>导入记录</h2>
                <span>{state?.fact_count || 0} 条日数据</span>
              </div>
              {state?.batches?.length ? (
                <div className="tablewrap">
                  <table>
                    <thead>
                      <tr>
                        <th>导入时间</th>
                        <th>文件</th>
                        <th>行数</th>
                        <th>范围</th>
                      </tr>
                    </thead>
                    <tbody>
                      {state.batches.map((b: Row) => (
                        <tr key={b.id}>
                          <td>{b.created.replace('T', ' ')}</td>
                          <td>{b.name}</td>
                          <td>{b.rows}</td>
                          <td>
                            {Object.values(JSON.parse(b.context))
                              .filter(Boolean)
                              .join(' · ')}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <p className="panelnote">
                  暂无导入记录，尚未读取到商家后台的经营明细。
                </p>
              )}
            </section>
            <section className="panel">
              <div className="sectionhead">
                <h2>已导入日期覆盖</h2>
              </div>
              <div className="coverage">
                {Object.entries(state?.coverage || {})
                  .sort()
                  .map(([d, n]) => (
                    <span className="tag" key={d}>
                      {d} · {String(n)} 行
                    </span>
                  ))}
              </div>
              <p className="panelnote">
                有记录不代表当天商品已全量采齐，缺失日期不会自动补零。
              </p>
            </section>
          </>
        )}
        {tab === 'image-stamp' && <ImageStamp />}
        {tab === 'images' && (
          <ImageStudio
            onOpenStampTool={() => setTab('image-stamp')}
            initialStudioOnline={studioOnline}
            sidebarCollapsed={sidebarCollapsed}
            onToggleSidebar={() => setSidebarCollapsed((v) => !v)}
          />
        )}
        {tab === 'filetools' && (
          <FileTools
            available={!!state?.tools?.long_path_mover?.available}
            busy={busy}
            onLaunch={() =>
              act(async () =>
                setMessage(
                  (await api('launch', { tool: 'long_path_mover' })).message,
                ),
              )
            }
          />
        )}
        {tab === 'reviews' && (
          <div className="twocol">
            <section className="panel">
              <div className="sectionhead">
                <div>
                  <h2>记录一次运营动作</h2>
                  <p>改了什么、为什么改、何时复查。</p>
                </div>
              </div>
              <div className="formstack">
                {[
                  ['title', '商品或记录名称'],
                  ['product_id', '商品ID'],
                  ['shop', '店铺'],
                  ['site', '站点'],
                ].map(([k, v]) => formInput(review, setReview, k, v))}
                <Field name="动作">
                  <Select
                    value={review.action}
                    onChange={(v: string) =>
                      setReview({ ...review, action: v })
                    }
                  >
                    {[
                      '主图测试',
                      '价格检查',
                      '活动评估',
                      '库存检查',
                      '印花扩款',
                      '暂停观察',
                      '上架阻塞处理',
                    ].map((x) => (
                      <option key={x}>{x}</option>
                    ))}
                  </Select>
                </Field>
                <div className="formgrid">
                  {formInput(review, setReview, 'date', '执行日期', 'date')}
                  {formInput(review, setReview, 'followup', '复查日期', 'date')}
                </div>
                <Field name="改动与判断依据">
                  <Textarea
                    value={review.notes}
                    onChange={(e) =>
                      setReview({ ...review, notes: e.target.value })
                    }
                  />
                </Field>
                <Button
                  disabled={busy || !review.title.trim()}
                  onClick={() =>
                    act(async () => {
                      await save('review', review);
                      setReview({ ...review, title: '', notes: '' });
                    })
                  }
                >
                  保存复盘记录
                </Button>
              </div>
            </section>
            <section className="panel">
              <div className="sectionhead">
                <h2>行动时间线</h2>
              </div>
              {entries('review').length ? (
                entries('review').map((e: Row) => (
                  <article key={e.id} className="entry">
                    <div className="entryhead">
                      <strong>{e.payload.title}</strong>
                      <span className="tag">{e.payload.action}</span>
                    </div>
                    <p>
                      {e.payload.date} · {e.payload.shop} · {e.payload.site} ·{' '}
                      {e.payload.product_id}
                    </p>
                    <p>{e.payload.notes}</p>
                    {e.payload.followup && (
                      <span
                        className={
                          'tag ' +
                          (e.payload.status === 'done'
                            ? 'green'
                            : e.payload.followup <= today()
                              ? 'amber'
                              : '')
                        }
                      >
                        {e.payload.status === 'done'
                          ? '已复查 · '
                          : '复查日期 '}
                        {e.payload.followup}
                      </span>
                    )}
                    {e.payload.outcome && <p>复查结果：{e.payload.outcome}</p>}
                    {e.payload.followup &&
                      e.payload.followup <= today() &&
                      e.payload.status !== 'done' && (
                        <Button variant="ghost" onClick={() => setTab('patrol')}>
                          查看巡店预警
                        </Button>
                      )}
                  </article>
                ))
              ) : (
                <Empty
                  title="让每次调整都有记录"
                  detail="例如只换一张主图，记录日期，再用后续同口径数据判断变化。"
                />
              )}
              <p className="panelnote">
                复查日期保存在此处，当前版本不会自动发送提醒。
              </p>
            </section>
          </div>
        )}
        {tab === 'settings' && (
          <section className="panel narrow">
            <div className="sectionhead">
              <div>
                <h2>你的观察线</h2>
                <p>这些是可调整的工作假设，不是 Temu 平台基准或出单保证。</p>
              </div>
            </div>
            <div className="formstack">
              {[
                ['min_impressions', '最低曝光样本'],
                ['min_clicks', '最低点击样本'],
                ['ctr', '点击率观察线（%）'],
                ['order_ratio', '下单 / 点击比观察线（%）'],
              ].map(([k, v]) => (
                <Field key={k} name={v}>
                  <Input
                    type="number"
                    min="0"
                    step="any"
                    value={ruleDraft[k]}
                    onChange={(e) =>
                      setRuleDraft({ ...ruleDraft, [k]: e.target.value })
                    }
                  />
                </Field>
              ))}
              <Button
                disabled={busy}
                onClick={() =>
                  act(async () => {
                    await api('rules', ruleDraft);
                    await load();
                    setMessage('观察线已保存，诊断已更新');
                  })
                }
              >
                保存观察线
              </Button>
            </div>
            <p className="panelnote">
              点击率 = 点击次数 ÷ 曝光次数。下单 / 点击比 = 订单数 ÷
              点击次数，只是粗略指标，不等同于后台访客支付转化率。
            </p>
            <p className="panelnote">
              贡献结余 = 结算收入 − 商品成本 − 履约成本 − 广告费 − 退款损失 −
              其他成本。均为当日商品合计；收入已扣除的费用不能再次扣除。缺一项即不显示结余。
            </p>
          </section>
        )}
          </div>
        <footer>
          明月工作台 · 巡店 · 维护 · 上新 ｜ 数据留存本机
        </footer>
      </main>
      </div>
    </>
  );
}
