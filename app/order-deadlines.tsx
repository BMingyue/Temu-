'use client';

import {useEffect, useMemo, useState} from 'react';
import {Button} from '@/components/ui/button';
import {mingyueToast} from './mingyue-motion';
import './order-deadlines.css';

type Order = {
  parentOrderSn: string;
  stage: 'ship' | 'deliver' | 'review';
  fulfillmentMode: number;
  createdAt?: string;
  readyAt?: string;
  shipBy?: string;
  shippedAt?: string;
  deliverBy?: string;
  signedAt?: string;
};
export type DeadlineSnapshot = {captured: string; items: Order[]};
const hour = 3600000;
const labels = {
  lateShip: '发货逾期', lateDelivery: '超预计未签收',
  soonShip: '发货临期', soonDelivery: '送达临期', review: '待核对', normal: '未临期',
};
type State = keyof typeof labels;
const filters: State[] = ['lateShip', 'lateDelivery', 'soonShip', 'soonDelivery', 'review'];
const timeFormat = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Shanghai', year:'numeric', month:'2-digit', day:'2-digit',
  hour:'2-digit', minute:'2-digit', second:'2-digit', hourCycle:'h23',
});

export function beijingTime(value?: string) {
  const time = Date.parse(value || '');
  return Number.isFinite(time) ? timeFormat.format(time) : '—';
}

function classify(order: Order, now: number) {
  const shipping = order.stage === 'ship';
  const due = Date.parse((shipping ? order.shipBy : order.deliverBy) || '');
  const remaining = due - now;
  let state: State = 'normal';
  if (order.stage === 'review' || !Number.isFinite(due) || due < Date.parse(order.createdAt || '')) {
    state = 'review';
  } else if (remaining <= 0) {
    state = shipping ? 'lateShip' : 'lateDelivery';
  } else if (remaining <= 24 * hour) {
    state = shipping ? 'soonShip' : 'soonDelivery';
  }
  return {order, state, due, remaining};
}

export function useDeadlines(snapshot?: DeadlineSnapshot | null) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!snapshot) return;
    const tick = () => setNow(Date.now());
    tick();
    const timer = window.setInterval(tick, 15000);
    document.addEventListener('visibilitychange', tick);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', tick);
    };
  }, [snapshot]);
  return useMemo(() => {
    const age = now - Date.parse(snapshot?.captured || '');
    const fresh = age >= -120000 && age < 3 * hour;
    const rows = (snapshot?.items || []).filter(order => !order.signedAt)
      .map(order => classify(order, now))
      .sort((a,b) => (a.due || Infinity) - (b.due || Infinity));
    const counts = {lateShip:0, lateDelivery:0, soonShip:0, soonDelivery:0, review:0, normal:0};
    const alerts: string[] = [];
    for (const {order, state} of rows) {
      counts[state]++;
      if (fresh && state !== 'normal' && state !== 'review') alerts.push(order.parentOrderSn + state);
    }
    return {rows, counts, fresh, pending: alerts.length, signature: alerts.join(','), captured:snapshot?.captured};
  }, [now, snapshot]);
}

function duration(delta: number) {
  const minutes = Math.floor(Math.abs(delta) / 60000);
  if (!minutes) return delta > 0 ? '剩余不足 1 分钟' : '刚到期';
  return (delta > 0 ? '剩余 ' : '已超 ') + (minutes >= 60 ? Math.floor(minutes / 60) + ' 小时 ' : '') + minutes % 60 + ' 分';
}

async function copyOrder(number: string) {
  try {
    await navigator.clipboard.writeText(number);
    mingyueToast({title:'已复制父订单号', tone:'jade'});
  } catch {
    mingyueToast({title:'复制失败，请选中订单号复制', tone:'cinnabar'});
  }
}

export function OrderDeadlines({summary, version, busy, sync}: {
  summary: ReturnType<typeof useDeadlines>; version: string; busy: boolean; sync: () => void;
}) {
  const [filter, setFilter] = useState<State | 'all' | null>(null);
  const [limit, setLimit] = useState(20);
  const {counts, fresh, rows, captured} = summary;
  const [major, minor, patch] = version.split('.').map(Number);
  const old = major === 0 && (minor < 33 || minor === 33 && patch < 9);
  const selected = filter === 'all' ? rows : rows.filter(row => row.state === filter);
  function toggle(key: typeof filter) {
    setFilter(key === filter ? null : key);
    setLimit(20);
  }
  return <section className="panel order-deadlines" aria-label="订单时效">
    <div className="deadline-head">
      <h2>订单时效</h2>
      <span>近 90 天 · 北京时间 · 提前 24 小时预警</span>
      {captured && <span>同步于 {beijingTime(captured)}</span>}
      <Button size="sm" variant="outline" disabled={busy || old} onClick={sync}>同步订单时效</Button>
    </div>
    {old ?
      <p>当前助手 {version}，请重载明月工作台助手 0.33.9 或以上版本，并刷新商家后台。</p> :
      !captured && <p>尚未同步操作节点。同步订单后，可查看待发货和在途订单的截止时间。</p>}
    {captured && !fresh && <p role="status">时效数据已过期或时间异常，请重新同步。超过 3 小时未更新的订单仅供核对，不计入当前预警。</p>}
    {fresh && counts.review > 0 && <p role="status">有 {counts.review} 单缺少截止时间或状态冲突，请到订单列表核对。</p>}
    {captured && <div className="deadline-filters">
      {filters.map(key => <button key={key} type="button" aria-pressed={filter === key}
        data-level={fresh && counts[key] ? key.slice(0,4) : ''} onClick={() => toggle(key)}>
        {labels[key]} <strong>{counts[key]}</strong>
      </button>)}
      <button type="button" aria-pressed={filter === 'all'} onClick={() => toggle('all')}>全部 <strong>{rows.length}</strong></button>
    </div>}
    {filter && <div className="deadline-list">
      <div className="deadline-head">
        <strong>{filter === 'all' ? '全部未完成订单' : labels[filter]} · {selected.length} 单</strong>
        <a href="https://agentseller-us.temu.com/mmsos/orders.html" target="_blank" rel="noreferrer">打开美国站订单列表 ↗</a>
        <Button size="sm" variant="outline" onClick={() => toggle(null)}>收起</Button>
      </div>
      {selected.slice(0,limit).map(({order,state,remaining}) => <details key={order.parentOrderSn}>
        <summary>
          <span>{order.parentOrderSn}</span>
          <span>{order.fulfillmentMode === 1 ? '平台' : '卖家'}发货</span>
          <span>{order.stage === 'review' ? '订单状态冲突' : order.stage === 'ship'
            ? '最晚发货 ' + beijingTime(order.shipBy) : '预计送达 ' + beijingTime(order.deliverBy)}</span>
          <b data-level={fresh ? state.slice(0,4) : ''}>{state === 'review' ? '节点待核对' : labels[state] + ' · ' + duration(remaining)}</b>
        </summary>
        <div className="deadline-nodes">
          {[['订单创建',order.createdAt],['转待发货',order.readyAt],['要求最晚发货',order.shipBy],
            ['实际发货',order.shippedAt],['预计送达',order.deliverBy],['实际签收',order.signedAt]].map(([label,value]) =>
              <span key={label}>{label}　{beijingTime(value)}</span>)}
          <Button size="sm" variant="outline" onClick={() => copyOrder(order.parentOrderSn)}>复制父订单号</Button>
        </div>
      </details>)}
      {limit < selected.length && <Button variant="outline" size="sm" onClick={() => setLimit(limit + 20)}>再显示 20 单</Button>}
    </div>}
  </section>;
}
