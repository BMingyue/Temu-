'use client';

import {useEffect, useRef, useState, type CSSProperties, type FormEvent} from 'react';
import {Bar, CartesianGrid, ComposedChart, Legend, Line, ResponsiveContainer, Tooltip, XAxis, YAxis} from 'recharts';
import {MingyueSkeleton, mingyueToast} from './mingyue-motion';
import {useMingyueDialog} from './mingyue-rabbit';
import {MilestoneTempleStage, type TempleKey, type GlowLevel} from './milestone-temple-stage';
import {openProductImagePreview, ProductTitlePreview, sanitizeImageList} from './product-image-preview';
import type {TrackingMark, TrackingProduct, TrackingSku, TrackingTagMode} from './product-tracking-types';

type Metric = number | null;
type TimelineDay = {
  date: string; ordersComplete: boolean; orderCount: Metric; unitCount: Metric;
  orderAmount: Metric; avgOrderPrice: Metric; minOrderPrice: Metric; maxOrderPrice: Metric; pricedOrderCount: Metric;
  flow: {impressionCount?: Metric; clickCount?: Metric; clickImpressionRate?: Metric; clickOrderRatio?: Metric} | null;
};
type Milestone = {date: string; kind: string; label: string};
type ProductDetail = {
  success: boolean; mallId: string; product: TrackingProduct & {skus: TrackingSku[]};
  timeline: TimelineDay[]; milestones: Milestone[];
  declineClues: {kind: string; label: string; recentAvg?: Metric; baselineAvg?: Metric}[];
};
type DetailProps = {
  mall: string;
  spuId: string;
  onClose: () => void;
  onSaved: () => void;
  onGoToTrackingList?: () => void;
};
type ApiResult = {success?: boolean; error?: string; message?: string};

const money = (value?: Metric) => value == null ? '—' : '¥' + value.toFixed(2);
const percent = (value?: Metric) => value == null ? '—' : (value * 100).toFixed(2) + '%';
const dayMs = 86400000;
const calendarTime = (date: string) => Date.parse(date + 'T00:00:00Z');

const milestoneSeals = new Map<string, {tone: string; seal: string; temple: TempleKey; glow: GlowLevel; stageLabel: string}>([
  ['created', {tone: 'ink', seal: '创', temple: 'base', glow: 'none', stageLabel: '奠基初坛'}],
  ['site_join', {tone: 'celadon', seal: '站', temple: 'scaffolding', glow: 'none', stageLabel: '筑坛立柱'}],
  ['first_flow', {tone: 'celadon', seal: '流', temple: 'scaffolding', glow: 'none', stageLabel: '筑坛引流'}],
  ['first_order', {tone: 'jade', seal: '破', temple: 'rising', glow: 'soft', stageLabel: '殿身初成'}],
  ['first_hot', {tone: 'cinnabar', seal: '爆', temple: 'complete', glow: 'warm', stageLabel: '殿成祈福'}],
  ['units_10', {tone: 'gold', seal: '拾', temple: 'incense', glow: 'warm', stageLabel: '香火初旺'}],
  ['units_50', {tone: 'gold', seal: '伍', temple: 'incense', glow: 'radiant', stageLabel: '香火鼎盛'}],
  ['units_100', {tone: 'gold', seal: '百', temple: 'radiant', glow: 'radiant', stageLabel: '万邦朝贺'}],
  ['daily_50', {tone: 'phoenix', seal: '凤', temple: 'phoenix', glow: 'phoenix', stageLabel: '凤凰飞舞'}],
  ['daily_100', {tone: 'dragon', seal: '龙', temple: 'dragon_phoenix', glow: 'dragon_phoenix', stageLabel: '龙凤齐鸣'}],
  ['peak_orders', {tone: 'peak', seal: '峰', temple: 'radiant', glow: 'radiant', stageLabel: '瑞光登峰'}],
  ['first_traffic_attention', {tone: 'cinnabar', seal: '警', temple: 'destroyed', glow: 'danger', stageLabel: '天雷震殿'}],
  ['rebirth_first_order', {tone: 'jade', seal: '复', temple: 'scaffolding', glow: 'rebirth', stageLabel: '震后重修'}],
  ['rebirth_hot', {tone: 'cinnabar', seal: '爆', temple: 'complete', glow: 'warm', stageLabel: '震后重爆'}],
  ['rebirth_units_10', {tone: 'gold', seal: '拾', temple: 'incense', glow: 'warm', stageLabel: '震后香火'}],
  ['rebirth_units_50', {tone: 'gold', seal: '伍', temple: 'incense', glow: 'radiant', stageLabel: '震后鼎盛'}],
  ['rebirth_units_100', {tone: 'gold', seal: '百', temple: 'radiant', glow: 'radiant', stageLabel: '震后百单'}],
  ['rebirth_daily_50', {tone: 'phoenix', seal: '凤', temple: 'phoenix', glow: 'phoenix', stageLabel: '凤凰再舞'}],
  ['rebirth_daily_100', {tone: 'dragon', seal: '龙', temple: 'dragon_phoenix', glow: 'dragon_phoenix', stageLabel: '龙凤重鸣'}],
  ['rebirth_peak_orders', {tone: 'peak', seal: '峰', temple: 'radiant', glow: 'radiant', stageLabel: '震后登峰'}],
  ['decline_warning', {tone: 'moss', seal: '降', temple: 'moss', glow: 'none', stageLabel: '荒殿生苔'}],
  ['delisted', {tone: 'moss', seal: '下', temple: 'moss', glow: 'none', stageLabel: '荒殿消亡'}],
]);

function milestoneMetricCallout(event: Milestone): string {
  switch (event.kind) {
    case 'first_order': return '破零首单';
    case 'rebirth_first_order': return '震后重出首单';
    case 'first_hot': return '爆品殿成';
    case 'rebirth_hot': return '震后重爆';
    case 'units_10': return '累计 10 件';
    case 'rebirth_units_10': return '震后 10 件';
    case 'units_50': return '累计 50 件';
    case 'rebirth_units_50': return '震后 50 件';
    case 'units_100': return '累计 100 件';
    case 'rebirth_units_100': return '震后 100 件';
    case 'daily_50': return '日出 50 单';
    case 'rebirth_daily_50': return '震后日出 50 单';
    case 'daily_100': return '日出 100 单';
    case 'rebirth_daily_100': return '震后日出 100 单';
    case 'peak_orders':
    case 'rebirth_peak_orders': {
      const match = event.label.match(/(\d+)\s*笔/);
      return match ? `峰值 ${match[1]} 笔` : '单日峰值';
    }
    case 'first_traffic_attention': return '疑似调价单';
    case 'decline_warning': {
      const match = event.label.match(/降\s*(\d+%)/);
      return match ? `单量降 ${match[1]}` : '单量下降';
    }
    default: return '';
  }
}

function milestoneAxisColor(position: number) {
  const beforeGold = position <= 0.65;
  const start = beforeGold ? '--celadon' : '--moon-gold';
  const end = beforeGold ? '--moon-gold' : '--cinnabar';
  const blend = beforeGold ? position / 0.65 : (position - 0.65) / 0.35;
  return `color-mix(in srgb, var(${end}) ${Math.min(100, blend * 100)}%, var(${start}))`;
}

const TEMPLE_LEVEL: Partial<Record<TempleKey, number>> = {
  base: 1,
  scaffolding: 2,
  rising: 3,
  complete: 4,
  incense: 5,
  radiant: 6,
  phoenix: 7,
  dragon_phoenix: 8,
};
const LEVEL_TO_TEMPLE: Record<number, TempleKey> = {
  1: 'base',
  2: 'scaffolding',
  3: 'rising',
  4: 'complete',
  5: 'incense',
  6: 'radiant',
  7: 'phoenix',
  8: 'dragon_phoenix',
};

function MilestoneChronicle({milestones}: {milestones: Milestone[]}) {
  const events = [...milestones].sort((a, b) => a.date.localeCompare(b.date));
  const last = events.length - 1;
  const span = last > 0 ? (calendarTime(events[last].date) - calendarTime(events[0].date)) / dayMs : 0;
  let cycleLevel = 0;
  const rendered = events.map(event => {
    const meta = milestoneSeals.get(event.kind) ?? {tone: 'celadon', seal: '记', temple: 'base' as TempleKey, glow: 'none' as GlowLevel, stageLabel: '成长节点'};
    let temple: TempleKey = meta.temple;
    let glow: GlowLevel = meta.glow;
    let tone = meta.tone;
    let stageLabel = meta.stageLabel;
    if (event.kind === 'peak_orders' || event.kind === 'rebirth_peak_orders') {
      const peakMatch = event.label.match(/(\d+)\s*笔/);
      const peakCount = peakMatch ? Number(peakMatch[1]) : 0;
      if (peakCount >= 100) {
        temple = 'dragon_phoenix';
        glow = 'dragon_phoenix';
        tone = 'dragon';
        stageLabel = '龙凤登峰';
      } else if (peakCount >= 50) {
        temple = 'phoenix';
        glow = 'phoenix';
        tone = 'phoenix';
        stageLabel = '凤舞登峰';
      }
    }
    if (temple === 'destroyed') {
      cycleLevel = 0;
    } else if (temple !== 'moss') {
      const targetLevel = TEMPLE_LEVEL[temple] ?? 1;
      // Preserve architectural progression within the same cycle so hitting hot after 10 units never regresses the temple.
      if ((event.kind === 'first_flow' || event.kind === 'first_hot' || event.kind === 'rebirth_hot') && cycleLevel > targetLevel) {
        temple = LEVEL_TO_TEMPLE[cycleLevel] ?? temple;
      } else {
        cycleLevel = Math.max(cycleLevel, targetLevel);
      }
    }
    return {event, seal: meta.seal, tone, glow, stageLabel, temple, metric: milestoneMetricCallout(event)};
  });
  return <section className="tracking-detail-section tracking-chronicle">
    <div className="tracking-detail-heading tracking-chronicle-heading">
      <h3 id="tracking-chronicle-title">全生命周期里程碑</h3>
      {events.length > 0 && <p className="tracking-milestone-summary">
        共 {events.length} 个成长节点{span > 0 && ` · 历时 ${span} 天`}
      </p>}
    </div>
    {events.length > 0 ? <ol className="tracking-milestones" tabIndex={0} role="list" aria-labelledby="tracking-chronicle-title">
      {rendered.map(({event, seal, tone, glow, stageLabel, temple, metric}, index) => {
        const isRebirth = event.kind.startsWith('rebirth_');
        const next = events[index + 1];
        const gap = next ? (calendarTime(next.date) - calendarTime(event.date)) / dayMs : NaN;
        const segments = Math.max(last, 1);
        const axis = {
          '--milestone-axis-start': milestoneAxisColor(index / segments),
          '--milestone-axis-end': milestoneAxisColor(Math.min(index + 1, last) / segments),
        } as CSSProperties;
        return <li key={event.kind + event.date} data-milestone-tone={tone} data-milestone-kind={event.kind}
          data-milestone-temple={temple} data-milestone-glow={glow} data-milestone-cycle={isRebirth ? 'rebirth' : 'initial'} style={axis}>
          <MilestoneTempleStage key={temple} temple={temple} glow={glow} stageLabel={stageLabel} seal={seal} />
          <div className="tracking-milestone-plaque">
            {metric && <span className="tracking-milestone-metric">{metric}</span>}
            <time dateTime={event.date}>{event.date}</time>
            <strong>{event.label}</strong>
          </div>
          {Number.isFinite(gap) && <span className="tracking-milestone-gap">{gap ? `+${gap}天` : '同日'}</span>}
        </li>;
      })}
    </ol> : <p>暂无里程碑记录。</p>}
  </section>;
}

function MonitorChart({days}: {days: TimelineDay[]}) {
  const [funnel, setFunnel] = useState(false);
  // Keep unobserved intervals blank on the time axis, even when no record exists between two dates.
  const points = days.flatMap((day, index) => {
    const time = calendarTime(day.date);
    const row = {...day, time};
    const next = days[index + 1];
    if (next && calendarTime(next.date) - time > dayMs) {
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

function MarkEditor({mark, mall, spuId, onSaved}: {mark: TrackingMark} & Pick<DetailProps, 'mall' | 'spuId' | 'onSaved'>) {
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

function DetailDialog({mall, spuId, onClose, onSaved, onGoToTrackingList}: DetailProps) {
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
  const close = () => {
    dialog.current?.close();
    onClose();
  };
  return <dialog ref={dialog} aria-labelledby="tracking-detail-title" className="tracking-detail-dialog"
    onClose={onClose} onClick={e => { if (e.target === e.currentTarget) close(); }}>
    <div className="tracking-detail-sheet">
      <div className="tracking-detail-heading tracking-detail-header">
        <div className="tracking-detail-title">
          <span className="tracking-detail-seal" aria-hidden="true">追</span>
          <div><h2 id="tracking-detail-title">单品全程监控</h2><span>SPU {spuId}</span></div>
        </div>
        <div className="tracking-detail-actions">
          {onGoToTrackingList && <button type="button" onClick={() => {
            close();
            onGoToTrackingList();
          }}>前往单品追踪</button>}
          <button type="button" autoFocus onClick={close}>关闭</button>
        </div>
      </div>
      {error && <p role="alert">{error} <button type="button" onClick={() => setRevision(n => n + 1)}>重新读取</button></p>}
      {!detail && !error && <div role="status" aria-label="正在读取单品监控详情"><MingyueSkeleton /></div>}
      {detail && product && (() => {
        const productTitle = product.title || 'SPU ' + spuId;
        const previewImages = sanitizeImageList(product.images);
        return <>
        <section className="tracking-detail-identity">
          {previewImages.length > 0 && (
            <button
              type="button"
              className="product-thumb-preview-btn tracking-detail-thumb"
              title="点击查看商品大图"
              aria-label={`查看 ${productTitle} 大图`}
              onClick={() => openProductImagePreview({title: productTitle, spuId, images: previewImages})}
            >
              <img
                src={previewImages[0]}
                alt=""
                width={58}
                height={58}
                loading="lazy"
                referrerPolicy="no-referrer"
                onError={event => { event.currentTarget.closest('button')?.setAttribute('hidden', ''); }}
              />
            </button>
          )}
          <div className="tracking-detail-identity-copy">
            <h3>
              <ProductTitlePreview title={productTitle} spuId={spuId} images={previewImages} />
            </h3>
            <p>{product.matchedPresetName || product.categoryName || product.platformCategoryName || '未分类'} · {product.trackingStageLabel}
              {product.isHot && ' · ' + (product.hotSource === 'manual' ? '手动爆品' : '自动爆品')} · {product.saleStatusLabel || '销售状态待确认'}</p>
            <p>SKC {product.skcIds?.join('、') || '—'} · 累计出单 {product.totalOrders ?? '—'} 笔 / {product.totalUnits ?? '—'} 件</p>
          </div>
        </section>
        <MilestoneChronicle milestones={detail.milestones ?? []} />
        {(product.decline?.warning || Boolean(detail.declineClues?.length)) && <section className="tracking-detail-section tracking-decline-clues">
          <h3>跌因诊断线索</h3>
          {product.decline?.dropPct != null && <p>近3日均 {product.decline.recentAvg} 笔 · 前7日均 {product.decline.baselineAvg} 笔 · 跌幅 {product.decline.dropPct}%</p>}
          {detail.declineClues?.length ? <ul>{detail.declineClues.map(clue => <li key={clue.kind}>{clue.label}</li>)}</ul> : <p>目前尚无可关联的下跌线索。</p>}
        </section>}
        <MonitorChart days={days} />
        <section className="tracking-detail-section"><h3>SKU 库存明细</h3>
          {product.skus?.length ? <ul className="tracking-sku-list">{product.skus.map(sku => {
            const unjoined = sku.skuSiteJoined === false;
            return <li key={sku.skcId + '/' + sku.skuId} className={unjoined ? 'sku-unjoined' : undefined}>
              <strong>{sku.specification || sku.skuId}</strong><span>SKU {sku.skuId}{sku.skuCode && ' · ' + sku.skuCode}</span>
              {unjoined && <span className="tag sku-unjoined-label">{sku.skuSiteReviewLabel || '核价未通过 · 未加站'}</span>}
              <span className={!unjoined && sku.availableStock != null && sku.availableStock < threshold ? 'tracking-stock-low' : undefined}>店铺可售 {sku.availableStock ?? '—'}</span>
              <span className={!unjoined && sku.activeRemainingStock != null && sku.activeRemainingStock < threshold ? 'tracking-stock-low' : undefined}>活动剩余 {sku.activeRemainingStock ?? '—'}</span>
            </li>;
          })}</ul> : <p>尚无 SKU 库存记录。</p>}
        </section>
        <DailyRecords days={days} />
        <MarkEditor key={product.mark.updated_at} mall={mall} spuId={spuId} mark={product.mark}
          onSaved={() => { setRevision(n => n + 1); onSaved(); }} />
      </>;
      })()}
    </div>
  </dialog>;
}

export default function ProductTrackingDetail(props: DetailProps) {
  return <DetailDialog key={JSON.stringify([props.mall, props.spuId])} {...props} />;
}
