'use client';
import {readDashboard} from './use-collector-poll';
import {OrderDeadlines, useDeadlines, type DeadlineSnapshot} from './order-deadlines';
import PatrolHotSanctuary from './patrol-hot-sanctuary';
import {FULL_COLLECTION_TITLE, requestFullCollection, wakeCollector} from './collector-progress';
import {type ReactNode,type Ref,useCallback,useEffect,useImperativeHandle,useRef,useState} from 'react';
import {Bell,BellOff,BellRing,Volume2,VolumeX} from 'lucide-react';
import {Button} from '@/components/ui/button';
import {useWorkbenchMode} from './workbench-mode';
import {useMingyueDialog} from './mingyue-rabbit';

import {allCategories, matchesCategory, PatrolCategoryFilters, useCategoryFilter} from './category-filter';
import {batchCellText,type BatchColumn,type BatchSelection,BatchSelectionTools,useBatchSelection} from './batch-selection';
import {MingyueNumber, MingyueSkeleton, mingyueToast} from './mingyue-motion';
import {openProductImagePreview, ProductTitlePreview, sanitizeImageList} from './product-image-preview';
import {useTrafficAcceleratorEntry} from './traffic-accelerator-bridge';
import {playMingyueSound} from './mingyue-sound';
import workbenchRelease from '../workbench-release.json';
const STALE_MINUTES = 12 * 60;
const NOTICE_SNOOZE_MS = 2 * 60 * 60 * 1000;
const COLLECTOR_LOGIN_REQUIRED = 'Temu 账号已掉线，请先重新登录商家后台。';
type PatrolDetail = 'shop' | 'health' | 'traffic' | 'inventory';
export type PatrolGuideEntry = {
  detail: PatrolDetail; key: string; label: string; description: string; keywords: string[];
};
export type PatrolSummary = {mallId: string; pendingTotal: number; shopPending: number; inventoryPending: number; needsReview: boolean; entries: PatrolGuideEntry[]};
export type PatrolGuideActions = {collect: () => Promise<string>; refresh: () => Promise<string>};
const CORE_SOURCES = [
  ['products', '商品'],
  ['activities', '活动'],
  ['accelerators', '加速器与流量'],
] as const;
const ANALYTICS_SOURCES = [['flow', '商品流量'], ['ads', '商品推广']] as const;

type Freshness = {captured?: string; ageMinutes?: number | null; stale?: boolean; accurate?: boolean; hasHistory?: boolean; observedProducts?: number; freshProducts?: number};
type Sources = Partial<Record<(typeof CORE_SOURCES)[number][0] | (typeof ANALYTICS_SOURCES)[number][0] | 'trafficAttention', Freshness | null>>;
type TrafficCoverage = {total: number; observed: number; fresh: number; attention: number; clear: number; unknown: number; stale: number};
const strategyLabels = {
  eligible_not_enrolled: '可报活动未报名',
  needs_price_adjustment: '待调价对齐',
};
type StrategyCategory = keyof typeof strategyLabels;
const strategyCategories = Object.keys(strategyLabels) as StrategyCategory[];
type Alert = {
  alertKey: string; spuId: string; kind: string; reasons: string[]; tags?: string[]; cleared: boolean;
  title?: string; skcIds?: string[]; skuIds?: string[]; skuCodes?: string[];
  isHot?: boolean; priority?: 'hot' | 'normal'; hotAlertSummary?: string;
  imageUrl?: string; images?: string[]; activityNames?: string[];
  activityStatus?: string; activityStatusLabel?: string;
  acceleratorStatus?: string; acceleratorResolved?: string; acceleratorStatusLabel?: string;
  acceleratorFromStale?: boolean; trafficAttentionFromStale?: boolean; saleStatusLabel?: string;
  categories?: StrategyCategory[]; strategySummary?: string;
  categoryLabel?: string; matchedPresetName?: string; categoryName?: string; platformCategoryName?: string;
};

type LongTermItem = Alert & {
  kind: 'long_term_boost'; longTermBoost: true; exemptScope: 'no_activity' | 'enrolled' | 'other';
  exemptReason: string; flowGrowDays: number | null; flowGrowEndTime: number | null;
};
type LongTermMonitoring = {
  items: LongTermItem[]; totalCount: number; exemptedNoActivityCount: number;
  withActivityCount: number; otherActivityCount: number;
};

type InventorySku = {skuId: string; skcId: string; skuCode?: string; specification?: string};
type InventoryAlert = Alert & {
  kind: 'inventory'; stockTypes: ('warehouse' | 'activity')[]; isHot: boolean;
  stockThreshold: number; stockSummary: string; trackingStageLabel?: string;
  minAvailableStock: number | null; minActivityRemainingStock: number | null;
  lowStockSkus: (InventorySku & {availableStock: number; stockSource?: string})[];
  lowActivityStockSkus: (InventorySku & {remainingStock: number; activityStock?: number; activityName?: string})[];
};
type InventoryMonitoring = {
  items: InventoryAlert[]; unclearedCount: number; warehousePendingCount: number; gap?: string;
  activityPendingCount?: number; hotPendingCount?: number; hotActivityPendingCount?: number;
  stockCoverage: {observedSkus: number; missingSkus: number; totalSkus: number};
};

function matchesInventoryType(item: InventoryAlert, type: string) {
  if (type === 'warehouse' || type === 'activity') return item.stockTypes.includes(type);
  return type !== 'hot' || item.isHot;
}

function inventorySkuLines(item: InventoryAlert) {
  function identity(sku: InventorySku) {
    return [sku.specification || '未命名规格', sku.skuCode ? '货号 ' + sku.skuCode : '', 'SKU ' + sku.skuId].filter(Boolean).join(' · ');
  }
  return [
    ...item.lowStockSkus.map(sku => `${identity(sku)} · ${sku.availableStock === 0 ? '店铺已售罄 0' : '店铺剩 ' + sku.availableStock} 件`),
    ...item.lowActivityStockSkus.map(sku => [identity(sku), sku.activityName, `活动剩 ${sku.remainingStock} 件`].filter(Boolean).join(' · ')),
  ];
}

const inventoryColumns: BatchColumn<InventoryAlert>[] = [
  {label:'SPU', value:item => item.spuId},
  {label:'SKC', value:item => item.skcIds?.join('；')},
  {label:'类目', value:item => alertCategory(item) || '未分类'},
  {label:'爆品标记', value:item => item.isHot ? '爆品' : ''},
  {label:'缺货明细', value:item => inventorySkuLines(item).join('；')},
  {label:'状态', value:item => item.cleared ? '已消警' : '待处理'},
];

function alertCategory(item: Alert) {
  return (item.categoryLabel || item.matchedPresetName || item.categoryName || item.platformCategoryName || '').trim();
}

function categoryFilterOptions(items: Alert[]) {
  if (!items.some(item => Boolean(alertCategory(item)))) return [];
  const counts = new Map<string, number>();
  for (const item of items) {
    const category = alertCategory(item) || '未分类';
    counts.set(category, (counts.get(category) || 0) + 1);
  }
  const categories = Array.from(counts).sort(([first, firstCount], [second, secondCount]) =>
    Number(first === '未分类') - Number(second === '未分类')
    || secondCount - firstCount || first.localeCompare(second, 'zh-CN'));
  return [{value:'',label:'全部类目',count:items.length},
    ...categories.map(([category, count]) => ({value:category,label:category,count}))];
}

const patrolColumns = [
  {label:'SPU',value:(item:Alert)=>item.spuId},
  {label:'原因',value:(item:Alert)=>item.reasons.join('；')},
  {label:'状态',value:(item:Alert)=>item.cleared?'已消警':'待处理'},
  {label:'活动',value:(item:Alert)=>(item.activityNames||[]).join('；')},
  {label:'加速器',value:(item:Alert)=>item.acceleratorStatusLabel},
  {label:'SKC',value:(item:Alert)=>(item.skcIds||[]).join('；')},
  {label:'类目',value:(item:Alert)=>alertCategory(item) || '未分类'},
];
const strategyColumns = [...patrolColumns,{label:'价格与策略',value:(item:Alert)=>item.strategySummary}];
type ShopAlert = {
  alertKey: string; kind: string; badgeKind: string; spuId: string; label: string;
  status: 'attention' | 'clear' | 'unknown'; count?: number | null; countLowerBound?: boolean;
  cleared: boolean; message: string; captured?: string; targetUrl?: string; stale?: boolean;
};
type NotifyItemState = {
  badgeKind: string;
  firstNotifiedAt: string;
  lastNotifiedAt: string;
  notifyCount: number;
  nextRemindAt: string;
  secondsUntilNext: number;
};
type NotifyState = {
  enabled?: boolean;
  repeatMinutes?: number;
  sound?: boolean;
  supported?: boolean;
  lastDispatchAt?: string;
  lastDispatchError?: string;
  items?: Record<string, NotifyItemState>;
};
type State = {
  mallId: string;
  generatedAt?: string;
  sources?: Sources;
  health: {items: Alert[]; unclearedCount: number; hotUnclearedCount?: number};
  pending?: number;
  trafficAttention: {items: Alert[]; available: boolean; gap?: string; unclearedCount?: number; coverage?: TrafficCoverage};
  orderDeadlines?: DeadlineSnapshot | null;
  shopAttention?: {items: ShopAlert[]; unclearedCount: number; unknownCount: number; freshnessMinutes: number};
  strategyMonitoring?: {items: Alert[]; unclearedCount: number; counts: Record<StrategyCategory, number>; dualBoostHealthyCount: number};
  inventoryMonitoring?: InventoryMonitoring;
  longTermBoostMonitoring?: LongTermMonitoring;
  window: {active: boolean; slot: string; date: string};
  forceModal: boolean;
  warnModal?: boolean;
};

async function api<T = State>(path: string, body?: Record<string, unknown>, signal?: AbortSignal) {
  const response = await fetch(path, {
    cache: 'no-store',
    signal: signal || AbortSignal.timeout(20000),
    ...(body ? {method: 'POST', headers: {'Content-Type': 'application/json', 'X-Workbench': 'local'}, body: JSON.stringify(body)} : {}),
  });
  const value = await response.json() as T & {error?: string};
  if (!response.ok) throw Error(value.error || '读取失败');
  return value;
}

function stamp(value?: string) {
  if (!value) return '尚未采集';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString('zh-CN', {hour12: false, timeZone: 'Asia/Shanghai'});
}

function PatrolFilters({label, value, options, onChange}: {
  label: string; value: string; options: {value: string; label: string; count: number}[]; onChange: (value: string) => void;
}) {
  return <div className="patrol-filters" role="group" aria-label={label}>
    {options.map(option => <button className="site-join-chip" type="button" key={option.value}
      aria-pressed={value === option.value} onClick={() => onChange(option.value)}>
      {option.label}（{option.count}）
    </button>)}
  </div>;
}

function useAlertCategories<T extends Alert>(items: T[]) {
  const options = categoryFilterOptions(items);
  const [active, setCategory] = useCategoryFilter(options.map(option => option.value));
  const rows = active.values.length ? items.filter(item => matchesCategory(active, alertCategory(item) || '未分类')) : items;
  return {options, active, rows, setCategory};
}

function exportPatrolCsv<T>(items: T[], columns: BatchColumn<T>[], filename: string) {
  const cell = (value: unknown) => {
    const text = batchCellText(value);
    const safeText = /^[\s]*[=+@-]/.test(text) ? "'" + text : text;
    return '"' + safeText.replace(/"/g, '""') + '"';
  };
  const lines = [columns.map(column => column.label),
    ...items.map(item => columns.map(column => column.value(item)))];
  const url = URL.createObjectURL(new Blob(['\uFEFF' + lines.map(line => line.map(cell).join(',')).join('\r\n')],
    {type:'text/csv;charset=utf-8'}));
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const longTermColumns: BatchColumn<Alert>[] = [
  {label:'SPU', value:item => item.spuId},
  {label:'SKC', value:item => item.skcIds?.join('；')},
  {label:'商品标题', value:item => item.title},
  {label:'类目', value:item => alertCategory(item) || '未分类'},
  {label:'加速器', value:() => '流量长期加速中'},
  {label:'豁免状态', value:item => item.reasons.join('；')},
  {label:'活动', value:item => item.activityNames?.join('；')},
  {label:'爆品标记', value:item => item.isHot ? '爆品' : ''},
];

function LongTermBoostSection({monitoring, renderRows}: {
  monitoring: LongTermMonitoring;
  renderRows: (items: Alert[], batch: BatchSelection<Alert>, label: string) => ReactNode;
}) {
  const [expanded, setExpanded] = useState(false);
  const [scope, setScope] = useState('');
  const {items, totalCount, exemptedNoActivityCount, withActivityCount} = monitoring;
  const scoped = scope ? items.filter(item => item.exemptScope === scope) : items;
  const {options, active:activeCategory, rows:filtered, setCategory} = useAlertCategories(scoped);
  const batch = useBatchSelection<Alert>(filtered, JSON.stringify([scope, activeCategory]), item => item.alertKey);
  const label = '流量长期加速中';
  return <section className="panel patrol-list" id="patrol-long-term-boost" aria-labelledby="patrol-long-term-title">
    <div className="sectionhead">
      <div>
        <h2 id="patrol-long-term-title">流量长期加速中（已豁免）</h2>
        <p className="panelnote">共 {totalCount} 件 · 无活动已豁免 {exemptedNoActivityCount} 件 · 已报活动 {withActivityCount} 件（已移出健康预警与待调价，仅保留爆品高危提醒）</p>
      </div>
      <button className="patrol-detail-toggle" type="button" aria-expanded={expanded}
        aria-controls="patrol-long-term-details" onClick={() => setExpanded(!expanded)}>
        {expanded ? '收起' : `展开明细（${totalCount}）`}
      </button>
    </div>
    {expanded && <div id="patrol-long-term-details">
      <PatrolFilters label={label + '状态筛选'} value={scope} onChange={setScope} options={[
        {value:'', label:'全部', count:totalCount},
        {value:'no_activity', label:'无活动已豁免', count:exemptedNoActivityCount},
        {value:'enrolled', label:'已报活动', count:withActivityCount},
      ]}/>
      <PatrolCategoryFilters label={label} filter={activeCategory} options={options} onChange={setCategory}/>
      {filtered.length ? <>
        <BatchSelectionTools selection={batch} total={filtered.length} label={label}
          copyFields={[{label:'SPU', value:item => item.spuId}, {label:'SKC', value:item => item.skcIds || []}]}
          columns={longTermColumns}/>
        <div className="buttons"><Button type="button" size="sm" variant="outline" disabled={!batch.selectedRows.length}
          onClick={() => exportPatrolCsv(batch.selectedRows, longTermColumns, '巡店长期加速豁免.csv')}>导出所选 CSV</Button></div>
        {renderRows(batch.visibleRows, batch, label)}
      </> : <p className="panelnote">当前筛选暂无商品。</p>}
    </div>}
  </section>;
}

function ageText(row?: Freshness | null) {
  if (!row) return '无';
  if (row.ageMinutes == null) return stamp(row.captured);
  const minutes = Math.round(row.ageMinutes);
  return stamp(row.captured) + ' · ' + (minutes < 60 ? minutes + ' 分钟前' : (minutes / 60).toFixed(1) + ' 小时前') + (row.stale ? ' · 已过期' : '');
}

function collectionNotice(sources?: Sources) {
  if (!sources) return null;
  const overdue = [];
  const inaccurate = [];
  const missing = [];
  let needsCoreSync = false;
  let needsAdsSync = false;
  let maxMinutes = 0;
  for (const [key, label] of [...CORE_SOURCES, ...ANALYTICS_SOURCES]) {
    const row = sources[key];
    if (key === 'flow' && (!('flow' in sources) || row == null)) continue;
    if (key === 'ads' && (!('ads' in sources) || row == null || (row.hasHistory !== true && !row.captured))) continue;
    const minutes = row?.ageMinutes;
    if (!row?.captured && minutes == null) {
      missing.push(label);
    } else if (row?.stale === true || (minutes != null && minutes >= STALE_MINUTES)) {
      overdue.push(label);
      maxMinutes = Math.max(maxMinutes, minutes ?? 0);
    } else if (row?.accurate === false) {
      inaccurate.push(label);
    } else {
      continue;
    }
    if (key === 'ads') needsAdsSync = true;
    else needsCoreSync = true;
  }
  if (!needsCoreSync && !needsAdsSync) return null;
  const hours = maxMinutes > STALE_MINUTES ? (maxMinutes / 60).toFixed(1) : '';
  const overdueBadge = hours ? `最久已 ${hours} 小时未更新` : '超过 12 小时未采集';
  return {
    needsCoreSync, needsAdsSync,
    badge: overdue.length ? overdueBadge : inaccurate.length ? '近 12 小时未获取准确数据' : '尚未完成首次采集',
    details: [overdue.length ? `「${overdue.join('、')}」采集已超期。` : '',
      inaccurate.length ? `「${inaccurate.join('、')}」近 12 小时未获取到准确数据。` : '',
      missing.length ? `「${missing.join('、')}」尚未完成首次采集。` : ''].join(''),
  };
}

export default function Patrol({
  preferredMall = '',
  collectorVersion = '',
  collectorClientId = '',
  collectorAuthPaused = false,
  collectorBar,
  active,
  onOpen,
  onTrackSpu,
  onPatrolSummary,
  settingsOpen,
  onCloseSettings,
  guideTarget,
  guideActions,
  spuTitles,
}: {
  preferredMall?: string;
  collectorVersion?: string;
  collectorClientId?: string;
  collectorAuthPaused?: boolean;
  collectorBar?: ReactNode;
  active: boolean;
  onOpen: () => void;
  onTrackSpu: (spuId: string) => void;
  onPatrolSummary: (summary: PatrolSummary | null) => void;
  settingsOpen: boolean;
  onCloseSettings: () => void;
  guideTarget: PatrolGuideEntry | null;
  guideActions: Ref<PatrolGuideActions>;
  spuTitles: ReadonlyMap<string, string>;
}) {
  const {professional, setMode} = useWorkbenchMode();
  const [data, setData] = useState<State | null>(null);
  const [notifyState, setNotifyState] = useState<NotifyState | null>(null);
  const [notifyBusy, setNotifyBusy] = useState(false);
  const [notifyNotice, setNotifyNotice] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [handled, setHandled] = useState('');
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [expanded, setExpanded] = useState<Partial<Record<PatrolDetail, boolean>>>({});
  const [healthReason, setHealthReason] = useState('');
  const [strategyCategory, setStrategyCategory] = useState('');
  const [inventoryType, setInventoryType] = useState('');
  const [status, setStatus] = useState('');
  const [dismissal, setDismissal] = useState<{key: string; at: number} | null>(null);
  const [collectionBusy, setCollectionBusy] = useState(false);
  const [collectionError, setCollectionError] = useState('');
  const [collectionFeedback, setCollectionFeedback] = useState('');
  const scope = useRef(preferredMall);
  const lists = useRef<HTMLDivElement>(null);
  const healthList = useRef<HTMLElement>(null);
  const trafficList = useRef<HTMLElement>(null);
  const shopList = useRef<HTMLElement>(null);
  const inventoryList = useRef<HTMLElement>(null);
  const shopQuietToggle = useRef<HTMLButtonElement>(null);
  const noticeDialog = useRef<HTMLDialogElement>(null);
  const settingsDialog = useMingyueDialog(settingsOpen);
  const located = useRef<PatrolGuideEntry>(null);
  const highlightTimer = useRef<number>(undefined);
  const manualRead = useRef(false);
  const dashboardRevision = useRef('');
  const activeRead = useRef<AbortController | null>(null);
  const collecting = useRef(false);
  const lastFingerprint = useRef('');

  const loadNotify = useCallback(async (signal?: AbortSignal) => {
    if (!preferredMall) return;
    try {
      const info = await api<NotifyState>('/api/patrol/notifications?mall_id=' + encodeURIComponent(preferredMall), undefined, signal);
      if (scope.current === preferredMall && !signal?.aborted && typeof info?.enabled === 'boolean') {
        setNotifyState(info);
      }
    } catch {
      // Optional endpoint: older mocks/servers gracefully skip
    }
  }, [preferredMall]);

  const load = useCallback(async (signal?: AbortSignal, manual = false) => {
    if (!preferredMall) return '请选择单个店铺查看巡店预警。';
    if (manualRead.current || (activeRead.current && !manual)) return '正在重读本地巡店数据。';
    activeRead.current?.abort();
    const request = new AbortController();
    activeRead.current = request;
    const cancel = () => request.abort();
    signal?.addEventListener('abort', cancel, {once: true});
    let timedOut = false;
    const timeout = window.setTimeout(() => {
      timedOut = true;
      cancel();
    }, 20000);
    if (manual) {
      manualRead.current = true;
      setRefreshing(true);
    }
    try {
      const result = await readDashboard<State>(
        '/api/patrol/state?mall_id=' + encodeURIComponent(preferredMall),
        manual ? '' : dashboardRevision.current,
        request.signal,
      );
      if (scope.current !== preferredMall || request.signal.aborted) return '店铺已切换，请重新刷新。';
      dashboardRevision.current = result.revision;
      const value = result.data;
      if (!value) {
        setError('');
        void loadNotify(signal);
        return '巡店清单与上次相同。';
      }
      const fingerprint = JSON.stringify({
        uncleared: value.health?.unclearedCount,
        keys: (value.health?.items || []).map((item) => [item.alertKey, item.cleared]),
        traffic: {
          keys: (value.trafficAttention?.items || []).map((item) => [item.alertKey, item.cleared]),
          uncleared: value.trafficAttention?.unclearedCount,
          coverage: value.trafficAttention?.coverage,
          available: value.trafficAttention?.available,
          gap: value.trafficAttention?.gap,
        },
        sources: value.sources,
        shopAttention: value.shopAttention,
        deadlines: value.orderDeadlines?.captured,
        strategyMonitoring: value.strategyMonitoring,
        inventoryMonitoring: value.inventoryMonitoring,
        longTerm: value.longTermBoostMonitoring?.items.map(item => [item.spuId, item.exemptScope, item.isHot]),
      }, (key, entry) => key === 'ageMinutes' ? undefined : entry);
      setData(value);
      setError('');
      void loadNotify(signal);
      if (manual) {
        const changed = fingerprint !== lastFingerprint.current;
        lastFingerprint.current = fingerprint;
        const staleBoost = (value.health?.items || []).filter((item) => item.acceleratorFromStale).length;
        setStatus(
          (changed ? '已重新读取本地库，清单有变化。' : '已重新读取本地库，清单与上次相同。')
          + ' 健康预警待处理 ' + (value.health?.unclearedCount ?? 0) + ' 条，流量待关注待处理 '
          + (value.trafficAttention?.unclearedCount ?? value.trafficAttention?.items.filter((item) => !item.cleared).length ?? 0) + ' 条'
          + '；客服与订单提醒 ' + (value.shopAttention?.unclearedCount ?? 0) + ' 项'
          + (value.inventoryMonitoring ? '；店铺库存待补货 ' + value.inventoryMonitoring.warehousePendingCount + ' 件商品' : '')
          + (staleBoost ? '；其中 ' + staleBoost + ' 条仍用较旧加速器快照（需在商品状态页点「更新加速器状态」）' : '')
          + ' · ' + stamp(value.generatedAt)
        );
        return changed ? '已重新读取本地库，巡店清单有变化。' : '已重新读取本地库，巡店清单与上次相同。';
      } else {
        lastFingerprint.current = fingerprint;
      }
    } catch (reason: unknown) {
      if (timedOut && activeRead.current === request) {
        const message = '巡店数据读取超时，请稍后刷新。';
        setError(message);
        if (manual) setStatus(message);
        return message;
      }
      if (scope.current === preferredMall && reason instanceof Error && reason.name !== 'AbortError') {
        setError(reason.message);
        if (manual) setStatus('刷新失败：' + reason.message);
      }
      return reason instanceof Error ? '刷新失败：' + reason.message : '巡店预警刷新失败。';
    } finally {
      window.clearTimeout(timeout);
      signal?.removeEventListener('abort', cancel);
      if (activeRead.current === request) activeRead.current = null;
      if (manual && !activeRead.current) {
        manualRead.current = false;
        setRefreshing(false);
      }
    }
    return '已重新读取本地巡店数据。';
  }, [preferredMall, loadNotify]);

  useEffect(() => {
    scope.current = preferredMall;
    setStatus('');
    setNotifyNotice('');
    setHealthReason('');
    setHealthCategory(allCategories);
    setTrafficCategory(allCategories);
    setStrategyCategory('');
    setStrategyProductCategory(allCategories);
    setInventoryType('');
    setInventoryCategory(allCategories);
    lastFingerprint.current = '';
    dashboardRevision.current = '';
    manualRead.current = false;
    setRefreshing(false);
    const controller = new AbortController();
    const initial = setTimeout(() => { void load(controller.signal); }, 0);
    const tick = () => { if (!document.hidden) void load(controller.signal); };
    const timer = setInterval(tick, 15000);
    document.addEventListener('visibilitychange', tick);
    return () => {
      scope.current = '';
      activeRead.current?.abort();
      activeRead.current = null;
      controller.abort();
      clearTimeout(initial);
      clearInterval(timer);
      document.removeEventListener('visibilitychange', tick);
    };
  }, [load, preferredMall]);

  const current = data?.mallId === preferredMall ? data : null;
  const deadlines = useDeadlines(current?.orderDeadlines);
  const notice = collectionNotice(current?.sources);
  const dismissalKey = `mingyue.patrol.staleNoticeDismissed.${preferredMall}`;
  const showNotice = !settingsOpen && !!notice && dismissal?.key === dismissalKey && Date.now() - dismissal.at >= NOTICE_SNOOZE_MS;

  useEffect(() => {
    if (!preferredMall) return;
    let at = 0;
    try { at = Number(localStorage.getItem(dismissalKey)) || 0; } catch {}
    setDismissal({key: dismissalKey, at});
  }, [dismissalKey, preferredMall]);

  const sourcesFresh = !!current?.sources && !notice;
  useEffect(() => {
    if (!sourcesFresh) return;
    setCollectionFeedback('');
    if (dismissal?.key !== dismissalKey || !dismissal.at) return;
    try { localStorage.removeItem(dismissalKey); } catch {}
    setDismissal({key: dismissalKey, at: 0});
  }, [dismissal, dismissalKey, sourcesFresh]);

  useEffect(() => {
    const dialog = noticeDialog.current;
    if (showNotice && dialog && !dialog.open) dialog.showModal();
    if (!showNotice && dialog?.open) dialog.close();
  }, [showNotice]);

  function dismissNotice() {
    const at = Date.now();
    try { localStorage.setItem(dismissalKey, String(at)); } catch {}
    setDismissal({key: dismissalKey, at});
    setCollectionError('');
  }

  async function collectNow(taskType: 'full_sync' | 'ads' | 'product_status' | 'order_deadlines' = 'full_sync') {
    if (collectorAuthPaused) {
      setCollectionError(COLLECTOR_LOGIN_REQUIRED);
      return COLLECTOR_LOGIN_REQUIRED;
    }
    if (!preferredMall || !collectorClientId) {
      const message = '请切换到已连接浏览器助手的店铺再采集。';
      setCollectionError(message);
      return message;
    }
    if (collecting.current) return '正在下发后台静默同步。';
    const keepNotice = taskType === 'ads' && showNotice && notice?.needsCoreSync;
    collecting.current = true;
    setCollectionBusy(true);
    setCollectionError('');
    try {
      const control = await api<{
        clients?: Record<string, {mall_id?: string; at?: string; auto_state?: {auth_paused?: boolean}}>;
        commands?: {mall_id: string; kind: string; status: string; scheduled?: boolean}[];
      }>('/api/collector/control');
      if (scope.current !== preferredMall) return '店铺已切换，请重新确认采集范围。';
      const client = control.clients?.[collectorClientId];
      if (client?.auto_state?.auth_paused === true) throw Error(COLLECTOR_LOGIN_REQUIRED);
      if (!client) throw Error('所选浏览器助手未连接，请刷新后重试。');
      if (client.mall_id !== preferredMall) throw Error('浏览器店铺已切换，请刷新后重试。');
      if (!(Date.now() - Date.parse(client.at || '') <= 120_000)) throw Error('所选浏览器助手已离线，请恢复连接后重试。');
      if (showNotice && control.commands?.some(command => command.mall_id === preferredMall && !command.scheduled
          && ['queued', 'running'].includes(command.status) && command.kind !== taskType)) {
        throw Error('这个店铺已有其他手动采集任务，请等它完成后再补采。');
      }
      const result = taskType === 'full_sync' ? await requestFullCollection(preferredMall, collectorClientId)
        : await api<{message?: string; command_id?: string}>('/api/collector/collect-now', {
        mall_id: preferredMall,
        task_type: taskType,
        client_id: collectorClientId,
      });
      if (taskType !== 'full_sync') wakeCollector();
      const feedback = taskType === 'order_deadlines' && result.message ? result.message : result.command_id ? '已下发后台静默同步。' : result.message || '已下发后台静默同步。';
      if (scope.current !== preferredMall) return feedback;
      setCollectionFeedback(feedback);
      if (!active || keepNotice) mingyueToast({title: feedback, tone: 'jade', seal: '采'});
      if (!keepNotice && taskType !== 'product_status') dismissNotice();
      return feedback;
    } catch (reason: unknown) {
      const message = reason instanceof Error ? reason.message : '静默采集发起失败。';
      if (scope.current === preferredMall) setCollectionError(message);
      return message;
    } finally {
      collecting.current = false;
      if (scope.current === preferredMall) setCollectionBusy(false);
    }
  }
  useImperativeHandle(guideActions, () => ({
    collect: () => collectNow('full_sync'),
    refresh: () => busy ? Promise.resolve('正在处理巡店事务，请稍后刷新。') : load(undefined, true),
  }));

  const signature = current
    ? [preferredMall, current.window.date, current.window.slot, deadlines.signature,
      ...current.health.items.filter((i) => !i.cleared).map((i) => i.alertKey),
      ...current.trafficAttention.items.filter((i) => !i.cleared).map((i) => i.alertKey),
      ...(current.inventoryMonitoring?.items || []).filter(item => !item.cleared && item.stockTypes.includes('warehouse')).map(item => item.alertKey),
      ...(current.shopAttention?.items || []).filter(i => i.status === 'attention' && !i.cleared).map(i => i.alertKey)].join('|')
    : '';
  // Non-blocking warn: any uncleared alerts. Dismiss lasts until remount/refresh or alert set changes.
  const healthUncleared = current?.health.unclearedCount ?? 0;
  const hotUncleared = current?.health.hotUnclearedCount ?? 0;
  const trafficUncleared = current?.trafficAttention.unclearedCount ?? current?.trafficAttention.items.filter((item) => !item.cleared).length ?? 0;
  const shopUncleared = current?.shopAttention?.unclearedCount ?? 0;
  const inventory = current?.inventoryMonitoring;
  const warehousePending = inventory?.warehousePendingCount ?? 0;
  const hotActivityPending = inventory?.hotActivityPendingCount ?? 0;
  const pendingTotal = deadlines.pending + (current?.pending ?? (healthUncleared + trafficUncleared + shopUncleared + warehousePending));
  const shouldWarn = !!current && (deadlines.pending > 0 || (current.warnModal ?? current.forceModal)) && pendingTotal > 0;
  const showWarn = shouldWarn && handled !== signature;

  const healthItems = (current?.health.items || []).filter(item => !item.cleared);
  const reasonCounts = new Map<string, number>();
  healthItems.forEach(item => item.reasons.forEach(reason => reasonCounts.set(reason, (reasonCounts.get(reason) || 0) + 1)));
  const activeHealthReason = reasonCounts.size > 1 && reasonCounts.has(healthReason) ? healthReason : '';
  const reasonFilteredHealth = activeHealthReason ? healthItems.filter(item => item.reasons.includes(activeHealthReason)) : healthItems;
  const {options:healthCategoryOptions, active:activeHealthCategory, rows:filteredHealth, setCategory:setHealthCategory} =
    useAlertCategories(reasonFilteredHealth);
  const trafficItems = (current?.trafficAttention.items || []).filter(item => !item.cleared);
  const {options:trafficCategoryOptions, active:activeTrafficCategory, rows:filteredTraffic, setCategory:setTrafficCategory} =
    useAlertCategories(trafficItems);
  const strategy = current?.strategyMonitoring;
  const strategyItems = (strategy?.items || []).filter(item => !item.cleared);
  const strategyCounts: Record<StrategyCategory, number> = {
    eligible_not_enrolled: strategyItems.filter(item => item.categories?.includes('eligible_not_enrolled')).length,
    needs_price_adjustment: strategyItems.filter(item => item.categories?.includes('needs_price_adjustment')).length,
  };
  const reasonFilteredStrategy = strategyCategory
    ? strategyItems.filter(item => item.categories?.some(category => category === strategyCategory)) : strategyItems;
  const {options:strategyCategoryOptions, active:activeStrategyProductCategory, rows:filteredStrategy, setCategory:setStrategyProductCategory} =
    useAlertCategories(reasonFilteredStrategy);
  const trafficCoverage = current?.trafficAttention.coverage;
  const trafficComplete = !!trafficCoverage && trafficCoverage.fresh === trafficCoverage.total && trafficCoverage.unknown === 0 && trafficCoverage.stale === 0;
  const healthBatch = useBatchSelection(filteredHealth, JSON.stringify([preferredMall, 'health', activeHealthReason, activeHealthCategory]), item => item.alertKey);
  const healthTrafficEntry=useTrafficAcceleratorEntry(current?.mallId || '',
    (healthBatch.selectedRows.length ? healthBatch.selectedRows : filteredHealth.filter(item=>item.reasons.includes('有活动无加速器')))
      .map(item=>String(item.spuId)));
  const trafficBatch = useBatchSelection(filteredTraffic, JSON.stringify([preferredMall, 'traffic', activeTrafficCategory]), item => item.alertKey);
  const strategyBatch = useBatchSelection(filteredStrategy, JSON.stringify([preferredMall, 'strategy', strategyCategory, activeStrategyProductCategory]), item => item.alertKey);
  const inventoryItems = (inventory?.items || []).filter(item => !item.cleared).sort((first, second) =>
    Number(second.isHot) - Number(first.isHot));
  const threshold = inventory?.items?.[0]?.stockThreshold;
  const stockLimit = threshold == null ? '低于本店阈值' : '< ' + threshold;
  const inventoryByType = inventoryItems.filter(item => matchesInventoryType(item, inventoryType));
  const {options:inventoryCategoryOptions, active:activeInventoryCategory, rows:filteredInventory, setCategory:setInventoryCategory} =
    useAlertCategories(inventoryByType);
  const inventoryBatch = useBatchSelection(filteredInventory, JSON.stringify([preferredMall, 'inventory', inventoryType, activeInventoryCategory]), item => item.alertKey);

  async function updateNotifySettings(patch: Record<string, unknown>) {
    setNotifyBusy(true);
    setNotifyNotice('');
    try {
      const next = await api<NotifyState>('/api/patrol/notifications/settings', {
        mall_id: preferredMall,
        ...patch,
      });
      setNotifyState(next);
      setNotifyNotice(
        next.enabled === false
          ? '已暂停 Windows 桌面推送'
          : `Windows 桌面推送已生效（未处理每 ${next.repeatMinutes ?? 10} 分钟自动重推）`,
      );
    } catch (reason: unknown) {
      setNotifyNotice(reason instanceof Error ? '设置未生效：' + reason.message : '设置未生效');
    } finally {
      setNotifyBusy(false);
    }
  }

  async function sendTestNotify() {
    setNotifyBusy(true);
    setNotifyNotice('');
    try {
      const res = await api<{success?: boolean; message?: string}>('/api/patrol/notifications/test', {
        mall_id: preferredMall,
      });
      setNotifyNotice(res.message || '测试通知已发送，请查看 Windows 屏幕右下角');
      void loadNotify();
    } catch (reason: unknown) {
      setNotifyNotice(reason instanceof Error ? '测试发送失败：' + reason.message : '测试发送失败');
    } finally {
      setNotifyBusy(false);
    }
  }

  async function handle() {
    setBusy(true);
    try {
      await api('/api/patrol/action', {mall_id: preferredMall, action: 'open'});
      if (scope.current === preferredMall) {
        setHandled(signature);
        onOpen();
        setTimeout(() => lists.current?.scrollIntoView({behavior: 'smooth'}), 0);
      }
    } catch (reason: unknown) {
      if (scope.current === preferredMall) setError(reason instanceof Error ? reason.message : '操作失败');
    } finally {
      setBusy(false);
    }
  }

  async function clear(item: Pick<Alert, 'alertKey' | 'spuId' | 'kind'>) {
    setBusy(true);
    try {
      await api('/api/patrol/clear', {
        mall_id: preferredMall, alert_key: item.alertKey, spu_id: item.spuId, kind: item.kind,
        note: notes[item.alertKey] || '',
      });
      await load(undefined, true);
    } catch (reason: unknown) {
      if (scope.current === preferredMall) setError(reason instanceof Error ? reason.message : '操作失败');
    } finally {
      setBusy(false);
    }
  }

  function batchTools(batch:typeof healthBatch,total:number,label:string) {
    return <BatchSelectionTools selection={batch} total={total} label={label}
      copyFields={[{label:'SPU',value:item=>item.spuId},{label:'SKC',value:item=>item.skcIds||[]}]}
      columns={label === '流量待关注' ? patrolColumns : strategyColumns}/>;
  }
  function alerts(items: Alert[],batch:typeof healthBatch,label:string) {
    return items.map(item => {
      const category = alertCategory(item);
      const hot = item.priority === 'hot' || item.isHot;
      const exempt = item.kind === 'long_term_boost';
      const previewImages = sanitizeImageList(item.images, item.imageUrl);
      const previewTitle = item.title || spuTitles.get(item.spuId) || ('SPU ' + item.spuId);
      return <article key={item.alertKey} className="patrol-alert-item" data-guide-key={item.alertKey} tabIndex={-1}>
        <div className="patrol-alert-thumb">
          {previewImages[0]
            ? <button type="button" className="product-thumb-preview-btn" style={{width: '100%', height: '100%', border: 0, borderRadius: 'inherit'}}
                title="点击查看商品大图" aria-label={`查看 ${previewTitle} 大图`}
                onClick={() => openProductImagePreview({title: previewTitle, spuId: item.spuId, images: previewImages})}>
                <img src={previewImages[0]} alt={'SPU ' + item.spuId} width={74} height={74} style={{width: '100%', height: '100%', objectFit: 'cover'}} loading="lazy" referrerPolicy="no-referrer" />
              </button>
            : <span className="panelnote" style={{margin:0}}>无图</span>}
        </div>
        <div>
          <div style={{display:'flex',alignItems:'center',justifyContent:'space-between',gap:8,flexWrap:'wrap'}}>
            <strong><ProductTitlePreview title={previewTitle} spuId={item.spuId} images={previewImages}>SPU {item.spuId}</ProductTitlePreview></strong>
            <label className="batch-row-check" style={{marginBottom:0}}><input type="checkbox" aria-label={'选择'+label+' SPU '+item.spuId} checked={batch.isSelected(item)} onChange={e=>batch.toggle(item,e.target.checked)}/>选择</label>
          </div>
          {(item.title || spuTitles.get(item.spuId)) && <div className="panelnote" style={{margin:'2px 0 0',fontWeight:500,color:'var(--ink-deep)'}}><ProductTitlePreview title={previewTitle} spuId={item.spuId} images={previewImages}>{item.title || spuTitles.get(item.spuId)}</ProductTitlePreview></div>}
          {!!item.skcIds?.length && <small className="panelnote" style={{overflowWrap:'anywhere'}}>SKC {item.skcIds.join(' / ')}</small>}
          <div style={{display:'flex',gap:6,flexWrap:'wrap',marginTop:6}}>
            {exempt && <span className="tag green">流量长期加速中</span>}
            {hot && (exempt ? <span className="tag green">爆品</span>
              : <span className="tag red">{item.kind === 'traffic_attention' ? '爆品 · 疑似调价单' : '爆品高危'}</span>)}
            {item.reasons.map((reason) =>
            <span key={reason} className={exempt ? 'tag green' : item.kind === 'strategy' ? 'tag patrol-strategy-reason' : 'tag red'}>{reason}</span>)}</div>
          <p className="panelnote" style={{marginTop:8}}>
            {[item.saleStatusLabel || '在售',
              category ? '类目：' + category : '',
              item.activityStatusLabel || '',
              item.activityNames?.length ? item.activityNames.join(' / ') : '',
              '加速器：' + (item.acceleratorStatusLabel || '待确认') + (item.acceleratorFromStale && !item.trafficAttentionFromStale ? '（加速器快照较旧）' : ''),
              item.trafficAttentionFromStale ? '快照较旧' : '',
            ].filter(Boolean).join(' · ')}
          </p>
          {!exempt && item.strategySummary && <p className="panelnote patrol-strategy-summary">{item.strategySummary}</p>}
          {item.hotAlertSummary && <p className="panelnote">{item.hotAlertSummary}</p>}
          {exempt ? <Button variant="outline" size="sm" onClick={() => onTrackSpu(item.spuId)}>查看全程追踪</Button>
            : item.cleared
            ? <span className="tag green" style={{marginTop:8}}>已消警</span>
            : <div className="buttons" style={{marginTop:10}}>
                {hot && <Button variant="outline" size="sm" onClick={() => onTrackSpu(item.spuId)}>查看全程追踪</Button>}
                <input className="patrol-alert-note" aria-label={'消警备注 ' + item.spuId} placeholder="处理备注（选填）" value={notes[item.alertKey] || ''} onChange={(event) => setNotes({...notes, [item.alertKey]: event.target.value})} />
                <Button size="sm" disabled={busy || refreshing} onClick={() => clear(item)}>确认已处理并消警</Button>
              </div>}
        </div>
      </article>;
    });
  }

  const pendingText = `健康预警 ${healthUncleared} 条、流量待关注 ${trafficUncleared} 条、客服与订单提醒 ${shopUncleared} 项`
    + (deadlines.pending ? `、订单时效 ${deadlines.pending} 单（发货逾期 ${deadlines.counts.lateShip}，超预计未签收 ${deadlines.counts.lateDelivery}）` : '')
    + (warehousePending ? `、店铺库存补货 ${warehousePending} 件商品` : '') + '未处理'
    + (hotUncleared ? `，其中爆品高危 ${hotUncleared} 件` : '');
  const shopItems: ShopAlert[] = current?.shopAttention?.items || [
    ['customer_service', '客服中心 / 消费者咨询'], ['cancellations', '取消订单'], ['refunds', '退货 / 退款'],
  ].map(([badgeKind, label]) => ({alertKey:badgeKind, badgeKind, label, kind:'shop_attention', spuId:'',
    status:'unknown', cleared:false, message:'尚未采集，请加载最新版助手并保持商家后台登录、页面打开'}));
  const shopUnknown = shopItems.filter(item => item.status === 'unknown').length;
  const deadlinesUnknown = current?.orderDeadlines !== undefined && (!deadlines.fresh || deadlines.counts.review > 0);
  const needsReview = deadlinesUnknown || shopUnknown > 0 || !trafficComplete || !!notice || !!error || !!inventory?.gap;

  useEffect(() => {
    if (!current) {
      onPatrolSummary(null);
      return;
    }
    const entries: PatrolGuideEntry[] = [];
    for (const [detail, label, items] of [
      ['health', '健康预警', current.health.items], ['traffic', '流量待关注', current.trafficAttention.items],
      ['inventory', '库存补货提醒', current.inventoryMonitoring?.items || []],
    ] as const) {
      for (const item of items) {
        if (item.cleared) continue;
        const title = item.title || spuTitles.get(item.spuId);
        entries.push({detail, key: item.alertKey, label: `SPU ${item.spuId}${title ? ` · ${title}` : ''}`,
          description: `${label} · ${item.reasons.join(' · ') || '待处理'}`,
          keywords: [item.spuId, ...item.reasons, ...(item.tags || []), ...(item.activityNames || []),
            ...(item.skcIds || []), ...(item.skuIds || []), ...(item.skuCodes || [])]});
      }
    }
    for (const item of current.shopAttention?.items || []) {
      entries.push({detail: 'shop', key: item.alertKey, label: item.label,
        description: `客服与订单提醒 · ${item.status === 'unknown' ? '待核对' : item.cleared ? '已处理' : item.status === 'clear' ? '无红点' : '待处理'}`,
        keywords: []});
    }
    onPatrolSummary({mallId: current.mallId, entries, needsReview, shopPending: shopUncleared + deadlines.pending, inventoryPending: warehousePending, pendingTotal});
  }, [current, needsReview, shopUncleared, deadlines.pending, warehousePending, pendingTotal, onPatrolSummary, spuTitles]);

  const shopCounts = [shopUncleared || !shopUnknown ? `待处理 ${shopUncleared}` : '', shopUnknown ? `待核对 ${shopUnknown}` : ''].filter(Boolean).join(' · ');
  const quietShopItems = shopItems.filter(item => item.status === 'clear');
  const shopAllClear = quietShopItems.length === shopItems.length && shopUnknown === 0 && shopUncleared === 0;
  const healthQuiet = !healthItems.length || (healthUncleared === 0 && healthItems.every(item => item.cleared));
  const trafficQuiet = !trafficItems.length || (trafficUncleared === 0 && trafficItems.every(item => item.cleared));
  const healthFolded = healthQuiet && !expanded.health;
  const trafficFolded = trafficQuiet && !expanded.traffic;
  const quietLedger = healthFolded ? (trafficFolded ? 'both' : 'health') : (trafficFolded ? 'traffic' : undefined);
  const zen = !deadlinesUnknown && !deadlines.pending && healthUncleared === 0 && trafficUncleared === 0 && shopUncleared === 0 && shopUnknown === 0
    && !strategy?.unclearedCount && !inventory?.unclearedCount && !inventory?.gap
    && !expanded.shop && !expanded.health && !expanded.traffic;
  const zenCue = useRef({mall: preferredMall, hadPending: false});
  useEffect(() => {
    if (zenCue.current.mall !== preferredMall) zenCue.current = {mall: preferredMall, hadPending: false};
    if (!current) return;
    if (pendingTotal > 0) zenCue.current.hadPending = true;
    if (zen && zenCue.current.hadPending) {
      zenCue.current.hadPending = false;
      if (active) playMingyueSound('zen');
    }
  }, [active, current, pendingTotal, preferredMall, zen]);
  const trafficEmpty = trafficComplete
    ? trafficCoverage?.total ? '当前完整快照暂无流量待关注商品。' : '当前在售商品范围为空。'
    : '流量标记尚未完整确认。';
  const detailTargets = {shop: shopList, health: healthList, traffic: trafficList, inventory: inventoryList};
  const compact = {shop: quietShopItems.length > 0, health: healthQuiet, traffic: trafficQuiet, inventory: false};

  useEffect(() => {
    if (!guideTarget || !active || !current || showNotice || located.current === guideTarget) return;
    const {detail, key} = guideTarget;
    const folded = detail === 'health' ? healthFolded : detail === 'traffic' ? trafficFolded
      : detail === 'shop' && !expanded.shop && shopItems.some(item => item.alertKey === key && item.status === 'clear');
    if (folded) {
      setExpanded(previous => ({...previous, [detail]: true}));
      return;
    }
    const section = detail === 'inventory' ? inventoryList : detail === 'shop' ? shopList : detail === 'health' ? healthList : trafficList;
    if (detail !== 'shop') {
      const [batch, items] = detail === 'inventory' ? [inventoryBatch, inventoryItems]
        : detail === 'health' ? [healthBatch, healthItems] : [trafficBatch, trafficItems];
      const index = batch.allVisibleRows.findIndex(item => item.alertKey === key);
      if (index < 0) {
        const targetItem = items.find(item => item.alertKey === key);
        if (targetItem) {
          const category = alertCategory(targetItem) || '未分类';
          const activeCategory = detail === 'inventory' ? activeInventoryCategory : detail === 'health' ? activeHealthCategory : activeTrafficCategory;
          const hiddenByCategory = !matchesCategory(activeCategory, category);
          const hiddenByReason = detail === 'health' && activeHealthReason && !targetItem.reasons.includes(activeHealthReason);
          const hiddenByStock = detail === 'inventory' && !inventoryByType.some(item => item.alertKey === key);
          if (hiddenByStock) setInventoryType('');
          if (hiddenByReason) setHealthReason('');
          if (hiddenByCategory) {
            if (detail === 'health') setHealthCategory(allCategories);
            else if (detail === 'inventory') setInventoryCategory(allCategories);
            else setTrafficCategory(allCategories);
          }
          if (hiddenByReason || hiddenByCategory || hiddenByStock) return;
          if (batch.onlySelected) {
            batch.toggleView();
            return;
          }
        }
      }
      const targetPage = batch.pageSize > 0 ? Math.floor(index / batch.pageSize) + 1 : 1;
      if (index >= 0 && batch.page !== targetPage) {
        batch.setPage(targetPage);
        return;
      }
    }
    const row = section.current?.querySelector<HTMLElement>(`[data-guide-key="${CSS.escape(key)}"]`);
    const target = row ?? section.current;
    if (!target) return;
    located.current = guideTarget;
    if (detail === 'inventory') row?.querySelector('details')?.setAttribute('open', '');
    row?.focus({preventScroll: true});
    target.scrollIntoView({block: 'center', behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth'});
    window.clearTimeout(highlightTimer.current);
    lists.current?.querySelector('[data-guide-highlight]')?.removeAttribute('data-guide-highlight');
    target.setAttribute('data-guide-highlight', '');
    highlightTimer.current = window.setTimeout(() => target.removeAttribute('data-guide-highlight'), 2000);
  }, [active, activeHealthCategory, activeHealthReason, activeTrafficCategory, current, expanded, guideTarget,
    healthBatch, healthItems, healthFolded, shopItems, showNotice, trafficBatch, trafficItems, trafficFolded,
    activeInventoryCategory, inventoryBatch, inventoryItems, inventoryByType]);

  useEffect(() => () => window.clearTimeout(highlightTimer.current), []);
  function toggleDetail(detail: PatrolDetail) {
    setExpanded(previous => ({...previous, [detail]: !previous[detail]}));
  }

  function jumpToDetail(detail: PatrolDetail) {
    if (compact[detail]) setExpanded(previous => ({...previous, [detail]: true}));
    requestAnimationFrame(() => detailTargets[detail].current?.scrollIntoView({
      behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth',
    }));
  }

  function ledgerHeading(detail: 'health' | 'traffic', title: string, count: number, summary: string) {
    const quiet = compact[detail];
    const showToggle = quiet && (detail === 'traffic' || healthItems.length > 0 || expanded.health);
    return <div className="patrol-ledger-heading">
      <h2>{title} · 待处理 {count}</h2>
      {quiet && !expanded[detail] && <p className="panelnote">{summary}</p>}
      {showToggle && <button type="button" className="patrol-detail-toggle" aria-expanded={!!expanded[detail]}
        aria-controls={`patrol-${detail}-details`} onClick={() => toggleDetail(detail)}>
        {expanded[detail] ? '收起查看' : '展开查看'}
      </button>}
    </div>;
  }

  const versionParts = collectorVersion.split('.').map(Number);
  const sidebarVersionOld = /^\d+\.\d+\.\d+$/.test(collectorVersion) && (versionParts[0] === 0 && (versionParts[1] < 20 || versionParts[1] === 20 && versionParts[2] < 25));
  const slotLabel = current?.window.slot === 'morning' ? '上午 09:00–12:00' : current?.window.slot === 'afternoon' ? '下午 14:00–18:00' : '';
  const warnText = current?.window.active
    ? `当前是北京时间${slotLabel}巡店时段，还有${pendingText}。可先去巡店处理；关闭后仍可使用其他工具。`
    : `还有${pendingText}。北京时间每天 09:00–12:00、14:00–18:00 建议巡店消警；关闭后仍可使用其他工具。`;

  const notifyEnabled = notifyState?.enabled !== false;
  const repeatMinutes = notifyState?.repeatMinutes ?? 10;
  const notifySound = notifyState?.sound !== false;
  const noticeError = collectorAuthPaused ? COLLECTOR_LOGIN_REQUIRED : collectionError;

  const versionWarning = sidebarVersionOld && <p className="banner danger patrol-version-warning" role="status">当前浏览器助手为 {collectorVersion}，折叠菜单自动核对需要 0.20.25 或以上版本。请在浏览器扩展管理中重新加载「统一助手」，再刷新 Temu 页面。仅刷新网页不会加载新版扩展。</p>;
  const settingsBody = <>
    {collectorBar}
    {current && <>
    <div className="win-notify-bar" aria-label="Windows 桌面实时通知设置">
      <div className="win-notify-status">
        <span className={'win-notify-dot ' + (notifyEnabled ? 'on' : '')} />
        <span className="win-notify-title">
          {notifyEnabled ? <BellRing size={15} /> : <BellOff size={15} />}
          Windows 桌面实时推送
        </span>
        <span className={'tag ' + (notifyEnabled ? 'green' : '')}>
          {notifyEnabled ? `实时推送 · 未处理每 ${repeatMinutes} 分钟重推` : '已暂停推送'}
        </span>
        {notifyState?.lastDispatchError && (
          <span className="tag red" title={notifyState.lastDispatchError}>通知通道异常</span>
        )}
      </div>
      <div className="win-notify-controls">
        <button
          type="button"
          role="switch"
          aria-checked={notifyEnabled}
          aria-label="Windows 桌面推送开关"
          disabled={notifyBusy}
          className={'scb-switch ' + (notifyEnabled ? 'on' : 'off')}
          onClick={() => void updateNotifySettings({ enabled: !notifyEnabled })}
        >
          <span className="scb-track" aria-hidden="true">
            <span className="scb-knob" />
          </span>
          <span>{notifyEnabled ? '已开启' : '已暂停'}</span>
        </button>
        <select
          aria-label="Windows 重推间隔"
          value={String(repeatMinutes)}
          disabled={notifyBusy}
          onChange={(e) => void updateNotifySettings({ enabled: true, repeat_minutes: Number(e.target.value) })}
        >
          <option value="5">每 5 分钟重推</option>
          <option value="10">每 10 分钟重推</option>
          <option value="15">每 15 分钟重推</option>
          <option value="30">每 30 分钟重推</option>
        </select>
        <Button
          variant="outline"
          size="sm"
          disabled={notifyBusy}
          onClick={() => void updateNotifySettings({ sound: !notifySound })}
          title={notifySound ? '点击切换为静音推送' : '点击开启通知提示音'}
        >
          {notifySound ? <Volume2 size={14} /> : <VolumeX size={14} />}
          {notifySound ? '提示音开' : '静音'}
        </Button>
        <Button
          variant="outline"
          size="sm"
          disabled={notifyBusy}
          onClick={() => void sendTestNotify()}
          title="立即发送一条 Windows 原生系统通知到屏幕右下角"
        >
          <Bell size={14} />
          测试推送
        </Button>
      </div>
    </div>
    {notifyNotice && <div className="banner success" role="status">{notifyNotice}</div>}
    {status ? <div className="banner" role="status">{status}</div> : <p className="panelnote">本次打开后尚未手动刷新预警。</p>}
    {current.sources && (
      <dl className="patrol-source-details">
        {[...CORE_SOURCES, ...ANALYTICS_SOURCES, ['trafficAttention', '商品流量标记'] as const].map(([key, label]) => {
          const source = current.sources?.[key];
          if ((key === 'flow' || key === 'ads') && !source) return null;
          const inaccurate = source?.accurate === false && (key !== 'ads' || source.hasHistory || source.captured);
          return <div key={key}>
            <dt>{label}</dt>
            <dd>{inaccurate && !source.captured ? '未获取到准确数据' : ageText(source)}
              {inaccurate && source.captured && ' · 未获取到准确数据'}
              {source?.freshProducts != null && ` · 新鲜确认 ${source.freshProducts}/${source.observedProducts ?? '—'}`}</dd>
          </div>;
        })}
      </dl>
    )}
    {trafficCoverage && <p className="panelnote" aria-label="流量待关注覆盖">
      在售 {trafficCoverage.total} 件 · 新鲜确认 {trafficCoverage.fresh} 件 · 待关注标记 {trafficCoverage.attention} 件 · 无此标记 {trafficCoverage.clear} 件 · 待确认 {trafficCoverage.unknown} 件
      {trafficCoverage.stale ? `（含过期 ${trafficCoverage.stale} 件）` : ''}
    </p>}
    {current.trafficAttention.gap && <p className="panelnote" role="status">{current.trafficAttention.gap}</p>}
    {notifyEnabled && shopItems.map(item => {
      const notification = notifyState?.items?.[item.alertKey];
      if (!notification || item.cleared || item.status !== 'attention') return null;
      const minutes = Math.ceil(notification.secondsUntilNext / 60);
      return <p className="panelnote" key={item.alertKey}>
        {item.label} · 已推送 {notification.notifyCount} 次 · {minutes > 0 ? `约 ${minutes} 分钟后重推` : '即将再次提醒'}
      </p>;
    })}
    </>}
    {(!current || !collectorBar) && <p className="panelnote">{!preferredMall
      ? '请先连接当前浏览器店铺，再设置推送和查看数据源。'
      : !current ? '正在等待当前店铺的巡店数据。' : '等待浏览器助手连接后，可调整静默采集。'}</p>}
  </>;

  return <>
    {showWarn && !showNotice && (
      <div
        role="alertdialog"
        aria-modal="false"
        aria-labelledby="patrol-warn-title"
        className="patrol-toast-dialog"
      >
        <strong id="patrol-warn-title" style={{display: 'block', marginBottom: 8, fontSize: 15.5, fontFamily: 'var(--font-serif)'}}>巡店预警未处理完</strong>
        <p style={{margin: '0 0 12px', lineHeight: 1.65, fontSize: 13.5}}>{professional ? warnText : pendingText + '。可稍后去巡店处理。'}</p>
        {error && <p role="alert" style={{margin: '0 0 8px'}}>{error}</p>}
        <div className="buttons" style={{display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 10}}>
          <Button size="sm" disabled={busy} onClick={handle}>{busy ? '记录中…' : '去巡店'}</Button>
          <Button size="sm" variant="outline" disabled={busy} onClick={() => setHandled(signature)}>知道了</Button>
        </div>
      </div>
    )}
    <dialog
      ref={noticeDialog}
      className="patrol-stale-notice"
      role="dialog"
      aria-modal="true"
      aria-label="数据采集提醒公告"
      aria-describedby="patrol-stale-description"
      onCancel={(event) => {
        event.preventDefault();
        if (!collectionBusy) dismissNotice();
      }}
    >
      {notice && <>
        <span className="tag amber">{notice.badge}</span>
        <h2>数据采集提醒公告</h2>
        <p id="patrol-stale-description">{notice.details}超过 12 小时未获取到准确数据，建议立即手动采集一次。{notice.needsAdsSync ? '（商品推广需确认已登录推广后台）' : ''}</p>
        {noticeError && <p className="banner danger" role="alert">{noticeError}</p>}
        <div className="patrol-notice-actions">
          <Button title={FULL_COLLECTION_TITLE} disabled={collectionBusy} onClick={() => void collectNow()}>{collectionBusy ? '正在下发…' : '立即一键静默采集'}</Button>
          {notice.needsAdsSync && <Button variant="outline" disabled={collectionBusy}
            onClick={() => void collectNow('ads')}>手动补采商品推广</Button>}
          <Button variant="outline" disabled={collectionBusy} onClick={dismissNotice}>知道了（2 小时内不再提醒）</Button>
        </div>
      </>}
    </dialog>
    <dialog ref={settingsDialog} className="patrol-settings-dialog" aria-label="采集与通知设置"
      onCancel={event => { event.preventDefault(); onCloseSettings(); }}
      onClick={event => { if (event.target === event.currentTarget) onCloseSettings(); }}>
      {settingsOpen && <div className="patrol-settings-sheet">
        <div className="patrol-settings-heading">
          <h2>采集与通知设置</h2>
          <button type="button" autoFocus className="rabbit-dialog-close" onClick={onCloseSettings}>关闭</button>
        </div>
        {versionWarning}
        {current && current.orderDeadlines === undefined && <p className="panelnote">订单时效需要重启新版后端并重载明月工作台助手 0.33.9 或以上版本。</p>}
        {settingsBody}
        <div className="patrol-settings-mode">
          <span>{professional ? '当前为专业模式' : '当前为普通模式'} · v{workbenchRelease.version}</span>
          <Button variant="outline" size="sm" onClick={() => setMode(professional ? 'simple' : 'professional')}>
            {professional ? '切回普通模式' : '切换到专业模式'}
          </Button>
        </div>
      </div>}
    </dialog>
    {active && <div ref={lists} className="patrol-scroll">
      {collectorAuthPaused && <div className="banner warning patrol-auth-warning" role="alert">Temu 账号已掉线，自动采集已暂停。请重新登录商家后台。</div>}
      {versionWarning}
      <section className="panel patrol-overview">
        <div className="sectionhead">
          <h2>待处理事务总览</h2>
          <Button variant="outline" disabled={!preferredMall || busy || refreshing} onClick={() => load(undefined, true)}>
            {refreshing ? '正在重读本地库…' : '刷新预警'}
          </Button>
        </div>
        {!preferredMall && <p>请从「切换本机店铺」选择单个店铺查看巡店预警。</p>}
        {error && <div className="banner danger" role="alert">{error}</div>}
        {collectionError && !inventory?.gap && <p role="alert" className="banner danger">{collectionError}</p>}
        {collectionFeedback && <p className="panelnote" role="status">{collectionFeedback}</p>}
        {preferredMall && !current && !error && <div className="patrol-pulse-deck patrol-pulse-skeleton">
          {[0, 1, 2].map(column => <MingyueSkeleton key={column} />)}
        </div>}
        {current && (
          <div className="patrol-pulse-deck" aria-label="巡店健康概览">
            {([
              {detail: 'health', label: '健康预警', count: healthUncleared, sub: hotUncleared ? `含爆品高危 ${hotUncleared} 件` : ''},
              {detail: 'traffic', label: '流量待关注', count: trafficUncleared, sub: !trafficComplete ? '采集待确认' : ''},
              {detail: 'shop', label: '客服与订单提醒', count: shopUncleared, sub: shopUnknown ? `待核对 ${shopUnknown} 项` : ''},
              ...(inventory ? [{detail: 'inventory' as const, label: '店铺库存补货', count: warehousePending || hotActivityPending,
                sub: hotActivityPending
                  ? warehousePending ? `含爆品活动库存 ${hotActivityPending} 件` : `店铺库存待补 0 · 爆品活动库存不足 ${hotActivityPending} 件`
                  : inventory.gap ? '可售库存待同步' : ''}] : []),
            ] as const).map(card => (
              <button type="button" className="patrol-pulse-card" key={card.detail}
                data-pulse-tone={card.count ? card.detail === 'traffic' ? 'amber' : 'cinnabar' : 'jade'}
                aria-controls={`patrol-${card.detail}`} onClick={() => jumpToDetail(card.detail)}>
                <MingyueNumber as="strong" className="patrol-pulse-number" value={card.count} />
                <span className="patrol-pulse-label">{card.label}</span>
                {'sub' in card && card.sub && <small>{card.sub}</small>}
              </button>
            ))}
          </div>
        )}
      </section>
      {current && current.orderDeadlines !== undefined && <OrderDeadlines key={preferredMall} summary={deadlines}
        version={collectorVersion} busy={collectionBusy} sync={() => void collectNow('order_deadlines')} />}
      <PatrolHotSanctuary key={`sanctuary:${preferredMall}`} mall={preferredMall} active={active} onGoToTrackingList={onTrackSpu} />
      {current && <section className="panel patrol-list" id="patrol-shop" ref={shopList} aria-label="客服与订单红点预警">
        {(!shopAllClear || expanded.shop) && <h2>客服与订单提醒 · {shopCounts}</h2>}
        {quietShopItems.length > 0 && <div className="shop-quiet-strip">
          {shopAllClear && !expanded.shop && <h2>客服与订单提醒 <small>· {quietShopItems.length === 4 ? '四项清平，' : ''}暂无红点</small></h2>}
          {!expanded.shop && <div className="shop-quiet-tags">
            {quietShopItems.map(item => <button type="button" className="shop-quiet-tag" key={item.badgeKind}
              aria-controls="patrol-shop-details" aria-expanded={false} onClick={() => {
                toggleDetail('shop');
                shopQuietToggle.current?.focus({preventScroll: true});
              }}>
              <span className="shop-quiet-dot" aria-hidden="true" />
              <span>{item.label}</span><strong>0</strong><span className="shop-quiet-status">无红点</span>
            </button>)}
          </div>}
          <button type="button" className="patrol-detail-toggle" ref={shopQuietToggle} aria-controls="patrol-shop-details"
            aria-expanded={!!expanded.shop} onClick={() => toggleDetail('shop')}>
            {expanded.shop ? '收起无红点' : shopAllClear ? '展开明细' : '展开无红点'}
          </button>
        </div>}
        <div className="shop-alert-cards" id="patrol-shop-details">
          {shopItems.filter(item => item.status !== 'clear' || expanded.shop).map(item => (
            <article className={'shop-alert-card' + (item.status === 'attention' && !item.cleared ? ' is-attention' : '')} key={item.badgeKind}
              aria-label={item.label + '预警'} data-guide-key={item.alertKey} tabIndex={-1}>
              <div className="sectionhead"><h3>{item.label}</h3>
                <span className={'tag ' + (item.status === 'attention' ? item.cleared ? 'green' : 'red' : item.status === 'clear' ? 'green' : 'amber')}>
                  {item.status === 'attention' ? item.cleared ? '已确认处理' : '待处理' : item.status === 'clear' ? '无红点' : '待核对'}
                </span></div>
              {item.status !== 'unknown' && <strong className="shop-alert-count">{item.status === 'clear' ? '0' : item.count == null ? '有红点' : item.count + (item.countLowerBound ? '+' : '')}</strong>}
              {item.status === 'unknown' && <>
                <p className="panelnote">{item.message}</p>
                {item.captured && <small>采集：{stamp(item.captured)}</small>}
              </>}
              {item.targetUrl && <a className="external" href={item.targetUrl} target="_blank" rel="noreferrer">打开后台 ↗</a>}
              {item.status === 'attention' && !item.cleared && <div className="shop-alert-actions">
                <input aria-label={'店铺预警处理备注 ' + item.label} placeholder="处理备注（选填）" value={notes[item.alertKey] || ''} onChange={e => setNotes({...notes,[item.alertKey]:e.target.value})}/>
                <Button size="sm" disabled={busy || refreshing} onClick={() => clear(item)}>确认已处理</Button>
              </div>}
            </article>
          ))}
        </div>
      </section>}
      {current && <div className="daily-audit-grid patrol-product-lists" data-quiet-ledger={quietLedger}>
        <section className="panel patrol-list" id="patrol-health" ref={healthList}>
          {ledgerHeading('health', '健康预警', healthUncleared, '当前无待处理异常')}
          <div id="patrol-health-details" hidden={healthFolded}>
            {reasonCounts.size > 1 && <PatrolFilters label="健康预警原因筛选" value={activeHealthReason} onChange={setHealthReason}
              options={[{value:'',label:'全部',count:healthItems.length},
                ...Array.from(reasonCounts, ([reason,count]) => ({value:reason,label:reason,count}))]}/>}
            <PatrolCategoryFilters label="健康预警" filter={activeHealthCategory}
              options={healthCategoryOptions} onChange={setHealthCategory}/>
            {filteredHealth.length > 0 && batchTools(healthBatch,filteredHealth.length,'健康预警')}
            <div className="buttons">
              <Button variant="outline" size="sm" disabled={!healthTrafficEntry.count||healthTrafficEntry.opening}
                title={healthTrafficEntry.title} onClick={healthTrafficEntry.open}>
                {healthTrafficEntry.opening?'正在打开流量加速器…':`一键去开流量加速器（${healthTrafficEntry.count}）`}
              </Button>
              {!healthTrafficEntry.count&&<span className="panelnote">当前范围没有可带入的 SPU。</span>}
            </div>
            {alerts(healthBatch.visibleRows,healthBatch,'健康预警')}
            {!!healthItems.length && !filteredHealth.length && <p className="panelnote">当前筛选暂无商品。</p>}
            {!healthItems.length && <p className="panelnote">当前快照未发现健康异常。</p>}
          </div>
        </section>
        <section className="panel patrol-list" id="patrol-traffic" ref={trafficList}>
          {ledgerHeading('traffic', '商品流量待关注', trafficUncleared, (current?.trafficAttention.items.length || 0) ? '当前无待处理商品' : trafficEmpty)}
          <div id="patrol-traffic-details" hidden={trafficFolded}>
            <PatrolCategoryFilters label="流量待关注" filter={activeTrafficCategory}
              options={trafficCategoryOptions} onChange={setTrafficCategory}/>
            {filteredTraffic.length
              ? <>
                  {batchTools(trafficBatch,filteredTraffic.length,'流量待关注')}
                  {alerts(trafficBatch.visibleRows,trafficBatch,'流量待关注')}
                </>
              : <p className="panelnote">{trafficItems.length ? '当前筛选暂无商品。' : (current?.trafficAttention.items.length ? '当前无待处理商品。' : trafficEmpty)}</p>}
          </div>
        </section>
        {zen && <div className="patrol-zen-space">
          <div className="patrol-zen-banner">
            <h2>今日巡店清平 · 静候雪落</h2>
            <p>点寒江雪舟亮灯，或轻点右上梅枝落雪。</p>
            <button type="button" className="patrol-detail-toggle" aria-controls="patrol-shop-details patrol-health-details patrol-traffic-details" onClick={() => {
              setExpanded({shop: true, health: true, traffic: true});
              requestAnimationFrame(() => {
                const firstToggle = shopQuietToggle.current ?? healthList.current?.querySelector<HTMLButtonElement>('.patrol-detail-toggle');
                firstToggle?.focus();
              });
            }}>展开巡店明细</button>
          </div>
        </div>}
      </div>}
      {strategy && <section className="panel patrol-list patrol-strategy" id="patrol-strategy" aria-labelledby="patrol-strategy-title">
        <div className="sectionhead">
          <h2 id="patrol-strategy-title">策略与价格监控</h2>
          <p className="panelnote">双扶持正常在跑 {strategy.dualBoostHealthyCount} 件 · 可报活动未报名 {strategyCounts.eligible_not_enrolled} 件 · 待调价对齐 {strategyCounts.needs_price_adjustment} 件</p>
        </div>
        <PatrolFilters label="策略与价格监控筛选" value={strategyCategory} onChange={setStrategyCategory}
          options={[{value:'',label:'全部',count:strategyItems.length},
            ...strategyCategories.map(category => ({value:category,label:strategyLabels[category],count:strategyCounts[category]}))]}/>
        <PatrolCategoryFilters label="策略与价格监控" filter={activeStrategyProductCategory}
          options={strategyCategoryOptions} onChange={setStrategyProductCategory}/>
        {filteredStrategy.length > 0
          ? <>{batchTools(strategyBatch,filteredStrategy.length,'策略与价格监控')}
              <div className="buttons"><Button type="button" size="sm" variant="outline"
                disabled={!strategyBatch.selectedRows.length}
                onClick={() => exportPatrolCsv(strategyBatch.selectedRows, strategyColumns, '巡店策略与价格监控.csv')}>导出所选 CSV</Button></div>
              {alerts(strategyBatch.visibleRows,strategyBatch,'策略与价格监控')}</>
          : <p className="panelnote">{strategyItems.length ? '当前筛选暂无商品。' : (strategy.items.length ? '当前无待处理策略事项。' : '当前快照暂无策略待办。')}</p>}
      </section>}
      {inventory && <section className="panel patrol-list patrol-inventory" id="patrol-inventory" ref={inventoryList} aria-labelledby="patrol-inventory-title">
        <div className="sectionhead">
          <h2 id="patrol-inventory-title">库存补货提醒（库存 {stockLimit}）</h2>
          <span className="panelnote">待处理 {inventory.unclearedCount} 件商品 · 可售库存已覆盖 {inventory.stockCoverage.observedSkus} / {inventory.stockCoverage.totalSkus} 个 SKU</span>
        </div>
        {inventory.gap && <div className="patrol-inventory-gap">
          <div><p>{inventory.gap}</p><small>活动剩余库存{stockLimit}的商品已检出 {inventoryItems.filter(item => item.stockTypes.includes('activity')).length} 件。</small></div>
          <Button variant="outline" size="sm" disabled={collectionBusy} onClick={() => void collectNow('product_status')}>更新在售商品</Button>
          {collectionError && <span role="alert">{collectionError}</span>}
        </div>}
        <PatrolFilters label="库存补货提醒类型筛选" value={inventoryType} onChange={setInventoryType}
          options={[['', '全部'], ['warehouse', '店铺可售库存 ' + stockLimit], ['activity', '活动剩余库存 ' + stockLimit], ['hot', '仅看爆品缺货']].map(([value, label]) => ({
            value, label, count: inventoryItems.filter(item => matchesInventoryType(item, value)).length,
          }))}/>
        <PatrolCategoryFilters label="库存补货提醒" filter={activeInventoryCategory}
          options={inventoryCategoryOptions} onChange={setInventoryCategory}/>
        {filteredInventory.length > 0 ? <>
          <BatchSelectionTools selection={inventoryBatch} total={filteredInventory.length} label="库存补货提醒"
            copyFields={[{label:'SPU',value:item => item.spuId},{label:'SKC',value:item => item.skcIds || []}]} columns={inventoryColumns}/>
          <div className="buttons"><Button variant="outline" size="sm" disabled={!inventoryBatch.selectedRows.length}
            onClick={() => exportPatrolCsv(inventoryBatch.selectedRows, inventoryColumns, '巡店库存补货提醒.csv')}>导出所选 CSV</Button></div>
          {inventoryBatch.visibleRows.map(item => {
            const previewImages = sanitizeImageList(item.images, item.imageUrl);
            const previewTitle = item.title || spuTitles.get(item.spuId) || ('SPU ' + item.spuId);
            return <article key={item.alertKey} className="patrol-alert-item patrol-inventory-item" tabIndex={-1}
              data-guide-key={item.alertKey} data-hot={item.isHot && !item.cleared ? 'true' : undefined}>
              <div className="patrol-alert-thumb">{previewImages[0]
                ? <button type="button" className="product-thumb-preview-btn" style={{width: '100%', height: '100%', border: 0, borderRadius: 'inherit'}}
                    title="点击查看商品大图" aria-label={`查看 ${previewTitle} 大图`}
                    onClick={() => openProductImagePreview({title: previewTitle, spuId: item.spuId, images: previewImages})}>
                    <img src={previewImages[0]} alt={'SPU ' + item.spuId} width={74} height={74} loading="lazy" referrerPolicy="no-referrer"/>
                  </button>
                : <span className="panelnote">无图</span>}</div>
              <div>
                <div className="patrol-inventory-identity">
                  <strong><ProductTitlePreview title={previewTitle} spuId={item.spuId} images={previewImages}>SPU {item.spuId}</ProductTitlePreview></strong>
                  {item.isHot && <span className="tag inventory-hot">爆品缺货</span>}
                  {item.cleared && <span className="tag green">已消警</span>}
                  <label className="batch-row-check"><input type="checkbox" aria-label={'选择库存补货提醒 SPU ' + item.spuId}
                    checked={inventoryBatch.isSelected(item)} onChange={e => inventoryBatch.toggle(item, e.target.checked)}/>选择</label>
                </div>
                {(item.title || spuTitles.get(item.spuId)) && <div className="panelnote" style={{margin:'2px 0 0',fontWeight:500,color:'var(--ink-deep)'}}><ProductTitlePreview title={previewTitle} spuId={item.spuId} images={previewImages}>{item.title || spuTitles.get(item.spuId)}</ProductTitlePreview></div>}
                <p className="panelnote">类目：{alertCategory(item) || '未分类'}{item.skcIds?.length ? ' · SKC ' + item.skcIds.join(' / ') : ''}</p>
                <details className="patrol-inventory-skus">
                  <summary>{item.stockSummary || '缺货规格'} · 查看缺货明细</summary>
                  <ul>{inventorySkuLines(item).map((line, index) => <li key={index}>{line}</li>)}</ul>
                </details>
                <div className="buttons">
                  <Button variant="outline" size="sm" onClick={() => onTrackSpu(item.spuId)}>查看全程追踪</Button>
                  {!item.cleared && <>
                    <input className="patrol-alert-note" aria-label={'库存消警备注 ' + item.spuId} placeholder="处理备注（选填）"
                      value={notes[item.alertKey] || ''} onChange={event => setNotes({...notes, [item.alertKey]: event.target.value})}/>
                    <Button size="sm" disabled={busy || refreshing} onClick={() => clear(item)}>确认已处理并消警</Button>
                  </>}
                </div>
              </div>
            </article>;
          })}
        </> : <p className="panelnote">{inventoryItems.length ? '当前筛选暂无商品。' : (inventory.items.length ? '当前无待处理低库存提醒。' : '已采集的规格中暂无低库存提醒。')}</p>}
      </section>}
      {!!current?.longTermBoostMonitoring?.items.length && <LongTermBoostSection key={`long-term-boost:${preferredMall}`}
        monitoring={current.longTermBoostMonitoring} renderRows={alerts}/>}
      {professional && (collectorBar || current) && <section className="panel patrol-footer-panel" aria-label="采集与通知设置">
        <h2>采集与通知设置</h2>
        {!settingsOpen && settingsBody}
      </section>}
    </div>}
  </>;
}
