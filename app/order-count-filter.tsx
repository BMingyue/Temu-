'use client';

import {Button} from '@/components/ui/button';

const periods = {
  todayOrders: '今日',
  yesterdayOrders: '昨日',
  orders3d: '近3日',
  orders7d: '近7日',
  totalOrders: '累计',
};

export type OrderPeriod = keyof typeof periods;
export type OrderFilter = {period: OrderPeriod; min: string; max: string};
export const defaultOrderFilter: OrderFilter = {period:'orders7d', min:'', max:''};

export function orderCountLabel(period: OrderPeriod, count: unknown) {
  const value = typeof count === 'number' && Number.isSafeInteger(count) && count >= 0 ? count + ' 单' : '单量未知';
  return periods[period] + ' ' + value;
}

export function orderRange(filter: OrderFilter) {
  const active = Boolean(filter.min || filter.max);
  const min = filter.min ? Number(filter.min) : 0;
  const max = filter.max ? Number(filter.max) : Number.MAX_SAFE_INTEGER;
  const valid = [filter.min, filter.max].every(value => !value || (/^\d+$/.test(value) && Number.isSafeInteger(Number(value))));
  const error = !valid ? '订单量请填写非负整数。' : min > max ? '最低订单量不能高于最高订单量。' : '';
  return {
    active, error,
    matches(count: unknown) {
      if (!active) return true;
      return !error && typeof count === 'number' && Number.isSafeInteger(count) && count >= min && count <= max;
    },
  };
}

export function OrderCountFilter({filter, onChange, error}: {
  filter: OrderFilter; onChange: (next: OrderFilter) => void; error: string;
}) {
  const {period, min, max} = filter;
  const zero = max === '0' && (!min || min === '0');
  const ordered = min === '1' && !max;
  function setRange(min: string, max: string) {
    onChange({period, min, max});
  }
  return <fieldset className="site-join-filter" aria-label="订单量筛选">
    <legend>订单量</legend>
    <div className="site-join-controls">
      <div className="order-period-controls">
        <select aria-label="订单统计周期" value={period}
          onChange={event => onChange({...filter, period:event.target.value as OrderPeriod})}>
          {Object.entries(periods).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </select>
        <button type="button" className="site-join-chip" aria-pressed={zero}
          onClick={() => setRange('', zero ? '' : '0')}>零单</button>
        <button type="button" className="site-join-chip" aria-pressed={ordered}
          onClick={() => setRange(ordered ? '' : '1', '')}>有订单</button>
      </div>
      <div className="order-range-controls">
        <input aria-label="最低订单量" inputMode="numeric" placeholder="最低单量"
          value={min} onChange={event => setRange(event.target.value.trim(), max)}/>
        <span aria-hidden="true">～</span>
        <input aria-label="最高订单量" inputMode="numeric" placeholder="最高单量"
          value={max} onChange={event => setRange(min, event.target.value.trim())}/>
        <span>单</span>
        <Button variant="ghost" disabled={!min && !max} onClick={() => setRange('', '')}>清空单量</Button>
      </div>
      {error && <small role="alert">{error}</small>}
      <small className="panelnote">按本地已采集订单统计（北京时间），近3日和近7日含今天。</small>
    </div>
  </fieldset>;
}
