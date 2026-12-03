'use client';

import {useEffect, useState} from 'react';
import {CartesianGrid, Legend, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis} from 'recharts';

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

export default function AdsDashboard({mall, dimension, comparisonDay, revision, busy, collectOnly,
  adsError, syncMessage, olderExtension}: {
  mall: string; dimension: number; comparisonDay?: string; revision: number; busy: boolean;
  collectOnly: (range?: AdsDateRange) => void; adsError?: string;
  syncMessage?: {message: string; failed?: boolean} | null; olderExtension: boolean;
}) {
  const [records, setRecords] = useState<{mall: string; rows?: Report[]; error?: string}>();
  const [history, setHistory] = useState<{mall: string; day: string; captured: number; entries?: AdsSnapshot[]; error?: string}>();
  const today = dayFormat.format(Date.now());
  const [historyOpen, setHistoryOpen] = useState(false);
  const [draft, setDraft] = useState<AdsDateRange>(() => ({start_date: shiftDay(today, -29), end_date: today}));
  const [customRange, setCustomRange] = useState<AdsDateRange>();
  const [dateError, setDateError] = useState('');
  const [start, end, label] = customRange
    ? [customRange.start_date, customRange.end_date, '自定义区间']
    : scopedRange(today, dimension);
  const single = start === end;
  const compare = !customRange && (dimension === 0 || dimension === 1);
  const rangeSize = (dateAt(end) - dateAt(start)) / dayMs + 1;
  const rows = records?.mall === mall ? records.rows || [] : [];
  const byDate = new Map(rows.filter(report => report.response_ok === true).map(report => [report.date, report]));
  const selected = rows.filter(report => report.response_ok === true && report.date >= start && report.date <= end);
  const covered = selected.map(reportValues).filter(values => Object.keys(values).length > 0);
  const totals = single ? reportValues(byDate.get(start)) : aggregate(covered);
  const latest = Math.max(0, ...selected.map(reportTime));
  const currentCapture = reportTime(byDate.get(today));
  const yesterday = shiftDay(today, -1);
  const baselineDay = comparisonDay && comparisonDay < today ? comparisonDay : yesterday;
  const currentHistory = history?.mall === mall && history.day === baselineDay && history.captured === currentCapture ? history : undefined;
  const sameTime = currentCapture - dateAt(today) + dateAt(baselineDay);
  const comparator = (currentHistory?.entries || []).reduce<{at: number; values: Values} | undefined>((best, snapshot) => {
    const at = Date.parse(snapshot.captured);
    const values = reportValues(snapshot.reports?.find(report => report.date === baselineDay));
    if (!at || !Object.keys(values).length) return best;
    return !best || Math.abs(at - sameTime) < Math.abs(best.at - sameTime) ? {at, values} : best;
  }, undefined);
  const previous = reportValues(byDate.get(shiftDay(yesterday, -1)));
  const baseline = dimension === 0 ? comparator?.values : Object.keys(previous).length ? previous : undefined;
  const compareLabel = dimension === 0 && comparator ? `${baselineDay === yesterday ? '昨日' : baselineDay}近同刻 ${timeFormat.format(comparator.at)}` : '较前一日';
  const compareStatus = dimension === 0
    ? currentHistory?.error || (currentCapture && !currentHistory ? '正在读取推广历史快照…' : '暂无推广同刻快照')
    : '暂无前一日推广数据';
  const october = today.slice(5) >= '10-01' ? today.slice(0,4) : String(Number(today.slice(0,4)) - 1);
  const presets = [
    ['近30天', shiftDay(today, -29)], ['近60天', shiftDay(today, -59)],
    ['近90天', shiftDay(today, -89)], ['10月至今', october + '-10-01'],
  ];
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
    else setCustomRange(draft);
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
    if (!mall || !compare || dimension !== 0 || !currentCapture) return;
    const controller = new AbortController();
    const query = new URLSearchParams({mall_id: mall, day: baselineDay});
    fetch('/api/collector/ads-history?' + query, {signal: controller.signal})
      .then(async response => {
        if (!response.ok) throw Error('推广历史快照读取失败');
        const data = await response.json() as {snapshots?: AdsSnapshot[]};
        if (!controller.signal.aborted) setHistory({mall, day: baselineDay, captured: currentCapture, entries: data.snapshots || []});
      })
      .catch(error => {
        if (!controller.signal.aborted) setHistory({mall, day: baselineDay, captured: currentCapture, error: error.message});
      });
    return () => controller.abort();
  }, [mall, baselineDay, compare, dimension, currentCapture]);

  const chartStart = compare ? shiftDay(end, -6) : start;
  const chartDays = (dateAt(end) - dateAt(chartStart)) / dayMs + 1;
  const chartDates = chartDays <= 400
    ? Array.from({length: chartDays}, (_, index) => shiftDay(chartStart, index))
    : [...new Set([start, end, ...selected.flatMap(({date}) => {
      const after = shiftDay(date, 1);
      return after <= end && !byDate.has(after) ? [date, after] : [date];
    })])].sort();
  const points = chartDates.map(day => ({day, at:dateAt(day), ...reportValues(byDate.get(day))}));
  const chart = (title: string, first: Metric, second: Metric, splitAxes = false) => (
    <div className="tt-chart">
      <h4>{title}</h4>
      {points.some(point => point[first[0]] !== undefined || point[second[0]] !== undefined) ? (
        <ResponsiveContainer width="100%" height={270}>
          <LineChart data={points} margin={{top: 8, right: 12, bottom: 8, left: 0}}>
            <CartesianGrid vertical={false} />
            {chartDays > 400
              ? <XAxis type="number" dataKey="at" domain={[dateAt(chartStart), dateAt(end)]}
                  scale="time" tickFormatter={at => dayFormat.format(at)} minTickGap={26} tick={{fontSize:11}} />
              : <XAxis dataKey="day" tickFormatter={day => chartDays > 365 ? day : day.slice(5)} minTickGap={26} tick={{fontSize:11}} />}
            <YAxis yAxisId="left" width={48} tick={{fontSize: 11}} />
            {splitAxes && <YAxis yAxisId="right" orientation="right" width={46} tickFormatter={value => value + '%'} tick={{fontSize: 11}} />}
            <Tooltip labelFormatter={label => typeof label === 'number' ? dayFormat.format(label) : label}
              formatter={(value, name) => typeof value === 'number' ? format(name === first[1] ? first : second, value) : '—'} />
            <Legend verticalAlign="top" />
            <Line yAxisId="left" dataKey={first[0]} name={first[1]} stroke="var(--celadon)" strokeWidth={2} dot={{r: 2}} isAnimationActive={false} />
            <Line yAxisId={splitAxes ? 'right' : 'left'} dataKey={second[0]} name={second[1]} stroke="var(--cinnabar)" strokeWidth={2} dot={{r: 2}} isAnimationActive={false} />
          </LineChart>
        </ResponsiveContainer>
      ) : <div className="tt-empty">此范围暂无可绘制的推广日报</div>}
    </div>
  );
  return (
    <section className="tt-ads" aria-labelledby="tt-ads-title">
      <div className="tt-summary">
        <div>
          <h3 id="tt-ads-title">商品推广 · GMV 与广告效果</h3>
          <small>采集时间：{latest ? '北京时间 ' + dateTime.format(latest) : '未记录'} · {label} {start}{!single && ` 至 ${end} · 已覆盖 ${covered.length}/${rangeSize} 天`}</small>
        </div>
        <div className="tt-actions">
          <button type="button" disabled={!mall || busy || olderExtension} onClick={() => collectOnly()}>仅更新推广</button>
          <button type="button" aria-expanded={historyOpen} aria-controls="tt-ads-history" onClick={() => setHistoryOpen(!historyOpen)}>补采历史</button>
          {customRange && <button type="button" onClick={() => setCustomRange(undefined)}>返回联动顶部范围</button>}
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
      {(!mall || records?.mall === mall && !records.error && !covered.length) && <p className="tt-notice">此范围暂无推广数据。{customRange ? '可使用「补采历史」补采。' : '可点击「仅更新推广」或「立即采集并同步」。'}</p>}
      <div className="tt-cards" aria-label="商品推广指标">
        {metrics.map(metric => {
          const [key, title] = metric;
          const delta = change(metric, totals[key], baseline?.[key]);
          return <div className={'tt-card' + (key === 'total_order_pay_amt' ? ' selected' : '')} key={key}>
            <span>{title}</span><strong>{format(metric, totals[key])}</strong>
            {compare && <small className="tt-card-compare">
              {baseline ? <><span>{compareLabel}：{format(metric, baseline[key])}</span><b className={delta.tone}>{delta.text}</b></> : compareStatus}
            </small>}
          </div>;
        })}
      </div>
      <div className="tt-charts">
        {chart('推广销售额与花费趋势', metrics[2], metrics[1])}
        {chart('ROAS 与净费比趋势', metrics[3], metrics[4], true)}
      </div>
    </section>
  );
}
