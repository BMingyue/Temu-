'use client';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowUpRight,
  Expand,
  Minimize2,
  PanelLeftClose,
  PanelLeftOpen,
  Play,
  RefreshCw,
  Sparkles,
  Stamp,
} from 'lucide-react';
import { Button } from '@/components/ui/button';

type StudioStatus = {
  online: boolean;
  base_url: string;
  port?: number;
  studio_dir?: string;
  can_start?: boolean;
  views?: Record<string, string>;
  batch?: {
    status?: string;
    active_task?: Record<string, any> | null;
    recoverable_count?: number;
  };
};

const CANVAS_TABS = [
  { id: 'automation', label: '自动化运行', path: '/?view=automation' },
  { id: 'current', label: '任务看板', path: '/?view=current' },
  { id: 'goose_wash', label: '门廊鹅洗图', path: '/goose-wash' },
  { id: 'ideas', label: '创意库', path: '/ideas' },
  { id: 'fission', label: '裂变库', path: '/fission' },
  { id: 'accounts', label: '账号池', path: '/?view=accounts' },
  { id: 'analytics', label: '生图分析', path: '/?view=analytics' },
] as const;

const DEFAULT_BASE = 'http://127.0.0.1:18030';

export default function ImageStudio({
  sidebarCollapsed = false,
  onToggleSidebar,
  onOpenStampTool,
  initialStudioOnline = null,
}: {
  sidebarCollapsed?: boolean;
  onToggleSidebar?: () => void;
  onOpenStampTool?: () => void;
  initialStudioOnline?: boolean | null;
}) {
  const [activeView, setActiveView] = useState<string>(CANVAS_TABS[0].id);
  const [status, setStatus] = useState<StudioStatus>({
    online: initialStudioOnline === true,
    base_url: DEFAULT_BASE,
  });
  const [loading, setLoading] = useState(initialStudioOnline === null);
  const [frameLoaded, setFrameLoaded] = useState(false);
  const [starting, setStarting] = useState(false);
  const [frameNonce, setFrameNonce] = useState(0);
  const [immersive, setImmersive] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const wasOnlineRef = useRef(initialStudioOnline === true);

  useEffect(() => {
    if (!status.online) return;
    const safety = window.setTimeout(() => setFrameLoaded(true), 1200);
    return () => window.clearTimeout(safety);
  }, [activeView, frameNonce, status.online]);

  const checkStatus = useCallback(async () => {
    try {
      const response = await fetch('/api/image-studio/status', {
        cache: 'no-store',
        signal: AbortSignal.timeout(5000),
      });
      if (!response.ok) return;
      const data = (await response.json()) as StudioStatus;
      const becameOnline = !wasOnlineRef.current && Boolean(data.online);
      wasOnlineRef.current = Boolean(data.online);
      setStatus(data);
      if (becameOnline) {
        setFrameLoaded(false);
      }
      setError('');
    } catch {
      // Silent retry on next cycle
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void checkStatus();
    const timer = window.setInterval(() => {
      if (!document.hidden) void checkStatus();
    }, 10000);
    const onVisible = () => {
      if (!document.hidden) void checkStatus();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [checkStatus]);

  useEffect(() => {
    if (!immersive) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setImmersive(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [immersive]);

  const startStudio = async () => {
    setStarting(true);
    setError('');
    setNotice('');
    try {
      const response = await fetch('/api/image-studio/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Workbench': 'local' },
        body: '{}',
        signal: AbortSignal.timeout(20000),
      });
      const data = (await response.json()) as StudioStatus & { message?: string; error?: string };
      if (!response.ok) throw Error(data.error || '启动 18030 服务失败');
      setStatus(data);
      setNotice(data.message || '已连接 18030 画布服务');
      if (data.online) {
        setFrameLoaded(false);
        setFrameNonce((n) => n + 1);
      }
    } catch (e: any) {
      setError(e?.message || '无法启动 18030 上新工作台');
    } finally {
      setStarting(false);
    }
  };

  const targetUrl = useMemo(() => {
    const base = status.base_url || DEFAULT_BASE;
    const fromServer = status.views?.[activeView];
    if (fromServer) return fromServer;
    const matched = CANVAS_TABS.find((item) => item.id === activeView) || CANVAS_TABS[0];
    return base + matched.path;
  }, [activeView, status.base_url, status.views]);

  const batchStatusLabel = useMemo(() => {
    if (!status.online) return '等待画布连接';
    const raw = status.batch?.status || 'idle';
    if (raw === 'running' || raw === 'active') return '批量任务运行中';
    if ((status.batch?.recoverable_count || 0) > 0) {
      return `可恢复批次 ${status.batch?.recoverable_count} 项`;
    }
    return '上新画布就绪';
  }, [status]);

  return (
    <div className={'studio-shell' + (immersive ? ' studio-immersive' : '')}>
      <div className="studio-toolbar">
        <div className="studio-toolbar-left">
          <span className={'studio-live-pill ' + (status.online ? 'online' : 'offline')}>
            <i />
            {status.online ? '18030 在线' : loading ? '检测中…' : '18030 离线'}
          </span>

          <div className="studio-subtabs" role="tablist" aria-label="上新工作台视图">
            {CANVAS_TABS.map((item) => (
              <button
                key={item.id}
                role="tab"
                aria-selected={activeView === item.id}
                className={activeView === item.id ? 'active' : ''}
                onClick={() => {
                  if (activeView !== item.id) {
                    setFrameLoaded(false);
                    setActiveView(item.id);
                  }
                }}
              >
                {item.label}
              </button>
            ))}
          </div>
        </div>

        <div className="studio-toolbar-right">
          {status.online && (
            <span className="studio-meta-badge">
              <Sparkles size={13} />
              {batchStatusLabel}
            </span>
          )}

          {onOpenStampTool && (
            <Button variant="outline" size="sm" onClick={onOpenStampTool}>
              <Stamp size={14} />
              角标打标
            </Button>
          )}

          {onToggleSidebar && !immersive && (
            <Button
              variant="outline"
              size="sm"
              onClick={onToggleSidebar}
              title={sidebarCollapsed ? '展开左侧导航栏' : '收起左侧栏以获得更宽的生图画布'}
            >
              {sidebarCollapsed ? <PanelLeftOpen size={14} /> : <PanelLeftClose size={14} />}
              {sidebarCollapsed ? '展开侧栏' : '宽屏画布'}
            </Button>
          )}

          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              void checkStatus();
              setFrameLoaded(false);
              setFrameNonce((n) => n + 1);
            }}
            title="重新加载当前内嵌画布"
          >
            <RefreshCw size={14} />
            刷新画布
          </Button>

          <Button
            variant="outline"
            size="sm"
            onClick={() => setImmersive((v) => !v)}
            title={immersive ? '退出全屏沉浸画布 (Esc)' : '展开为全屏沉浸画布'}
          >
            {immersive ? <Minimize2 size={14} /> : <Expand size={14} />}
            {immersive ? '标准视图' : '沉浸全屏'}
          </Button>

          <a className="studio-open-external" href={targetUrl} target="_blank" rel="noreferrer">
            独立窗口
            <ArrowUpRight size={14} />
          </a>
        </div>
      </div>

      {error && (
        <div role="alert" className="banner danger">
          {error}
        </div>
      )}
      {notice && !status.online && (
        <div role="status" className="banner success">
          {notice}
        </div>
      )}

      {status.online ? (
        <div className="studio-frame-wrap">
          <div className={'studio-top-progress' + (frameLoaded ? ' done' : '')} aria-hidden="true" />
          <iframe
            key={`${activeView}:${frameNonce}`}
            src={targetUrl}
            title="明月工作台 · 上新工作台画布 (18030)"
            className="studio-iframe"
            onLoad={() => setFrameLoaded(true)}
            allow="clipboard-read; clipboard-write; fullscreen"
          />
        </div>
      ) : (
        <section className="panel studio-offline-card">
          <div className="studio-offline-badge">明月工作台 · 上新画布 18030</div>
          <h2>上新工作台尚未启动</h2>
          <p>
            上新板块已直连 <code>127.0.0.1:18030</code> 生图画布引擎。点击下方按钮即可在后台静默拉起服务并无缝内嵌使用。
          </p>
          <div className="buttons" style={{ justifyContent: 'center' }}>
            <Button onClick={startStudio} disabled={starting || !status.can_start}>
              <Play size={16} />
              {starting ? '正在静默启动 18030…' : '后台静默启动 18030 服务'}
            </Button>
            <Button variant="outline" onClick={() => void checkStatus()} disabled={starting}>
              <RefreshCw size={15} />
              重新检测连接
            </Button>
          </div>
          {status.studio_dir && (
            <small className="studio-offline-path">本地引擎目录：{status.studio_dir}</small>
          )}
        </section>
      )}
    </div>
  );
}
