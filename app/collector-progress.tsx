'use client';

import {type CSSProperties, useSyncExternalStore, useState} from 'react';
import {Button} from '@/components/ui/button';
import {MingyueNumber} from './mingyue-motion';

type Row = Record<string, any>;
const listeners = new Set<() => void>();
let control: Row | null = null;
let pending: Promise<void> | undefined;
let timer: ReturnType<typeof setTimeout> | undefined;

export const isCollecting = (task: Row) => ['queued','running'].includes(task.status);

function schedulePoll() {
  clearTimeout(timer);
  if (!listeners.size || document.hidden) return;
  const busy = control?.commands?.some(isCollecting) || control?.active_tasks?.length;
  timer = setTimeout(refreshCollectorControl, busy ? 1500 : 8000);
}

export function refreshCollectorControl() {
  if (pending) return pending;
  pending = fetch('/api/collector/control', {cache:'no-store', signal:AbortSignal.timeout(8000)})
    .then(async response => {
      if (!response.ok) return;
      control = await response.json();
      listeners.forEach(notify => notify());
    }).catch(() => {}).finally(() => { pending = undefined; schedulePoll(); });
  return pending;
}

function onVisible() {
  if (!document.hidden) void refreshCollectorControl();
}
function subscribe(notify: () => void) {
  listeners.add(notify);
  if (listeners.size === 1) {
    document.addEventListener('visibilitychange', onVisible);
    void refreshCollectorControl();
  }
  return () => {
    listeners.delete(notify);
    if (!listeners.size) {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisible);
    }
  };
}
export function useCollectorControl() {
  return useSyncExternalStore(subscribe, () => control, () => null);
}
export function mallClient(clients: Row[], mall: string, preferredId = '') {
  const matching = clients.filter(client => mall && client.mall_id === mall);
  const live = matching.filter(client => client.online !== false && Date.now() - Date.parse(client.at) <= 120_000);
  return live.find(client => client.client_id === preferredId && !client.auto_state?.auth_paused)
    || live.find(client => !client.auto_state?.auth_paused)
    || live.find(client => client.client_id === preferredId) || live[0];
}

export function wakeCollector() {
  window.postMessage({source:'temu-workbench-web', command:'WORKBENCH_WAKE_COLLECTOR',
    id:crypto.randomUUID()}, window.location.origin);
  // A GET started before the POST may contain the previous state.
  if (pending) void pending.then(refreshCollectorControl);
  else void refreshCollectorControl();
}

const labels: Record<string,string> = {queued:'等待领取', running:'正在采集', finished:'同步完成',
  partial:'部分完成', failed:'采集失败', cancelled:'已取消'};
const stageDisplay: Record<string,[string,string,string]> = {
  finished:['✓','green','已完成'], done:['✓','green','已完成'], success:['✓','green','已完成'],
  completed:['✓','green','已完成'], running:['●','amber','进行中'], failed:['×','red','失败'],
  cancelled:['–','','已取消'], skipped:['–','','已跳过'],
};
const duration = (seconds: number) => seconds < 60 ? Math.round(seconds)+' 秒' :
  Math.floor(Math.round(seconds)/60)+' 分 '+Math.round(seconds)%60+' 秒';

export default function CollectorProgress({task}: {task:Row}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const progress = task.progress_state || {};
  const percent = Math.max(0, Math.min(100, Number(progress.percent ?? task.progress ?? 0)));
  const stages:Row[] = progress.stages || [];
  const running = isCollecting(task);
  const retry = ['partial','failed'].includes(task.status);
  const cancelling = progress.cancel_requested || task.cancel_requested;
  async function act(action: 'retry'|'cancel') {
    setBusy(true);
    setError('');
    try {
      const response = await fetch('/api/collector/'+action, {method:'POST',
        headers:{'Content-Type':'application/json','X-Workbench':'local'},
        body:JSON.stringify({command_id:task.command_id || task.id})});
      const body = await response.json() as Row;
      if (!response.ok) throw Error(body.error || '操作失败');
      wakeCollector();
    } catch (reason) { setError(reason instanceof Error ? reason.message : '操作失败'); }
    finally { setBusy(false); }
  }
  return <section className="collector-progress-card" aria-label="采集进度" data-task-status={task.status}
    data-running={running ? 'true' : 'false'}>
    <div className="collector-progress-heading"><strong>{task.store_name || task.mall_id} · {labels[task.status] || task.status}</strong>
      <span><MingyueNumber value={Math.round(percent)} />%</span></div>
    <div className="task-progress" role="progressbar" aria-label="采集完成进度" aria-valuemin={0}
      aria-valuemax={100} aria-valuenow={percent}><i style={{'--collector-percent':percent + '%'} as CSSProperties} /></div>
    <p>{progress.stage_index > 0 && `第 ${progress.stage_index}/${progress.stage_total} 步 · `}
      {progress.stage_label || task.message}
      {progress.total > 0 && ` · 第 ${progress.current}/${progress.total} ${progress.unit || ''}`}
      {progress.items_total > 0 && `（${progress.items_collected}/${progress.items_total} 条）`}</p>
    <div className="collector-stage-list">{stages.map(stage => {
      const [icon,color,status] = stageDisplay[stage.status] || ['○','','待执行'];
      return <span key={stage.key} className={'tag '+color} data-stage-status={stage.status}
        title={[status,stage.summary].filter(Boolean).join(' · ')}>
        <span aria-hidden="true">{icon}</span> {stage.label || stage.key}<span className="sr-only"> · {status}</span>
      </span>;
    })}</div>
    {progress.elapsed_sec != null && <small>已用 {duration(progress.elapsed_sec)}
      {running && progress.eta_sec != null && ` · 预计剩余 ${duration(progress.eta_sec)}`}</small>}
    {stages.filter(stage => stage.error || stage.status === 'failed' || progress.failed_stages?.includes(stage.key)).map(stage => <p key={stage.key} role="alert">{stage.label} · {stage.error || stage.summary || '此步骤未完成'}</p>)}
    {task.message && task.message !== progress.stage_label && progress.stage_label && <small>{task.message}</small>}
    {running && <Button size="sm" variant="outline" disabled={busy || cancelling} onClick={()=>act('cancel')}>
      {cancelling ? '正在取消…' : '取消任务'}</Button>}
    {retry && <Button size="sm" variant="outline" disabled={busy} onClick={()=>act('retry')}>
      {(progress.failed_stages || task.failed_stages)?.length ? '重试失败步骤' : '重试任务'}</Button>}
    {error && <p role="alert">{error}</p>}
  </section>;
}
