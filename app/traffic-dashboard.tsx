'use client';
import {useCollectorPoll} from './use-collector-poll';
import {FullCollectionButton, mallClient, refreshCollectorControl, useCollectorControl, wakeCollector} from './collector-progress';
import { useCallback, useEffect, useState } from 'react';
import {useWorkbenchMode} from './workbench-mode';
import {resolveAutoCollection} from './product-status';
import AdsDashboard, {type AdsDateRange} from './ads-dashboard';
import {
  Area,
  AreaChart,
  Line,
  LineChart,
  CartesianGrid,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
type Row = Record<string, any>;
const dimensions = [
  [0, '实时（今日）'],
  [1, '近1日（昨日）'],
  [4, '近7日'],
  [5, '近30日'],
  [2, '本周'],
  [3, '本月'],
] as const;
const metrics = [
  ['impressionCount', '商品曝光量', false],
  ['clickCount', '商品点击量', false],
  ['orderPayOrderNum', '支付订单数', false],
  ['orderPayGoodsNum', '支付件数', false],
  ['clickImpressionRate', '点击率', true],
  ['clickOrderRatio', '点击订单转化率', true],
  ['orderPayImpressionRate', '曝光订单转化率', true],
] as const;
const numeric = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const value = (v: any, rate = false) =>
  numeric(v)
    ? rate
      ? (v * 100).toFixed(2) + '%'
      : v.toLocaleString('zh-CN')
    : '未采集';
const timestamp = (v: any) => {
  const parsed = typeof v === 'number' ? v : typeof v === 'string' ? Date.parse(v) : NaN;
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
};
const time = (v: any) =>
  timestamp(v)
    ? new Date(timestamp(v)).toLocaleString('zh-CN', {
        timeZone: 'Asia/Shanghai',
        hour12: false,
      })
    : '未记录';
const beijingFormat = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Shanghai',
  year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});
function beijingClock(at: number) {
  const parts = Object.fromEntries(beijingFormat.formatToParts(at).map(({type, value}) => [type, value]));
  return {
    day: `${parts.year}-${parts.month}-${parts.day}`,
    clock: `${parts.hour}:${parts.minute}`,
    minutes: Number(parts.hour) * 60 + Number(parts.minute),
  };
}
function nearestSnapshot<T extends {minutes: number}>(entries: T[], targetMinutes: number) {
  return entries.reduce<T | undefined>((best, entry) => {
    if (!best || Math.abs(entry.minutes - targetMinutes) < Math.abs(best.minutes - targetMinutes)) return entry;
    return best;
  }, undefined);
}
type FlowSnapshot = { id: string; captured: string; records?: Row[] };
type FlowHistory = { dates?: string[]; day?: string; snapshots?: FlowSnapshot[]; error?: string };
type HistoryResponse = { mall: string; day: string; data?: FlowHistory; error?: string };
async function readFlowHistory(mall: string, day: string, signal: AbortSignal) {
  const query = new URLSearchParams({mall_id: mall});
  if (day) query.set('day', day);
  const response = await fetch('/api/collector/flow-history?' + query, {signal});
  const data: FlowHistory = await response.json();
  if (!response.ok) throw Error(data.error || '历史记录读取失败');
  return data;
}
function signed(number: number, digits: number, unit = '') {
  return (number > 0 ? '+' : number < 0 ? '-' : '') + Math.abs(number).toFixed(digits) + unit;
}
function metricChange(current: unknown, baseline: unknown, rate: boolean) {
  if (!numeric(current) || !numeric(baseline)) return {difference: '—', change: '—', tone: '', arrow: ''};
  const delta = rate ? Math.round((current - baseline) * 10000) / 100 : current - baseline;
  const difference = rate ? signed(delta, 2, 'pp') : signed(delta, 0);
  const change = rate || baseline === 0 ? difference : signed(delta / baseline * 100, 2, '%');
  return {difference, change, tone: delta > 0 ? 'up' : delta < 0 ? 'down' : '', arrow: delta > 0 ? '↑' : delta < 0 ? '↓' : ''};
}
const colors = ['var(--celadon)', 'var(--jade-green)', 'var(--cinnabar)'];
const taskStatuses: Record<string, string> = {
  queued: '等待插件', running: '采集中', paused: '已暂停',
  done: '任务结束', finished: '任务结束', failed: '未完成', partial: '部分完成', cancelled: '已取消',
};
const commandLabels: Record<string, string> = {flow: '流量', ads: '推广', analytics: '流量与推广', full_sync: '全量'};
const taskPhases: Record<string, string> = {
  discover: '识别店铺', flow: '采集流量', orders: '采集订单',
  money: '补全订单金额', shipping: '采集物流费用', returns: '采集退货退款',
  done: '任务结束',
};
export default function TrafficDashboard({
  open,
  preferredMall = '',
  preferredStore = '',
  preferredClient = '',
  onOpenTracking,
}: {
  open: (tab: string) => void;
  preferredMall?: string;
  preferredStore?: string;
  preferredClient?: string;
  onOpenTracking?: (mall: string) => void;
}) {
  const {professional} = useWorkbenchMode();
  const [viewChoice, setViewChoice] = useState<{mall: string; day: string; id?: string} | null>(null);
  const [compareChoice, setCompareChoice] = useState<{mall: string; day: string; id?: string} | null>(null);
  const [historyIndex, setHistoryIndex] = useState<HistoryResponse | null>(null);
  const [dayCache, setDayCache] = useState<Record<string, {data?: FlowHistory; error?: string}>>({});
  const [historyRefresh, setHistoryRefresh] = useState(0);
  const [adsRevision, setAdsRevision] = useState(0);
  const control = useCollectorControl() || {};
  const [syncResult, setSyncResult] = useState<{mall: string; message: string; kind: string; commandId?: string; failed?: boolean} | null>(null),
    [syncBusy, setSyncBusy] = useState(false);
  const [snapshot, setSnapshot] = useState<Row>({}),
    [mall, setMall] = useState(''),
    [dimension, setDimension] = useState(0),
    [error, setError] = useState('');
  useEffect(() => {
    setMall(preferredMall);
    setViewChoice(null);
    setCompareChoice(null);
  }, [preferredMall]);
  const readTraffic = useCallback(async (signal: AbortSignal) => {
    const response = await fetch('/api/collector/state?dataset=flow', {signal});
    if (!response.ok) throw Error('本地数据服务暂时不可用');
    const traffic = await response.json() as Row;
    if (signal.aborted) return;
    setSnapshot(traffic);
    setAdsRevision(revision => revision + 1);
    setError('');
    await refreshCollectorControl();
  }, []);
  const load = useCollectorPoll(readTraffic, setError);
  const storedShops: Row[] = snapshot.shops || [];
  const shops: Row[] =
    preferredMall && !storedShops.some((s) => s.mall_id === preferredMall)
      ? [
          {
            mall_id: preferredMall,
            name: preferredStore || '当前浏览器店铺 ' + preferredMall,
            pending_first_sync: true,
          },
          ...storedShops,
        ]
      : storedShops;
  const selected: string = shops.some((s) => s.mall_id === mall)
    ? mall
    : shops.some((s) => s.mall_id === preferredMall)
      ? preferredMall
      : shops[0]?.mall_id || '';
  const currentRecords: Row[] = snapshot.records?.flow || [];
  const liveRow = currentRecords.find(r => r._mall_id === selected && r.time_dimension === dimension);
  const liveCaptured = liveRow?.data?.overview_received_at || liveRow?._captured;
  const liveClock = beijingClock(timestamp(liveCaptured) || Date.now());
  const liveDay = liveClock.day;
  const index = historyIndex?.mall === selected ? historyIndex : null;
  const dates = [...new Set(index?.data?.dates || [])].sort().reverse();
  const viewDates = [...new Set([...(liveRow ? [liveDay] : []), ...dates])].sort().reverse();
  const activeViewChoice = viewChoice?.mall === selected && viewDates.includes(viewChoice.day) ? viewChoice : null;
  const isHistoricalView = Boolean(activeViewChoice && (activeViewChoice.day !== liveDay || activeViewChoice.id));
  const activeDimension = isHistoricalView ? 0 : dimension;
  const singleDayMode = isHistoricalView || dimension === 0;
  const activeViewDay = activeViewChoice?.day || liveDay;
  const cachedDay = (day: string) => {
    if (!selected || !day) return null;
    if (index?.data?.day === day && Array.isArray(index.data.snapshots)) return {data: index.data};
    return dayCache[`${selected}|${day}`] || null;
  };
  const viewDayHistory = isHistoricalView ? cachedDay(activeViewDay) : null;
  const viewHistoryLoading = Boolean(selected && isHistoricalView && (!index || !viewDayHistory));
  const viewHistoryError = isHistoricalView ? (index?.error || viewDayHistory?.error) : undefined;
  const activeCompareChoice = compareChoice?.mall === selected &&
    (compareChoice.day === 'none' || dates.includes(compareChoice.day)) ? compareChoice : null;
  const compareDisabled = activeCompareChoice?.day === 'none';
  const defaultCompareDay = dates.find(day => day < activeViewDay) || '';
  const compareDay = compareDisabled ? '' : (activeCompareChoice?.day || defaultCompareDay);
  const compareDateOptions = dates.filter(day => day !== activeViewDay);
  const compareDayHistory = compareDay ? cachedDay(compareDay) : null;
  // Retain only the days being viewed and compared. The latest day lives in historyIndex.
  useEffect(() => {
    const keep = new Set([`${selected}|${activeViewDay}`, `${selected}|${compareDay}`]);
    setDayCache(previous => {
      const keys = Object.keys(previous);
      if (keys.every(key => keep.has(key))) return previous;
      return Object.fromEntries(Object.entries(previous).filter(([key]) => keep.has(key)));
    });
  }, [selected, activeViewDay, compareDay]);
  const compareLoading = Boolean(selected && !compareDisabled && (!index || (compareDay && !compareDayHistory)));
  const compareError = !compareDisabled ? (index?.error || compareDayHistory?.error) : undefined;
  useEffect(() => {
    if (!selected) return;
    const controller = new AbortController();
    readFlowHistory(selected, '', controller.signal)
      .then(data => {
        if (!controller.signal.aborted) setHistoryIndex({mall: selected, day: '', data});
      })
      .catch(error => {
        if (!controller.signal.aborted) setHistoryIndex({mall: selected, day: '', error: error.message});
      });
    return () => controller.abort();
  }, [selected, historyRefresh]);
  useEffect(() => {
    if (!selected || !isHistoricalView || !activeViewDay || viewDayHistory) return;
    const controller = new AbortController();
    const key = `${selected}|${activeViewDay}`;
    readFlowHistory(selected, activeViewDay, controller.signal)
      .then(data => {
        if (!controller.signal.aborted) setDayCache(prev => ({...prev, [key]: {data}}));
      })
      .catch(error => {
        if (!controller.signal.aborted) setDayCache(prev => ({...prev, [key]: {error: error.message}}));
      });
    return () => controller.abort();
  }, [selected, isHistoricalView, activeViewDay, viewDayHistory]);
  useEffect(() => {
    if (!selected || !compareDay || compareDayHistory || (isHistoricalView && compareDay === activeViewDay)) return;
    const controller = new AbortController();
    const key = `${selected}|${compareDay}`;
    readFlowHistory(selected, compareDay, controller.signal)
      .then(data => {
        if (!controller.signal.aborted) setDayCache(prev => ({...prev, [key]: {data}}));
      })
      .catch(error => {
        if (!controller.signal.aborted) setDayCache(prev => ({...prev, [key]: {error: error.message}}));
      });
    return () => controller.abort();
  }, [selected, compareDay, compareDayHistory, isHistoricalView, activeViewDay]);
  const extractSnapshots = (dayHistory: {data?: FlowHistory; error?: string} | null) =>
    (dayHistory?.data?.snapshots || []).flatMap(entry => {
      const matched = entry.records?.find(r => r._mall_id === selected && r.time_dimension === activeDimension);
      const at = timestamp(entry.captured);
      return matched && at ? [{...entry, row: matched, at, ...beijingClock(at)}] : [];
    }).sort((a, b) => a.at - b.at);
  const viewComparable = isHistoricalView ? extractSnapshots(viewDayHistory) : [];
  const nearestView = nearestSnapshot(viewComparable, liveClock.minutes);
  const viewEntry = isHistoricalView
    ? (viewComparable.find(entry => entry.id === activeViewChoice?.id) || nearestView)
    : undefined;
  const viewEntryIndex = viewEntry ? viewComparable.findIndex(entry => entry.id === viewEntry.id) : -1;
  const records = currentRecords;
  const row = isHistoricalView ? viewEntry?.row : liveRow;
  const target = isHistoricalView && viewEntry
    ? {day: viewEntry.day, clock: viewEntry.clock, minutes: viewEntry.minutes}
    : liveClock;
  const yesterdayOfView = beijingClock(Date.parse(activeViewDay + 'T00:00:00+08:00') - 86400000).day;
  const defaultMatch = defaultCompareDay === yesterdayOfView
    ? (isHistoricalView ? '前日同期' : '昨日同期')
    : '最近有记录日';
  const compareComparable = compareDay ? extractSnapshots(compareDayHistory) : [];
  const nearest = nearestSnapshot(compareComparable, target.minutes);
  const baseline = compareDisabled
    ? undefined
    : (compareComparable.find(entry => entry.id === activeCompareChoice?.id) || nearest);
  const baselineIndex = baseline ? compareComparable.findIndex(entry => entry.id === baseline.id) : -1;
  const data = row?.data || {};
  const summary = data.result || {};
  const baselineSummary = baseline?.row.data?.result || {};
  const noBaseline = compareLoading
    ? '读取对比数据中…'
    : compareError || (compareDay ? '该日暂无此范围记录' : '暂无更早可对比日期');
  const mainCaptured = row?.data?.overview_received_at || row?._captured;
  const dimensionLabel = dimensions.find(d => d[0] === activeDimension)?.[1] || '实时（今日）';
  function chooseViewDay(day: string, id?: string) {
    if (!day) return;
    const dayChanged = day !== activeViewDay;
    setDimension(0);
    if (day === liveDay && !id) {
      setViewChoice(null);
    } else {
      setViewChoice({mall: selected, day, id});
    }
    if (dayChanged) {
      setCompareChoice(null);
    } else if (activeCompareChoice && activeCompareChoice.day !== 'none' && activeCompareChoice.id) {
      setCompareChoice({mall: selected, day: activeCompareChoice.day});
    }
  }
  function chooseCompare(day: string, id?: string) {
    if (day === 'none') {
      setCompareChoice({mall: selected, day: 'none'});
      return;
    }
    if (!day) {
      setCompareChoice(null);
      return;
    }
    setCompareChoice({mall: selected, day, id});
  }
  function chooseDimension(next: number) {
    if (next === dimension && !isHistoricalView) return;
    setDimension(next);
    setViewChoice(null);
    if (activeCompareChoice && activeCompareChoice.day !== 'none' && activeCompareChoice.id) {
      setCompareChoice({mall: selected, day: activeCompareChoice.day});
    }
  }
  function refreshRecords() {
    setHistoryIndex(null);
    setDayCache({});
    setHistoryRefresh(count => count + 1);
    void load();
  }
  const trend =
    data.trend_response?.success === false
      ? {}
      : data.trend_response?.result || {};
  const series: Row[] = trend.trendList || [],
    channels: Row[] = trend.channelList || [];
  const length = Math.max(0, ...series.map((s) => s.trendList?.length || 0));
  const points = Array.from({ length }, (_, i) => {
    const p: Row = {
      label:
        series[0]?.trendList?.[i]?.time ||
        series[1]?.trendList?.[i]?.time ||
        String(i),
    };
    series.forEach((s, j) => {
      const v = s.trendList?.[i];
      p['v' + j] = numeric(v?.value) ? v.value : null;
      p['time' + j] = v?.time;
    });
    return p;
  });
  const channelTimes = [
    ...new Set<string>(
      channels.flatMap((c) =>
        (c.trendList || []).map((p: Row) => String(p.time)),
      ),
    ),
  ].sort();
  const channelPoints = channelTimes.map((t) => {
    const p: Row = { label: t };
    channels.forEach((c, i) => {
      const v = c.trendList?.find((x: Row) => String(x.time) === t)?.value;
      p['v' + i] = numeric(v) ? v : null;
    });
    return p;
  });
  const tick = (v: string) =>
    /^\d{2}-\d{2} \d{2}$/.test(v) ? v.slice(-2) + ':00' : v;
  const current = records.find(
      (r) => r._mall_id === selected && r.time_dimension === 0,
    ),
    previous = records.find(
      (r) => r._mall_id === selected && r.time_dimension === 1,
    );
  const captured = mainCaptured;
  const stale =
    timestamp(captured) && Date.now() - timestamp(captured) > 24 * 60 * 60 * 1000;
  async function collectAds(range?: AdsDateRange) {
    const kind = 'ads';
    setSyncBusy(true);
    setSyncResult({mall: selected, kind, message: '正在提交商品推广采集请求…'});
    try {
      const r = await fetch('/api/collector/collect-now', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Workbench': 'local' },
        body: JSON.stringify({mall_id: selected, task_type: kind, ...range,
          ...(connection?.client_id ? {client_id: connection.client_id} : {})}),
      });
      const result = (await r.json()) as Row;
      if (!r.ok) throw Error(result.error);
      wakeCollector();
      setSyncResult({mall: selected, kind, message: result.message, commandId: result.command_id});
      await load();
    } catch (e: any) {
      setSyncResult({mall: selected, kind, message: e.message, failed: true});
    } finally {
      setSyncBusy(false);
    }
  }
  const scopedClient = preferredClient
    ? control.clients?.[preferredClient]
    : null;
  const matchingClients = (Object.values(control.clients || {}) as Row[])
    .filter((client) => selected && client.mall_id === selected)
    .sort((a, b) => timestamp(b.at) - timestamp(a.at));
  const connection = mallClient(matchingClients,selected,preferredClient) || matchingClients[0]
    || (selected && control.heartbeat?.mall_id === selected ? control.heartbeat : null);
  const differentClientShop = preferredClient && scopedClient && scopedClient.mall_id !== selected;
  const autoState = connection?.auto_state;
  const {enabled: effectiveAutoEnabled, pausedInBrowser} = resolveAutoCollection(control.auto_policies, connection, selected);
  const connected = Boolean(timestamp(connection?.at) && connection?.online !== false &&
    Date.now() - timestamp(connection.at) <= 120000);
  const extensionVersion = /^(\d+)\.(\d+)\.(\d+)/.exec(String(connection?.version || ''))?.slice(1).map(Number);
  const minimumVersion = [0, 28, 7];
  const firstDifference = extensionVersion?.findIndex((part, index) => part !== minimumVersion[index]) ?? -1;
  const olderExtension = Boolean(connected && extensionVersion && firstDifference >= 0 &&
    extensionVersion[firstDifference] < minimumVersion[firstDifference]);
  const attention = Boolean(autoState?.flow_error || autoState?.ads_error || autoState?.auth_paused || effectiveAutoEnabled === false || olderExtension);
  const syncMessage = syncResult?.mall === selected ? syncResult : null;
  const recentTasks: Row[] = (control.task_runs || [])
    .filter((task: Row) => selected && task.mall_id === selected && task.taskMode === 'seller' &&
      (!preferredClient || task.client_id === preferredClient))
    .sort((a: Row, b: Row) =>
      (timestamp(b.endedAt) || timestamp(b.startedAt) || timestamp(b.created_at)) -
      (timestamp(a.endedAt) || timestamp(a.startedAt) || timestamp(a.created_at)))
    .slice(0, 5);
  const recentCommands: Row[] = (control.commands || [])
    .filter((command: Row) => selected && command.mall_id === selected && (!command.kind || commandLabels[command.kind]) &&
      (!preferredClient || !(command.claimed_by || command.target_client) ||
        (command.claimed_by || command.target_client) === preferredClient))
    .sort((a: Row, b: Row) => timestamp(b.created) - timestamp(a.created))
    .slice(0, 5);
  const adsCommands = recentCommands.filter(command => command.kind === 'ads' ||
    command.kind === 'analytics' && (!command.stages || command.stages.includes('ads')) ||
    command.kind === 'full_sync' && (command.stages?.includes('ads') ||
      command.progress_state?.stages?.some((stage: Row) => stage.key === 'ads')));
  const adsCommand = adsCommands.find(command => ['queued', 'running'].includes(command.status));
  const submittedAds = syncMessage?.kind === 'ads' ? syncMessage : null;
  const submittedCommand = submittedAds?.commandId ? adsCommands.find(command => command.id === submittedAds.commandId) : null;
  const shownAdsCommand = adsCommand || submittedCommand;
  const adsStage = shownAdsCommand?.progress_state?.stages?.find((stage: Row) => stage.key === 'ads');
  const adsSyncMessage = shownAdsCommand?.status === 'running'
    ? {message: adsStage?.status === 'running' && adsStage.summary ? adsStage.summary : '正在采集，商品推广等待当前步骤完成。'}
    : shownAdsCommand?.status === 'queued'
      ? {message: '商品推广采集已排队，等待同店浏览器扩展领取。'}
      : shownAdsCommand
        ? {message: adsStage?.summary || shownAdsCommand.message, failed: adsStage?.status === 'failed' || shownAdsCommand.status === 'failed'}
        : submittedAds;
  return (
    <section className="temu-traffic">
      <div className="tt-top">
        <h2>商品流量</h2>
        <div className="tt-actions">
          <select
            aria-label="选择店铺"
            value={selected || ''}
            onChange={(e) => {
              setMall(e.target.value);
              setViewChoice(null);
              setCompareChoice(null);
            }}
          >
            {!shops.length && <option>尚未同步店铺</option>}
            {shops.map((s) => (
              <option key={s.mall_id} value={s.mall_id}>
                {s.name || s.mall_id}
                {s.pending_first_sync ? ' · 等待首次采集' : ''}
              </option>
            ))}
          </select>
          <FullCollectionButton mall={selected} clientId={connection?.client_id} disabled={syncBusy}
            onSubmitted={result => {
              setSyncResult({mall:selected, kind:'full_sync', message:result.message || '已提交全量采集', commandId:result.command_id});
              void load();
            }}/>
          <button onClick={refreshRecords}>刷新记录</button>
          <button onClick={() => open('collector')}>采集详情</button>
          <a
            href="https://agentseller-us.temu.com/main/flux-analysis"
            target="_blank"
            rel="noreferrer"
          >
            打开商家后台 ↗
          </a>
        </div>
      </div>
      <details className="tt-status-fold">
        <summary>
          <span className="tt-status-dot" data-state={connected ? (attention ? 'attention' : 'connected') : 'offline'} aria-hidden="true" />
          <strong>{connection?.browser || 'Chrome'} {connected ? '已连接' : '未连接'}</strong>
          <span>静默自动更新：{pausedInBrowser ? '本浏览器已暂停' : effectiveAutoEnabled === false ? '已暂停' : effectiveAutoEnabled === true ? '已开启' : '未上报'}</span>
          <span>最近心跳 {timestamp(connection?.at) ? beijingClock(timestamp(connection.at)).clock : '未记录'}</span>
          {autoState?.auth_paused && <span className="tt-status-flag">商家后台待登录</span>}
          {autoState?.flow_error && <span className="tt-status-flag">自动流量采集异常</span>}
          {autoState?.ads_error && <span className="tt-status-flag">自动推广采集异常</span>}
          {olderExtension && <span className="tt-status-flag">推广采集需重载扩展至 0.28.7</span>}
          {syncMessage && <span className="tt-status-flag" role="status">{syncMessage.failed ? '手动同步失败' : '有手动同步消息'}</span>}
          <span className="tt-status-details-label">采集状态详情</span>
        </summary>
        <div className="tt-notice tt-status-details">
          <p>所选店铺：{connection?.store_name || shops.find(shop => shop.mall_id === selected)?.name || selected || '等待识别'} · 插件版本：{connection?.version || '未知'}</p>
          <p>插件最近消息：{connection?.message || (differentClientShop ? '当前浏览器绑定了其他店铺。' : '等待浏览器插件上报。')}</p>
          {effectiveAutoEnabled === false && <p>可在扩展或玉兔「采集与通知设置」中重新开启。</p>}
          {autoState?.flow_error && <p>自动流量提示：{autoState.flow_error}</p>}
          {autoState?.ads_error && <p>自动推广提示：{autoState.ads_error}</p>}
          {olderExtension && <p>当前版本支持流量采集。请将浏览器扩展重载至 0.28.7 后采集商品推广。</p>}
          {syncMessage && <p>手动同步：{syncMessage.message}</p>}
        </div>
      </details>
      {error && (
        <p role="alert" className="tt-notice">
          {error}；以下保留上次读取结果。
        </p>
      )}
      <div className="tt-summary">
        <div>
          <strong>汇总分析</strong>
          <small>
            {isHistoricalView ? `历史记录：北京时间 ${time(captured)} · 查看 ${activeViewDay}` : `采集时间：北京时间 ${time(captured)}`}
            {!isHistoricalView && stale ? ' · 历史数据，待更新' : ''}
            {row?._quality && <a className="tt-quality-link" href="#tt-quality-notice">数据已回退</a>}
          </small>
        </div>
        <div className="tt-periods" aria-label="统计范围">
          {dimensions.map(([id, label]) => {
            const pressed = !isHistoricalView && dimension === id;
            return (
              <button
                key={id}
                aria-pressed={pressed}
                className={pressed ? 'selected' : ''}
                onClick={() => chooseDimension(id)}
              >
                {label}
              </button>
            );
          })}
        </div>
      </div>
      <div className="tt-compare-bar" aria-label="流量日期选择与对比">
        <div className="tt-compare-status" aria-live="polite">
          <strong>
            {singleDayMode
              ? `查看：${activeViewDay}${timestamp(captured) ? ' ' + beijingClock(timestamp(captured)).clock : ''}`
              : `查看：${dimensionLabel}`}
          </strong>
          {isHistoricalView && <span className="tt-compare-badge">历史日</span>}
          {!compareDisabled && (
            <span className="tt-compare-meta">
              {baseline
                ? `· 对比 ${baseline.day} ${baseline.clock}${activeCompareChoice ? '' : `（${defaultMatch}）`}`
                : `· ${noBaseline}`}
            </span>
          )}
        </div>
        <div className="tt-compare-controls tt-actions">
          <div className="tt-compare-control tt-compare-primary" role="group" aria-label="快捷查看日期">
            <span className="tt-compare-label tt-compare-label-primary">日期</span>
            {viewDates.slice(0, 4).map(day => (
              <button key={day} type="button" aria-pressed={singleDayMode && activeViewDay === day} title={day}
                onClick={() => chooseViewDay(day)}>{day.slice(5)}</button>
            ))}
            <select aria-label="查看日期" value={singleDayMode ? activeViewDay : ''} disabled={!viewDates.length}
              onChange={event => chooseViewDay(event.target.value)}>
              {!singleDayMode && <option value="">按范围查看</option>}
              {!viewDates.length && <option value="">暂无日期</option>}
              {viewDates.map(day => <option key={day} value={day}>{day}</option>)}
            </select>
            {isHistoricalView && viewComparable.length > 1 && (
              <>
                <button type="button" aria-label="查看上一时段" disabled={viewEntryIndex <= 0}
                  onClick={() => chooseViewDay(activeViewDay, viewComparable[viewEntryIndex - 1]?.id)}>‹</button>
                <select aria-label="查看时刻" value={viewEntry?.id || ''}
                  onChange={event => chooseViewDay(activeViewDay, event.target.value)}>
                  {viewComparable.map(entry => <option key={entry.id} value={entry.id}>
                    {entry.clock}{entry.id === nearestView?.id ? ' · 最近' : ''}
                  </option>)}
                </select>
                <button type="button" aria-label="查看下一时段" disabled={viewEntryIndex < 0 || viewEntryIndex >= viewComparable.length - 1}
                  onClick={() => chooseViewDay(activeViewDay, viewComparable[viewEntryIndex + 1]?.id)}>›</button>
              </>
            )}
          </div>
          <div className="tt-compare-control tt-compare-secondary" role="group" aria-label="对比设置">
            <span className="tt-compare-label">对比</span>
            <select aria-label="对比日期" value={compareDisabled ? 'none' : compareDay}
              disabled={!compareDateOptions.length && !compareDisabled}
              onChange={event => chooseCompare(event.target.value)}>
              {!compareDateOptions.length && <option value="">暂无可比日</option>}
              {!compareDisabled && !compareDay && compareDateOptions.length > 0 && <option value="">暂无更早日期</option>}
              {compareDateOptions.map(day => <option key={day} value={day}>{day}</option>)}
              {compareDateOptions.length > 0 && <option value="none">不对比</option>}
            </select>
            {!compareDisabled && compareComparable.length > 1 && (
              <>
                <button type="button" aria-label="上一时段" disabled={baselineIndex <= 0}
                  onClick={() => chooseCompare(compareDay, compareComparable[baselineIndex - 1]?.id)}>‹</button>
                <select aria-label="对比时刻" value={baseline?.id || ''}
                  onChange={event => chooseCompare(compareDay, event.target.value)}>
                  {compareComparable.map(entry => <option key={entry.id} value={entry.id}>
                    {entry.clock}{entry.id === nearest?.id ? ' · 最近' : ''}
                  </option>)}
                </select>
                <button type="button" aria-label="下一时段" disabled={baselineIndex < 0 || baselineIndex >= compareComparable.length - 1}
                  onClick={() => chooseCompare(compareDay, compareComparable[baselineIndex + 1]?.id)}>›</button>
              </>
            )}
          </div>
        </div>
      </div>
      {viewHistoryLoading && (
        <p className="tt-notice">
          正在读取 {activeViewDay} 的流量记录…
        </p>
      )}
      {!viewHistoryLoading && viewHistoryError && (
        <p role="alert" className="tt-notice">
          {viewHistoryError}
        </p>
      )}
      {!viewHistoryLoading && !viewHistoryError && !row && (
        <p className="tt-notice">
          {isHistoricalView
            ? `${activeViewDay} 暂无当日流量记录。`
            : `此店铺的${dimensionLabel}数据尚未采集。`}
        </p>
      )}
      <div className="tt-cards">
        {metrics.map(([key, label, rate], i) => {
          const delta = summary[key + 'LinkRelative'];
          const {change, tone, arrow} = metricChange(summary[key], baselineSummary[key], rate);
          return (
            <div className={'tt-card ' + (i === 0 ? 'selected' : '')} key={key}>
              <span>{label}</span>
              <strong>{value(summary[key], rate)}</strong>
              <small>
                {activeDimension === 0 ? '较前1日' : '较对比期'}{' '}
                <b
                  className={
                    numeric(delta)
                      ? delta > 0
                        ? 'up'
                        : delta < 0
                          ? 'down'
                          : ''
                      : ''
                  }
                >
                  {numeric(delta)
                    ? (delta > 0 ? '↑' : delta < 0 ? '↓' : '') +
                      (Math.abs(delta) * 100).toFixed(2) +
                      '%'
                    : '未采集'}
                </b>
              </small>
              {!compareDisabled && (
                <small className="tt-card-compare">
                  {baseline ? <>
                    <span>对比 {baseline.day.slice(5)} {baseline.clock}：{value(baselineSummary[key], rate)}</span>
                    <b className={tone}>{change}{arrow && ' ' + arrow}</b>
                  </> : noBaseline}
                </small>
              )}
            </div>
          );
        })}
      </div>
      <div className="tt-charts">
        <div className="tt-chart">
          <h3>
            趋势分析 <small>商品曝光量</small>
          </h3>
          {points.length ? (
            <ResponsiveContainer width="100%" height={285}>
              <LineChart
                data={points}
                margin={{ top: 12, right: 20, bottom: 8, left: 0 }}
              >
                <CartesianGrid vertical={false} />
                <XAxis
                  dataKey="label"
                  tickFormatter={tick}
                  minTickGap={32}
                  tick={{ fontSize: 11 }}
                />
                <YAxis tick={{ fontSize: 11 }} width={52} />
                <Tooltip labelFormatter={(v) => String(v)} />
                <Legend verticalAlign="top" height={36} />
                {series.map((s, i) => (
                  <Line
                    key={i}
                    type="monotone"
                    dataKey={'v' + i}
                    name={s.key || '序列' + (i + 1)}
                    stroke={colors[i % 3]}
                    strokeWidth={2}
                    dot={false}
                    connectNulls={false}
                    isAnimationActive={false}
                  />
                ))}
              </LineChart>
            </ResponsiveContainer>
          ) : (
            <div className="tt-empty">曝光趋势未采集</div>
          )}
        </div>
        <div className="tt-chart">
          <h3>
            渠道分析 <small>商品曝光量</small>
          </h3>
          {channelPoints.length ? (
            <ResponsiveContainer width="100%" height={285}>
              <AreaChart
                data={channelPoints}
                margin={{ top: 12, right: 20, bottom: 8, left: 0 }}
              >
                <CartesianGrid vertical={false} />
                <XAxis
                  dataKey="label"
                  tickFormatter={tick}
                  minTickGap={32}
                  tick={{ fontSize: 11 }}
                />
                <YAxis tick={{ fontSize: 11 }} width={52} />
                <Tooltip />
                <Legend verticalAlign="top" height={36} />
                {channels.map((c, i) => (
                  <Area
                    key={i}
                    type="monotone"
                    dataKey={'v' + i}
                    name={c.key || '渠道' + (i + 1)}
                    stackId="channel"
                    stroke={colors[i % 3]}
                    fill={colors[i % 3]}
                    fillOpacity={0.72}
                    connectNulls={false}
                    isAnimationActive={false}
                  />
                ))}
              </AreaChart>
            </ResponsiveContainer>
          ) : (
            <div className="tt-empty">渠道数据未采集</div>
          )}
        </div>
      </div>
      {row?._quality && (
        <p role="status" id="tt-quality-notice" className="tt-notice">
          {row._quality.message} {row._quality.source_warning} 最新尝试：
          {time(row._quality.latest_attempt)}
        </p>
      )}
      <AdsDashboard mall={selected} dimension={dimension} selectedDay={isHistoricalView ? activeViewDay : undefined}
        comparisonDay={compareDisabled ? undefined : activeCompareChoice?.day} revision={adsRevision}
        linkedPriceComparisonDay={compareDisabled ? 'none' : activeCompareChoice?.day || (isHistoricalView ? compareDay : undefined)} onOpenTracking={onOpenTracking}
        onPriceDay={day => { if (day === liveDay || dates.includes(day)) chooseViewDay(day); }}
        busy={syncBusy || Boolean(adsCommand)} collectOnly={range => void collectAds(range)}
        adsError={adsCommand ? undefined : autoState?.ads_error} syncMessage={adsSyncMessage} olderExtension={olderExtension} />
      <details className="tt-audit tt-day-audit">
        <summary>昨日 / 今日经营对比（所选店铺）</summary>
        <p>
          昨日全天与今日截至采集时分别展示，不按全天订单差额判断跌幅。今日采集时间：
          {time(current?._captured)}
        </p>
        <div className="tablewrap">
          <table>
            <thead>
              <tr>
                <th>指标</th>
                <th>昨日全天</th>
                <th>今日累计</th>
              </tr>
            </thead>
            <tbody>
              {metrics.map(([k, label, rate]) => (
                <tr key={k}>
                  <td>{label}</td>
                  <td>{value(previous?.data?.result?.[k], rate)}</td>
                  <td>{value(current?.data?.result?.[k], rate)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {current?._quality && (
          <p>今日最新数据异常，当前使用历史快照，请以标注时间为准。</p>
        )}
        <p>
          定位顺序：曝光 → 点击率 →
          点击订单转化率。商品级流量与售价、库存变化尚不完整，汇总差异不能直接认定具体原因。
        </p>
      </details>
      {professional&&<details className="tt-audit tt-collection-audit">
        <summary>当前店铺最近采集记录（北京时间）</summary>
        {recentTasks.map((task: Row) => (
          <p key={task.id}>
            开始：{time(task.startedAt || task.created_at)} · 插件手动订单＋流量任务 ·{' '}
            {taskStatuses[task.status] || task.status}
            <br />
            {task.browser || '浏览器未记录'} · 当前阶段：{taskPhases[task.phase] || task.phase || '未记录'}
            {task.message && <> · {task.message}</>}
            {task.endedAt ? <> · 结束：{time(task.endedAt)}</> : null}
          </p>
        ))}
        {recentCommands.map((c: Row) => (
            <p key={c.id}>
              {time(c.created)} · 工作台{commandLabels[c.kind] || '流量'}采集请求 ·{' '}
              {taskStatuses[c.status] || c.status}
              <br />
              {c.message}
              {c.finished && <> · 结束：{time(c.finished)}</>}
            </p>
          ))}
        {(snapshot.receipts || [])
          .filter((r: Row) => r.dataset === 'flow' && r.mall_id === selected)
          .slice(0, 6)
          .map((r: Row) => (
            <p key={r.id}>
              {time(r.observed_at)} ·{' '}
              {r.empty_flow_rows ? '空汇总已记录，保留有效报表' : '流量已入库'}{' '}
              · {r.shop || r.mall_id} · {r.rows} 个范围
            </p>
          ))}
        {!(snapshot.receipts || []).some(
          (r: Row) => r.dataset === 'flow' && r.mall_id === selected,
        ) && (
          <p>
            所选店铺暂无近期流量入库回执。可以点击“一键全量采集”，命令只会由登录这家店的浏览器领取。
          </p>
        )}
      </details>}
      {professional&&<p className="tt-note">
        实时为采集时累计值，每 15 秒读取本机最新同步；开启静默自动采集且商家后台在线时默认每 60 分钟后台无感采集一次（可调 30–120 分钟）。汇总与趋势分次采集，可能存在时间差。图中保留平台原始值，缺失值不补零；暂无有效数据的范围保留上次结果并显示提示。
      </p>}
      {professional&&<details className="tt-audit">
        <summary>核对采集详情与原始数据</summary>
        <p>
          店铺：{selected || '未采集'} · 范围：
          {dimensionLabel} · 站点：
          {data.site_label || '旧记录未提供，需与后台所选站点核对'}
        </p>
        <p>
          来源：{data.source_page || '未记录'}
          <br />
          汇总：{time(captured)} · 趋势：{time(data.trend_received_at)}
        </p>
        <p>
          趋势序列 {series.length} 组 / 渠道 {channels.length}{' '}
          组。比率、环比直接使用后台字段；没有从订单或商品明细反推。
        </p>
        <pre>{row ? JSON.stringify(data, null, 2) : '未采集'}</pre>
      </details>}
    </section>
  );
}
