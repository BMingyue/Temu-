'use client';

import { useEffect, useMemo, useState } from 'react';
import { FolderOpen, ImagePlus, ScanSearch, Stamp, ZoomIn } from 'lucide-react';
import { Button } from '@/components/ui/button';

const DEFAULT_TEXT = '2D Flat Print';
const DEFAULT_PREFIXES = '01_, 02_, 03_';

type Preview = {
  kind: 'folder' | 'file';
  matched_count: number;
  skipped_count: number;
  matched_samples: string[];
  preview_sample_path: string;
  before_data_url: string;
  after_data_url: string;
  corner_zoom_data_url: string;
};

type StampResult = {
  stamped_count: number;
  skipped_count: number;
  output_path: string;
  errors: { path: string; error: string }[];
};

async function request<T>(action: string, body: object, signal?: AbortSignal): Promise<T> {
  const response = await fetch('/api/launch/image-stamp/' + action, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Workbench': 'local' },
    body: JSON.stringify(body),
    signal,
  });
  if (response.status === 404) throw Error('当前后台尚未加载打标工具，请在空闲时更新后台服务。');
  const data = await response.json() as T & { error?: string };
  if (!response.ok) throw Error(data.error || '操作失败，请检查图片和路径');
  return data;
}

function PreviewPanel({ preview }: { preview: Preview }) {
  return (
    <>
      <div className="stamp-row">
        <h2>打标预览</h2>
        <strong>命中 {preview.matched_count} 张</strong>
        <span>跳过 {preview.skipped_count} 张</span>
      </div>
      {preview.matched_count === 0 ? (
        <p>没有匹配的图片，请检查文件夹、文件名前缀或选择全部图片。</p>
      ) : (
        <>
          <div className="stamp-comparison">
            <figure>
              <figcaption>打标前</figcaption>
              <img src={preview.before_data_url} alt="打标前的原图" />
            </figure>
            <figure>
              <figcaption>打标后</figcaption>
              <img src={preview.after_data_url} alt="打标后的效果" />
            </figure>
          </div>
          <figure className="stamp-zoom">
            <figcaption><ZoomIn size={16} />左上角细节 · 2.5×</figcaption>
            <img src={preview.corner_zoom_data_url} alt="左上角红字局部放大" />
          </figure>
          <small>样图 · {preview.preview_sample_path}</small>
          <details>
            <summary>命中文件清单（显示前 {preview.matched_samples.length} 项）</summary>
            <ul>{preview.matched_samples.map(name => <li key={name}>{name}</li>)}</ul>
          </details>
        </>
      )}
    </>
  );
}

export default function ImageStamp() {
  const [path, setPath] = useState('');
  const [text, setText] = useState(DEFAULT_TEXT);
  const [scope, setScope] = useState('prefixes');
  const [prefixes, setPrefixes] = useState(DEFAULT_PREFIXES);
  const [overwrite, setOverwrite] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [scanId, setScanId] = useState(0);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [result, setResult] = useState<StampResult | null>(null);
  const [busy, setBusy] = useState<'' | 'pick' | 'run' | 'open'>('');
  const [error, setError] = useState('');

  const options = useMemo(() => ({
    target_path: path.trim(),
    text: text.trim(),
    scope,
    prefixes: (scope === 'all' ? DEFAULT_PREFIXES : prefixes).split(/[,，\s]+/).filter(Boolean),
  }), [path, text, scope, prefixes]);
  const invalid = !options.text || Array.from(options.text).length > 40
    ? '角标文案需为 1 至 40 个字符'
    : !options.prefixes.length ? '请填写至少一个文件名前缀' : '';
  const scanning = !!scanId && !invalid && !preview && !error;
  const locked = !!busy;

  function clearPreview() {
    setPreview(null);
    setResult(null);
    setError('');
    setConfirmed(false);
  }

  function startScan() {
    clearPreview();
    setScanId(id => id + 1);
  }

  useEffect(() => {
    if (!scanId || invalid) return;
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      try {
        const data = await request<Preview>('scan', options, controller.signal);
        if (!controller.signal.aborted) setPreview(data);
      } catch (cause) {
        if (!controller.signal.aborted) setError((cause as Error).message);
      }
    }, 320);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [scanId, options, invalid]);

  async function pick(mode: 'file' | 'folder') {
    setBusy('pick');
    try {
      const selection = await request<{ path: string; cancelled: boolean }>('pick', { mode });
      if (!selection.cancelled) {
        setPath(selection.path);
        startScan();
      }
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setBusy('');
    }
  }

  async function run() {
    setBusy('run');
    setError('');
    try {
      setResult(await request<StampResult>('run', {
        ...options,
        output_mode: overwrite ? 'in_place' : 'new_folder',
        confirm_in_place: confirmed,
      }));
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setConfirmed(false);
      setBusy('');
    }
  }

  async function openOutput() {
    setBusy('open');
    setError('');
    try {
      await request('open-output', { path: result?.output_path });
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setBusy('');
    }
  }

  return (
    <div className="image-stamp">
      <form className="stamp-card stamp-row" onSubmit={event => {
        event.preventDefault();
        if (!locked && options.target_path && !invalid) startScan();
      }}>
        <label htmlFor="stamp-path">图片路径</label>
        <input id="stamp-path" value={path} disabled={locked} placeholder="粘贴本地文件夹或图片路径"
          onChange={event => {
            setPath(event.target.value);
            setScanId(0);
            clearPreview();
          }} />
        <Button type="button" variant="outline" disabled={locked} onClick={() => pick('folder')}>
          <FolderOpen />选文件夹
        </Button>
        <Button type="button" variant="outline" disabled={locked} onClick={() => pick('file')}>
          <ImagePlus />选单张图
        </Button>
        <Button type="submit" disabled={locked || scanning || !options.target_path || !!invalid}>
          <ScanSearch />{scanning ? '正在预览…' : '扫描预览'}
        </Button>
      </form>

      {(invalid || error) && <div className="banner danger" role="alert">{invalid || error}</div>}
      <div className="stamp-layout">
        <section className="stamp-card stamp-settings">
          <div className="stamp-row">
            <label htmlFor="stamp-text">角标文案</label>
            <Button size="sm" variant="outline" disabled={locked || text === DEFAULT_TEXT}
              onClick={() => { setText(DEFAULT_TEXT); clearPreview(); }}>恢复默认</Button>
          </div>
          <input id="stamp-text" value={text} disabled={locked} onChange={event => {
            setText(event.target.value);
            clearPreview();
          }} />
          <small>左上角固定红字，深色背景自动加白边。</small>
          <fieldset disabled={locked}>
            <legend>作用范围</legend>
            {preview?.kind === 'file' ? <small>只处理所选单图，不限制文件名前缀。</small> : (
              <>
                <label>
                  <input type="radio" name="stamp-scope" checked={scope === 'prefixes'}
                    onChange={() => { setScope('prefixes'); clearPreview(); }} />
                  {prefixes === DEFAULT_PREFIXES ? '仅 01/02/03 展示图（跳过 04 尺寸图）' : '仅匹配指定前缀'}
                </label>
                {scope === 'prefixes' && (
                  <details>
                    <summary>自定义文件名前缀</summary>
                    <input aria-label="文件名前缀" value={prefixes} placeholder="用逗号分隔"
                      onChange={event => { setPrefixes(event.target.value); clearPreview(); }} />
                  </details>
                )}
                <label>
                  <input type="radio" name="stamp-scope" checked={scope === 'all'}
                    onChange={() => { setScope('all'); clearPreview(); }} />
                  全部图片
                </label>
              </>
            )}
          </fieldset>
          <fieldset disabled={locked || !!result}>
            <legend>输出方式</legend>
            <label>
              <input type="radio" name="stamp-output" checked={!overwrite}
                onChange={() => { setOverwrite(false); setConfirmed(false); }} />
              {preview?.kind === 'file' ? '另存为新图片（保留原图）' : '输出到新文件夹（保留原图）'}
            </label>
            <label>
              <input type="radio" name="stamp-output" checked={overwrite}
                onChange={() => setOverwrite(true)} />
              覆盖原图（谨慎）
            </label>
            {overwrite ? (
              <label className="stamp-warning">
                <input type="checkbox" checked={confirmed} disabled={!preview?.matched_count || !!result}
                  onChange={event => setConfirmed(event.target.checked)} />
                确认覆盖命中的原图，操作无法撤销
              </label>
            ) : <small>名称添加 _2DStamped，仅保存命中图片。</small>}
          </fieldset>
          <Button size="lg" disabled={locked || !preview?.matched_count || !!result || (overwrite && !confirmed)}
            onClick={run}>
            <Stamp />{busy === 'run' ? '正在打标，请留在此页…' : '一键开始打标'}
          </Button>
          {result && (
            <div className="stamp-result" role="status">
              <strong>成功 {result.stamped_count} 张 · 跳过 {result.skipped_count} 张 · 失败 {result.errors.length} 张</strong>
              {result.output_path && <>
                <small>{result.output_path}</small>
                <Button variant="outline" disabled={locked} onClick={openOutput}><FolderOpen />打开输出文件夹</Button>
              </>}
              {!!result.errors.length && <details className="stamp-warning">
                <summary>查看失败原因</summary>
                <ul>{result.errors.map(item => <li key={item.path}>{item.path} · {item.error}</li>)}</ul>
              </details>}
              <small>再次打标前，请重新扫描预览。</small>
            </div>
          )}
        </section>

        <section className="stamp-card stamp-preview" aria-live="polite" aria-busy={scanning}>
          {preview ? <PreviewPanel preview={preview} /> : (
            <div className="stamp-empty">
              <ScanSearch size={36} strokeWidth={1.4} />
              <h2>{scanning ? '正在生成样图…' : '打标预览'}</h2>
              <p>{busy === 'pick' ? '请在系统窗口中选择路径' : '扫描后可对比原图与打标效果，放大查看左上角细节。'}</p>
              <small>PNG · JPG · JPEG · WebP　每次最多 5,000 张</small>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
