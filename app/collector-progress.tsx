'use client';

import {type CSSProperties, useEffect, useSyncExternalStore, useState} from 'react';
import {Button} from '@/components/ui/button';
import {MingyueNumber, mingyueToast} from './mingyue-motion';

type Row = Record<string, any>;
type CollectionReceipt = {command_id?: string; status?: string; message?: string};
const listeners = new Set<() => void>();
const fullRequests = new Map<string, Promise<CollectionReceipt>>();
let control: Row | null = null;
let pending: Promise<void> | undefined;
let timer: ReturnType<typeof setTimeout> | undefined;

export const isCollecting = (task: Row) => ['queued','running'].includes(task.status);
export const collectionPercent = (task?: Row) =>
  Math.max(0, Math.min(100, Number(task?.progress_state?.percent ?? task?.progress ?? 0) || 0));
export const FULL_COLLECTION_TITLE = '一次并行采集在售商品、活动、加速器、流量、广告推广与订单出单价';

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

export function fullCollectionTask(commands: Row[], mall: string) {
  const matching = commands.filter(task => task.mall_id === mall && task.kind === 'full_sync');
  return matching.find(task => task.status === 'running') || matching.find(isCollecting) || matching[0];
}

export function wakeCollector() {
  window.postMessage({source:'temu-workbench-web', command:'WORKBENCH_WAKE_COLLECTOR',
    id:crypto.randomUUID()}, window.location.origin);
  // A GET started before the POST may contain the previous state.
  return pending ? pending.then(refreshCollectorControl) : refreshCollectorControl();
}

export function requestFullCollection(mall: string, clientId?: string) {
  const existing = fullRequests.get(mall);
  if (existing) return existing;
  const request = (async () => {
    const response = await fetch('/api/collector/collect-now', {
      method: 'POST',
      headers: {'Content-Type':'application/json','X-Workbench':'local'},
      body: JSON.stringify({mall_id:mall, task_type:'full_sync', ...(clientId ? {client_id:clientId} : {})}),
      signal: AbortSignal.timeout(8000),
    });
    const data = await response.json() as CollectionReceipt & {error?: string};
    if (!response.ok) throw Error(data.error || '全量采集请求提交失败');
    await wakeCollector();
    return data;
  })().finally(() => fullRequests.delete(mall));
  fullRequests.set(mall, request);
  return request;
}

export function FullCollectionButton({mall, clientId, disabled, outlined, onSubmitted}: {
  mall: string;
  clientId?: string;
  disabled?: boolean;
  outlined?: boolean;
  onSubmitted?: (receipt: CollectionReceipt) => void;
}) {
  const snapshot = useCollectorControl();
  const [submittingMall, setSubmittingMall] = useState('');
  const client = mallClient(Object.values(snapshot?.clients || {}), mall, clientId);
  const commands: Row[] = snapshot?.commands || [];
  const active = commands.some(task =>
    task.mall_id === mall && !task.scheduled && isCollecting(task));
  const fullSync = fullCollectionTask(commands, mall);
  const submitting = Boolean(mall && submittingMall === mall);
  async function submit() {
    setSubmittingMall(mall);
    try {
      const receipt = await requestFullCollection(mall, client?.client_id || clientId);
      if (onSubmitted) onSubmitted(receipt);
      else mingyueToast({title:receipt.message || '已提交全量采集', tone:'jade', seal:'采'});
    } catch (reason) {
      mingyueToast({title:'全量采集请求提交失败',
        description:reason instanceof Error ? reason.message : undefined, tone:'cinnabar', seal:'采'});
    } finally {
      setSubmittingMall(current => current === mall ? '' : current);
    }
  }
  return <Button type="button" variant={outlined ? 'outline' : 'default'} size="sm"
    className="full-collection-button" title={FULL_COLLECTION_TITLE}
    disabled={disabled || !mall || submitting || active || Boolean(fullSync && isCollecting(fullSync)) || client?.auto_state?.auth_paused}
    onClick={submit}>
    {fullSync?.status === 'running' ? `采集中 ${Math.round(collectionPercent(fullSync))}%`
      : fullSync?.status === 'queued' ? '全量采集排队中…' : submitting ? '正在下发…' : '一键全量采集'}
  </Button>;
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
  const [cancelClick, setCancelClick] = useState<{id: string; at: number}>();
  const [, setCancelClock] = useState(0);
  const commandId = task.command_id || task.id;
  const progress = task.progress_state || {};
  const percent = collectionPercent(task);
  const stages:Row[] = progress.stages || [];
  const runningKeys: string[] = progress.running_stages || [];
  const runningStages = stages.filter(stage => stage.status === 'running' || runningKeys.includes(stage.key));
  const parallel = task.status === 'running' && runningStages.length > 1;
  const running = isCollecting(task);
  const retry = ['partial','failed'].includes(task.status);
  const cancelling = task.status === 'running' && Boolean(progress.cancel_requested || task.cancel_requested);
  useEffect(() => {
    if (!cancelling) return;
    const timer = setInterval(() => setCancelClock(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [cancelling, commandId]);
  const cancelStamp = Date.parse(task.cancel_requested_at) ||
    (cancelClick && cancelClick.id === commandId ? cancelClick.at : Date.parse(task.updated_at));
  const canForceStop = cancelling && Date.now() - cancelStamp >= 8000;
  const awaitingProgress = task.status === 'running' && !cancelling &&
    Date.now() - Date.parse(task.last_progress_at || task.updated_at) > 45_000;
  async function act(action: 'retry'|'cancel', force = false) {
    setBusy(true);
    setError('');
    const clickedAt = Date.now();
    try {
      const response = await fetch('/api/collector/'+action, {method:'POST',
        headers:{'Content-Type':'application/json','X-Workbench':'local'},
        body:JSON.stringify({command_id:commandId, ...(force ? {force:true} : {})})});
      const body = await response.json() as Row;
      if (!response.ok) throw Error(body.error || '操作失败');
      if (action === 'cancel' && !force && body.status === 'running') setCancelClick({id:commandId, at:clickedAt});
      await wakeCollector();
      if (force) mingyueToast({title:body.message || '已强制停止采集任务', tone:'jade', seal:'采'});
    } catch (reason) { setError(reason instanceof Error ? reason.message : '操作失败'); }
    finally { setBusy(false); }
  }
  return <section className="collector-progress-card" aria-label="采集进度" data-task-status={task.status}
    data-running={running ? 'true' : 'false'} data-parallel={parallel || undefined}>
    <div className="collector-progress-heading"><strong>{task.store_name || task.mall_id} · {labels[task.status] || task.status}</strong>
      <span><MingyueNumber value={Math.round(percent)} />%</span></div>
    <div className="task-progress" role="progressbar" aria-label="采集完成进度" aria-valuemin={0}
      aria-valuemax={100} aria-valuenow={percent}><i style={{'--collector-percent':percent + '%'} as CSSProperties} /></div>
    {parallel ? <div className="collector-parallel">
      <p>并行采集中：{runningStages.map(stage => stage.label || stage.key).join(' · ')}</p>
      <ul aria-label="并行采集阶段">
        {runningStages.map(stage => <li key={stage.key}>
          <strong>{stage.label || stage.key}</strong>
          {stage.summary && <span>{stage.summary}</span>}
          {stage.total > 0 && <small>{stage.current ?? 0}/{stage.total}{stage.unit ? ' ' + stage.unit : ''}</small>}
          {stage.items_total > 0 && <small>{stage.items_collected ?? 0}/{stage.items_total} 条</small>}
        </li>)}
      </ul>
    </div> : <p>{progress.stage_index > 0 && `第 ${progress.stage_index}/${progress.stage_total} 步 · `}
      {progress.stage_label || task.message}
      {progress.total > 0 && ` · 第 ${progress.current}/${progress.total} ${progress.unit || ''}`}
      {progress.items_total > 0 && `（${progress.items_collected}/${progress.items_total} 条）`}</p>}
    <div className="collector-stage-list">{stages.map(stage => {
      const [icon,color,status] = stageDisplay[stage.status] || ['○','','待执行'];
      return <span key={stage.key} className={'tag '+color} data-stage-status={stage.status}
        title={[status,stage.summary].filter(Boolean).join(' · ')}>
        <span aria-hidden="true">{icon}</span> {stage.label || stage.key}
        <span className={stageDisplay[stage.status] ? 'collector-stage-status' : 'sr-only'}> · {status}</span>
      </span>;
    })}</div>
    {progress.elapsed_sec != null && <small>已用 {duration(progress.elapsed_sec)}
      {running && progress.eta_sec != null && ` · 预计剩余 ${duration(progress.eta_sec)}`}</small>}
    {stages.filter(stage => stage.error || stage.status === 'failed' || progress.failed_stages?.includes(stage.key)).map(stage => <p key={stage.key} role="alert">{stage.label} · {stage.error || stage.summary || '此步骤未完成'}</p>)}
    {task.message && task.message !== progress.stage_label && progress.stage_label && <small>{task.message}</small>}
    {awaitingProgress && <small>暂未收到插件新进度，如已刷新或重载扩展可点「取消任务」</small>}
    {running && <Button size="sm" variant="outline" disabled={busy || (cancelling && !canForceStop)}
      onClick={()=>act('cancel', canForceStop)}>
      {canForceStop ? '强制停止' : cancelling ? '正在取消…' : '取消任务'}</Button>}
    {retry && <Button size="sm" variant="outline" disabled={busy} onClick={()=>act('retry')}>
      {(progress.failed_stages || task.failed_stages)?.length ? '重试失败步骤' : '重试任务'}</Button>}
    {error && <p role="alert">{error}</p>}
  </section>;
}
