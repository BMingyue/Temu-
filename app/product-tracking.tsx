'use client';

import {useCallback, useEffect, useMemo, useRef, useState, type FormEvent} from 'react';
import {Button} from '@/components/ui/button';
import {BatchSelectionTools, useBatchSelection} from './batch-selection';
import CollectorProgress, {isCollecting, useCollectorControl, wakeCollector} from './collector-progress';
import {MingyueNumber, MingyueSkeleton, mingyueToast} from './mingyue-motion';
import ProductTrackingDetail from './product-tracking-detail';
import type {TrackingMark, TrackingOverview, TrackingProduct, TrackingSettings, TrackingStage} from './product-tracking-types';

const views = {
  all: '全部单品', hot: '爆品跟踪', new: '新品全程监控', declining: '下跌预警', marked: '已手动打标或置顶',
} as const;
const stages: Record<TrackingStage, string> = {
  new: '新品待破零', no_orders: '尚未观察到出单', cold_start: '冷启动', growing: '爬坡', hot: '爆品', declining: '下跌预警',
};
const sortOptions = {
  priority: '置顶与爆品优先', orders7d: '近7日出单', todayOrders: '今日出单', drop: '跌幅最大', age: '最新上架', price: '近7日均出单价',
} as const;
const sourceLabels: Record<string, string> = {site_join: '加站日', product_create: '创建日', activity_history: '最早活动日'};
const categoryOf = (p: TrackingProduct) => p.matchedPresetName || p.categoryName || p.platformCategoryName || '未分类';
const rowKey = (p: TrackingProduct) => p.spuId;
const copyFields = [{label: 'SPU', value: rowKey}, {label: 'SKC', value: (p: TrackingProduct) => p.skcIds}];
const columns = [...copyFields, {label: '类目', value: categoryOf}, {label: '生命周期', value: (p: TrackingProduct) => p.trackingStageLabel}];
const money = (value: number | null | undefined) => value == null ? '—' : '¥' + value.toFixed(2);
const reason = (e: unknown) => e instanceof Error ? e.message : '请求失败，请重试';

async function post<T>(path: string, payload: object): Promise<T> {
  const response = await fetch(path, {method: 'POST', headers: {'Content-Type': 'application/json', 'X-Workbench': 'local'}, body: JSON.stringify(payload)});
  const result = await response.json() as T & {success?: boolean; error?: string};
  if (!response.ok || result.success === false) throw Error(result.error || '请求失败，请重试');
  return result;
}

function priceDelta(amount: number | null, pct: number | null) {
  if (amount == null) return <span className="track-badge">暂无环比</span>;
  const sign = amount > 0 ? '+' : amount < 0 ? '−' : '';
  return <span className="track-badge" data-tone={amount > 0 ? 'gold' : amount < 0 ? 'jade' : undefined}>
    {sign}{money(Math.abs(amount))}{pct != null && '（' + sign + Math.abs(pct) + '%）'}
  </span>;
}

function Summary({overview}: {overview: TrackingOverview}) {
  const {products, storePriceSummary: price, declineWindowCoverage: coverage} = overview;
  const hot = products.filter(p => p.isHot);
  const fresh = products.filter(p => p.isNew);
  const sold = fresh.filter(p => p.totalOrders > 0).length;
  return <div className="tracking-metrics">
    <section className="tracking-paper tracking-price" aria-label="全店每日出单价">
      <h3>全店每日出单价</h3>
      <div><span title="已定价订单的供货成交额 ÷ 对应件数">真实订单均出单价</span><strong>今日 {money(price.todayAvgOrderPrice)}</strong>{priceDelta(price.changeAmount, price.changePct)}</div>
      <small>昨日 {money(price.yesterdayAvgOrderPrice)} · 近7日 {money(price.avgOrderPrice7d)}</small>
      <div><span title="全域推广日报净成交额 ÷ 对应订单数">全域申报价均单价</span><strong>今日 {money(price.adsTodayAvgOrderPrice)}</strong>{priceDelta(price.adsChangeAmount, price.adsChangePct)}</div>
      <small>昨日 {money(price.adsYesterdayAvgOrderPrice)} · 近7日 {money(price.adsAvgOrderPrice7d)}</small>
    </section>
    <section className="tracking-paper"><h3>当前爆品数</h3><MingyueNumber className="tracking-total" as="strong" value={hot.length}/>
      <small>自动命中 {hot.filter(p => p.hotSource === 'auto').length} · 手动打标 {hot.filter(p => p.hotSource === 'manual').length}</small></section>
    <section className="tracking-paper"><h3>新品全程跟踪</h3><MingyueNumber className="tracking-total" as="strong" value={fresh.length}/>
      <small>已破零 {sold} 款 · 破零率 {fresh.length ? Math.round(sold / fresh.length * 100) + '%' : '—'}</small></section>
    <section className="tracking-paper"><h3>下跌预警</h3><MingyueNumber className="tracking-total" as="strong" value={products.filter(p => p.decline.warning).length}/>
      <small>{coverage.ready ? '近 10 天完整订单已覆盖' : '近 10 天完整订单已覆盖 ' + coverage.verifiedDays + '/10 天，补采后自动精准检测下跌'}</small></section>
  </div>;
}

const rules: {key: keyof TrackingSettings; label: string; min: number; max: number; step?: string}[] = [
  {key: 'new_product_days', label: '新品跟踪天数', min: 7, max: 180},
  {key: 'hot_avg7d_orders', label: '爆品近7日日均订单数', min: 0.5, max: 1000, step: 'any'},
  {key: 'hot_peak_day_orders', label: '爆品单日峰值订单数', min: 1, max: 5000},
  {key: 'decline_drop_pct', label: '下跌预警跌幅（%）', min: 10, max: 90},
  {key: 'decline_min_baseline', label: '下跌检测最低日均基数', min: 0.5, max: 500, step: 'any'},
  {key: 'low_stock_threshold', label: '低库存阈值（件）', min: 1, max: 500},
];
function RuleSettings({mall, settings, onSaved}: {mall: string; settings: TrackingSettings; onSaved: () => void}) {
  const [busy, setBusy] = useState(false);
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const patch = Object.fromEntries(rules.map(({key}) => [key, Number(form.get(key))]));
    setBusy(true);
    try {
      await post('/api/tracking/settings', {mall_id: mall, settings: patch});
      onSaved();
      mingyueToast({title: '本店追踪规则已保存', description: '店铺 ' + mall, tone: 'jade'});
    } catch (e) {
      mingyueToast({title: '规则保存失败', description: reason(e), tone: 'cinnabar'});
    } finally { setBusy(false); }
  }
  return <details className="tracking-rules"><summary>规则与阈值设置</summary>
    <form onSubmit={save} key={JSON.stringify(settings)}>
      {rules.map(rule => <label key={rule.key}>{rule.label}
        <input name={rule.key} type="number" defaultValue={settings[rule.key]} disabled={busy} required min={rule.min} max={rule.max} step={rule.step || 1}/>
      </label>)}
      <Button type="submit" disabled={busy}>{busy ? '保存中…' : '保存规则'}</Button>
    </form>
  </details>;
}

function OrderCollection({mall, clientId, onUpdated}: {mall: string; clientId?: string; onUpdated: () => void}) {
  const control = useCollectorControl();
  const [submitting, setSubmitting] = useState(false);
  const [submitted, setSubmitted] = useState<{command_id: string; status: string; message: string} | null>(null);
  const shopCommands: Record<string, any>[] = (control?.commands || []).filter((c: Record<string, any>) => c.mall_id === mall);
  const orders = shopCommands.filter(c => c.kind === 'orders');
  const submittedTask = shopCommands.find(c => c.id === submitted?.command_id);
  const task = orders.find(isCollecting) || submittedTask || (!submitted ? orders[0] : undefined);
  const blockingTask = shopCommands.find(c => c.kind !== 'orders' && c.status === 'running');
  const blockingProgress = blockingTask?.progress_state;
  const blockingLabel = blockingProgress?.stage_label || blockingProgress?.stages?.[0]?.label || '采集任务';
  const blockingPercent = Math.max(0, Math.min(100, Math.round(Number(blockingProgress?.percent ?? blockingTask?.progress ?? 0))));
  const completed = orders.find(c => ['partial', 'finished'].includes(c.status));
  const completeId = completed?.id || '';
  const lastComplete = useRef(completeId);
  useEffect(() => {
    if (completeId && lastComplete.current !== completeId) onUpdated();
    lastComplete.current = completeId;
  }, [completeId, onUpdated]);

  async function collect(days: number) {
    setSubmitting(true);
    const beijingDay = Date.now() + 8 * 3600_000;
    const dayString = (offset: number) => new Date(beijingDay - offset * 86_400_000).toISOString().slice(0, 10);
    try {
      const result = await post<NonNullable<typeof submitted>>('/api/collector/collect-now', {
        mall_id: mall, ...(clientId ? {client_id: clientId} : {}), task_type: 'orders',
        start_date: dayString(days - 1), end_date: dayString(0),
      });
      setSubmitted(result);
      wakeCollector();
      mingyueToast({title: result.message || '订单采集请求已提交', tone: 'jade'});
    } catch (e) {
      mingyueToast({title: '订单采集提交失败', description: reason(e), tone: 'cinnabar'});
    } finally { setSubmitting(false); }
  }
  return <section aria-label="订单与出单价同步" className="tracking-collection">
    <div className="tracking-actions">
      {[7, 30, 60, 90].map(days => <Button key={days} variant={days === 7 ? 'default' : 'outline'} size="sm"
        disabled={submitting || Boolean(task && isCollecting(task))} onClick={() => collect(days)}>
        {days === 7 ? '同步近7日订单与出单价' : '补采近' + days + '天'}
      </Button>)}
    </div>
    {submitted && !submittedTask && <small role="status">{submitted.message || '已提交，正在读取采集进度…'}</small>}
    {submittedTask && submittedTask.kind !== 'orders' && <small role="status">本店已有其他采集任务，完成后可再次提交订单采集。</small>}
    {task?.status === 'queued' && blockingTask && <>
      <p className="tracking-collection-blocker" role="status">
        当前浏览器正在{blockingTask.scheduled && '后台'}执行<strong>「{blockingLabel}（{blockingPercent}%）」</strong>。完成后将自动开始订单采集。
        如需优先采集订单，可点下方的「取消任务」中止当前任务。
      </p>
      <CollectorProgress key={blockingTask.id} task={blockingTask}/>
    </>}
    {task && <CollectorProgress key={task.id} task={task}/>}
  </section>;
}

function Sparkline({product}: {product: TrackingProduct}) {
  const values = (product.sparkline || []).map(point => point.orders);
  const max = Math.max(1, ...values);
  const points = values.map((value, index) => (2 + index * 96 / Math.max(1, values.length - 1)) + ',' + (22 - value / max * 19)).join(' ');
  return <svg className="tracking-sparkline" role="img" aria-label="近14天出单趋势" viewBox="0 0 100 26">
    <title>{(product.sparkline || []).map(day => day.date + ' · ' + day.orders + '单').join('，') || '暂无订单趋势'}</title>
    <path d="M2 23 H98" stroke="var(--border-strong)"/>
    <polyline points={points} fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinejoin="round" strokeLinecap="round"/>
  </svg>;
}

type MarkPatch = Partial<Pick<TrackingMark, 'tag_mode' | 'pinned'>>;
interface RowProps {
  product: TrackingProduct; selected: boolean; toggle: (checked: boolean) => void;
  onMark: (patch: MarkPatch, message: string) => Promise<void>; open: () => void; threshold: number;
}
function ProductRow({product: p, selected, toggle, onMark, open, threshold}: RowProps) {
  const [saving, setSaving] = useState(false);
  async function change(patch: MarkPatch, message: string) {
    setSaving(true);
    try { await onMark(patch, message); } finally { setSaving(false); }
  }
  return <article className="tracking-row" data-spu={p.spuId} aria-label={'单品 ' + p.spuId}>
    <div className="tracking-identity">
      <input type="checkbox" aria-label={'选择 SPU ' + p.spuId} checked={selected} onChange={e => toggle(e.target.checked)}/>
      {p.images?.[0] && <img src={p.images[0]} alt="" loading="lazy" width="56" height="56"/>}
      <div><strong>{p.title || 'SPU ' + p.spuId}</strong>
        <small>SPU {p.spuId} · SKC {p.skcIds?.join(' / ') || '—'}</small>
        <small>{categoryOf(p)} · {p.productAgeDays == null ? '上架日期待同步' : '上架 ' + p.productAgeDays + ' 天'}
          {p.productAgeDate && '（' + (sourceLabels[p.productAgeSource || ''] || '记录日期') + ' ' + p.productAgeDate + '）'}</small>
      </div>
    </div>
    <div className="tracking-signals">
      <span className="track-badge" data-tone={p.trackingStage === 'declining' ? 'red' : p.trackingStage === 'hot' ? 'gold' : 'jade'}>
        {p.trackingStageLabel}{p.trackingStage === 'hot' && (p.hotSource === 'manual' ? ' · 手动' : ' · 自动')}
      </span>
      {p.isHot && p.trackingStage !== 'hot' && <span className="track-badge" data-tone="gold">爆品 · {p.hotSource === 'manual' ? '手动' : '自动'}</span>}
      {p.mark.tag_mode === 'watch' && <span className="track-badge">重点盯盘</span>}
      {p.mark.tag_mode === 'exclude_hot' && <span className="track-badge">已排除爆品</span>}
      {p.mark.pinned && <span className="track-badge">已置顶</span>}
      {p.mark.custom_label && <span className="track-badge">{p.mark.custom_label}</span>}
    </div>
    <div className="tracking-row-data">
      <div><span>最新日均出单价 <b>{money(p.latestOrderPrice)}</b></span><small>近7日加权均价 {money(p.avgOrderPrice7d)}</small></div>
      <div><span>今日 <b>{p.todayOrders}</b> · 昨日 {p.yesterdayOrders}</span><small>近7日 {p.orders7d} 单 · 峰值 {p.peakDayOrders} 单</small></div>
      <div><Sparkline product={p}/><small>近14天出单趋势</small></div>
      <div><span>最低可售库存 {p.minAvailableStock ?? '—'}</span>
        {(p.hasLowStock || p.hasLowActivityStock) && <small className="track-stock-low">{[p.hasLowStock && '店铺', p.hasLowActivityStock && '活动'].filter(Boolean).join(' / ')}库存 &lt; {p.stockThreshold ?? threshold}</small>}
      </div>
    </div>
    {p.mark.note && <p className="tracking-note" title={p.mark.note}>跟进备注 · {p.mark.note}</p>}
    <div className="tracking-actions">
      <Button size="sm" variant="outline" disabled={saving} onClick={() => change({tag_mode: p.isHot ? 'exclude_hot' : 'force_hot'}, p.isHot ? '已取消爆品' : '已标为爆品')}>
        {p.isHot ? '取消爆品' : '标为爆品'}</Button>
      <Button size="sm" variant="outline" disabled={saving} aria-pressed={p.mark.tag_mode === 'watch'}
        onClick={() => change({tag_mode: p.mark.tag_mode === 'watch' ? 'auto' : 'watch'}, p.mark.tag_mode === 'watch' ? '已取消盯盘' : '已设为重点盯盘')}>{p.mark.tag_mode === 'watch' ? '取消盯盘' : '重点盯盘'}</Button>
      <Button size="sm" variant="outline" disabled={saving} aria-pressed={p.mark.pinned}
        onClick={() => change({pinned: !p.mark.pinned}, p.mark.pinned ? '已取消置顶' : '已置顶')}>{p.mark.pinned ? '取消置顶' : '置顶'}</Button>
      <Button size="sm" onClick={open}>全程监控</Button>
    </div>
  </article>;
}

function TrackingList({overview, open, onMark}: {
  overview: TrackingOverview; open: (spu: string) => void;
  onMark: (spu: string, patch: MarkPatch, message: string) => Promise<void>;
}) {
  const [view, setView] = useState<keyof typeof views>('all');
  const [stage, setStage] = useState('');
  const [category, setCategory] = useState('');
  const [lowOnly, setLowOnly] = useState(false);
  const [sort, setSort] = useState<keyof typeof sortOptions>('priority');
  const [search, setSearch] = useState('');
  const categories = useMemo(() => [...new Set(overview.products.map(categoryOf))].sort((a, b) => a.localeCompare(b, 'zh')), [overview.products]);
  const rows = useMemo(() => {
    const query = search.trim().toLocaleLowerCase();
    return overview.products.filter(p => {
      if (view === 'hot' && !p.isHot || view === 'new' && !p.isNew || view === 'declining' && !p.decline.warning) return false;
      if (view === 'marked' && p.mark.tag_mode === 'auto' && !p.mark.pinned && !p.mark.note && !p.mark.custom_label) return false;
      if (stage && p.trackingStage !== stage || category && categoryOf(p) !== category) return false;
      if (lowOnly && !p.hasLowStock && !p.hasLowActivityStock) return false;
      return !query || [p.spuId, ...(p.skcIds || []), p.title, p.mark.note, p.mark.custom_label].some(value => value?.toLocaleLowerCase().includes(query));
    }).sort((a, b) => {
      let difference = 0;
      switch (sort) {
        case 'priority': difference = Number(b.mark.pinned) - Number(a.mark.pinned) || Number(b.isHot) - Number(a.isHot) || b.orders7d - a.orders7d; break;
        case 'orders7d':
        case 'todayOrders': difference = b[sort] - a[sort]; break;
        case 'drop': difference = (b.decline.dropPct ?? -Infinity) - (a.decline.dropPct ?? -Infinity); break;
        case 'age': difference = (a.productAgeDays ?? Infinity) - (b.productAgeDays ?? Infinity); break;
        case 'price': difference = (b.avgOrderPrice7d ?? -Infinity) - (a.avgOrderPrice7d ?? -Infinity); break;
      }
      return difference || a.spuId.localeCompare(b.spuId);
    });
  }, [overview.products, view, stage, category, lowOnly, sort, search]);
  const selection = useBatchSelection(rows, JSON.stringify([overview.mallId, view, stage, category, lowOnly, sort, search]), rowKey);
  return <section className="tracking-list" aria-label="单品追踪列表">
    <div className="tracking-views" role="group" aria-label="追踪视图">
      {(Object.keys(views) as (keyof typeof views)[]).map(key => <Button key={key} size="sm" variant={view === key ? 'default' : 'outline'}
        aria-pressed={view === key} onClick={() => setView(key)}>{views[key]}</Button>)}
    </div>
    <div className="tracking-filters">
      <label>生命周期<select value={stage} onChange={e => setStage(e.target.value)}><option value="">全部阶段</option>
        {Object.entries(stages).map(([key, label]) => <option value={key} key={key}>{label}</option>)}</select></label>
      <label>类目<select value={category} onChange={e => setCategory(e.target.value)}><option value="">全部类目</option>
        {categories.map(label => <option key={label}>{label}</option>)}</select></label>
      <label>排序<select value={sort} onChange={e => setSort(e.target.value as keyof typeof sortOptions)}>
        {Object.entries(sortOptions).map(([key, label]) => <option value={key} key={key}>{label}</option>)}</select></label>
      <label className="tracking-search">搜索<input type="search" value={search} onChange={e => setSearch(e.target.value)} placeholder="SPU / SKC / 标题 / 备注"/></label>
      <Button size="sm" variant={lowOnly ? 'default' : 'outline'} aria-pressed={lowOnly} onClick={() => setLowOnly(!lowOnly)}>仅看低库存（&lt; {overview.settings.low_stock_threshold}）</Button>
    </div>
    <BatchSelectionTools selection={selection} total={rows.length} label="单品追踪" columns={columns} copyFields={copyFields}/>
    {selection.pageRows.map(product => <ProductRow key={product.spuId} product={product} selected={selection.isSelected(product)}
      toggle={checked => selection.toggle(product, checked)} onMark={(patch, message) => onMark(product.spuId, patch, message)}
      open={() => open(product.spuId)} threshold={overview.settings.low_stock_threshold}/>)}
    {!rows.length && <p className="panelnote">{overview.products.length ? '没有符合当前筛选条件的单品。' : '当前店铺暂无追踪商品，请同步在售商品或补采订单。'}</p>}
  </section>;
}

interface TrackingProps {
  mall: string;
  clientId?: string;
  focusSpu?: string;
  onFocusConsumed?: () => void;
}

export default function ProductTracking({mall, clientId, focusSpu, onFocusConsumed}: TrackingProps) {
  const [overview, setOverview] = useState<TrackingOverview | null>(null);
  const [error, setError] = useState('');
  const [spu, setSpu] = useState('');
  const active = useRef<AbortController | null>(null);
  const mounted = useRef(false);
  const reload = useCallback(async () => {
    if (!mall || !mounted.current) return;
    active.current?.abort();
    const controller = new AbortController();
    active.current = controller;
    setError('');
    try {
      const response = await fetch('/api/tracking/overview?mall_id=' + encodeURIComponent(mall), {cache: 'no-store', signal: controller.signal});
      const data = await response.json() as TrackingOverview & {error?: string};
      if (!response.ok || !data.success || data.mallId !== mall || !Array.isArray(data.products)) throw Error(data.error || '追踪数据暂不可用');
      if (!controller.signal.aborted) setOverview(data);
    } catch (e) {
      if (!controller.signal.aborted) setError(reason(e));
    }
  }, [mall]);
  useEffect(() => {
    mounted.current = true;
    void reload();
    return () => { mounted.current = false; active.current?.abort(); };
  }, [reload]);
  useEffect(() => {
    if (focusSpu && mall) {
      setSpu(focusSpu);
      onFocusConsumed?.();
    }
  }, [focusSpu, mall, onFocusConsumed]);
  async function mark(id: string, patch: MarkPatch, message: string) {
    try {
      await post('/api/tracking/mark', {mall_id: mall, spu_id: id, ...patch});
      if (mounted.current) {
        mingyueToast({title: message, description: 'SPU ' + id, tone: 'jade'});
        await reload();
      }
    } catch (e) {
      if (mounted.current) mingyueToast({title: '标记未保存', description: reason(e), tone: 'cinnabar'});
    }
  }
  return <div className="product-tracking" aria-label="单品追踪">
    {!mall ? <p className="panelnote">请选择店铺以查看单品追踪。</p> : <>
      {error && <div className="tracking-error" role="alert">{error}<Button size="sm" variant="outline" onClick={reload}>重新加载</Button></div>}
      {!overview && !error && <div className="tracking-loading" role="status" aria-label="正在读取单品追踪"><MingyueSkeleton/><MingyueSkeleton/><MingyueSkeleton/></div>}
      {overview?.mallId === mall && <Summary overview={overview}/>}
      <OrderCollection mall={mall} clientId={clientId} onUpdated={reload}/>
      {overview?.mallId === mall && <>
        <RuleSettings mall={mall} settings={overview.settings} onSaved={reload}/>
        <TrackingList overview={overview} open={setSpu} onMark={mark}/>
      </>}
      {spu && <ProductTrackingDetail key={spu} mall={mall} spuId={spu} onClose={() => setSpu('')} onSaved={reload}/>}
    </>}
  </div>;
}
