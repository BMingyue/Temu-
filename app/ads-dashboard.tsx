'use client';

import {useEffect, useState} from 'react';
import StoreDailyPrice, {useStorePrices} from './store-daily-price';
import {
  Area,
  Bar,
  CartesianGrid,
  Cell,
  ComposedChart,
  Legend,
  Line,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';

const metrics = [
  ['ad_spend_all', '总花费', 100, 'money'],
  ['net_ad_spend', '净总花费', 100, 'money'],
  ['total_order_pay_amt', '净申报价销售额（全域）', 100, 'money'],
  ['total_roas', '净投资回报率 (ROAS)（全域）', 1000, 'ratio'],
  ['total_acos', '净费比（全域）', 100, 'percent'],
  ['total_transaction_cost', '净每笔成交花费（全域）', 100, 'money'],
  ['total_order_pay_cnt', '净子订单量（全域）', 1, 'count'],
] as const;
type Metric = typeof metrics[number];
type Key = Metric[0];
type Report = {date: string; response_ok: boolean; values?: Record<string, {val?: unknown; trans_val?: unknown}>; _captured?: string; _mall_id?: string};
type Values = Partial<Record<Key, number>>;
type AdsSnapshot = {captured: string; reports?: Report[]};
export type AdsDateRange = {start_date: string; end_date: string};
const aliases: Partial<Record<Key, string[]>> = {
  ad_spend_all: ['spend', 'total_spend'],
  net_ad_spend: ['net_spend'],
  total_order_pay_amt: ['net_total_order_pay_amt', 'net_order_pay_amt', 'order_pay_amt', 'gmv', 'total_gmv'],
  total_roas: ['net_total_roas', 'net_roas', 'roas'],
  total_acos: ['net_total_acos', 'net_acos', 'acos'],
  total_transaction_cost: ['net_total_transaction_cost', 'net_transaction_cost'],
  total_order_pay_cnt: ['net_total_order_pay_cnt', 'net_order_pay_cnt', 'order_pay_cnt'],
};
const dateTime = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});
const dayFormat = new Intl.DateTimeFormat('sv-SE', {timeZone: 'Asia/Shanghai', dateStyle: 'short'});
const timeFormat = new Intl.DateTimeFormat('zh-CN', {timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit', hourCycle: 'h23'});
const dayMs = 86400000;
const dateAt = (day: string) => Date.parse(day + 'T00:00:00+08:00');
const shiftDay = (day: string, offset: number) => dayFormat.format(dateAt(day) + offset * dayMs);
const reportTime = (report?: Report) => Date.parse(report?._captured || '') || 0;

const adsDimensions = [
  [0, '今日'],
  [1, '昨日'],
  [4, '近7日'],
  [5, '近30日'],
  [2, '本周'],
  [3, '本月'],
] as const;

function scopedRange(today: string, dimension: number) {
  const yesterday = shiftDay(today, -1);
  switch (dimension) {
    case 0: return [today, today, '今日'] as const;
    case 1: return [yesterday, yesterday, '昨日'] as const;
    case 2: {
      const weekday = new Date(today + 'T00:00:00Z').getUTCDay();
      return [shiftDay(today, -((weekday + 6) % 7)), today, '本周'] as const;
    }
    case 3: return [today.slice(0, 8) + '01', today, '本月'] as const;
    case 4: return [shiftDay(today, -6), today, '近7日'] as const;
    default: return [shiftDay(today, -29), today, '近30日'] as const;
  }
}

function reportValues(report?: Report): Values {
  const values: Values = {};
  if (report?.response_ok !== true) return values;
  for (const [key, , divisor] of metrics) {
    const raw = report.values?.[key] ?? (aliases[key] || []).map(alias => report.values?.[alias]).find(Boolean);
    const integer = typeof raw?.val === 'string' && /^-?\d+$/.test(raw.val.trim()) ? Number(raw.val) : raw?.val;
    if (typeof integer === 'number' && Number.isSafeInteger(integer)) {
      values[key] = integer / divisor;
    } else if (typeof raw?.trans_val === 'string' || typeof raw?.trans_val === 'number') {
      const parsed = String(raw.trans_val).trim().replace(/[¥￥$€,，%％\s]/g, '');
      if (/^-?\d+(?:\.\d+)?$/.test(parsed) && Number.isFinite(Number(parsed))) values[key] = Number(parsed);
    }
  }
  return values;
}

function aggregate(days: Values[]): Values {
  if (!days.length) return {};
  const result: Values = {};
  for (const key of ['ad_spend_all', 'net_ad_spend', 'total_order_pay_amt', 'total_order_pay_cnt'] as const) {
    if (days.every(day => day[key] !== undefined)) result[key] = days.reduce((sum, day) => sum + day[key]!, 0);
  }
  const {net_ad_spend: spend, total_order_pay_amt: sales, total_order_pay_cnt: count} = result;
  if (spend !== undefined && sales !== undefined) {
    if (spend > 0) result.total_roas = sales / spend;
    if (sales > 0) result.total_acos = spend / sales * 100;
  }
  if (spend !== undefined && count !== undefined && count > 0) result.total_transaction_cost = spend / count;
  return result;
}

function format(metric: Metric, value?: number) {
  if (value === undefined) return '—';
  const kind = metric[3];
  const digits = kind === 'count' ? 0 : 2;
  const number = value.toLocaleString('zh-CN', {minimumFractionDigits: digits, maximumFractionDigits: digits});
  return (kind === 'money' ? '¥' : '') + number + (kind === 'percent' ? '%' : '');
}

function compactMoney(value: number) {
  if (!Number.isFinite(value)) return '';
  const abs = Math.abs(value);
  if (abs >= 10000) return '¥' + (value / 10000).toFixed(abs >= 100000 ? 0 : 1) + '万';
  if (abs >= 1000) return '¥' + (value / 1000).toFixed(1) + 'k';
  return '¥' + Math.round(value);
}

function change(metric: Metric, current?: number, previous?: number) {
  if (current === undefined || previous === undefined) return {text: '—', tone: ''};
  const delta = current - previous;
  const absolute = previous === 0;
  const isPercent = metric[3] === 'percent';
  const magnitude = isPercent || absolute ? Math.abs(delta) : Math.abs(delta / previous * 100);
  const digits = absolute && metric[3] === 'count' ? 0 : 2;
  const sign = delta > 0 ? '+' : delta < 0 ? '-' : '';
  const suffix = isPercent ? 'pp' : absolute ? '' : '%';
  return {text: sign + magnitude.toFixed(digits) + suffix + (delta > 0 ? ' ↑' : delta < 0 ? ' ↓' : ''),
    tone: delta > 0 ? 'up' : delta < 0 ? 'down' : ''};
}

type ChartPoint = Values & {day: string; at: number};

function AdsTooltip({active, payload}: {active?: boolean; payload?: Array<{payload?: ChartPoint}>}) {
  if (!active || !payload?.length) return null;
  const point = payload[0]?.payload;
  if (!point) return null;
  const hasAny = metrics.some(([key]) => point[key] !== undefined);
  return (
    <div className="tt-ads-tooltip">
      <strong>{point.day}</strong>
      {hasAny ? (
        <dl>
          <div><dt>销售额（GMV）</dt><dd>{format(metrics[2], point.total_order_pay_amt)}</dd></div>
          <div><dt>净总花费</dt><dd>{format(metrics[1], point.net_ad_spend)}</dd></div>
          <div><dt>ROAS</dt><dd>{format(metrics[3], point.total_roas)}</dd></div>
          <div><dt>净费比</dt><dd>{format(metrics[4], point.total_acos)}</dd></div>
          <div><dt>子订单量</dt><dd>{format(metrics[6], point.total_order_pay_cnt)}</dd></div>
          <div><dt>单笔花费</dt><dd>{format(metrics[5], point.total_transaction_cost)}</dd></div>
        </dl>
      ) : (
        <p>当日暂无推广数据</p>
      )}
    </div>
  );
}

export default function AdsDashboard({mall, dimension, selectedDay, comparisonDay, revision, busy, collectOnly,
  adsError, syncMessage, olderExtension, onOpenTracking, onPriceDay, linkedPriceComparisonDay}: {
  mall: string; dimension: number; selectedDay?: string; comparisonDay?: string; revision: number; busy: boolean;
  collectOnly: (range?: AdsDateRange) => void; adsError?: string;
  syncMessage?: {message: string; failed?: boolean} | null; olderExtension: boolean;
  onOpenTracking?: (mall: string) => void;
  onPriceDay?: (day: string) => void;
  linkedPriceComparisonDay?: string;
}) {
  const priceData = useStorePrices(mall, revision);
  const [records, setRecords] = useState<{mall: string; rows?: Report[]; error?: string}>();
  const [history, setHistory] = useState<{mall: string; day: string; captured: number; entries?: AdsSnapshot[]; error?: string}>();
  const today = dayFormat.format(Date.now());
  const yesterday = shiftDay(today, -1);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [draft, setDraft] = useState<AdsDateRange>(() => ({start_date: shiftDay(today, -29), end_date: today}));
  const [customRange, setCustomRange] = useState<AdsDateRange>();
  const [adsDimOverride, setAdsDimOverride] = useState<number | null>(null);
  const [viewDay, setViewDay] = useState<string | null>(null);
  const [compareChoice, setCompareChoice] = useState<{mall: string; day: string; snapId?: string} | null>(null);
  const [dateError, setDateError] = useState('');

  // Sync smoothly when top-level Traffic dimension, selectedDay, or shop changes.
  useEffect(() => {
    setAdsDimOverride(null);
    setCustomRange(undefined);
    setViewDay(selectedDay ?? null);
    setCompareChoice(null);
  }, [dimension, mall, selectedDay]);

  const activeDim = adsDimOverride ?? dimension;
  const [start, end, label] = customRange
    ? [customRange.start_date, customRange.end_date, '自定义区间']
    : viewDay
      ? [viewDay, viewDay, viewDay === today ? '今日' : viewDay === yesterday ? '昨日' : '单日']
      : scopedRange(today, activeDim);
  const single = start === end;
  const rangeSize = (dateAt(end) - dateAt(start)) / dayMs + 1;
  const rows = records?.mall === mall ? records.rows || [] : [];
  const byDate = new Map(rows.filter(report => report.response_ok === true).map(report => [report.date, report]));
  const availableDates = [...byDate.keys()].sort().reverse();
  const selectableDates = [...new Set([...availableDates, ...(priceData?.rows || []).map(row => row.date)])].sort().reverse();
  const selected = rows.filter(report => report.response_ok === true && report.date >= start && report.date <= end);
  const covered = selected.map(reportValues).filter(values => Object.keys(values).length > 0);
  const totals = single ? reportValues(byDate.get(start)) : aggregate(covered);
  const latest = Math.max(0, ...selected.map(reportTime));
  const currentCapture = reportTime(byDate.get(today));

  // Single-day comparison date: manual choice > Traffic linked comparisonDay (for today) > previous day / latest earlier recorded day.
  const activeCompareChoice = compareChoice?.mall === mall ? compareChoice : null;
  const compareDisabled = activeCompareChoice?.day === 'none';
  const defaultPrevDay = shiftDay(start, -1);
  const fallbackEarlierDay = availableDates.find(day => day < start) || defaultPrevDay;
  const baselineDay = compareDisabled
    ? ''
    : activeCompareChoice?.day && activeCompareChoice.day !== start
      ? activeCompareChoice.day
      : start === today && comparisonDay && comparisonDay < today
        ? comparisonDay
        : byDate.has(defaultPrevDay) || start === today
          ? defaultPrevDay
          : fallbackEarlierDay;
  const compareDateOptions = [...new Set([
    ...selectableDates.filter(day => day !== start),
    ...(baselineDay && baselineDay !== start ? [baselineDay] : []),
  ])].sort().reverse();

  // Intraday snapshots (used when viewing today and comparing against a historical day with snapshots).
  const wantsIntraday = !compareDisabled && single && start === today && Boolean(currentCapture && baselineDay && baselineDay < today);
  const currentHistory = history?.mall === mall && history.day === baselineDay && history.captured === currentCapture ? history : undefined;
  const sameTime = currentCapture - dateAt(today) + dateAt(baselineDay);
  const intradayEntries = (currentHistory?.entries || []).flatMap(snapshot => {
    const at = Date.parse(snapshot.captured);
    const values = reportValues(snapshot.reports?.find(report => report.date === baselineDay));
    return at && Object.keys(values).length ? [{id: snapshot.captured, at, clock: timeFormat.format(at), values}] : [];
  }).sort((a, b) => a.at - b.at);
  const nearestSnapshot = intradayEntries.reduce<(typeof intradayEntries)[number] | undefined>((best, entry) =>
    !best || Math.abs(entry.at - sameTime) < Math.abs(best.at - sameTime) ? entry : best, undefined);
  const chosenSnapshot = activeCompareChoice?.snapId === 'full'
    ? undefined
    : intradayEntries.find(entry => entry.id === activeCompareChoice?.snapId) || (wantsIntraday ? nearestSnapshot : undefined);
  const chosenSnapIndex = chosenSnapshot ? intradayEntries.findIndex(entry => entry.id === chosenSnapshot.id) : -1;

  // Full-day fallback for single-day compare, or previous-period aggregate for multi-day compare.
  const baselineDayFull = reportValues(byDate.get(baselineDay));
  const hasBaselineDayFull = Object.keys(baselineDayFull).length > 0;
  const prevPeriodStart = shiftDay(start, -rangeSize);
  const prevPeriodEnd = shiftDay(start, -1);
  const prevPeriodCovered = single ? [] : rows
    .filter(report => report.response_ok === true && report.date >= prevPeriodStart && report.date <= prevPeriodEnd)
    .map(reportValues)
    .filter(values => Object.keys(values).length > 0);
  const prevPeriodTotals = prevPeriodCovered.length ? aggregate(prevPeriodCovered) : undefined;

  const baseline = compareDisabled
    ? undefined
    : single
      ? (chosenSnapshot?.values ?? (hasBaselineDayFull ? baselineDayFull : undefined))
      : prevPeriodTotals;
  const compareLabel = single
    ? chosenSnapshot
      ? `${baselineDay === yesterday ? '昨日' : baselineDay.slice(5)}同期 ${chosenSnapshot.clock}`
      : hasBaselineDayFull
        ? `对比 ${baselineDay === yesterday ? '昨日' : baselineDay.slice(5)}全天`
        : ''
    : `对比上期 ${prevPeriodStart.slice(5)}~${prevPeriodEnd.slice(5)}`;
  const compareStatus = single && baselineDay
    ? (wantsIntraday && !currentHistory ? '读取对比数据中…' : `暂无 ${baselineDay.slice(5)} 推广数据`)
    : '';
  const showCardCompare = !compareDisabled && Boolean(single || baseline);

  const october = today.slice(5) >= '10-01' ? today.slice(0, 4) : String(Number(today.slice(0, 4)) - 1);
  const presets = [
    ['近30天', shiftDay(today, -29)], ['近60天', shiftDay(today, -59)],
    ['近90天', shiftDay(today, -89)], ['10月至今', october + '-10-01'],
  ];

  function selectPeriod(dim: number) {
    setCustomRange(undefined);
    setViewDay(null);
    setAdsDimOverride(dim);
    setCompareChoice(null);
  }
  function selectViewDay(day: string) {
    if (!day) return;
    setCustomRange(undefined);
    setViewDay(day);
    setCompareChoice(null);
  }
  function selectCompareDay(day: string, snapId?: string) {
    if (!day) return;
    setCompareChoice({mall, day, snapId});
  }
  function changeDraft(next: AdsDateRange) {
    setDraft(next);
    setDateError('');
  }
  function useDraft(collect: boolean) {
    const {start_date, end_date} = draft;
    const validDay = (day: string) => /^\d{4}-\d{2}-\d{2}$/.test(day) && Number.isFinite(dateAt(day)) && dayFormat.format(dateAt(day)) === day;
    if (!validDay(start_date) || !validDay(end_date) || start_date > end_date || end_date > today) {
      setDateError('请选择有效的起止日期，结束日期不得晚于北京时间今天。');
      return;
    }
    if (collect && dateAt(end_date) - dateAt(start_date) > 180 * dayMs) {
      setDateError('一次补采最多跨 180 天（含起止日期共 181 天）。');
      return;
    }
    setDateError('');
    if (collect) collectOnly(draft);
    else {
      setViewDay(null);
      setCustomRange(draft);
    }
  }

  useEffect(() => {
    if (!mall) return;
    const controller = new AbortController();
    const load = async () => {
      try {
        const query = new URLSearchParams({mall_id: mall, dataset: 'ads'});
        const response = await fetch('/api/collector/state?' + query, {signal: controller.signal});
        if (!response.ok) throw Error('商品推广日报读取失败');
        const data = await response.json() as {records?: {ads?: Report[]}};
        if (!controller.signal.aborted) setRecords({mall, rows: (data.records?.ads || []).filter(report => report._mall_id === mall)});
      } catch (error) {
        if (!controller.signal.aborted) setRecords(previous => ({
          mall, rows: previous?.mall === mall ? previous.rows : undefined, error: (error as Error).message,
        }));
      }
    };
    void load();
    return () => controller.abort();
  }, [mall, revision]);

  useEffect(() => {
    if (!mall || !wantsIntraday) return;
    const controller = new AbortController();
    const query = new URLSearchParams({mall_id: mall, day: baselineDay});
    fetch('/api/collector/ads-history?' + query, {signal: controller.signal})
      .then(async response => {
        if (!response.ok) throw Error('推广历史记录读取失败');
        const data = await response.json() as {snapshots?: AdsSnapshot[]};
        if (!controller.signal.aborted) setHistory({mall, day: baselineDay, captured: currentCapture, entries: data.snapshots || []});
      })
      .catch(error => {
        if (!controller.signal.aborted) setHistory({mall, day: baselineDay, captured: currentCapture, error: error.message});
      });
    return () => controller.abort();
  }, [mall, baselineDay, wantsIntraday, currentCapture]);

  const chartStart = single ? shiftDay(end, -6) : start;
  const chartDays = (dateAt(end) - dateAt(chartStart)) / dayMs + 1;
  const chartDates = chartDays <= 400
    ? Array.from({length: chartDays}, (_, index) => shiftDay(chartStart, index))
    : [...new Set([start, end, ...selected.flatMap(({date}) => {
      const after = shiftDay(date, 1);
      return after <= end && !byDate.has(after) ? [date, after] : [date];
    })])].sort();
  const points: ChartPoint[] = chartDates.map(day => ({day, at: dateAt(day), ...reportValues(byDate.get(day))}));
  const chartActivePoints = points.filter(point =>
    point.total_order_pay_amt !== undefined || point.net_ad_spend !== undefined || point.total_roas !== undefined);
  const chartSummary = aggregate(chartActivePoints);
  const hasSalesOrSpend = points.some(point => point.total_order_pay_amt !== undefined || point.net_ad_spend !== undefined);
  const hasEfficiency = points.some(point => point.total_roas !== undefined || point.total_acos !== undefined);
  const quickDates = availableDates.length ? availableDates.slice(0, 4) : [today, yesterday];
  const primaryStatusText = single
    ? `查看：${start}`
    : `统计：${start} 至 ${end}（已覆盖 ${covered.length}/${rangeSize} 天）`;
  const secondaryStatusText = compareDisabled
    ? ''
    : single
      ? chosenSnapshot
        ? `对比 ${baselineDay} ${chosenSnapshot.clock}${activeCompareChoice ? '' : (baselineDay === yesterday ? '（昨日同期）' : '（同期）')}`
        : hasBaselineDayFull
          ? `对比 ${baselineDay}（全天）`
          : compareStatus
      : baseline
        ? `对比上期 ${prevPeriodStart.slice(5)} 至 ${prevPeriodEnd.slice(5)}`
        : '';

  const xAxisProps = chartDays > 400
    ? {type: 'number' as const, dataKey: 'at', domain: [dateAt(chartStart), dateAt(end)] as [number, number],
      scale: 'time' as const, tickFormatter: (at: number) => dayFormat.format(at), minTickGap: 26, tick: {fontSize: 11}}
    : {dataKey: 'day', tickFormatter: (day: string) => chartDays > 365 ? day : day.slice(5), minTickGap: 24, tick: {fontSize: 11}};

  function handleChartPointClick(entry: unknown) {
    const day = (entry as {day?: string; payload?: {day?: string}})?.day
      || (entry as {payload?: {day?: string}})?.payload?.day;
    if (day && byDate.has(day)) selectViewDay(day);
  }

  return (
    <><section className="tt-ads" aria-labelledby="tt-ads-title">
      <div className="tt-summary">
        <div>
          <h3 id="tt-ads-title">商品推广 · GMV 与广告效果</h3>
          <small>
            采集时间：{latest ? '北京时间 ' + dateTime.format(latest) : '未记录'} · {label} {start}
            {!single && ` 至 ${end} · 已覆盖 ${covered.length}/${rangeSize} 天`}
          </small>
        </div>
        <div className="tt-ads-header-tools">
          <div className="tt-periods" aria-label="推广统计范围">
            {adsDimensions.map(([id, text]) => {
              const pressed = !customRange && !viewDay && activeDim === id;
              return (
                <button key={id} type="button" aria-pressed={pressed} className={pressed ? 'selected' : ''}
                  onClick={() => selectPeriod(id)}>
                  {text}
                </button>
              );
            })}
          </div>
          <div className="tt-actions">
            <button type="button" disabled={!mall || busy || olderExtension} onClick={() => collectOnly()}>仅更新推广</button>
            <button type="button" aria-expanded={historyOpen} aria-controls="tt-ads-history" onClick={() => setHistoryOpen(!historyOpen)}>补采历史推广</button>
          </div>
        </div>
      </div>

      <div className="tt-compare-bar" aria-label="推广日期选择与对比">
        <div className="tt-compare-status" aria-live="polite">
          <strong>{primaryStatusText}</strong>
          {single && start !== today && <span className="tt-compare-badge">历史日</span>}
          {secondaryStatusText && <span className="tt-compare-meta">· {secondaryStatusText}</span>}
        </div>
        <div className="tt-compare-controls tt-actions">
          <div className="tt-compare-control tt-compare-primary" role="group" aria-label="推广快捷日期">
            <span className="tt-compare-label tt-compare-label-primary">日期</span>
            {quickDates.map(day => (
              <button key={day} type="button" aria-pressed={single && start === day} title={day}
                onClick={() => selectViewDay(day)}>{day.slice(5)}</button>
            ))}
            <select aria-label="推广查看日期" value={single ? start : ''} disabled={!selectableDates.length}
              onChange={event => selectViewDay(event.target.value)}>
              {!single && <option value="">按范围查看</option>}
              {!selectableDates.length && <option value="">暂无日期</option>}
              {single && selectableDates.length > 0 && !selectableDates.includes(start) && <option value={start}>{start}</option>}
              {selectableDates.map(day => <option key={day} value={day}>{day}</option>)}
            </select>
          </div>
          {single && (
            <div className="tt-compare-control tt-compare-secondary" role="group" aria-label="选择推广对比日期">
              <span className="tt-compare-label">对比</span>
              <select aria-label="推广对比日期" value={compareDisabled ? 'none' : baselineDay}
                disabled={!compareDateOptions.length && !compareDisabled}
                onChange={event => selectCompareDay(event.target.value)}>
                {!compareDateOptions.length && <option value="">暂无可比日</option>}
                {compareDateOptions.map(day => <option key={day} value={day}>{day}</option>)}
                {compareDateOptions.length > 0 && <option value="none">不对比</option>}
              </select>
              {!compareDisabled && wantsIntraday && intradayEntries.length > 0 && (
                <>
                  <button type="button" aria-label="推广上一时段" disabled={chosenSnapIndex <= 0}
                    onClick={() => selectCompareDay(baselineDay, intradayEntries[chosenSnapIndex - 1]?.id)}>‹</button>
                  <select aria-label="推广对比时刻" value={chosenSnapshot ? chosenSnapshot.id : 'full'}
                    onChange={event => selectCompareDay(baselineDay, event.target.value)}>
                    {intradayEntries.map(entry => <option key={entry.id} value={entry.id}>
                      {entry.clock}{entry.id === nearestSnapshot?.id ? ' · 最近' : ''}
                    </option>)}
                    {hasBaselineDayFull && <option value="full">全天汇总</option>}
                  </select>
                  <button type="button" aria-label="推广下一时段" disabled={chosenSnapIndex < 0 || chosenSnapIndex >= intradayEntries.length - 1}
                    onClick={() => selectCompareDay(baselineDay, intradayEntries[chosenSnapIndex + 1]?.id)}>›</button>
                </>
              )}
            </div>
          )}
        </div>
      </div>

      {olderExtension && <p role="status" className="tt-notice">商品推广采集需要将浏览器扩展重载至 0.28.7。</p>}
      {(() => {
        const syncText = syncMessage?.message || '';
        const errText = adsError || '';
        const overlapping = Boolean(syncText && errText && (errText.includes(syncText.slice(0, 60)) || syncText.includes(errText.slice(0, 60))));
        const showSync = Boolean(syncText && !(overlapping && errText.length > syncText.length));
        const showErr = Boolean(errText && !(overlapping && syncText.length >= errText.length));
        return <>
          {showSync && <p role={syncMessage?.failed ? 'alert' : 'status'} className="tt-notice">{syncText}</p>}
          {showErr && <p role="alert" className="tt-notice">{errText}</p>}
        </>;
      })()}
      <div id="tt-ads-history" className="tt-ads-history tt-notice" hidden={!historyOpen}>
        <div className="tt-periods" aria-label="推广快捷范围">
          {presets.map(([text, from]) => <button type="button" key={text}
            aria-pressed={draft.start_date === from && draft.end_date === today}
            onClick={() => changeDraft({start_date: from, end_date: today})}>{text}</button>)}
        </div>
        <div className="tt-ads-dates">
          <label>开始日期 <input type="date" value={draft.start_date} max={today}
            onChange={event => changeDraft({...draft, start_date: event.target.value})} /></label>
          <label>结束日期 <input type="date" value={draft.end_date} max={today}
            onChange={event => changeDraft({...draft, end_date: event.target.value})} /></label>
          <button type="button" onClick={() => useDraft(false)}>按此区间查看</button>
          <button type="button" disabled={!mall || busy || olderExtension} onClick={() => useDraft(true)}>补采此区间推广</button>
        </div>
        {dateError && <p role="alert">{dateError}</p>}
      </div>
      {records?.mall === mall && records.error && <p role="status" className="tt-notice">{records.error}</p>}
      {mall && records?.mall !== mall && <p className="tt-notice">正在读取推广日报…</p>}
      {(!mall || records?.mall === mall && !records.error && !covered.length) && <p className="tt-notice">此范围暂无推广数据。{customRange ? '可使用「补采历史推广」。' : '可点击「仅更新推广」或「一键全量采集」。'}</p>}
      <div className="tt-cards" aria-label="商品推广指标">
        {metrics.map(metric => {
          const [key, title] = metric;
          const delta = change(metric, totals[key], baseline?.[key]);
          return <div className={'tt-card' + (key === 'total_order_pay_amt' ? ' selected' : '')} key={key}>
            <span>{title}</span><strong>{format(metric, totals[key])}</strong>
            {showCardCompare && <small className="tt-card-compare">
              {baseline ? <><span>{compareLabel}：{format(metric, baseline[key])}</span><b className={delta.tone}>{delta.text}</b></> : compareStatus}
            </small>}
          </div>;
        })}
      </div>
      <div className="tt-charts">
        <div className="tt-chart">
          <div className="tt-chart-head">
            <h4>每日销售额与净花费</h4>
            {hasSalesOrSpend && <small>区间 GMV {format(metrics[2], chartSummary.total_order_pay_amt)} · 净花费 {format(metrics[1], chartSummary.net_ad_spend)}</small>}
          </div>
          {hasSalesOrSpend ? (
            <ResponsiveContainer width="100%" height={275}>
              <ComposedChart data={points} margin={{top: 10, right: 8, bottom: 8, left: 0}}>
                <defs>
                  <linearGradient id="adsGmvBarGrad" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="var(--celadon)" stopOpacity={0.86} />
                    <stop offset="100%" stopColor="var(--celadon)" stopOpacity={0.28} />
                  </linearGradient>
                  <linearGradient id="adsGmvBarActiveGrad" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="var(--celadon)" stopOpacity={1} />
                    <stop offset="100%" stopColor="var(--celadon)" stopOpacity={0.58} />
                  </linearGradient>
                </defs>
                <CartesianGrid vertical={false} strokeDasharray="3 4" />
                <XAxis {...xAxisProps} />
                <YAxis yAxisId="sales" width={54} tickFormatter={compactMoney} tick={{fontSize: 11}} />
                <YAxis yAxisId="spend" orientation="right" width={48} tickFormatter={compactMoney} tick={{fontSize: 11}} />
                <Tooltip content={<AdsTooltip />} cursor={{fill: 'var(--celadon-soft)', fillOpacity: 0.35}} />
                <Legend verticalAlign="top" height={30} />
                <Bar yAxisId="sales" dataKey="total_order_pay_amt" name="净申报价销售额（全域）" fill="var(--celadon)" radius={[5, 5, 0, 0]}
                  maxBarSize={32} isAnimationActive={false} onClick={handleChartPointClick}>
                  {points.map(point => (
                    <Cell key={point.day} cursor={byDate.has(point.day) ? 'pointer' : 'default'}
                      fill={single && point.day === start ? 'url(#adsGmvBarActiveGrad)' : 'url(#adsGmvBarGrad)'}
                      stroke={single && point.day === start ? 'var(--celadon)' : 'none'}
                      strokeWidth={single && point.day === start ? 1.2 : 0} />
                  ))}
                </Bar>
                <Line yAxisId="spend" type="monotone" dataKey="net_ad_spend" name="净总花费"
                  stroke="var(--moon-gold)" strokeWidth={2.2}
                  dot={{r: 3, fill: 'var(--moon-porcelain)', stroke: 'var(--moon-gold)', strokeWidth: 1.6}}
                  activeDot={{r: 5}} connectNulls={false} isAnimationActive={false} />
              </ComposedChart>
            </ResponsiveContainer>
          ) : <div className="tt-empty">此范围暂无可绘制的推广日报</div>}
        </div>
        <div className="tt-chart">
          <div className="tt-chart-head">
            <h4>投产效率 · ROAS 与净费比</h4>
            {hasEfficiency && <small>区间均值 ROAS {format(metrics[3], chartSummary.total_roas)} · 净费比 {format(metrics[4], chartSummary.total_acos)}</small>}
          </div>
          {hasEfficiency ? (
            <ResponsiveContainer width="100%" height={275}>
              <ComposedChart data={points} margin={{top: 10, right: 8, bottom: 8, left: 0}}>
                <defs>
                  <linearGradient id="adsRoasAreaGrad" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="var(--jade-green)" stopOpacity={0.38} />
                    <stop offset="100%" stopColor="var(--jade-green)" stopOpacity={0.03} />
                  </linearGradient>
                </defs>
                <CartesianGrid vertical={false} strokeDasharray="3 4" />
                <XAxis {...xAxisProps} />
                <YAxis yAxisId="roas" width={44} tick={{fontSize: 11}}
                  domain={[0, (dataMax: number) => Math.max(1, Math.ceil(Math.max(dataMax || 0, chartSummary.total_roas || 0) * 1.15 * 10) / 10)]} />
                <YAxis yAxisId="acos" orientation="right" width={46} tickFormatter={v => v + '%'} tick={{fontSize: 11}} />
                <Tooltip content={<AdsTooltip />} cursor={{fill: 'var(--celadon-soft)', fillOpacity: 0.35}} />
                <Legend verticalAlign="top" height={30} />
                {chartSummary.total_roas !== undefined && (
                  <ReferenceLine yAxisId="roas" y={chartSummary.total_roas} stroke="var(--celadon)" strokeDasharray="4 4" strokeOpacity={0.72} />
                )}
                <Bar yAxisId="acos" dataKey="total_acos" name="净费比（全域）" radius={[4, 4, 0, 0]} maxBarSize={18}
                  fill="var(--cinnabar)" fillOpacity={0.34} stroke="var(--cinnabar)" strokeOpacity={0.55}
                  isAnimationActive={false} onClick={handleChartPointClick} />
                <Area yAxisId="roas" type="monotone" dataKey="total_roas" name="净投资回报率 (ROAS)（全域）"
                  stroke="var(--jade-green)" strokeWidth={2.2} fill="url(#adsRoasAreaGrad)"
                  dot={{r: 2.8, fill: 'var(--jade-green)', strokeWidth: 0}}
                  activeDot={{r: 5}} connectNulls={false} isAnimationActive={false} />
              </ComposedChart>
            </ResponsiveContainer>
          ) : <div className="tt-empty">此范围暂无可绘制的推广日报</div>}
        </div>
      </div>
    </section>
      <StoreDailyPrice mall={mall} data={priceData} today={today} selectedDay={end}
        comparisonDay={single ? activeCompareChoice?.day || (end === (selectedDay || today) && linkedPriceComparisonDay) || baselineDay : prevPeriodEnd}
        chartStart={chartStart} chartDays={chartDates}
        onSelectDay={day => { selectViewDay(day); onPriceDay?.(day); }}
        onOpenTracking={onOpenTracking} />
    </>
  );
}
