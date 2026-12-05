'use client';

import {useEffect, useState} from 'react';
import {Bar, CartesianGrid, ComposedChart, Legend, Line, ResponsiveContainer, Tooltip, XAxis, YAxis} from 'recharts';
import {MingyueSkeleton} from './mingyue-motion';
import type {StorePriceDay, StorePriceSummary} from './product-tracking-types';

type StorePrices = {mall: string; rows: StorePriceDay[]; summary?: StorePriceSummary; error?: string};
type PriceResponse = {success?: boolean; mallId?: string; error?: string; storePriceSummary?: StorePriceSummary; storeDailyPriceSeries?: StorePriceDay[]};

export function useStorePrices(mall: string, revision: number) {
  const [data, setData] = useState<StorePrices>();
  useEffect(() => {
    if (!mall) return;
    const controller = new AbortController();
    async function load() {
      try {
        const response = await fetch('/api/tracking/overview?' + new URLSearchParams({mall_id: mall}), {signal: controller.signal});
        if (!response.ok) throw Error('全店每日出单价暂时无法读取');
        const result: PriceResponse = await response.json();
        if (!Array.isArray(result.storeDailyPriceSeries) || result.success === false || (result.mallId && result.mallId !== mall)) {
          throw Error(result.error || '全店每日出单价暂时无法读取');
        }
        if (!controller.signal.aborted) setData({mall, rows: result.storeDailyPriceSeries, summary: result.storePriceSummary});
      } catch (error) {
        if (!controller.signal.aborted) {
          setData(previous => ({mall, rows: [], ...(previous?.mall === mall ? previous : {}), error: (error as Error).message}));
        }
      }
    }
    void load();
    return () => controller.abort();
  }, [mall, revision]);
  return data?.mall === mall ? data : undefined;
}

const money = (amount?: number | null) => amount == null ? '—' : '¥' + amount.toFixed(2);
const shortDay = (date: string) => date.slice(5);

function PriceTooltip({active, payload}: {active?: boolean; payload?: Array<{payload?: StorePriceDay}>}) {
  const row = payload?.[0]?.payload;
  if (!active || !row) return null;
  return <div className="tt-ads-tooltip tracking-chart-tooltip">
    <strong>{row.date}</strong>
    <dl>
      <div><dt>真实订单加权均出单价</dt><dd>{money(row.avgOrderPrice)}</dd></div>
      <div><dt>全域净申报价均单价</dt><dd>{money(row.adsAvgOrderPrice)}</dd></div>
      <div><dt>已观察订单</dt><dd>{row.observedOrderCount ?? '—'}</dd></div>
      <div><dt>其中有供货价</dt><dd>{row.orderCount ?? '—'}</dd></div>
    </dl>
  </div>;
}

export default function StoreDailyPrice({mall, data, today, selectedDay, comparisonDay, chartStart, chartDays, onSelectDay, onOpenTracking}: {
  mall: string; data?: StorePrices; today: string; selectedDay: string; comparisonDay: string;
  chartStart: string; chartDays: string[]; onSelectDay: (day: string) => void; onOpenTracking?: (mall: string) => void;
}) {
  const rows = data?.rows || [];
  const byDate = new Map(rows.map(row => [row.date, row]));
  const current = byDate.get(selectedDay);
  const compare = comparisonDay && comparisonDay !== 'none' ? byDate.get(comparisonDay) : undefined;
  const summary = data?.summary;
  const dates = [...new Set([...chartDays, ...rows.filter(r => r.date >= chartStart && r.date <= selectedDay).map(r => r.date)])].sort();
  const points = dates.map(date => byDate.get(date) || {date});
  const hasData = dates.some(date => byDate.has(date));
  const recentStart = new Date(Date.parse(today + 'T00:00:00Z') - 6 * 86400000).toISOString().slice(0, 10);
  const hasRecentPrices = rows.some(row => row.date >= recentStart && row.avgOrderPrice != null);
  const measures = [
    {label: '真实订单加权均出单价', definition: '供货成交额 ÷ 有供货价的件数', value: current?.avgOrderPrice,
      previous: compare?.avgOrderPrice, week: summary?.avgOrderPrice7d, month: summary?.avgOrderPrice30d},
    {label: '全域净申报价均单价', definition: '全域净申报价销售额 ÷ 净子订单量', value: current?.adsAvgOrderPrice,
      previous: compare?.adsAvgOrderPrice, week: summary?.adsAvgOrderPrice7d, month: summary?.adsAvgOrderPrice30d},
  ];
  return <section className="tracking-store-prices" aria-label="全店每日出单价">
    <div className="tt-summary"><div><h3>全店每日出单价</h3><small>查看日 {selectedDay} · 北京时间</small></div></div>
    {!mall && <p>请选择店铺查看出单价。</p>}
    {mall && !data && <div role="status" aria-label="正在读取出单价"><MingyueSkeleton /></div>}
    {data?.error && <p role="status">{data.error}{rows.length > 0 && '，以下为上次读取结果'}</p>}
    <div className="tracking-price-cards">{measures.map(metric => <div key={metric.label}>
      <h4>{metric.label}</h4><strong>{money(metric.value)}</strong>
      {comparisonDay && comparisonDay !== 'none' && <span>对比日 {comparisonDay} · {money(metric.previous)}</span>}
      <span>截至今日 · 近7日 {money(metric.week)} · 近30日 {money(metric.month)}</span>
      <small>{metric.definition}</small>
    </div>)}</div>
    <h4>每日出单价趋势</h4>
    {hasData ? <div className="tracking-chart-frame" aria-label="每日出单价趋势图"><ResponsiveContainer width="100%" height={250}>
      <ComposedChart data={points} margin={{top: 8, right: 2, bottom: 6, left: 0}}>
        <CartesianGrid vertical={false} stroke="var(--moon-hairline)" strokeDasharray="3 4" />
        <XAxis dataKey="date" tickFormatter={shortDay} minTickGap={22} stroke="var(--ink-muted)" />
        <YAxis yAxisId="price" tickFormatter={v => '¥' + v} width={52} stroke="var(--ink-muted)" />
        <YAxis yAxisId="count" orientation="right" allowDecimals={false} width={40} stroke="var(--ink-muted)" />
        <Tooltip content={<PriceTooltip />} cursor={{fill: 'var(--celadon-soft)'}} />
        <Legend />
        <Bar yAxisId="count" dataKey="observedOrderCount" name="已观察订单数" maxBarSize={26}
          radius={[4, 4, 0, 0]} fill="var(--ink-muted)" fillOpacity={0.32} cursor="pointer" isAnimationActive={false}
          onClick={entry => {
            const {date} = entry.payload as {date?: string};
            if (date) onSelectDay(date);
          }} />
        <Line yAxisId="price" type="monotone" dataKey="avgOrderPrice" name="真实订单均出单价"
          stroke="var(--celadon)" strokeWidth={2.2} dot={{r: 2.5}} isAnimationActive={false} />
        <Line yAxisId="price" type="monotone" dataKey="adsAvgOrderPrice" name="全域申报价均单价"
          stroke="var(--patrol-amber)" strokeWidth={2.2} strokeDasharray="5 3" dot={{r: 2.5}} isAnimationActive={false} />
      </ComposedChart>
    </ResponsiveContainer></div> : data && <p>所选日期范围暂无每日出单价记录。</p>}
    {mall && data && !hasRecentPrices && onOpenTracking && <button type="button" onClick={() => onOpenTracking(mall)}>去单品追踪补采订单</button>}
  </section>;
}
