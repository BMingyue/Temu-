'use client';

import {type CSSProperties, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore} from 'react';
import {createPortal} from 'react-dom';

type ToastInput = {
  title: string;
  description?: string;
  tone?: 'cinnabar' | 'celadon' | 'jade' | 'gold';
  seal?: string;
  duration?: number;
};
type Toast = ToastInput & {id: number};

const emptyToasts: Toast[] = [];
let toasts = emptyToasts;
let nextToast = 0;
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

function updateToasts(next: Toast[]) {
  toasts = next;
  listeners.forEach(listener => listener());
}

export function mingyueToast(input: ToastInput) {
  if (typeof window === 'undefined') return;
  updateToasts([...toasts.slice(-2), {...input, id: ++nextToast}]);
}

function ToastItem({toast}: {toast: Toast}) {
  const {id, title, description, tone = 'celadon', seal = '月', duration = 2600} = toast;
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const remaining = useRef(duration);
  const paused = hovered || focused;

  useEffect(() => {
    if (leaving) {
      const timer = window.setTimeout(() => updateToasts(toasts.filter(item => item.id !== id)), 180);
      return () => window.clearTimeout(timer);
    }
    if (paused) return;
    const started = performance.now();
    const timer = window.setTimeout(() => setLeaving(true), remaining.current);
    return () => {
      window.clearTimeout(timer);
      remaining.current = Math.max(0, remaining.current - (performance.now() - started));
    };
  }, [id, leaving, paused]);

  return <button type="button" className="mingyue-toast-item" data-tone={tone} data-paused={paused}
    data-leaving={leaving} style={{'--mingyue-toast-duration': `${duration}ms`} as CSSProperties}
    onPointerEnter={() => setHovered(true)} onPointerLeave={() => setHovered(false)}
    onFocus={() => setFocused(true)} onBlur={() => setFocused(false)} onClick={() => setLeaving(true)}>
    <span className="mingyue-toast-seal" aria-hidden="true">{seal}</span>
    <span className="mingyue-toast-copy"><strong>{title}</strong>{description && <small>{description}</small>}</span>
  </button>;
}

export function MingyueToaster() {
  const items = useSyncExternalStore(subscribe, () => toasts, () => emptyToasts);
  const latestId = items.at(-1)?.id;
  const [dialog, setDialog] = useState<HTMLDialogElement | null>(null);

  useLayoutEffect(() => {
    // A modal dialog is in the browser's top layer. Keep its copy feedback inside it.
    const modal = latestId ? Array.from(document.querySelectorAll<HTMLDialogElement>('dialog[open]')).at(-1) : null;
    setDialog(modal ?? null);
    if (!modal) return;
    const close = () => setDialog(null);
    modal.addEventListener('close', close);
    return () => modal.removeEventListener('close', close);
  }, [latestId]);

  const stack = <div className="mingyue-toast-stack" data-in-dialog={dialog ? 'true' : undefined}
    aria-live="polite" aria-relevant="additions">
    {items.map(toast => <ToastItem key={toast.id} toast={toast} />)}
  </div>;
  return dialog?.isConnected && dialog.open ? createPortal(stack, dialog) : stack;
}

type NumberTick = {from: number; to: number; generation: number; running: boolean};

export function MingyueNumber({value, as: Tag = 'span', className}: {
  value: number; as?: 'span' | 'strong'; className?: string;
}) {
  const [tick, setTick] = useState<NumberTick>({from: value, to: value, generation: 0, running: false});
  if (!Object.is(tick.to, value)) {
    setTick({
      from: tick.to,
      to: value,
      generation: tick.generation + 1,
      running: Number.isInteger(tick.to) && Number.isInteger(value) && typeof window !== 'undefined'
        && typeof window.CSS?.registerProperty === 'function'
        && !window.matchMedia('(prefers-reduced-motion: reduce)').matches,
    });
  }

  function stop(generation: number) {
    setTick(previous => previous.generation === generation && previous.running
      ? {...previous, running: false} : previous);
  }

  useEffect(() => {
    if (!tick.running) return;
    const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
    const onChange = (event: MediaQueryListEvent) => { if (event.matches) stop(tick.generation); };
    const timer = window.setTimeout(() => stop(tick.generation), 430);
    motion.addEventListener('change', onChange);
    return () => {
      window.clearTimeout(timer);
      motion.removeEventListener('change', onChange);
    };
  }, [tick.generation, tick.running]);

  return <Tag key={tick.generation} className={['mingyue-number', className].filter(Boolean).join(' ')}
    data-ticking={tick.running ? tick.to > tick.from ? 'up' : 'down' : undefined}
    style={tick.running ? {'--mingyue-count-from': tick.from, '--mingyue-count-to': tick.to} as CSSProperties : undefined}
    onAnimationEnd={event => { if (event.animationName === 'mingyueCount') stop(tick.generation); }}>
    {value}
  </Tag>;
}

export function MingyueSkeleton({className}: {className?: string}) {
  return <span className={['mingyue-skeleton', className].filter(Boolean).join(' ')} aria-hidden="true" />;
}
