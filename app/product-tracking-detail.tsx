'use client';

import {useEffect, useRef, useState, type FormEvent} from 'react';
import {Bar, CartesianGrid, ComposedChart, Legend, Line, ResponsiveContainer, Tooltip, XAxis, YAxis} from 'recharts';
import {MingyueSkeleton, mingyueToast} from './mingyue-motion';
import {useMingyueDialog} from './mingyue-rabbit';
import type {TrackingMark, TrackingProduct, TrackingSku, TrackingTagMode} from './product-tracking-types';

type Metric = number | null;
type TimelineDay = {
  date: string; ordersComplete: boolean; orderCount: Metric; unitCount: Metric;
  orderAmount: Metric; avgOrderPrice: Metric; minOrderPrice: Metric; maxOrderPrice: Metric; pricedOrderCount: Metric;
  flow: {impressionCount?: Metric; clickCount?: Metric; clickImpressionRate?: Metric; clickOrderRatio?: Metric} | null;
};
type ProductDetail = {
  success: boolean; mallId: string; product: TrackingProduct & {skus: TrackingSku[]};
  timeline: TimelineDay[]; milestones: {date: string; kind: string; label: string}[];
  declineClues: {kind: string; label: string; recentAvg?: Metric; baselineAvg?: Metric}[];
};
type DetailProps = {mall: string; spuId: string; onClose: () => void; onSaved: () => void};
type ApiResult = {success?: boolean; error?: string; message?: string};

const money = (value?: Metric) => value == null ? '—' : '¥' + value.toFixed(2);
const percent = (value?: Metric) => value == null ? '—' : (value * 100).toFixed(2) + '%';
const dayMs = 86400000;

function MonitorChart({days}: {days: TimelineDay[]}) {
  const [funnel, setFunnel] = useState(false);
  // Keep unobserved intervals blank on the time axis, even when no record exists between two dates.
  const points = days.flatMap((day, index) => {
    const time = Date.parse(day.date + 'T00:00:00Z');
    const row = {...day, time};
    const next = days[index + 1];
    if (next && Date.parse(next.date + 'T00:00:00Z') - time > dayMs) {
      return [row, {time: time + dayMs}];
    }
    return [row];
  });
  const formatDay = (time: number) => new Date(time).toISOString().slice(5, 10);
  return <section className="tracking-detail-section">
    <h3>全程监控趋势</h3>
    <div className="tracking-view-modes" role="group" aria-label="监控图表视图">
      <button type="button" aria-pressed={!funnel} onClick={() => setFunnel(false)}>出单量 + 每日出单价</button>
      <button type="button" aria-pressed={funnel} onClick={() => setFunnel(true)}>曝光 + 点击 + 出单</button>
    </div>
    {days.length ? <div className="tracking-chart-frame"><ResponsiveContainer width="100%" height={270}>
      <ComposedChart data={points} margin={{top: 12, right: 0, bottom: 8, left: 0}}>
        <CartesianGrid stroke="var(--moon-hairline)" strokeDasharray="3 4" vertical={false} />
        <XAxis dataKey="time" type="number" scale="time" domain={['dataMin', 'dataMax']} tickFormatter={formatDay}
          minTickGap={24} allowDuplicatedCategory={false} stroke="var(--ink-muted)" />
        <YAxis yAxisId="volume" width={48} allowDecimals={false} stroke="var(--ink-muted)" />
        <YAxis yAxisId="right" width={50} orientation="right" allowDecimals={!funnel}
          tickFormatter={value => funnel ? String(value) : '¥' + value} stroke="var(--ink-muted)" />
        <Tooltip labelFormatter={value => Number.isFinite(Number(value)) ? new Date(Number(value)).toISOString().slice(0, 10) : ''}
          formatter={(value, name) => [name === '真实日均出单价' ? money(Number(value)) : value, name]}
          contentStyle={{backgroundColor: 'var(--moon-porcelain)', color: 'var(--ink-deep)', borderColor: 'var(--moon-hairline)', borderRadius: 9}}
          itemStyle={{color: 'var(--ink-deep)'}} cursor={{fill: 'var(--celadon-soft)'}} />
        <Legend />
        {funnel ? <>
          <Bar dataKey="flow.impressionCount" yAxisId="volume" name="曝光" fill="var(--celadon)" fillOpacity={0.42} maxBarSize={24} isAnimationActive={false} />
          <Line type="monotone" dataKey="flow.clickCount" yAxisId="right" name="点击" stroke="var(--patrol-amber)" strokeWidth={2} isAnimationActive={false} />
          <Line type="monotone" dataKey="orderCount" yAxisId="right" name="订单数" stroke="var(--jade-green)" strokeWidth={2} isAnimationActive={false} />
        </> : <>
          <Bar dataKey="orderCount" yAxisId="volume" name="订单数" fill="var(--celadon)" radius={[3, 3, 0, 0]} maxBarSize={20} isAnimationActive={false} />
          <Bar dataKey="unitCount" yAxisId="volume" name="件数" fill="var(--jade-green)" fillOpacity={0.55} radius={[3, 3, 0, 0]} maxBarSize={20} isAnimationActive={false} />
          <Line type="monotone" dataKey="avgOrderPrice" yAxisId="right" name="真实日均出单价" stroke="var(--patrol-amber)" strokeWidth={2.2} isAnimationActive={false} />
        </>}
      </ComposedChart>
    </ResponsiveContainer></div> : <p>尚无逐日监控记录。</p>}
  </section>;
}

function DailyRecords({days}: {days: TimelineDay[]}) {
  const [showAll, setShowAll] = useState(false);
  const newest = [...days].reverse();
  return <section className="tracking-detail-section">
    <div className="tracking-detail-heading"><h3>逐日完整明细</h3>
      {days.length > 30 && <button type="button" aria-expanded={showAll} onClick={() => setShowAll(!showAll)}>
        {showAll ? '只看最近 30 天' : '展开全部 ' + days.length + ' 天'}</button>}
    </div>
    <p>— 表示尚无记录。标记“未完整”的订单数为截至采集时已观察到的笔数。</p>
    <div className="tracking-table-scroll" tabIndex={0} role="region" aria-label="逐日完整明细">
      <table><thead><tr>{['日期', '订单数', '件数', '真实日均出单价', '最低～最高', '供货成交额', '曝光', '点击', '点击率', '转化率'].map(label => <th key={label}>{label}</th>)}</tr></thead>
        <tbody>{(showAll ? newest : newest.slice(0, 30)).map(day => <tr key={day.date}>
          <th scope="row">{day.date}</th><td>{day.orderCount ?? '—'}{!day.ordersComplete && day.orderCount != null && <small> 未完整</small>}</td>
          <td>{day.unitCount ?? '—'}</td><td>{money(day.avgOrderPrice)}</td>
          <td>{day.minOrderPrice == null && day.maxOrderPrice == null ? '—' : money(day.minOrderPrice) + ' ～ ' + money(day.maxOrderPrice)}</td>
          <td>{money(day.orderAmount)}</td><td>{day.flow?.impressionCount ?? '—'}</td><td>{day.flow?.clickCount ?? '—'}</td>
          <td>{percent(day.flow?.clickImpressionRate)}</td><td>{percent(day.flow?.clickOrderRatio)}</td>
        </tr>)}</tbody>
      </table>
    </div>
  </section>;
}

function MarkEditor({mark, mall, spuId, onSaved}: {mark: TrackingMark} & Omit<DetailProps, 'onClose'>) {
  const [draft, setDraft] = useState(mark);
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  async function save(event: FormEvent) {
    event.preventDefault();
    if (savingRef.current) return;
    savingRef.current = true;
    setSaving(true);
    try {
      const response = await fetch('/api/tracking/mark', {
        method: 'POST', headers: {'Content-Type': 'application/json', 'X-Workbench': 'local'},
        body: JSON.stringify({mall_id: mall, spu_id: spuId, tag_mode: draft.tag_mode, custom_label: draft.custom_label, note: draft.note, pinned: draft.pinned}),
      });
      const result = await response.json() as ApiResult;
      if (!response.ok || result.success === false) throw Error(result.error || result.message || '保存失败');
      mingyueToast({title: '已保存单品标记', description: 'SPU ' + spuId, tone: 'jade'});
      onSaved();
    } catch (error) {
      mingyueToast({title: '单品标记保存失败', description: (error as Error).message, tone: 'cinnabar'});
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }
  return <form className="tracking-mark-editor" onSubmit={save}>
    <fieldset disabled={saving}>
      <legend>跟进标记</legend>
      <label>标记方式<select value={draft.tag_mode} onChange={e => setDraft({...draft, tag_mode: e.target.value as TrackingTagMode})}>
        <option value="auto">自动识别</option><option value="force_hot">手动标为爆品</option>
        <option value="watch">重点盯盘</option><option value="exclude_hot">排除爆品</option>
      </select></label>
      <label>自定义标签<input maxLength={40} value={draft.custom_label} onChange={e => setDraft({...draft, custom_label: e.target.value})} /></label>
      <label className="tracking-note-field">跟进备注<textarea maxLength={1000} rows={2} value={draft.note} onChange={e => setDraft({...draft, note: e.target.value})} /></label>
      <div className="tracking-editor-actions">
        <label><input type="checkbox" checked={draft.pinned} onChange={e => setDraft({...draft, pinned: e.target.checked})} /> 置顶</label>
        <button type="submit">{saving ? '正在保存…' : '保存跟进标记'}</button>
      </div>
    </fieldset>
  </form>;
}

function DetailDialog({mall, spuId, onClose, onSaved}: DetailProps) {
  const dialog = useMingyueDialog(true);
  const [revision, setRevision] = useState(0);
  const [detail, setDetail] = useState<ProductDetail>();
  const [error, setError] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      try {
        const response = await fetch('/api/tracking/product?' + new URLSearchParams({mall_id: mall, spu_id: spuId}), {signal: controller.signal});
        const result = await response.json() as ProductDetail & ApiResult;
        if (!response.ok || result.success === false || result.product?.spuId !== spuId || (result.mallId && result.mallId !== mall)) {
          throw Error(result.error || result.message || '单品详情暂时无法读取');
        }
        if (!controller.signal.aborted) { setDetail(result); setError(''); }
      } catch (issue) {
        if (!controller.signal.aborted) setError((issue as Error).message);
      }
    }
    void load();
    return () => controller.abort();
  }, [mall, spuId, revision]);
  const product = detail?.product;
  const days = [...(detail?.timeline || [])].sort((a, b) => a.date.localeCompare(b.date));
  const threshold = product?.stockThreshold ?? 10;
  const close = () => dialog.current?.close();
  return <dialog ref={dialog} aria-labelledby="tracking-detail-title" className="tracking-detail-dialog"
    onClose={onClose} onClick={e => { if (e.target === e.currentTarget) close(); }}>
    <div className="tracking-detail-sheet">
      <div className="tracking-detail-heading"><div><h2 id="tracking-detail-title">单品全程监控</h2><span>SPU {spuId}</span></div>
        <button type="button" autoFocus onClick={close}>关闭</button>
      </div>
      {error && <p role="alert">{error} <button type="button" onClick={() => setRevision(n => n + 1)}>重新读取</button></p>}
      {!detail && !error && <div role="status" aria-label="正在读取单品监控详情"><MingyueSkeleton /></div>}
      {detail && product && <>
        <section className="tracking-detail-identity">
          <h3>{product.title || 'SPU ' + spuId}</h3>
          <p>{product.matchedPresetName || product.categoryName || product.platformCategoryName || '未分类'} · {product.trackingStageLabel}
            {product.isHot && ' · ' + (product.hotSource === 'manual' ? '手动爆品' : '自动爆品')} · {product.saleStatusLabel || '销售状态待确认'}</p>
          <p>SKC {product.skcIds?.join('、') || '—'} · 累计出单 {product.totalOrders ?? '—'} 笔 / {product.totalUnits ?? '—'} 件</p>
        </section>
        <MarkEditor key={product.mark.updated_at} mall={mall} spuId={spuId} mark={product.mark}
          onSaved={() => { setRevision(n => n + 1); onSaved(); }} />
        <section className="tracking-detail-section"><h3>全生命周期里程碑</h3>
          {detail.milestones?.length ? <ol className="tracking-milestones">{detail.milestones.map(event =>
            <li key={event.kind + event.date}><time>{event.date}</time><strong>{event.label}</strong></li>)}</ol> : <p>暂无里程碑记录。</p>}
        </section>
        {(product.decline?.warning || Boolean(detail.declineClues?.length)) && <section className="tracking-detail-section tracking-decline-clues">
          <h3>跌因诊断线索</h3>
          {product.decline?.dropPct != null && <p>近3日均 {product.decline.recentAvg} 笔 · 前7日均 {product.decline.baselineAvg} 笔 · 跌幅 {product.decline.dropPct}%</p>}
          {detail.declineClues?.length ? <ul>{detail.declineClues.map(clue => <li key={clue.kind}>{clue.label}</li>)}</ul> : <p>目前尚无可关联的下跌线索。</p>}
        </section>}
        <MonitorChart days={days} />
        <section className="tracking-detail-section"><h3>SKU 库存明细</h3>
          {product.skus?.length ? <ul className="tracking-sku-list">{product.skus.map(sku => <li key={sku.skcId + '/' + sku.skuId}>
            <strong>{sku.specification || sku.skuId}</strong><span>SKU {sku.skuId}{sku.skuCode && ' · ' + sku.skuCode}</span>
            <span className={sku.availableStock != null && sku.availableStock < threshold ? 'tracking-stock-low' : undefined}>店铺可售 {sku.availableStock ?? '—'}</span>
            <span className={sku.activeRemainingStock != null && sku.activeRemainingStock < threshold ? 'tracking-stock-low' : undefined}>活动剩余 {sku.activeRemainingStock ?? '—'}</span>
          </li>)}</ul> : <p>尚无 SKU 库存记录。</p>}
        </section>
        <DailyRecords days={days} />
      </>}
    </div>
  </dialog>;
}

export default function ProductTrackingDetail(props: DetailProps) {
  return <DetailDialog key={JSON.stringify([props.mall, props.spuId])} {...props} />;
}
