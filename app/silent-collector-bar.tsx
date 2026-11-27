'use client';
import { useCallback, useEffect, useState } from 'react';
import { RefreshCw, VolumeX } from 'lucide-react';
import { Button } from '@/components/ui/button';

type Row = Record<string, any>;

const stamp = (v?: string) => {
  if (!v) return '';
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleTimeString('zh-CN', { hour12: false, hour: '2-digit', minute: '2-digit' });
};

export default function SilentCollectorBar({
  mallId = '',
  storeName = '',
  clientId = '',
  compact = false,
}: {
  mallId?: string;
  storeName?: string;
  clientId?: string;
  compact?: boolean;
}) {
  const [control, setControl] = useState<Row | null>(null);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState('');

  const load = useCallback(async () => {
    try {
      const r = await fetch('/api/collector/control', { cache: 'no-store' });
      if (r.ok) setControl((await r.json()) as Row);
    } catch {}
  }, []);

  useEffect(() => {
    void load();
    const timer = window.setInterval(() => {
      if (!document.hidden) void load();
    }, 8000);
    const onVis = () => {
      if (!document.hidden) void load();
    };
    document.addEventListener('visibilitychange', onVis);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVis);
    };
  }, [load]);

  const clients: Row[] = Object.values(control?.clients || {});
  const client =
    (clientId && control?.clients?.[clientId]) ||
    clients
      .filter((c) => mallId && c.mall_id === mallId)
      .sort((a, b) => Date.parse(b.at || '') - Date.parse(a.at || ''))[0] ||
    clients.sort((a, b) => Date.parse(b.at || '') - Date.parse(a.at || ''))[0] ||
    null;

  const targetMall = mallId || client?.mall_id || '';
  const activeClientId = client?.client_id || clientId || '';
  const policies = control?.auto_policies || {};
  const policy =
    (activeClientId && policies[activeClientId]) ||
    (targetMall && policies[`mall:${targetMall}`]) ||
    policies.default ||
    {};
  const autoState = client?.auto_state || {};
  const authPaused = autoState.auth_paused === true;
  const authReason = typeof autoState.auth_reason === 'string' ? autoState.auth_reason : '';

  const enabled = typeof policy.enabled === 'boolean' ? policy.enabled : autoState.enabled !== false;
  const interval = Number(policy.interval_minutes || autoState.interval_minutes || 60);
  const online = Boolean(client?.at && Date.now() - Date.parse(client.at) < 90000);
  const runningCmd = (control?.commands || []).find(
    (cmd: Row) => (!targetMall || cmd.mall_id === targetMall) && ['queued', 'running'].includes(cmd.status),
  );
  const runningAuto = !authPaused && Boolean(autoState.running || runningCmd);

  const lastSync =
    stamp(autoState.flow_finished_at) ||
    stamp(autoState.accelerator_finished_at) ||
    stamp(autoState.product_finished_at);
  const rawErr = autoState.product_error || autoState.accelerator_error || autoState.flow_error || '';
  const lastErr = rawErr
    .replace(/Failed to fetch/gi, '本地服务短暂未响应，待自动补传')
    .replace(/本地同步未完成，数据保留待补传：\s*/g, '数据已安全暂存，待自动补传（')
    .replace(/(数据已安全暂存，待自动补传（[^）]+)$/, '$1）');

  async function updatePolicy(patch: Record<string, any>) {
    setBusy(true);
    setFeedback('');
    try {
      const response = await fetch('/api/collector/auto-settings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Workbench': 'local' },
        body: JSON.stringify({
          mall_id: targetMall,
          client_id: client?.client_id || clientId,
          silent_mode: true,
          reset_backoff: true,
          ...patch,
        }),
      });
      const data = (await response.json()) as Row;
      if (!response.ok) throw Error(data.error || '自动采集设置保存失败');
      setFeedback(patch.enabled === false ? '已暂停自动巡航' : '静默自动采集已生效');
      await load();
    } catch (e: any) {
      setFeedback(e?.message || '设置未生效');
    } finally {
      setBusy(false);
    }
  }

  async function runFullSilentSync() {
    if (authPaused) {
      setFeedback('账号已掉线，请先重新登录商家后台');
      return;
    }
    if (!targetMall) {
      setFeedback('请先保持已登录的卖家后台标签页打开以识别店铺');
      return;
    }
    setBusy(true);
    setFeedback('');
    try {
      const response = await fetch('/api/collector/collect-now', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Workbench': 'local' },
        body: JSON.stringify({
          mall_id: targetMall,
          client_id: client?.client_id || clientId,
          task_type: 'full_sync',
        }),
      });
      const data = (await response.json()) as Row;
      if (!response.ok) throw Error(data.error || '静默同步发起失败');
      setFeedback('已下发后台全量静默同步（不抢焦点）');
      await load();
    } catch (e: any) {
      setFeedback(e?.message || '发起失败');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className={'silent-collector-bar' + (compact ? ' compact' : '')} aria-label="静默自动采集控制台">
      <div className="scb-status">
        <span className={'scb-dot ' + (runningAuto ? 'pulsing' : !authPaused && enabled && online ? 'active' : 'paused')} />
        <div className="scb-text">
          <div className="scb-title-row">
            <strong>
              <VolumeX size={13} />
              静默自动采集
            </strong>
            <span className={'tag ' + (authPaused || runningAuto ? 'amber' : enabled ? 'green' : '')} title={authPaused ? authReason : undefined}>
              {authPaused ? '账号掉线 · 已暂停' : runningAuto ? '后台同步中' : enabled ? `每 ${interval} 分钟巡航` : '已暂停'}
            </span>
            {runningAuto && (
              <span className="scb-wave" aria-hidden="true">
                <i />
                <i />
                <i />
              </span>
            )}
            {online ? (
              <small className="scb-meta">
                {client?.browser || '浏览器'} · {storeName || client?.store_name || targetMall || '已连接'}
                {lastSync ? ` · 最近完成 ${lastSync}` : ''}
              </small>
            ) : (
              <small className="scb-meta">等待浏览器统一助手心跳连接</small>
            )}
          </div>
          {(authPaused || feedback || lastErr) && (
            <small className={'scb-sub ' + (authPaused || (lastErr && !feedback) ? 'warn' : '')}>
              {authPaused
                ? '检测到 Temu 账号已退出或被同事挤下线，已自动停止轮询以防重复开页卡死；重新登录商家后台后将自动恢复。'
                : feedback || `上次异常已排入自动重试：${lastErr}`}
            </small>
          )}
        </div>
      </div>

      <div className="scb-controls">
        <button
          type="button"
          role="switch"
          aria-checked={enabled}
          aria-label="静默自动采集开关"
          disabled={busy}
          className={'scb-switch ' + (enabled ? 'on' : 'off')}
          onClick={() => updatePolicy({ enabled: !enabled, interval_minutes: interval })}
        >
          <span className="scb-track" aria-hidden="true">
            <span className="scb-knob" />
          </span>
          <span>{enabled ? '自动开启' : '已暂停'}</span>
        </button>

        <select
          aria-label="自动采集间隔"
          value={String(interval)}
          disabled={busy}
          onChange={(e) => updatePolicy({ enabled: true, interval_minutes: Number(e.target.value) })}
        >
          <option value="30">每 30 分钟</option>
          <option value="60">每 60 分钟</option>
          <option value="120">每 120 分钟</option>
        </select>

        <Button
          variant="outline"
          size="sm"
          disabled={busy || authPaused || !targetMall || Boolean(runningCmd)}
          onClick={runFullSilentSync}
          title="在后台静默标签页依次同步商品、活动、加速器与店铺流量，不抢夺当前窗口焦点"
        >
          <RefreshCw size={13} className={runningAuto ? 'spin-slow' : ''} />
          {runningCmd && !authPaused ? '后台同步中…' : '一键静默全量同步'}
        </Button>
      </div>
    </div>
  );
}
