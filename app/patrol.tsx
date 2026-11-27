'use client';
import {useCallback,useEffect,useMemo,useRef,useState} from 'react';
import {Bell,BellOff,BellRing,Volume2,VolumeX} from 'lucide-react';
import {Button} from '@/components/ui/button';
import {useWorkbenchMode} from './workbench-mode';

import {BatchSelectionTools,useBatchSelection} from './batch-selection';
const PAGE_SIZE = 50;

type Freshness = {captured?: string; ageMinutes?: number | null; stale?: boolean; observedProducts?: number; freshProducts?: number};
type TrafficCoverage = {total: number; observed: number; fresh: number; attention: number; clear: number; unknown: number; stale: number};
type Alert = {
  alertKey: string; spuId: string; kind: string; reasons: string[]; tags?: string[]; cleared: boolean;
  imageUrl?: string; images?: string[]; activityNames?: string[];
  activityStatus?: string; activityStatusLabel?: string;
  acceleratorStatus?: string; acceleratorResolved?: string; acceleratorStatusLabel?: string;
  acceleratorFromStale?: boolean; saleStatusLabel?: string;
};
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
  sources?: {products?: Freshness; activities?: Freshness; accelerators?: Freshness};
  health: {items: Alert[]; unclearedCount: number};
  trafficAttention: {items: Alert[]; available: boolean; gap?: string; unclearedCount?: number; coverage?: TrafficCoverage};
  shopAttention?: {items: ShopAlert[]; unclearedCount: number; unknownCount: number; freshnessMinutes: number};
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

function ageText(row?: Freshness) {
  if (!row) return '无';
  if (row.ageMinutes == null) return stamp(row.captured);
  const minutes = Math.round(row.ageMinutes);
  return stamp(row.captured) + ' · ' + (minutes < 60 ? minutes + ' 分钟前' : (minutes / 60).toFixed(1) + ' 小时前') + (row.stale ? ' · 已过期' : '');
}

function Pager({page, total, onChange}: {page: number; total: number; onChange: (page: number) => void}) {
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  if (total <= PAGE_SIZE) return null;
  return (
    <div className="buttons" style={{marginTop: 12, alignItems: 'center', flexWrap: 'wrap', gap: 8}}>
      <Button variant="outline" disabled={page <= 1} onClick={() => onChange(page - 1)}>上一页</Button>
      <span className="panelnote">第 {page} / {pages} 页 · 每页 {PAGE_SIZE} 条 · 共 {total} 条</span>
      <Button variant="outline" disabled={page >= pages} onClick={() => onChange(page + 1)}>下一页</Button>
    </div>
  );
}

export default function Patrol({
  preferredMall = '',
  collectorVersion = '',
  active,
  onOpen,
  onShopAlertCount,
}: {
  preferredMall?: string;
  collectorVersion?: string;
  active: boolean;
  onOpen: () => void;
  onShopAlertCount?: (count: number) => void;
}) {
  const {professional} = useWorkbenchMode();
  const [data, setData] = useState<State | null>(null);
  const [notifyState, setNotifyState] = useState<NotifyState | null>(null);
  const [notifyBusy, setNotifyBusy] = useState(false);
  const [notifyNotice, setNotifyNotice] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [handled, setHandled] = useState('');
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [healthPage, setHealthPage] = useState(1);
  const [trafficPage, setTrafficPage] = useState(1);
  const [status, setStatus] = useState('');
  const scope = useRef(preferredMall);
  const lists = useRef<HTMLDivElement>(null);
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
    if (!preferredMall) return;
    if (manual) setRefreshing(true);
    try {
      const value = await api<State>('/api/patrol/state?mall_id=' + encodeURIComponent(preferredMall), undefined, signal);
      if (scope.current !== preferredMall || signal?.aborted) return;
      const fingerprint = JSON.stringify({
        generatedAt: value.generatedAt,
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
      });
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
          + (staleBoost ? '；其中 ' + staleBoost + ' 条仍用较旧加速器快照（需在商品状态页点「更新加速器状态」）' : '')
          + ' · ' + stamp(value.generatedAt)
        );
      } else {
        lastFingerprint.current = fingerprint;
      }
    } catch (reason: unknown) {
      if (scope.current === preferredMall && reason instanceof Error && reason.name !== 'AbortError') {
        setError(reason.message);
        if (manual) setStatus('刷新失败：' + reason.message);
      }
    } finally {
      if (manual) setRefreshing(false);
    }
  }, [preferredMall, loadNotify]);

  useEffect(() => {
    scope.current = preferredMall;
    setHealthPage(1);
    setTrafficPage(1);
    setStatus('');
    setNotifyNotice('');
    lastFingerprint.current = '';
    const controller = new AbortController();
    const initial = setTimeout(() => { void load(controller.signal); }, 0);
    const tick = () => { if (!document.hidden) void load(controller.signal); };
    const timer = setInterval(tick, 15000);
    document.addEventListener('visibilitychange', tick);
    return () => {
      scope.current = '';
      controller.abort();
      clearTimeout(initial);
      clearInterval(timer);
      document.removeEventListener('visibilitychange', tick);
    };
  }, [load, preferredMall]);

  const current = data?.mallId === preferredMall ? data : null;
  const signature = current
    ? [preferredMall, current.window.date, current.window.slot,
      ...current.health.items.filter((i) => !i.cleared).map((i) => i.alertKey),
      ...current.trafficAttention.items.filter((i) => !i.cleared).map((i) => i.alertKey),
      ...(current.shopAttention?.items || []).filter(i => i.status === 'attention' && !i.cleared).map(i => i.alertKey)].join('|')
    : '';
  // Non-blocking warn: any uncleared alerts. Dismiss lasts until remount/refresh or alert set changes.
  const healthUncleared = current?.health.unclearedCount ?? 0;
  const trafficUncleared = current?.trafficAttention.unclearedCount ?? current?.trafficAttention.items.filter((item) => !item.cleared).length ?? 0;
  const shopUncleared = current?.shopAttention?.unclearedCount ?? 0;
  const shouldWarn = !!current && (current.warnModal ?? current.forceModal) && healthUncleared + trafficUncleared + shopUncleared > 0;
  const showWarn = shouldWarn && handled !== signature;

  useEffect(() => {
    onShopAlertCount?.(shopUncleared);
  }, [shopUncleared, onShopAlertCount]);

  const healthItems = current?.health.items || [];
  const trafficItems = current?.trafficAttention.items || [];
  const trafficCoverage = current?.trafficAttention.coverage;
  const trafficComplete = !!trafficCoverage && trafficCoverage.fresh === trafficCoverage.total && trafficCoverage.unknown === 0 && trafficCoverage.stale === 0;
  const healthBatch=useBatchSelection(healthItems,preferredMall+'|health',item=>item.alertKey);
  const trafficBatch=useBatchSelection(trafficItems,preferredMall+'|traffic',item=>item.alertKey);
  const healthVisible=healthBatch.visibleRows,trafficVisible=trafficBatch.visibleRows;
  const healthPages = Math.max(1, Math.ceil(healthVisible.length / PAGE_SIZE));
  const trafficPages = Math.max(1, Math.ceil(trafficVisible.length / PAGE_SIZE));
  const healthSlice = useMemo(() => {
    const page = Math.min(healthPage, healthPages);
    return healthVisible.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
  }, [healthVisible, healthPage, healthPages]);
  const trafficSlice = useMemo(() => {
    const page = Math.min(trafficPage, trafficPages);
    return trafficVisible.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
  }, [trafficVisible, trafficPage, trafficPages]);

  useEffect(() => { if (healthPage > healthPages) setHealthPage(healthPages); }, [healthPage, healthPages]);
  useEffect(() => { if (trafficPage > trafficPages) setTrafficPage(trafficPages); }, [trafficPage, trafficPages]);

  useEffect(()=>setHealthPage(1),[healthBatch.onlySelected]);
  useEffect(()=>setTrafficPage(1),[trafficBatch.onlySelected]);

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

  function batchTools(batch:typeof healthBatch,total:number,label:string){return <BatchSelectionTools selection={batch} total={total} label={label} copyFields={[{label:'SPU',value:item=>item.spuId}]} columns={[{label:'SPU',value:item=>item.spuId},{label:'原因',value:item=>item.reasons.join('；')},{label:'状态',value:item=>item.cleared?'已消警':'待处理'},{label:'活动',value:item=>(item.activityNames||[]).join('；')},{label:'加速器',value:item=>item.acceleratorStatusLabel}]}/>;}
  function alerts(items: Alert[],batch:typeof healthBatch,label:string) {
    return items.map((item) => (
      <article key={item.alertKey} className="patrol-alert-item">
        <div className="patrol-alert-thumb">
          {item.imageUrl
            ? <img src={item.imageUrl} alt={'SPU ' + item.spuId} width={74} height={74} style={{width: '100%', height: '100%', objectFit: 'cover'}} loading="lazy" referrerPolicy="no-referrer" />
            : <span className="panelnote" style={{margin:0}}>无图</span>}
        </div>
        <div>
          <div style={{display:'flex',alignItems:'center',justifyContent:'space-between',gap:8,flexWrap:'wrap'}}>
            <strong>SPU {item.spuId}</strong>
            <label className="batch-row-check" style={{marginBottom:0}}><input type="checkbox" aria-label={'选择'+label+' SPU '+item.spuId} checked={batch.isSelected(item)} onChange={e=>batch.toggle(item,e.target.checked)}/>选择</label>
          </div>
          <div style={{display:'flex',gap:6,flexWrap:'wrap',marginTop:6}}>{item.reasons.map((reason) => <span key={reason} className="tag red">{reason}</span>)}</div>
          <p className="panelnote" style={{marginTop:8}}>
            {[item.saleStatusLabel || '在售',
              item.activityStatusLabel || '',
              item.activityNames?.length ? item.activityNames.join(' / ') : '',
              '加速器：' + (item.acceleratorStatusLabel || '待确认') + (item.acceleratorFromStale ? '（加速器快照较旧）' : ''),
            ].filter(Boolean).join(' · ')}
          </p>
          {item.cleared
            ? <span className="tag green" style={{marginTop:8}}>已消警</span>
            : <div className="buttons" style={{marginTop:10}}>
                <input style={{flex:1,minWidth:160}} aria-label={'消警备注 ' + item.spuId} placeholder="处理备注（选填）" value={notes[item.alertKey] || ''} onChange={(event) => setNotes({...notes, [item.alertKey]: event.target.value})} />
                <Button size="sm" disabled={busy || refreshing} onClick={() => clear(item)}>确认已处理并消警</Button>
              </div>}
        </div>
      </article>
    ));
  }

  const pendingText = `健康预警 ${healthUncleared} 条、流量待关注 ${trafficUncleared} 条、客服与订单提醒 ${shopUncleared} 项未处理`;
  const shopItems: ShopAlert[] = current?.shopAttention?.items || [
    ['customer_service', '客服中心 / 消费者咨询'], ['cancellations', '取消订单'], ['refunds', '退货 / 退款'],
  ].map(([badgeKind, label]) => ({alertKey:badgeKind, badgeKind, label, kind:'shop_attention', spuId:'',
    status:'unknown', cleared:false, message:'尚未采集，请加载最新版助手并保持商家后台登录、页面打开'}));
  const shopUnknown = shopItems.filter(item => item.status === 'unknown').length;
  const shopCounts = [shopUncleared || !shopUnknown ? `待处理 ${shopUncleared}` : '', shopUnknown ? `待核对 ${shopUnknown}` : ''].filter(Boolean).join(' · ');
  const versionParts = collectorVersion.split('.').map(Number);
  const sidebarVersionOld = /^\d+\.\d+\.\d+$/.test(collectorVersion) && (versionParts[0] === 0 && (versionParts[1] < 20 || versionParts[1] === 20 && versionParts[2] < 25));
  const slotLabel = current?.window.slot === 'morning' ? '上午 09:00–12:00' : current?.window.slot === 'afternoon' ? '下午 14:00–18:00' : '';
  const warnText = current?.window.active
    ? `当前是北京时间${slotLabel}巡店时段，还有${pendingText}。可先去巡店处理；关闭后仍可使用其他工具。`
    : `还有${pendingText}。北京时间每天 09:00–12:00、14:00–18:00 建议巡店消警；关闭后仍可使用其他工具。`;

  const notifyEnabled = notifyState?.enabled !== false;
  const repeatMinutes = notifyState?.repeatMinutes ?? 10;
  const notifySound = notifyState?.sound !== false;

  return <>
    {showWarn && (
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
    {active && <div ref={lists}>
      <section className="panel">
        <div className="sectionhead">
          <div>
            <h2>巡店</h2>
            {professional ? <><p>有活动须开加速器；无活动和无加速器可健康。广告商品标签尚未接入。</p>
            <p>按后台「商品流量待关注」标记匹配，已匹配商品单独展示，不重复进入健康预警；未采到或过期的数据需更新确认。</p>
            <p>「刷新预警」只重读本机已采集数据，不会触发平台重新抓取。卡片上的「加速器快照较旧」要去商品状态页点「更新加速器状态」。</p></> : <p>查看异常商品，处理后确认消警。数据过期时请先更新商品状态。</p>}
          </div>
          <Button variant="outline" disabled={!preferredMall || busy || refreshing} onClick={() => load(undefined, true)}>
            {refreshing ? '正在重读本地库…' : '刷新预警'}
          </Button>
        </div>
        {!preferredMall && <p>请切换到当前浏览器店铺后查看巡店预警。</p>}
        {error && <div className="banner danger" role="alert">{error}</div>}
        {status && <div className="banner" role="status">{status}</div>}
        {current && (
          <div className="patrol-pulse-deck" aria-label="巡店健康概览">
            {[
              {
                label: '健康预警',
                count: healthUncleared,
                sub: healthUncleared ? '有活动未开加速器或需核对' : '当前快照状态健康',
                color: healthUncleared ? '#b83b36' : '#25785c',
                ratio: healthUncleared
                  ? Math.max(0.32, Math.min(0.94, healthUncleared / Math.max(healthItems.length, 3)))
                  : 1,
              },
              {
                label: '流量待关注',
                count: trafficUncleared,
                sub: trafficCoverage ? `新鲜覆盖 ${trafficCoverage.fresh} / ${trafficCoverage.total} 款在售` : '按后台红标实时识别',
                color: trafficUncleared ? '#b57b1f' : '#396978',
                ratio: trafficCoverage?.total ? Math.max(0.16, Math.min(1, trafficCoverage.fresh / trafficCoverage.total)) : 0.85,
                bar: trafficCoverage?.total ? Math.round((trafficCoverage.fresh / trafficCoverage.total) * 100) : null,
              },
              {
                label: '客服与订单提醒',
                count: shopUncleared,
                sub: shopUnknown ? `待核对 ${shopUnknown} 项 · 后台自动巡检` : shopUncleared ? '已接入 Windows 实时桌面推送' : '客服与订单均无红点',
                color: shopUncleared ? '#b83b36' : shopUnknown ? '#b57b1f' : '#25785c',
                ratio: shopUncleared
                  ? Math.max(0.36, Math.min(0.95, shopUncleared / Math.max(shopItems.length, 1)))
                  : shopUnknown
                    ? 0.65
                    : 1,
              },
            ].map((card) => {
              const r = 19;
              const circ = 2 * Math.PI * r;
              const offset = circ * (1 - card.ratio);
              return (
                <div className="patrol-pulse-card" key={card.label}>
                  <div className="patrol-ring">
                    <svg viewBox="0 0 48 48" width={48} height={48} aria-hidden="true">
                      <circle cx={24} cy={24} r={r} fill="none" stroke="#e2e8e4" strokeWidth={3.5} />
                      <circle
                        cx={24}
                        cy={24}
                        r={r}
                        fill="none"
                        stroke={card.color}
                        strokeWidth={3.5}
                        strokeLinecap="round"
                        strokeDasharray={circ}
                        strokeDashoffset={offset}
                      />
                    </svg>
                    <span>{card.count}</span>
                  </div>
                  <div className="patrol-pulse-info">
                    <strong>{card.label}</strong>
                    <small>{card.sub}</small>
                    {card.bar != null && (
                      <div className="patrol-mini-bar">
                        <i style={{ width: `${card.bar}%` }} />
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
        {professional && current?.sources && (
          <p className="panelnote">
            本地采集：商品 {ageText(current.sources.products)} · 活动 {ageText(current.sources.activities)} · 加速器 {ageText(current.sources.accelerators)}
            {current.sources.accelerators?.freshProducts != null ? `（新鲜确认 ${current.sources.accelerators.freshProducts}/${current.sources.accelerators.observedProducts ?? '?'}）` : ''}
          </p>
        )}
      </section>
      {current && <section className="panel" aria-label="客服与订单红点预警">
        <div className="sectionhead"><div><h2>客服与订单提醒 · {shopCounts}</h2>
          <p>根据当前店铺左侧菜单的红点或数字提醒预警。保持商家后台登录并打开，助手约每分钟自动核对一次；需要时临时展开菜单并恢复，无需手动保持展开。</p>
          <p className="panelnote">发现新红点会立即通过 Windows 系统通知推送到桌面；若超过 {repeatMinutes} 分钟仍未处理则自动再次推送，在下方点击「确认已处理」即可立即消除通知。</p>
        </div></div>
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
        {notifyNotice && <div className="banner success" role="status" style={{marginTop: 12, marginBottom: 0}}>{notifyNotice}</div>}
        {sidebarVersionOld && <p className="banner danger" role="status" style={{marginTop: 12}}>当前浏览器助手为 {collectorVersion}，折叠菜单自动核对需要 0.20.25 或以上版本。请在浏览器扩展管理中重新加载「统一助手」，再刷新 Temu 页面。仅刷新网页不会加载新版扩展。</p>}
        <div className="shop-alert-cards">
          {shopItems.map(item => {
            const notifyMeta = notifyState?.items?.[item.alertKey];
            const minsLeft = notifyMeta ? Math.ceil((notifyMeta.secondsUntilNext || 0) / 60) : null;
            return <article className={'shop-alert-card' + (item.status === 'attention' && !item.cleared ? ' is-attention' : '')} key={item.badgeKind} aria-label={item.label + '预警'}>
              <div className="sectionhead" style={{gap:8}}><h3 style={{margin:0}}>{item.label}</h3>
                <span className={'tag ' + (item.status === 'attention' ? item.cleared ? 'green' : 'red' : item.status === 'clear' ? 'green' : 'amber')}>
                  {item.status === 'attention' ? item.cleared ? '已确认处理' : '待处理' : item.status === 'clear' ? '无红点' : '待核对'}
                </span></div>
              <strong style={{fontSize:26}}>{item.status === 'attention' ? item.count == null ? '有红点' : item.count + (item.countLowerBound ? '+' : '') : item.status === 'clear' ? '0' : '待核对'}</strong>
              <p className="panelnote">{item.message}</p>
              <small>采集：{stamp(item.captured)}</small>
              {item.status === 'attention' && !item.cleared && notifyEnabled && (
                <div className="win-notify-meta">
                  <BellRing size={13} />
                  <span>
                    {notifyMeta
                      ? `已推 Windows ${notifyMeta.notifyCount} 次 · ${minsLeft && minsLeft > 0 ? `约 ${minsLeft} 分钟后重推` : '即将再次提醒'}`
                      : `已进入实时桌面推送（未处理每 ${repeatMinutes} 分钟重推）`}
                  </span>
                </div>
              )}
              {item.targetUrl && <a className="external" href={item.targetUrl} target="_blank" rel="noreferrer">打开后台 ↗</a>}
              {item.status === 'attention' && !item.cleared && <div style={{display:'grid',gap:8,marginTop:8}}>
                <input aria-label={'店铺预警处理备注 ' + item.label} placeholder="处理备注（选填）" value={notes[item.alertKey] || ''} onChange={e => setNotes({...notes,[item.alertKey]:e.target.value})}/>
                <Button disabled={busy || refreshing} onClick={() => clear(item)}>确认已处理</Button>
              </div>}
            </article>;
          })}
        </div>
      </section>}
      {current && <div className="daily-audit-grid">
        <section className="panel">
          <h2>健康预警 · 待处理 {current.health.unclearedCount}</h2>
          {batchTools(healthBatch,healthItems.length,'健康预警')}
          {alerts(healthSlice,healthBatch,'健康预警')}
          {!healthItems.length && <p>当前快照未发现健康异常。</p>}
          <Pager page={Math.min(healthPage, healthPages)} total={healthVisible.length} onChange={(page) => { setHealthPage(page); lists.current?.scrollIntoView({behavior: 'smooth'}); }} />
        </section>
        <section className="panel">
          <h2>商品流量待关注 · 待处理 {trafficUncleared}</h2>
          {trafficCoverage && <p className="panelnote" aria-label="流量待关注覆盖">
            在售 {trafficCoverage.total} 件 · 新鲜确认 {trafficCoverage.fresh} 件 · 待关注标记 {trafficCoverage.attention} 件 · 无此标记 {trafficCoverage.clear} 件 · 待确认 {trafficCoverage.unknown} 件
            {trafficCoverage.stale ? `（含过期 ${trafficCoverage.stale} 件）` : ''}
          </p>}
          {current.trafficAttention.gap && <p role="status">{current.trafficAttention.gap}</p>}
          {trafficItems.length
              ? <>
                  {batchTools(trafficBatch,trafficItems.length,'流量待关注')}
                  {alerts(trafficSlice,trafficBatch,'流量待关注')}
                  <Pager page={Math.min(trafficPage, trafficPages)} total={trafficVisible.length} onChange={setTrafficPage} />
                </>
              : trafficComplete
                ? <p>{trafficCoverage?.total ? '当前完整快照暂无流量待关注商品。' : '当前在售商品范围为空。'}</p>
                : !current.trafficAttention.gap && <p>此标记的数据尚未完整确认，暂不能判断是否存在流量待关注商品。</p>}
        </section>
      </div>}
    </div>}
  </>;
}
