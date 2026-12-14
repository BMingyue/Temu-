'use client';
import {useCallback, useEffect, useRef} from 'react';

export function useCollectorPoll(
  read: (signal: AbortSignal) => Promise<void>,
  onError: (message: string) => void,
) {
  const active = useRef<AbortController | null>(null);
  const load = useCallback(async () => {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    const timeout = window.setTimeout(() => {
      if (controller.signal.aborted) return;
      controller.abort();
      onError('本地数据读取超时，将在下次刷新时重试');
    }, 20_000);
    try {
      await read(controller.signal);
    } catch (error) {
      if (!controller.signal.aborted) {
        onError(error instanceof Error ? error.message : '本地数据读取失败');
      }
    } finally {
      window.clearTimeout(timeout);
      if (active.current === controller) active.current = null;
    }
  }, [read, onError]);

  useEffect(() => {
    const tick = () => {
      if (!document.hidden) void load();
    };
    tick();
    const timer = window.setInterval(tick, 15_000);
    document.addEventListener('visibilitychange', tick);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', tick);
      active.current?.abort();
      active.current = null;
    };
  }, [load]);
  return load;
}

// Keep only the marker associated with the state currently displayed by this view.
export async function readDashboard<T>(path: string, revision: string, signal: AbortSignal) {
  const response = await fetch(path, {
    signal,
    cache: 'no-store',
    headers: {'X-Workbench-Revision': revision || 'initial'},
  });
  if (response.status === 204 && revision) return {revision, data: null};
  const data = await response.json() as T & {error?: string};
  if (!response.ok) throw Error(data.error || '读取失败');
  return {revision: response.headers.get('X-Workbench-Revision') || '', data};
}
