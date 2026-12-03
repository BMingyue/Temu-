'use client';
import {mallClient, wakeCollector} from './collector-progress';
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
const commandLabels: Record<string, string> = {flow: '流量', ads: '推广', analytics: '流量与推广'};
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
}: {
  open: (tab: string) => void;
  preferredMall?: string;
  preferredStore?: string;
  preferredClient?: string;
}) {
  const {professional} = useWorkbenchMode();
  const [historicalMall, setHistoricalMall] = useState('');
  const [historyChoice, setHistoryChoice] = useState<{mall: string; day: string; id?: string} | null>(null);
  const [historyIndex, setHistoryIndex] = useState<HistoryResponse | null>(null);
  const [historyResult, setHistoryResult] = useState<HistoryResponse | null>(null);
  const [historyRefresh, setHistoryRefresh] = useState(0);
  const [adsRevision, setAdsRevision] = useState(0);
  const [compareTable, setCompareTable] = useState(false);
  const [control, setControl] = useState<Row>({}),
    [syncResult, setSyncResult] = useState<{mall: string; message: string; kind: string; commandId?: string; failed?: boolean} | null>(null),
    [syncBusy, setSyncBusy] = useState(false);
  const [snapshot, setSnapshot] = useState<Row>({}),
    [mall, setMall] = useState(''),
    [dimension, setDimension] = useState(0),
    [error, setError] = useState('');
  useEffect(() => {
    setMall(preferredMall);
    setHistoricalMall('');
    setHistoryChoice(null);
  }, [preferredMall]);
  const load = useCallback(async () => {
    try {
      const r = await fetch('/api/collector/state');
      if (!r.ok) throw Error('本地数据服务暂时不可用');
      setSnapshot(await r.json());
      setAdsRevision(revision => revision + 1);
      const c = await fetch('/api/collector/control');
      if (c.ok) setControl(await c.json());
      setError('');
    } catch (e: any) {
      setError(e.message);
    }
  }, []);
  useEffect(() => {
    load();
    const tick = () => { if (!document.hidden) void load(); };
    const t = setInterval(tick, 15000);
    document.addEventListener('visibilitychange', tick);
    return () => {
      clearInterval(t);
      document.removeEventListener('visibilitychange', tick);
    };
  }, [load]);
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
  const currentRow = currentRecords.find(r => r._mall_id === selected && r.time_dimension === dimension);
  const mainCaptured = currentRow?.data?.overview_received_at || currentRow?._captured;
  const target = beijingClock(timestamp(mainCaptured) || Date.now());
  const index = historyIndex?.mall === selected ? historyIndex : null;
  const dates = [...new Set(index?.data?.dates || [])].sort().reverse();
  const defaultDay = dates.find(day => day < target.day) ||
    (dates.includes(target.day) ? target.day : dates.at(-1) || '');
  const yesterday = beijingClock(Date.parse(target.day + 'T00:00:00+08:00') - 86400000).day;
  const defaultMatch = defaultDay === yesterday ? '昨日最近' : defaultDay === target.day ? '同日最近' : '最近有记录日';
  const choice = historyChoice?.mall === selected && dates.includes(historyChoice.day) ? historyChoice : null;
  const historyDay = choice?.day || defaultDay;
  const indexedDay = index?.data?.day === historyDay && Array.isArray(index.data.snapshots) ? index : null;
  const dayResult = historyResult?.mall === selected && historyResult.day === historyDay ? historyResult : null;
  const dayHistory = indexedDay || dayResult;
  const historyLoading = Boolean(selected && (!index || (historyDay && !dayHistory)));
  const historyError = index?.error || dayHistory?.error;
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
    if (!historyDay || indexedDay) return;
    const controller = new AbortController();
    readFlowHistory(selected, historyDay, controller.signal)
      .then(data => {
        if (!controller.signal.aborted) setHistoryResult({mall: selected, day: historyDay, data});
      })
      .catch(error => {
        if (!controller.signal.aborted) setHistoryResult({mall: selected, day: historyDay, error: error.message});
      });
    return () => controller.abort();
  }, [selected, historyDay, indexedDay]);
  const comparable = (dayHistory?.data?.snapshots || []).flatMap(entry => {
    const row = entry.records?.find(r => r._mall_id === selected && r.time_dimension === dimension);
    const at = timestamp(entry.captured);
    return row && at ? [{...entry, row, at, ...beijingClock(at)}] : [];
  }).sort((a, b) => a.at - b.at);
  const nearest = comparable.reduce<(typeof comparable)[number] | undefined>((best, entry) =>
    !best || Math.abs(entry.minutes - target.minutes) < Math.abs(best.minutes - target.minutes) ? entry : best, undefined);
  const baseline = comparable.find(entry => entry.id === choice?.id) || nearest;
  const baselineIndex = comparable.findIndex(entry => entry.id === baseline?.id);
  const historical = Boolean(selected && selected === historicalMall);
  const records = historical ? baseline?.records || [] : currentRecords;
  const row = historical ? baseline?.row : currentRow;
  const data = row?.data || {};
  const summary = data.result || {};
  const baselineSummary = baseline?.row.data?.result || {};
  const currentSummary = currentRow?.data?.result || {};
  const noBaseline = historyLoading ? '正在读取历史快照…' : historyError || (historyDay ? '该日无此范围快照' : '暂无历史快照');
  function chooseHistory(day: string, id?: string) {
    setHistoryChoice({mall: selected, day, id});
  }
  function chooseDimension(next: number) {
    if (next === dimension) return;
    setDimension(next);
    if (choice?.id) chooseHistory(historyDay);
  }
  function refreshRecords() {
    setHistoryIndex(null);
    setHistoryResult(null);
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
  const captured = historical ? baseline?.captured : mainCaptured;
  const stale =
    !historical && timestamp(captured) && Date.now() - timestamp(captured) > 24 * 60 * 60 * 1000;
  async function collectNow(onlyAds = false, range?: AdsDateRange) {
    const kind = onlyAds ? 'ads' : olderExtension ? 'flow' : 'analytics';
    setSyncBusy(true);
    setSyncResult({mall: selected, kind, message: onlyAds ? '正在提交商品推广采集请求…' : '正在提交采集请求…'});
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
  const minimumVersion = [0, 28, 6];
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
    command.kind === 'analytics' && (!command.stages || command.stages.includes('ads')));
  const adsCommand = adsCommands.find(command => ['queued', 'running'].includes(command.status));
  const submittedAds = syncMessage?.kind === 'ads' || syncMessage?.kind === 'analytics' ? syncMessage : null;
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
              setHistoricalMall('');
              setHistoryChoice(null);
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
          <button disabled={syncBusy || !selected} onClick={() => void collectNow()}>
            立即采集并同步
          </button>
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
          {olderExtension && <span className="tt-status-flag">推广采集需重载扩展至 0.28.6</span>}
          {syncMessage && <span className="tt-status-flag" role="status">{syncMessage.failed ? '手动同步失败' : '有手动同步消息'}</span>}
          <span className="tt-status-details-label">采集状态详情</span>
        </summary>
        <div className="tt-notice tt-status-details">
          <p>所选店铺：{connection?.store_name || shops.find(shop => shop.mall_id === selected)?.name || selected || '等待识别'} · 插件版本：{connection?.version || '未知'}</p>
          <p>插件最近消息：{connection?.message || (differentClientShop ? '当前浏览器绑定了其他店铺。' : '等待浏览器插件上报。')}</p>
          {effectiveAutoEnabled === false && <p>可在扩展或玉兔「采集与通知设置」中重新开启。</p>}
          {autoState?.flow_error && <p>自动流量提示：{autoState.flow_error}</p>}
          {autoState?.ads_error && <p>自动推广提示：{autoState.ads_error}</p>}
          {olderExtension && <p>当前版本支持流量采集。请将浏览器扩展重载至 0.28.6 后采集商品推广。</p>}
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
            采集时间：北京时间 {time(captured)}
            {stale ? ' · 历史快照，待更新' : ''}
            {row?._quality && <a className="tt-quality-link" href="#tt-quality-notice">数据已回退</a>}
          </small>
        </div>
        <div className="tt-periods" aria-label="统计范围">
          {dimensions.map(([id, label]) => (
            <button
              key={id}
              aria-pressed={dimension === id}
              className={dimension === id ? 'selected' : ''}
              onClick={() => chooseDimension(id)}
            >
              {label}
            </button>
          ))}
        </div>
      </div>
      <div className="tt-compare-bar" aria-label="历史快照对比">
        <div className="tt-compare-status" aria-live="polite">
          <strong>{baseline
            ? `对比快照：${baseline.day} ${baseline.clock}${choice ? '' : `（${defaultMatch}）`}`
            : `对比快照：${noBaseline}`}</strong>
          {historical && <span>当前正查看历史快照原值</span>}
        </div>
        <div className="tt-compare-controls tt-actions">
          <div className="tt-compare-control" role="group" aria-label="快捷对比日期">
            {dates.slice(0, 4).map(day => (
              <button key={day} type="button" aria-pressed={historyDay === day} title={day}
                onClick={() => chooseHistory(day)}>{day.slice(5)}</button>
            ))}
            <select aria-label="对比快照日期" value={historyDay} disabled={!dates.length} onChange={event => chooseHistory(event.target.value)}>
              {!dates.length && <option value="">暂无日期</option>}
              {dates.map(day => <option key={day} value={day}>{day}</option>)}
            </select>
          </div>
          <div className="tt-compare-control" role="group" aria-label="对比时刻">
            <button type="button" aria-label="上一时段" disabled={baselineIndex <= 0}
              onClick={() => chooseHistory(historyDay, comparable[baselineIndex - 1]?.id)}>‹</button>
            <select aria-label="对比快照时刻" value={baseline?.id || ''} disabled={!comparable.length}
              onChange={event => chooseHistory(historyDay, event.target.value)}>
              {!comparable.length && <option value="">{historyLoading ? '读取中…' : '暂无时刻'}</option>}
              {comparable.map(entry => <option key={entry.id} value={entry.id}>
                {entry.clock}{entry.id === nearest?.id ? ' · 最近' : ''}
              </option>)}
            </select>
            <button type="button" aria-label="下一时段" disabled={baselineIndex < 0 || baselineIndex >= comparable.length - 1}
              onClick={() => chooseHistory(historyDay, comparable[baselineIndex + 1]?.id)}>›</button>
          </div>
          <div className="tt-compare-control" role="group" aria-label="快照查看模式">
            <button type="button" aria-pressed={!historical} onClick={() => setHistoricalMall('')}>{historical ? '返回并排对比' : '并排对比'}</button>
            <button type="button" aria-pressed={historical} disabled={!baseline} onClick={() => setHistoricalMall(selected)}>仅看该快照</button>
          </div>
          <button type="button" aria-expanded={compareTable} aria-controls="tt-compare-table" disabled={!baseline && !compareTable}
            onClick={() => setCompareTable(!compareTable)}>{compareTable ? '收起双期明细表' : '展开双期明细表'}</button>
          {choice && <button type="button" onClick={() => setHistoryChoice(null)}>恢复昨日最近</button>}
        </div>
      </div>
      {!row && (
        <p className="tt-notice">
          {historical ? '所选快照中的' : '此店铺的'}
          {dimensions.find((d) => d[0] === dimension)?.[1]}
          数据尚未采集。
        </p>
      )}
      <div className="tt-cards">
        {metrics.map(([key, label, rate], i) => {
          const delta = summary[key + 'LinkRelative'];
          const {change, tone, arrow} = metricChange(currentSummary[key], baselineSummary[key], rate);
          return (
            <div className={'tt-card ' + (i === 0 ? 'selected' : '')} key={key}>
              <span>{label}</span>
              <strong>{value(summary[key], rate)}</strong>
              <small>
                {dimension === 0 ? '较前1日' : '较对比期'}{' '}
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
              {!historical && <small className="tt-card-compare">
                {baseline ? <>
                  <span>对比 {baseline.day.slice(5)} {baseline.clock}：{value(baselineSummary[key], rate)}</span>
                  <b className={tone}>{change}{arrow && ' ' + arrow}</b>
                </> : noBaseline}
              </small>}
            </div>
          );
        })}
      </div>
      <div id="tt-compare-table" className="tt-compare-table tablewrap" hidden={!compareTable}>
        {compareTable && <table aria-label="双期明细">
          <thead><tr><th>指标</th><th>当前值</th><th>对比快照</th><th>差值</th><th>变化幅度</th></tr></thead>
          <tbody>{metrics.map(([key, label, rate]) => {
            const {difference, change, tone, arrow} = metricChange(currentSummary[key], baselineSummary[key], rate);
            return <tr key={key}>
              <th scope="row">{label}</th>
              <td>{value(currentSummary[key], rate)}</td>
              <td>{value(baselineSummary[key], rate)}</td>
              <td>{difference}</td>
              <td className={tone}>{change}{arrow && ' ' + arrow}</td>
            </tr>;
          })}</tbody>
        </table>}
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
      <AdsDashboard mall={selected} dimension={dimension} comparisonDay={choice?.day} revision={adsRevision}
        busy={syncBusy || Boolean(adsCommand)} collectOnly={range => void collectNow(true, range)}
        adsError={adsCommand ? undefined : autoState?.ads_error} syncMessage={adsSyncMessage} olderExtension={olderExtension} />
      <details className="tt-audit tt-day-audit">
        <summary>
          {historical
            ? '历史快照内前日 / 当日对比'
            : '昨日 / 今日经营对比（所选店铺）'}
        </summary>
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
            所选店铺暂无近期流量入库回执。可以点击“立即采集并同步”，命令只会由登录这家店的浏览器领取。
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
          {dimensions.find((d) => d[0] === dimension)?.[1]} · 站点：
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
