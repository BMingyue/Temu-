'use client';

import {useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode} from 'react';
import './product-image-preview.css';

export type ProductImagePreviewRequest = {
  title: string;
  spuId?: string;
  images: string[];
  index?: number;
};

type PreviewState = {
  title: string;
  spuId: string;
  images: string[];
  index: number;
  generation: number;
} | null;

let currentPreview: PreviewState = null;
let generation = 0;
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

function publish(next: PreviewState) {
  currentPreview = next;
  listeners.forEach(listener => listener());
}

export function sanitizeImageUrl(source?: string | null): string {
  if (!source || typeof source !== 'string') return '';
  const trimmed = source.trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('data:image/')) return trimmed;
  if (trimmed.startsWith('/')) return trimmed;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') return parsed.href;
  } catch {
    return '';
  }
  return '';
}

export function sanitizeImageList(sources?: (string | null | undefined)[] | null, fallback?: string | null): string[] {
  const seen = new Set<string>();
  const list: string[] = [];
  for (const raw of [...(sources ?? []), fallback]) {
    const safe = sanitizeImageUrl(raw);
    if (safe && !seen.has(safe)) {
      seen.add(safe);
      list.push(safe);
    }
  }
  return list;
}

export function openProductImagePreview(request: ProductImagePreviewRequest) {
  const images = sanitizeImageList(request.images);
  if (!images.length) return;
  const idx = Math.max(0, Math.min(images.length - 1, request.index ?? 0));
  publish({
    title: (request.title || '').trim() || (request.spuId ? `SPU ${request.spuId}` : '商品大图'),
    spuId: (request.spuId || '').trim(),
    images,
    index: idx,
    generation: ++generation,
  });
}

export function closeProductImagePreview() {
  if (currentPreview !== null) publish(null);
}

export function ProductTitlePreview({
  title,
  spuId,
  images,
  className,
  children,
}: {
  title: string;
  spuId?: string;
  images?: (string | null | undefined)[] | null;
  className?: string;
  children?: ReactNode;
}) {
  const safeImages = sanitizeImageList(images);
  const label = children ?? title;
  if (!safeImages.length) {
    return <span className={className}>{label}</span>;
  }
  return (
    <button
      type="button"
      className={'product-title-preview-btn' + (className ? ' ' + className : '')}
      title="点击查看商品大图"
      aria-label={`查看 ${title || (spuId ? 'SPU ' + spuId : '商品')} 大图`}
      onClick={event => {
        event.stopPropagation();
        openProductImagePreview({title, spuId, images: safeImages});
      }}
    >
      {label}
    </button>
  );
}

export function ProductImageLightbox() {
  const preview = useSyncExternalStore(subscribe, () => currentPreview, () => null);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [index, setIndex] = useState(0);
  const [loadFailed, setLoadFailed] = useState(false);

  useEffect(() => {
    setIndex(preview?.index ?? 0);
    setLoadFailed(false);
  }, [preview?.generation, preview?.index]);

  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (preview && !dialog.open) dialog.showModal();
    if (!preview && dialog.open) dialog.close();
  }, [preview]);

  useEffect(() => {
    if (!preview || preview.images.length <= 1) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'ArrowLeft') {
        event.preventDefault();
        setLoadFailed(false);
        setIndex(prev => (prev - 1 + preview.images.length) % preview.images.length);
      } else if (event.key === 'ArrowRight') {
        event.preventDefault();
        setLoadFailed(false);
        setIndex(prev => (prev + 1) % preview.images.length);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [preview]);

  const activeUrl = preview?.images[Math.min(index, (preview?.images.length ?? 1) - 1)] ?? '';
  const total = preview?.images.length ?? 0;

  const dismiss = () => {
    dialogRef.current?.close();
    closeProductImagePreview();
  };

  return (
    <dialog
      ref={dialogRef}
      className="product-image-lightbox"
      aria-label={preview ? `${preview.title} 大图预览` : '商品大图预览'}
      onClose={closeProductImagePreview}
      onCancel={event => {
        event.preventDefault();
        dismiss();
      }}
      onClick={event => {
        if (event.target === event.currentTarget) dismiss();
      }}
    >
      {preview && (
        <div className="product-lightbox-sheet">
          <div className="product-lightbox-head">
            <div className="product-lightbox-meta">
              <strong title={preview.title}>{preview.title}</strong>
              <small>
                {preview.spuId ? `SPU ${preview.spuId}` : '商品原图'}
                {total > 1 ? ` · 第 ${index + 1} / ${total} 张` : ''}
              </small>
            </div>
            <div className="product-lightbox-actions">
              {activeUrl && (
                <a
                  className="product-lightbox-link"
                  href={activeUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  新标签打开原图 ↗
                </a>
              )}
              <button type="button" autoFocus className="product-lightbox-close" onClick={dismiss}>
                关闭
              </button>
            </div>
          </div>

          <div className="product-lightbox-stage">
            {total > 1 && (
              <button
                type="button"
                className="product-lightbox-nav prev"
                aria-label="上一张商品图"
                onClick={() => {
                  setLoadFailed(false);
                  setIndex(prev => (prev - 1 + total) % total);
                }}
              >
                ‹
              </button>
            )}
            {loadFailed ? (
              <div className="product-lightbox-fallback" role="status">
                商品图片暂时无法加载，可点右上角「新标签打开原图」查看。
              </div>
            ) : (
              <img
                key={activeUrl}
                src={activeUrl}
                alt={preview.title}
                referrerPolicy="no-referrer"
                onError={() => setLoadFailed(true)}
              />
            )}
            {total > 1 && (
              <button
                type="button"
                className="product-lightbox-nav next"
                aria-label="下一张商品图"
                onClick={() => {
                  setLoadFailed(false);
                  setIndex(prev => (prev + 1) % total);
                }}
              >
                ›
              </button>
            )}
          </div>

          {total > 1 && (
            <div className="product-lightbox-strip" role="group" aria-label="切换商品图片">
              {preview.images.map((url, idx) => (
                <button
                  type="button"
                  key={url}
                  className="product-lightbox-thumb"
                  aria-pressed={idx === index}
                  aria-label={`查看第 ${idx + 1} 张图`}
                  onClick={() => {
                    setLoadFailed(false);
                    setIndex(idx);
                  }}
                >
                  <img src={url} alt="" loading="lazy" referrerPolicy="no-referrer" />
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </dialog>
  );
}
