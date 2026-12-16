'use client';

import {useEffect, useMemo, useRef, useState, type CSSProperties} from 'react';
import {sanitizeImageUrl} from './product-image-preview';
import ProductTrackingDetail from './product-tracking-detail';
import type {TrackingOverview, TrackingProduct} from './product-tracking-types';
import {readDashboard} from './use-collector-poll';
import './patrol-hot-sanctuary.css';

type BeastTier = 'dragon' | 'phoenix' | 'crane';
type BeastTrend = 'surging' | 'declining' | 'steady';
type BeastFilter = 'all' | 'noble' | 'surging' | 'declining';
type Props = {mall: string; active: boolean; onGoToTrackingList?: (spu: string) => void};
const asset = (name: string) => '/assets/mingyue/sanctuary/' + name + '.webp';
const rank = {dragon: 3, phoenix: 2, crane: 1};
const beasts = {
  dragon: {label: '金龙', layers: [], surging: '龙啸金霖', declining: '断鳞浴血', steady: '御风盘游'},
  phoenix: {label: '朱雀凤凰', layers: ['tail', 'wing-left', 'body', 'wing-right'], surging: '浴火涅槃', declining: '落羽折翼', steady: '清霄盘旋'},
  crane: {label: '丹顶仙鹤', layers: ['wing-top', 'body', 'wing-bottom'], surging: '青云直上', declining: '寒雾折羽', steady: '松风鹤影'},
};
const filters: [BeastFilter, string][] = [
  ['all', '全部'], ['noble', '龙凤'], ['surging', '增量起势'], ['declining', '掉量告警'],
];

function trendOf(product: TrackingProduct, tier: BeastTier): BeastTrend {
  const {yesterdayOrders, peakDayOrders, decline} = product;
  const baseline = decline?.baselineAvg ?? 0;
  const drop = decline?.complete ? decline.dropPct : null;
  const collapsed = (tier === 'dragon' && yesterdayOrders < 50) || (tier === 'phoenix' && yesterdayOrders < 25);
  if (decline?.warning === true || (drop != null && drop >= 20 && baseline >= 1)
      || (collapsed && (!baseline || yesterdayOrders < baseline * 0.7))) return 'declining';

  if ((drop != null && drop <= -20 && (decline?.recentAvg ?? 0) >= 2)
      || (baseline >= 1 && yesterdayOrders >= baseline * 1.35 && yesterdayOrders >= 5)
      || (yesterdayOrders >= 50 && peakDayOrders > 0 && yesterdayOrders >= peakDayOrders)) return 'surging';
  return 'steady';
}

function thumbnail(source?: string) {
  return sanitizeImageUrl(source) || undefined;
}

// Keep only the fields used by the seats, never the full store timeline or SKU arrays.
function collectBeasts(products: TrackingProduct[]) {
  const seats = [];
  for (const product of products) {
    if (!product?.spuId || product.saleStatus === 'delisted' || product.saleStatus === 'passive_delisted') continue;
    const {spuId, yesterdayOrders = 0, orders7d = 0, peakDayOrders = 0, decline} = product;
    const peak = Math.max(yesterdayOrders, peakDayOrders);
    if (!product.isHot && peak < 50) continue;
    const tier: BeastTier = peak >= 100 ? 'dragon' : peak >= 50 ? 'phoenix' : 'crane';
    const trend = trendOf(product, tier);
    const drop = decline?.complete ? decline.dropPct : null;
    const showPercent = drop != null && (trend === 'surging' ? drop < 0 : trend === 'declining' && drop > 0);
    const change = showPercent ? (drop < 0 ? '+' : '−') + Math.abs(drop) + '% ' : '';
    seats.push({
      spuId, tier, trend, yesterdayOrders, orders7d, peakDayOrders, change,
      title: product.title || 'SPU ' + spuId, image: thumbnail(product.images?.[0]),
    });
  }
  return seats.sort((a, b) => rank[b.tier] - rank[a.tier] || b.yesterdayOrders - a.yesterdayOrders
    || b.orders7d - a.orders7d || b.peakDayOrders - a.peakDayOrders);
}

type Seat = ReturnType<typeof collectBeasts>[number];

function useBeasts(mall: string, active: boolean) {
  const [seats, setSeats] = useState<Seat[]>([]);
  const reload = useRef(() => {});
  useEffect(() => {
    if (!active || !mall) return;
    let revision = '';
    let request: AbortController | undefined;
    let timer: number;
    const path = '/api/tracking/overview?mall_id=' + encodeURIComponent(mall);

    function stop() {
      window.clearTimeout(timer);
      request?.abort();
      request = undefined;
    }
    async function refresh() {
      stop();
      if (document.hidden) return;
      const controller = new AbortController();
      request = controller;
      const timeout = window.setTimeout(() => controller.abort(), 20_000);
      try {
        const response = await readDashboard<TrackingOverview>(path, revision, controller.signal);
        if (controller !== request) return;
        const data = response.data;
        if (!data && revision && response.revision === revision) return;
        if (!Array.isArray(data?.products) || data.success === false || (data.mallId && data.mallId !== mall)) {
          revision = '';
          setSeats([]);
          return;
        }
        revision = response.revision;
        setSeats(collectBeasts(data.products));
      } catch {
        if (controller !== request) return;
        revision = '';
        setSeats([]);
      } finally {
        window.clearTimeout(timeout);
        if (controller === request) {
          request = undefined;
          timer = window.setTimeout(refresh, 60_000);
        }
      }
    }
    reload.current = refresh;
    document.addEventListener('visibilitychange', refresh);
    void refresh();
    return () => {
      stop();
      reload.current = () => {};
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [mall, active]);
  return {seats, reload: () => reload.current()};
}

let fallenFeather: HTMLImageElement | undefined;

function paintPhoenix(context: CanvasRenderingContext2D, time: number, fading: boolean) {
  if (fading && !fallenFeather) {
    fallenFeather = new Image();
    fallenFeather.src = asset('prop-feather-drop');
  }
  // Wisps start along the trailing feathers and curl up towards the shoulders.
  const plume = context.createLinearGradient(0, 196, 0, 45);
  if (fading) {
    plume.addColorStop(0, '#51393700');
    plume.addColorStop(.48, '#4d40456b');
    plume.addColorStop(1, '#72666800');
  } else {
    plume.addColorStop(0, '#e7381200');
    plume.addColorStop(.4, '#f54919');
    plume.addColorStop(.72, '#ffbe39');
    plume.addColorStop(1, '#fff2a700');
  }
  context.fillStyle = plume;
  for (let index = 0; index < (fading ? 4 : 10); index++) {
    const phase = (time / (fading ? 4 : 1.9) + index * .618) % 1;
    const root = 64 + (index * 53) % 220;
    const curl = Math.sin(index + phase * Math.PI * 2) * 19;
    const x = root - phase * 26;
    const y = (root < 140 ? 192 : 146) - phase * 59;
    const spread = fading ? 30 : 7 + index % 6;
    const reach = fading ? 22 : 40 + index % 3 * 9;
    context.globalAlpha = Math.sin(phase * Math.PI) * .83;
    context.beginPath();
    context.moveTo(x, y);
    context.bezierCurveTo(x - reach, y - 6, x + curl, y - 48, x - reach, y - 64);
    context.bezierCurveTo(x + curl + spread, y - 54, x - reach + spread, y - 15, x, y);
    context.fill();
  }
  for (let index = 0; index < (fading ? 15 : 28); index++) {
    const phase = (time / (2.1 + index % 4 * .49) + index * .618) % 1;
    const angle = phase * Math.PI * 2 + index;
    const dropping = fading && index < 6;
    const x = 38 + (index * 47) % 244 + Math.sin(angle) * 17;
    const y = dropping ? 77 + phase * 170 : 214 - phase * 198;
    context.save();
    context.translate(x, y);
    context.rotate(dropping ? angle : Math.cos(angle) * .4 + .45);
    context.globalAlpha = Math.sin(phase * Math.PI) * (fading && !dropping ? .52 : .95);
    if (dropping) {
      if (fallenFeather?.naturalWidth) context.drawImage(fallenFeather, -21, -21, 42, 42);
    } else {
      context.fillStyle = fading ? '#b34b2c' : index % 3 ? '#ffae25' : '#ed5521';
      context.beginPath();
      context.ellipse(0, 0, 1.5, 2 + index % 4, 0, 0, Math.PI * 2);
      context.fill();
    }
    context.restore();
  }
}

function paintCrane(context: CanvasRenderingContext2D, time: number, rising: boolean) {
  if (rising) {
    // Keep the helix facing the viewer even as the bird turns edge-on.
    const wind = context.createLinearGradient(38, 0, 282, 0);
    wind.addColorStop(0, '#46aaad');
    wind.addColorStop(.42, '#fffef5');
    wind.addColorStop(.74, '#f6cb72');
    wind.addColorStop(1, '#5ab7b4');
    context.strokeStyle = wind;
    context.lineCap = 'round';
    for (let index = 0; index < 4; index++) {
      const phase = (time / 3.6 + index / 4) % 1;
      const y = 274 - phase * 296;
      const radius = 132 - phase * 48;
      context.globalAlpha = Math.sin(phase * Math.PI) * .87;
      for (const offset of [0, 6]) {
        context.lineWidth = offset ? 1 : 3;
        context.beginPath();
        context.moveTo(123, y + 38 + offset);
        context.bezierCurveTo(160 - radius * 1.7, y + 55, 160 - radius, y + 10, 160, y + offset);
        context.bezierCurveTo(160 + radius, y - 10, 160 + radius * 1.7, y - 55, 197, y - 38 - offset);
        context.stroke();
      }
    }
  }
  for (let index = 0; index < 18; index++) {
    const phase = (time / (3.2 + index % 4 * .47) + index * .618) % 1;
    const angle = phase * Math.PI * 2 + index * 2.4;
    const side = index % 2 ? 1 : -1;
    const x = rising ? 160 + Math.sin(angle) * (143 - phase * 50)
      : 160 + side * (58 + phase * 58) + 19 * Math.sin(angle);
    const y = rising ? 248 * (1 - phase) : 75 + phase * 175;
    context.globalAlpha = Math.sin(Math.PI * phase) * .94;
    context.fillStyle = rising ? ['#fffef6', '#dfa952', '#55aeaf'][index % 3] : '#c2d6e2';
    context.beginPath();
    context.ellipse(x, y, 2, !rising && index < 7 ? 13 : 5, angle, 0, Math.PI * 2);
    context.fill();
  }
}

function paintParticles(context: CanvasRenderingContext2D, seat: Seat, time: number) {
  context.clearRect(0, 0, context.canvas.width, context.canvas.height);
  if (seat.tier === 'phoenix') paintPhoenix(context, time, seat.trend === 'declining');
  if (seat.tier === 'crane') paintCrane(context, time, seat.trend === 'surging');
}

function setLive(card: HTMLButtonElement, live: boolean) {
  if (card.hasAttribute('data-live') === live) return;
  card.toggleAttribute('data-live', live);
  const cinema = card.querySelector<HTMLImageElement>('.sanctuary-cinema');
  if (cinema) {
    const source = card.dataset.tier + '-' + card.dataset.trend;
    cinema.src = asset(source + (live ? '-anim' : '-poster'));
  }
}

function useStageMotion(seats: Seat[], active: boolean) {
  const grid = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!grid.current || !active || !window.IntersectionObserver) return;
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
    const cards = Array.from(grid.current.querySelectorAll<HTMLButtonElement>('.sanctuary-seat'));
    const visible = new Set<HTMLButtonElement>();
    let disposed = false;
    const painters = new Map<HTMLButtonElement, (time: number) => void>();
    let frame = 0;
    let last = 0;
    function draw(now: number) {
      if (now - last >= 40) {
        last = now;
        painters.forEach(paint => paint(now / 1000));
      }
      frame = requestAnimationFrame(draw);
    }
    function sync() {
      const enabled = !document.hidden && !reduced.matches;
      for (const card of visible) {
        setLive(card, enabled);
        if (!enabled) painters.delete(card);
        else if (!painters.has(card)) {
          const context = card.querySelector('canvas')?.getContext('2d');
          const index = cards.indexOf(card);
          if (context) painters.set(card, time => paintParticles(context, seats[index], time + index * 0.73));
        }
      }
      if (painters.size && !frame) frame = requestAnimationFrame(draw);
      if (!painters.size) {
        cancelAnimationFrame(frame);
        frame = 0;
      }
    }
    const observer = new IntersectionObserver(entries => {
      if (disposed) return;
      for (const entry of entries) {
        const card = entry.target as HTMLButtonElement;
        if (entry.isIntersecting && card.isConnected) visible.add(card);
        else {
          visible.delete(card);
          painters.delete(card);
          setLive(card, false);
        }
      }
      sync();
    });
    cards.forEach(card => observer.observe(card));
    document.addEventListener('visibilitychange', sync);
    reduced.addEventListener('change', sync);
    return () => {
      disposed = true;
      observer.disconnect();
      cancelAnimationFrame(frame);
      visible.forEach(card => setLive(card, false));
      visible.clear();
      painters.clear();
      reduced.removeEventListener('change', sync);
      document.removeEventListener('visibilitychange', sync);
    };
  }, [active, seats]);
  return grid;
}

function BeastScene({seat}: {seat: Seat}) {
  const {tier, trend} = seat;
  const cinema = tier === 'dragon' || (tier === 'phoenix' && trend === 'surging');
  const climbing = tier === 'crane' && trend === 'surging';
  const layers = !cinema && beasts[tier].layers.map(layer => <img key={layer} src={asset(tier + '-' + layer)}
    className={'sanctuary-' + tier + '-' + layer} alt="" draggable={false} loading="lazy" />);
  return <span className="sanctuary-sky" aria-hidden="true">
    <span className="sanctuary-moon" />
    <svg className="sanctuary-clouds" viewBox="0 0 300 120" preserveAspectRatio="none" fill="none" stroke="currentColor">
      <path d="M-10 87Q18 84 22 74Q27 60 43 64C37 43 71 44 66 61C62 72 47 66 54 59Q58 56 60 60M65 65Q81 56 93 68T133 75M-5 94Q20 91 29 78T51 72Q66 77 78 69M-5 101Q20 99 36 82T83 80T138 81" />
      <path d="M312 43Q290 42 278 53T246 59C232 53 248 40 253 49Q255 55 249 53M305 54Q289 55 282 62Q269 73 243 65T201 68M300 67Q277 78 257 73T228 70M190 94Q214 82 248 91T305 81M210 95Q225 90 248 96T310 84" />
      <path d="M0 111Q50 101 90 110T160 108T230 108T307 100M55 107Q89 99 114 105T180 98" />
    </svg>
    <span className="sanctuary-art" data-cinema={cinema || undefined}>
      {cinema ? <img className="sanctuary-cinema" src={asset(tier + '-' + trend + '-poster')}
        alt="" draggable={false} /> : <>
        {climbing ? <span className="sanctuary-spiral">{layers}</span> : layers}
        {(tier === 'phoenix' || trend !== 'steady') && <canvas width={320} height={248} />}
      </>}
    </span>
  </span>;
}

function BeastSeat({seat, index, open}: {seat: Seat; index: number; open: () => void}) {
  const {tier, trend, title, image, yesterdayOrders, peakDayOrders} = seat;
  const beast = beasts[tier];
  return <button type="button" className="sanctuary-seat" data-tier={tier} data-trend={trend}
    data-spu={seat.spuId} onClick={open} style={{'--phase': -index * 0.57 + 's'} as CSSProperties}>
    <BeastScene seat={seat} />
    <span className="sanctuary-seal">{beast.label}</span>
    <span className="sanctuary-name" title={title}>
      {image && <img key={image} src={image} loading="lazy" referrerPolicy="no-referrer" alt="" onError={event => { event.currentTarget.hidden = true; }} />}
      <span>{title}</span>
    </span>
    <span className="sanctuary-orders">
      <span>昨日 <b>{yesterdayOrders}</b> 单</span>
      {tier !== 'crane' && peakDayOrders > yesterdayOrders && <small>峰值 {peakDayOrders} 单</small>}
    </span>
    <span className="sanctuary-badge" title={beast[trend]}>
      {trend === 'steady' ? '稳态 · 7日 ' + seat.orders7d + ' 单'
        : (trend === 'surging' ? '↑ ' : '↓ ') + seat.change + beast[trend]}
    </span>
  </button>;
}

export default function PatrolHotSanctuary({mall, active, onGoToTrackingList}: Props) {
  const {seats, reload} = useBeasts(mall, active);
  const [activeSpu, setActiveSpu] = useState('');
  const [filter, setFilter] = useState<BeastFilter>('all');
  const [expanded, setExpanded] = useState(false);
  const groups = useMemo(() => ({
    all: seats,
    noble: seats.filter(seat => seat.tier !== 'crane'),
    surging: seats.filter(seat => seat.trend === 'surging'),
    declining: seats.filter(seat => seat.trend === 'declining'),
  }), [seats]);
  const selected = groups[filter].length ? filter : 'all';
  const matches = groups[selected];
  const shown = useMemo(() => expanded ? matches : matches.slice(0, 8), [expanded, matches]);
  const grid = useStageMotion(shown, active);
  if (!mall || !active || !seats.length) return null;
  return <>
    <section className="patrol-sanctuary" aria-label="爆品瑞兽台">
      <div className="sanctuary-header">
        <h2>爆品瑞兽台</h2>
        <div role="group" aria-label="爆品筛选">
          {filters.map(([key, label]) => <button type="button" key={key} aria-pressed={key === selected}
            disabled={!groups[key].length} onClick={() => { setFilter(key); setExpanded(false); }}>
            {label}（{groups[key].length}）
          </button>)}
        </div>
      </div>
      <div ref={grid} className="sanctuary-grid">
        {shown.map((seat, index) => <BeastSeat key={seat.spuId} seat={seat} index={index}
          open={() => setActiveSpu(seat.spuId)} />)}
      </div>
      {matches.length > 8 && <button type="button" className="sanctuary-expand" aria-expanded={expanded}
        onClick={() => setExpanded(value => !value)}>{expanded ? '收起' : '展开全部 ' + matches.length + ' 件爆品'}</button>}
    </section>
    {activeSpu && <ProductTrackingDetail mall={mall} spuId={activeSpu} onClose={() => setActiveSpu('')}
      onSaved={reload} onGoToTrackingList={onGoToTrackingList ? () => {
        const target = activeSpu;
        setActiveSpu('');
        onGoToTrackingList(target);
      } : undefined} />}
  </>;
}
