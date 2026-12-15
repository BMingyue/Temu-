'use client';

import {batchSearchHint, batchSearchPlaceholder, handleBatchSearchPaste, matchesBatchSearch, parseBatchSearchQuery} from './batch-search';
import {Command} from 'cmdk';
import {useEffect, useLayoutEffect, useRef, useState} from 'react';
import type {MingyuePresetId} from './mingyue-theme-sync';
import type {SnowDensity} from './mingyue-snowfall';
import type {PatrolGuideEntry, PatrolSummary} from './patrol';
import {tools} from './workbench-navigation';
import {useWorkbenchMode} from './workbench-mode';
import {playMingyueSound} from './mingyue-sound';

const toolDetails: Record<(typeof tools)[number]['id'], string> = {
  patrol: '处理健康、流量、库存补货、客服与订单预警',
  'product-tracking': '查看每日出单价、爆品打标、新品冷启动到爆品与下跌全程监控',
  analysis: '查看店铺流量和经营趋势',
  'product-status': '查看商品在售、活动和加速器状态',
  'product-sync': '查看商品、活动与加速器采集状态并手动触发同步',
  'traffic-accelerator': '维护商品流量加速器',
  qualification: '维护商品资质和合规凭证',
  features: '打开常用运营辅助工具',
  delisting: '处理商品批量下架',
  collector: '查看采集任务进度、任务历史与诊断',
  filetools: '迁移超长文件名并核对处理结果',
  more: '打开辅助工具与工作台设置',
  images: '进入上新与生图画布（18030）',
  'image-stamp': '预览并批量添加左上角红字角标，默认保留原图',
  'price-review': '查看核价档位、SKU 明细和价格预设',
  traffic: '查询历史采集页面',
  overview: '复盘导入的经营数据',
  catalog: '查看已收藏的商品资料',
  data: '管理本地经营数据',
  reviews: '回看运营行动记录',
  settings: '调整经营观察规则',
};

const themes: [MingyuePresetId, string][] = [
  ['celadon-soft', '青岚护眼'], ['parchment-warm', '古卷护眼'],
  ['ink-night', '松烟夜月（深色）'], ['moon-ivory', '素月清辉'],
];
const densities: [SnowDensity, string][] = [
  ['medium', '漫雪纷飞'], ['light', '微雪轻拂'], ['calm', '静雪素赏'],
];

export function useMingyueDialog(open: boolean) {
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const element = dialog.current;
    if (open && element && !element.open) element.showModal();
    if (!open && element?.open) element.close();
  }, [open]);
  return dialog;
}

function statusText(summary: PatrolSummary | null, authPaused: boolean) {
  if (authPaused) return '账号掉线了';
  if (summary?.pendingTotal) return `待巡 ${summary.pendingTotal} 项`;
  if (summary?.needsReview) return '采集待核对';
  return summary ? '清平赏雪' : '等待巡店数据';
}

export function RabbitStage({open, onOpen, moonlight, summary, authPaused}: {
  open: boolean;
  onOpen: () => void;
  moonlight: boolean;
  summary: PatrolSummary | null;
  authPaused: boolean;
}) {
  const [ripple, setRipple] = useState(0);
  const mood = authPaused ? 'paused' : summary?.pendingTotal || !summary || summary.needsReview ? 'alert' : 'calm';
  return <div className="sidebar-ornament">
    <button type="button" className="sidebar-ornament-stage" aria-label="玉兔向导"
      aria-haspopup="dialog" aria-expanded={open} data-moonlight={moonlight} data-rabbit-mood={mood}
      onClick={() => { setRipple(previous => previous + 1); playMingyueSound('jade'); onOpen(); }}>
      <span className="sidebar-ornament-scene" aria-hidden="true">
        <span className="ornament-moon-halo" />
        <img src="/assets/mingyue/ornament-jade-rabbit.png" alt="" decoding="async" />
        <span className="ornament-candle-aura" />
        <span className="ornament-candle-flame-glow" />
        <span className="ornament-embers"><i /><i /><i /><i /><i /></span>
        <span className="ornament-flurries"><i /><i /><i /><i /></span>
        <span className="rabbit-pet-stars"><i>✦</i><i>✧</i><i>✦</i></span>
        {ripple > 0 && <span key={ripple} className="ornament-moon-ripple" />}
      </span>
      <span className="sidebar-ornament-shelf" aria-hidden="true" />
      <span className="rabbit-stage-caption">
        <span className="rabbit-mood" role="status"><i className="rabbit-mood-dot" aria-hidden="true" />{statusText(summary, authPaused)}</span>
        <span className="rabbit-stage-hint" aria-hidden="true">点兔向导 · Ctrl+K</span>
      </span>
    </button>
  </div>;
}

function GuideItem({id, label, detail, keywords, onSelect}: {
  id: string;
  label: string;
  detail?: string;
  keywords?: string[];
  onSelect: () => void;
}) {
  return <Command.Item value={id} keywords={[label, detail ?? '', ...(keywords ?? [])]} onSelect={onSelect}>
    <span>{label}</span>{detail && <small>{detail}</small>}
  </Command.Item>;
}

export function RabbitGuide({open, onOpenChange, summary, storeName, authPaused, moonlight, density, version, soundEnabled,
  shopOptions, onShopSwitcher, onSettings, onLocate, onNavigate, onTheme, onDensity, onMoonlight, onSound, onCollect, onRefresh, onRestart}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  summary: PatrolSummary | null;
  storeName: string;
  authPaused: boolean;
  moonlight: boolean;
  density: SnowDensity;
  version: string;
  soundEnabled: boolean;
  shopOptions: {id: string; label: string; detail: string; select: () => void}[];
  onShopSwitcher: () => void;
  onSettings: () => void;
  onLocate: (entry: PatrolGuideEntry) => void;
  onNavigate: (tab: string) => void;
  onTheme: (preset: MingyuePresetId, label: string) => void;
  onDensity: (density: SnowDensity, label: string) => void;
  onMoonlight: (enabled: boolean) => void;
  onSound: (enabled: boolean) => void;
  onCollect: () => Promise<string>;
  onRefresh: () => Promise<string>;
  onRestart: () => void;
}) {
  const {professional, setMode} = useWorkbenchMode();
  const dialog = useMingyueDialog(open);
  const searchInput = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState('');
  const parsedQuery = parseBatchSearchQuery(query);
  const [feedback, setFeedback] = useState('');
  const feedbackTimer = useRef<number>(undefined);
  const commandRun = useRef(0);

  useLayoutEffect(() => {
    if (open) searchInput.current?.focus({preventScroll: true});
  }, [open]);

  useEffect(() => {
    function shortcut(event: KeyboardEvent) {
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229
        || !(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey || event.key.toLowerCase() !== 'k') return;
      event.preventDefault();
      if (event.repeat) return;
      const activeDialog = document.querySelector('dialog[open], [aria-modal="true"]:not(dialog):not([hidden])');
      if (activeDialog && activeDialog !== dialog.current) return;
      if (open) setQuery('');
      onOpenChange(!open);
    }
    window.addEventListener('keydown', shortcut);
    return () => window.removeEventListener('keydown', shortcut);
  }, [open, onOpenChange, dialog]);

  useEffect(() => () => window.clearTimeout(feedbackTimer.current), []);

  function close() {
    setQuery('');
    onOpenChange(false);
  }

  function select(action: () => void) {
    close();
    action();
  }

  function run(action: () => Promise<string>, pending: string) {
    const id = ++commandRun.current;
    window.clearTimeout(feedbackTimer.current);
    setFeedback(pending);
    select(() => {
      void action().catch(() => '操作未完成，请稍后重试。').then(message => {
        if (id !== commandRun.current) return;
        setFeedback(message);
        feedbackTimer.current = window.setTimeout(() => setFeedback(''), 6500);
      });
    });
  }

  return <>
    <dialog ref={dialog} className="rabbit-guide-dialog" aria-labelledby="rabbit-guide-title"
      onCancel={event => { event.preventDefault(); close(); }}
      onClick={event => { if (event.target === event.currentTarget) close(); }}>
      {open && <div className="rabbit-guide-scroll">
        <div className="rabbit-guide-heading">
          <span className="cinnabar-seal rabbit-guide-seal" aria-hidden="true">兔</span>
          <div><h2 id="rabbit-guide-title">青瓷玉兔向导 · 快捷搜索</h2>
            <p>{storeName ? `${storeName} · ` : ''}{statusText(summary, authPaused)}{professional && ` · v${version}`}</p></div>
          <button type="button" className="rabbit-dialog-close" onClick={close}>关闭</button>
        </div>
        <Command label="玉兔向导快捷搜索" loop vimBindings={false}
          filter={(_id, search, keywords) => Number(matchesBatchSearch(search === query ? parsedQuery : search, keywords || []))}>
          <Command.Input ref={searchInput} value={query} onValueChange={setQuery} aria-label="搜索 SPU、工具与设置"
            placeholder={batchSearchPlaceholder}  onPaste={event => handleBatchSearchPaste(event, query, setQuery)}/>{batchSearchHint(parsedQuery) && <small className="panelnote" role="status">{batchSearchHint(parsedQuery)}</small>}
          <Command.List label="向导条目">
            <Command.Empty>没有找到匹配的 SPU、待办或工具。</Command.Empty>
            <Command.Group heading="常用设置与采集">
              <GuideItem id="open-collector-settings" label="采集与通知设置" detail="静默自动采集 · 桌面推送 · 数据源明细" onSelect={() => select(onSettings)} />
              <GuideItem id="change-workbench-mode" label={professional ? '切回普通模式' : '切换到专业模式'}
                detail={professional ? '当前为专业模式 · 收起页面采集与运维明细' : '当前为普通模式 · 展开页面采集与运维明细'}
                onSelect={() => select(() => setMode(professional ? 'simple' : 'professional'))} />
              <GuideItem id="collect-now" label="立即一键静默采集"
                detail={authPaused ? '账号已掉线，请先重新登录商家后台' : '后台全量同步商品、活动、加速器与流量'}
                onSelect={() => run(onCollect, '正在准备静默采集…')} />
              <GuideItem id="refresh-patrol" label="刷新数据与巡店预警" detail="重读全站数据与当前店铺预警"
                onSelect={() => run(onRefresh, '正在重读本地巡店数据…')} />
              <GuideItem id="restart-workbench" label="重启工作台" detail="确认后重启本机服务" onSelect={() => select(onRestart)} />
            </Command.Group>
            <Command.Group heading="本机店铺">
              <GuideItem id="shop-switcher" label="切换本机店铺" onSelect={() => select(onShopSwitcher)} />
              {(query.trim() ? shopOptions : shopOptions.slice(0, 4)).map(({id, label, detail, select: selectShop}) => <GuideItem key={id} id={id} label={label}
                detail={detail} onSelect={() => select(selectShop)} />)}
            </Command.Group>
            {!!summary?.entries.length && <Command.Group heading="当前店铺待办与 SPU 快搜">
              {(query.trim() ? summary.entries : summary.entries.slice(0, 4)).map(entry => <GuideItem key={`${entry.detail}:${entry.key}`} id={`${entry.detail}:${entry.key}`}
                label={entry.label} detail={entry.description} keywords={entry.keywords} onSelect={() => select(() => onLocate(entry))} />)}
            </Command.Group>}
            <Command.Group heading="功能板块直达">
              {tools.map(tool => <GuideItem key={tool.id} id={'tool:' + tool.id} label={tool.title}
                detail={toolDetails[tool.id]} onSelect={() => select(() => onNavigate(tool.id))} />)}
            </Command.Group>
            <Command.Group heading="护眼主题与雪景氛围">
              {themes.map(([preset, label]) => <GuideItem key={preset} id={preset} label={label} keywords={['护眼', '主题']}
                onSelect={() => select(() => onTheme(preset, label))} />)}
              {densities.map(([value, label]) => <GuideItem key={value} id={value} label={label} keywords={['雪量', '飘雪']}
                detail={density === value ? '当前雪量' : undefined} onSelect={() => select(() => onDensity(value, label))} />)}
              <GuideItem id="rabbit-light" label={moonlight ? '暖烛柔光' : '朗月清辉'} detail="切换玉兔月灯微光"
                keywords={['暖烛柔光', '朗月清辉']} onSelect={() => select(() => onMoonlight(!moonlight))} />
              <GuideItem id="boat-light" label="点亮 / 熄灭寒江雪舟渔灯" keywords={['小船', '船灯']}
                onSelect={() => select(() => window.dispatchEvent(new Event('mingyue:boat-lantern-toggle')))} />
              <GuideItem id="scenery-sound" label={soundEnabled ? '东方微音效（已开启）' : '东方微音效（已关闭）'}
                detail="默认关闭 · 水滴、梅风与青瓷轻声" keywords={['音效', '声音', '静音', '微音效', '彩蛋']}
                onSelect={() => select(() => onSound(!soundEnabled))} />
            </Command.Group>
          </Command.List>
        </Command>
        <div className="rabbit-guide-keys">↑↓ 选择 · Enter 执行 · Esc 收起</div>
      </div>}
    </dialog>
    {feedback && <p className="rabbit-command-feedback" role="status">{feedback}</p>}
  </>;
}
