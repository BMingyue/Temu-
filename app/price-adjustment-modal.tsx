'use client';

import {useEffect, useMemo, useRef, useState} from 'react';
import {Button} from '@/components/ui/button';
import {mingyueToast} from './mingyue-motion';
import {centsText, priceCents} from './price-review-money';

type ProductType = 'non_apparel' | 'apparel';
type Scope = 'selected' | 'filtered';
type PriceMode = 'spec' | 'uniform' | 'original' | 'smart';
type Adjustment = 'amount' | 'percent';
export const priceTierLabels = {
  activity_eligible: '可报活动', mixed_to_bare: '混合档·需统一裸跑', bare_only: '仅裸跑',
  below_bare: '含低于裸跑价', unmatched: '待匹配预设/规格', missing_price: '价格待采集',
  dual_boost_active: '双扶持运行中',
};
export type PriceTier = keyof typeof priceTierLabels;
type Variant = {
  skuId?: unknown; skcId?: unknown; specification?: string; declaredPrice?: unknown; currency?: string;
  priceTier?: PriceTier | 'unjoined_review_rejected'; activityPrice?: number | null; barePrice?: number | null;
  smartTargetPrice?: number | null; smartAction?: string; smartReason?: string;
  skuSiteJoined?: boolean | null; skuSiteReviewState?: string;
};
export type PriceAdjustmentProduct = {
  spuId: string; skus: Variant[]; priceTier?: PriceTier; priceTierLabel?: string;
  priceTargetTier?: 'activity' | 'bare' | 'skip'; matchedPresetName?: string; matchedPresetScope?: string;
  priceTierReason?: string; needsPriceAdjustment?: boolean; priceAdjustSkuCount?: number;
  minDeclaredPrice?: number | null; maxDeclaredPrice?: number | null;
};
type PriceRule = {floor?: string; target_daily?: string; activity_price?: string};
type Preset = {name: string; scope: string; config: {size_prices: Record<string, PriceRule>}};
type PresetResponse = {ok?: boolean; error?: string; mall_id?: string; active_preset?: string; price_presets?: Preset[]};
type PriceRow = {
  id: string; spus: Set<string>; specifications: Set<string>; originals: Set<number | null>;
  variants: {variant: Variant; product: PriceAdjustmentProduct; original: number | null}[];
};
type Draft = Record<string, string>;

const US_SITE = '美国站';
const MAX_PRICE_CENTS = 999999900;
const BATCH_SIZE = 100;
const MAX_ROWS = 5000;
const MISSING_SPEC = '未标注规格';
const TYPE_LABELS = {non_apparel: 'SKU ID', apparel: 'SKC ID'};
const priceModes: {value: PriceMode; label: string}[] = [
  {value: 'spec', label: '按规格分填'},
  {value: 'uniform', label: '统一一口价'},
  {value: 'original', label: '按原申报价批量调价'},
  {value: 'smart', label: '按整款档位智能调价'},
];
const smartStrategies = {activity_eligible: '活动价', mixed_to_bare: '统一裸跑价', bare_only: '裸跑价'} as const;
const dualBoostReason = '已报活动并开启加速器（双扶持运行中），跳过裸跑调价';

function isDualBoostRow(row: PriceRow) {
  return row.variants.some(({product, variant}) =>
    product.priceTier === 'dual_boost_active' || variant.smartAction === 'skip_dual_boost');
}

function validCents(price: number | null): price is number {
  return price !== null && Number.isSafeInteger(price) && price > 0 && price <= MAX_PRICE_CENTS;
}

function specification(value = '') {
  const raw = value.trim().replace(/\s+/g, ' ');
  const compact = raw.toLowerCase().replace(/厘米/g, 'cm').replace(/英寸|inches|inch/g, 'in')
    .replace(/[*x✕]/g, '×').replace(/\s/g, '');
  return /[0-9]+(?:\.[0-9]+)?×[0-9]+(?:\.[0-9]+)?(?:cm|in)?/.exec(compact)?.[0] || raw;
}

function compareEdge(left: string, right: string) {
  const [a, aFraction = ''] = left.split('.');
  const [b, bFraction = ''] = right.split('.');
  const places = Math.max(aFraction.length, bFraction.length);
  const delta = BigInt(a + aFraction.padEnd(places, '0')) - BigInt(b + bFraction.padEnd(places, '0'));
  const tolerance = BigInt(2) * BigInt(10) ** BigInt(places);
  return {exact: delta === BigInt(0), near: delta >= -tolerance && delta <= tolerance};
}

// The saved pricing rules use exact dimensions first, then a unique match
// within two units per edge. Unit mismatches and ties require manual pricing.
function matchRule(spec: string, rules: Record<string, PriceRule>) {
  const dimensions = /^([0-9]+(?:\.[0-9]+)?)×([0-9]+(?:\.[0-9]+)?)(cm|in)$/;
  const target = dimensions.exec(spec);
  const exact: PriceRule[] = [];
  const near: PriceRule[] = [];
  for (const [key, rule] of Object.entries(rules)) {
    if (key === '全部规格' || key === '*') continue;
    const normalized = specification(key);
    if (!target) {
      if (normalized.toLowerCase() === spec.toLowerCase()) exact.push(rule);
      continue;
    }
    const size = dimensions.exec(normalized);
    if (!size || size[3] !== target[3]) continue;
    const first = compareEdge(size[1], target[1]);
    const second = compareEdge(size[2], target[2]);
    if (first.exact && second.exact) exact.push(rule);
    else if (first.near && second.near) near.push(rule);
  }
  const matches = exact.length ? exact : near;
  if (matches.length > 1) return undefined;
  return matches[0] || rules['全部规格'] || rules['*'];
}

function prepareRows(products: PriceAdjustmentProduct[], productType: ProductType) {
  const rows = new Map<string, PriceRow>();
  const invalid: string[] = [];
  let skippedUnjoined = 0;
  for (const product of products) {
    const variants: Variant[] = product.skus.length ? product.skus : [{}];
    for (const [index, variant] of variants.entries()) {
      if (isUnjoinedPriceVariant(variant)) {
        skippedUnjoined++;
        continue;
      }
      const raw = productType === 'apparel' ? variant.skcId : variant.skuId;
      const id = typeof raw === 'string' || Number.isSafeInteger(raw) ? String(raw).trim() : '';
      const spec = specification(variant.specification);
      if (!/^[0-9]{1,40}$/.test(id)) {
        invalid.push(`SPU ${product.spuId} · 第 ${index + 1} 个规格 · ${spec || MISSING_SPEC}`);
        continue;
      }
      const row = rows.get(id) || {
        id, spus: new Set<string>(), specifications: new Set<string>(), originals: new Set<number | null>(), variants: [],
      };
      row.spus.add(product.spuId);
      row.specifications.add(spec);
      const original = !variant.currency || variant.currency === 'CNY' ? priceCents(variant.declaredPrice) : null;
      row.originals.add(validCents(original) ? original : null);
      row.variants.push({variant, product, original});
      rows.set(id, row);
    }
  }
  return {rows: [...rows.values()], invalid, skippedUnjoined};
}

export function isUnjoinedPriceVariant(variant: Variant) {
  return variant.skuSiteJoined === false || variant.skuSiteReviewState === 'rejected' ||
    variant.smartAction === 'skip_unjoined';
}

function smartRows(rows: PriceRow[], productType: ProductType) {
  const targets = new Map<string, {cents: number; strategies: string; presets: string}>();
  const skipped: {row: PriceRow; reason: string; belowBare: boolean}[] = [];
  const aligned: PriceRow[] = [];
  for (const row of rows) {
    if (isDualBoostRow(row)) {
      skipped.push({row, belowBare: false, reason: dualBoostReason});
      continue;
    }
    const belowBare = row.variants.some(({product, variant}) =>
      product.priceTier === 'below_bare' || variant.smartAction === 'skip_below_bare');
    if (belowBare) {
      skipped.push({row, belowBare, reason: '同一商品整款含低于裸跑价的规格，已整款跳过，待人工处理。'});
      continue;
    }
    const standards = new Set<number>();
    const strategies = new Set<string>();
    const presets = new Set<string>();
    let needsDecrease = false;
    let reason = '';
    for (const {variant, product, original} of row.variants) {
      const tier = product.priceTier;
      if ((tier !== 'activity_eligible' && tier !== 'mixed_to_bare' && tier !== 'bare_only') ||
        product.priceTargetTier === 'skip') {
        reason = product.priceTierReason || variant.smartReason || '整款价格档位待核对。';
        break;
      }
      const standard = priceCents(tier === 'activity_eligible' ? variant.activityPrice : variant.barePrice);
      const target = priceCents(variant.smartTargetPrice);
      const alignedAtStandard = variant.smartAction === 'already_aligned' && original === standard;
      const decreases = variant.smartAction === 'adjust' && target === standard && original !== null &&
        standard !== null && standard < original;
      if (!validCents(standard) || (!alignedAtStandard && !decreases)) {
        reason = variant.smartReason || '当前申报价和标准价无法核对，请核对商品价格。';
        break;
      }
      if (decreases) needsDecrease = true;
      standards.add(standard);
      strategies.add((product.priceTierLabel || priceTierLabels[tier]) + ' → ' + smartStrategies[tier]);
      if (product.matchedPresetName) presets.add(product.matchedPresetName);
    }
    if (!reason && standards.size !== 1) reason = productType === 'apparel'
      ? '同一 SKC 下规格目标价冲突，请改选非服饰商品按 SKU 导出。'
      : '同一 SKU 的目标价冲突，请核对商品规格。';
    if (!reason && productType === 'non_apparel' && row.originals.size > 1) reason = '同一 SKU 的原申报价不一致，请核对。';
    if (reason) skipped.push({row, reason, belowBare: false});
    else if (needsDecrease) targets.set(row.id, {
      cents: [...standards][0], strategies: [...strategies].join(' / '), presets: [...presets].join(' / '),
    });
    else aligned.push(row);
  }
  return {targets, skipped, aligned};
}

function originalCents(row: PriceRow) {
  return row.originals.size === 1 ? [...row.originals][0] : null;
}

function specificationLabel(specs: Set<string>) {
  return [...specs].map(spec => spec || MISSING_SPEC).join(' / ');
}

function priceInput(change: string) {
  return typeof change === 'string' ? priceCents(change.trim().replace(/^\./, '0.')) : null;
}

function adjustmentUnits(value: string, kind: Adjustment) {
  const normalized = value.trim().replace(/^([+-]?)\./, (_, sign: string) => sign + '0.');
  const match = /^([+-]?)([0-9]+)(?:\.([0-9]{1,4}))?$/.exec(normalized);
  if (!match) return null;
  const places = kind === 'amount' ? 2 : 4;
  const fraction = match[3] || '';
  if (fraction.length > places) return null;
  const magnitude = Number(match[2] + fraction.padEnd(places, '0'));
  if (!Number.isSafeInteger(magnitude) || (kind === 'percent' && (match[1] === '-' || !magnitude))) return null;
  return match[1] === '-' ? -magnitude : magnitude;
}

function adjustedCents(original: number, change: number, adjustment: Adjustment) {
  if (adjustment === 'amount') return original + change;
  // Percent values use four decimal places. Round at half a cent exactly.
  return Number((BigInt(original) * BigInt(change) + BigInt(500000)) / BigInt(1000000));
}

function beijingTimestamp(now = new Date()) {
  const shifted = new Date(now.getTime() + 8 * 60 * 60 * 1000);
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${shifted.getUTCFullYear()}${pad(shifted.getUTCMonth() + 1)}${pad(shifted.getUTCDate())}${pad(shifted.getUTCHours())}${pad(shifted.getUTCMinutes())}`;
}

function downloadName(disposition: string | null, fallbackName: string) {
  const encoded = /filename\*=UTF-8''([^;\s]+)/i.exec(disposition || '')?.[1];
  if (encoded) {
    try {
      const name = decodeURIComponent(encoded);
      if (/^[^/\\:\u0000-\u001f]+\.xlsx$/i.test(name)) return name;
    } catch {
      // Fall through to a predictable filename if the header is malformed.
    }
  }
  return fallbackName;
}

function triggerDownload(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const download = document.createElement('a');
  download.href = url;
  download.download = filename;
  document.body.appendChild(download);
  download.click();
  download.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 30000);
}

type ModalProps = {
  mall: string; filtered: PriceAdjustmentProduct[]; selected: PriceAdjustmentProduct[]; onClose: () => void;
};

export default function PriceAdjustmentModal({mall, filtered, selected, onClose}: ModalProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [type, setType] = useState<ProductType | ''>('');
  const [scope, setScope] = useState<Scope>(selected.length ? 'selected' : 'filtered');
  const [presetState, setPresetState] = useState<{items: Preset[]; active: string; error: string} | null>(null);

  useEffect(() => {
    if (dialog.current && !dialog.current.open) dialog.current.showModal();
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    const path = '/api/price-review/state?' + new URLSearchParams({mall_id: mall});
    fetch(path, {cache: 'no-store', signal: controller.signal}).then(async response => {
      const body = await response.json() as PresetResponse;
      if (!response.ok || body.ok === false || body.mall_id !== mall) throw Error(body.error || '读取本店价格预设失败。');
      const items = (Array.isArray(body.price_presets) ? body.price_presets : []).filter(preset =>
        (preset.scope === 'shop' || preset.scope === 'shared') && Object.values(preset.config?.size_prices || {}).some(rule =>
          validCents(priceInput(rule?.floor || '')) || validCents(priceInput(rule?.activity_price || rule?.target_daily || ''))));
      if (!controller.signal.aborted) setPresetState({items, active: body.active_preset || '', error: ''});
    }).catch(error => {
      if (!controller.signal.aborted) setPresetState({items: [], active: '', error: error.message});
    });
    return () => controller.abort();
  }, [mall]);

  const products = scope === 'selected' ? selected : filtered;
  return <dialog ref={dialog} className="price-adjustment-dialog" aria-labelledby="price-adjustment-title" onClose={onClose}>
    <header className="price-adjustment-heading">
      <h2 id="price-adjustment-title">智能生成调价表格</h2>
      <Button variant="outline" onClick={() => dialog.current?.close()}>关闭</Button>
    </header>
    <fieldset className="price-adjustment-step">
      <legend>第 1 步 · 请先选择本次调价商品类型</legend>
      <div className="price-adjustment-choices">
        <label><input type="radio" name="adjustment-product-type" checked={type === 'non_apparel'}
          onChange={() => setType('non_apparel')}/> <strong>非服饰商品</strong><small>按 SKU ID 展开 · 非服饰商品SKU ID</small></label>
        <label><input type="radio" name="adjustment-product-type" checked={type === 'apparel'}
          onChange={() => setType('apparel')}/> <strong>服饰商品</strong><small>按 SKC ID 去重 · 服饰商品SKC ID</small></label>
      </div>
      <label className="price-adjustment-scope">调价范围 <select value={scope} onChange={event => setScope(event.target.value as Scope)}>
        <option value="selected" disabled={!selected.length}>仅已勾选商品（{selected.length} 个 SPU）</option>
        <option value="filtered">当前筛选全部商品（{filtered.length} 个 SPU）</option>
      </select></label>
      {type && <small>切换商品类型或调价范围会重新生成明细。</small>}
    </fieldset>
    {type && <PriceDetails key={type + ':' + scope} productType={type} products={products} presetState={presetState}/>}
  </dialog>;
}

function PriceDetails({productType, products, presetState}: {
  productType: ProductType; products: PriceAdjustmentProduct[];
  presetState: {items: Preset[]; active: string; error: string} | null;
}) {
  const {rows: preparedRows, invalid, skippedUnjoined} = useMemo(() => prepareRows(products, productType), [products, productType]);
  const rows = useMemo(() => preparedRows.filter(row => !isDualBoostRow(row)), [preparedRows]);
  const groups = useMemo(() => {
    const result = new Map<string, {label: string; rows: PriceRow[]}>();
    for (const row of rows) {
      const key = JSON.stringify([...row.specifications].sort());
      const group = result.get(key) || {label: specificationLabel(row.specifications), rows: []};
      group.rows.push(row);
      result.set(key, group);
    }
    return [...result];
  }, [rows]);
  const [mode, setMode] = useState<PriceMode>(productType === 'non_apparel' && groups.length > 1 ? 'spec' : 'uniform');
  const [prices, setPrices] = useState<Draft>({});
  const [specPrices, setSpecPrices] = useState<Draft>({});
  const [uniform, setUniform] = useState('');
  const [adjustment, setAdjustment] = useState<Adjustment>('amount');
  const [changes, setChanges] = useState<Record<Adjustment, string>>({amount: '', percent: ''});
  const [presetName, setPresetName] = useState<string | null>(null);
  const [issues, setIssues] = useState<Draft>({});
  const [feedback, setFeedback] = useState('');
  const [error, setError] = useState('');
  const [exporting, setExporting] = useState(false);
  const [exportedFiles, setExportedFiles] = useState<{index: number; filename: string; count: number; blob: Blob}[]>([]);
  const exportRequest = useRef<AbortController | null>(null);
  useEffect(() => () => exportRequest.current?.abort(), []);
  const smartMode = mode === 'smart';
  const smartPlan = useMemo(() => smartMode ? smartRows(preparedRows, productType) : null,
    [preparedRows, productType, smartMode]);
  const exportRows = useMemo(() => smartMode ? rows.filter(row => smartPlan?.targets.has(row.id)) : rows,
    [rows, smartMode, smartPlan]);
  const batches = useMemo(() => {
    const chunks: PriceRow[][] = [];
    for (let offset = 0; offset < exportRows.length; offset += BATCH_SIZE) {
      chunks.push(exportRows.slice(offset, offset + BATCH_SIZE));
    }
    return chunks;
  }, [exportRows]);

  const presets = presetState?.items || [];
  const selectedPreset = presets.find(preset => preset.name === (presetName ?? presetState?.active));
  const priceFor = (row: PriceRow) => smartMode ? smartPlan?.targets.get(row.id)?.cents ?? null : priceInput(prices[row.id]);
  const filled = exportRows.filter(row => validCents(priceFor(row))).length;
  const missingOriginals = rows.filter(row => originalCents(row) === null).length;
  const uniformCents = priceInput(uniform);
  const units = adjustmentUnits(changes[adjustment], adjustment);

  function calculateSmartPlan() {
    const plan = smartPlan || smartRows(preparedRows, productType);
    setFeedback('已计算 ' + plan.targets.size + ' 行待降价明细。');
    setError('');
    setExportedFiles([]);
  }

  function apply(targets: PriceRow[], calculate: (row: PriceRow) => {value: string; issue?: string}) {
    const updated: Draft = {};
    const reasons: Draft = {};
    let failed = 0;
    for (const row of targets) {
      const {value, issue} = calculate(row);
      updated[row.id] = value;
      reasons[row.id] = issue || '';
      if (issue) failed++;
    }
    setPrices(previous => ({...previous, ...updated}));
    setIssues(previous => ({...previous, ...reasons}));
    setFeedback(`已填入 ${targets.length - failed} 行${failed ? `，${failed} 行待手动填写` : ''}。`);
    setError('');
  }

  function applyPreset(field: 'floor' | 'target_daily') {
    if (!selectedPreset) return;
    apply(rows, row => {
      const matched = [...row.specifications].map(spec => {
        const rule = matchRule(spec, selectedPreset.config.size_prices);
        return priceInput((field === 'target_daily' && rule?.activity_price) || rule?.[field] || '');
      });
      const unique = new Set(matched);
      if (unique.size === 1 && validCents(matched[0])) return {value: centsText(matched[0])};
      return {value: '', issue: '预设规格或价格未能唯一匹配，请手动填写。'};
    });
    setSpecPrices({});
  }

  function applyOriginal() {
    if (units === null) return;
    apply(rows, row => {
      const original = originalCents(row);
      if (original === null) return {value: '', issue: '原申报价缺失或不一致，请手动填写。'};
      const adjusted = adjustedCents(original, units, adjustment);
      return validCents(adjusted) ? {value: centsText(adjusted)} : {value: '', issue: '计算结果超出有效价格范围，请手动填写。'};
    });
  }

  async function exportWorkbook() {
    if (!exportRows.length || exportRows.length > MAX_ROWS || filled !== exportRows.length || exportRequest.current) return;
    const controller = new AbortController();
    exportRequest.current = controller;
    setExporting(true);
    setError('');
    setExportedFiles([]);
    const stamp = beijingTimestamp();
    const total = batches.length;
    const generated: {index: number; filename: string; count: number; blob: Blob}[] = [];
    try {
      for (let index = 0; index < total; index++) {
        const chunk = batches[index];
        const fallbackName = total === 1 ? `${stamp}.xlsx` : `${stamp}-${index + 1}.xlsx`;
        const response = await fetch('/api/features/price-adjustment-sheet', {
          method: 'POST', headers: {'Content-Type': 'application/json', 'X-Workbench': 'local'},
          signal: controller.signal,
          body: JSON.stringify({
            product_type: productType,
            timestamp: stamp,
            batch_index: index + 1,
            batch_total: total,
            rows: chunk.map(row => ({
              id: row.id, site: US_SITE, daily_price: centsText(priceFor(row)),
            })),
          }),
        });
        if (!response.ok) {
          const body = await response.json().catch(() => ({})) as {error?: string};
          throw Error(body.error || `导出第 ${index + 1} 批失败（HTTP ${response.status}）`);
        }
        if (response.headers.get('Content-Type')?.split(';')[0] !== 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet') {
          throw Error('导出接口未返回 Excel 文件。');
        }
        const blob = await response.blob();
        if (controller.signal.aborted) return;
        const filename = downloadName(response.headers.get('Content-Disposition'), fallbackName);
        generated.push({index: index + 1, filename, count: chunk.length, blob});
        triggerDownload(blob, filename);
        if (index + 1 < total) await new Promise(resolve => window.setTimeout(resolve, 250));
      }
      setExportedFiles(generated);
      mingyueToast({
        title: total > 1
          ? `已按每批 ${BATCH_SIZE} 行拆分导出 ${total} 个调价表格（共 ${exportRows.length} 行）`
          : `已导出 Temu 调价表格 ${generated[0]?.filename || ''}（${exportRows.length} 行）`,
        tone: 'jade',
      });
    } catch (reason) {
      if (!controller.signal.aborted) {
        if (generated.length) setExportedFiles(generated);
        setError(reason instanceof Error ? reason.message : '导出失败，请稍后重试。');
      }
    } finally {
      if (exportRequest.current === controller) exportRequest.current = null;
      if (!controller.signal.aborted) setExporting(false);
    }
  }

  return <>
    <fieldset className="price-adjustment-step" disabled={exporting || !products.length}>
      <legend>第 2 步 · 填写日常申报价</legend>
      <div className="price-adjustment-options">{priceModes.map(option =>
        <label key={option.value}><input type="radio" name="adjustment-price-mode" checked={mode === option.value}
          onChange={() => {
            setMode(option.value);
            setFeedback('');
            setError('');
            setExportedFiles([]);
            if (option.value === 'smart') calculateSmartPlan();
          }}/> {option.label}</label>)}</div>

      {smartMode && <>
        <p aria-label="整款档位分布">{Object.entries(priceTierLabels).map(([tier, label]) =>
          `${tier === 'below_bare' ? label + '整款跳过' : label} ${products.filter(product => (product.priceTier || 'unmatched') === tier).length} 个 SPU`
        ).join(' · ')}</p>
        <Button variant="outline" onClick={calculateSmartPlan}>按整款档位自动计算并筛选待降价行</Button>
      </>}

      {mode === 'uniform' && <div className="price-adjustment-options">
        <label>统一日常申报价 <input inputMode="decimal" value={uniform} onChange={event => setUniform(event.target.value)}/></label>
        <Button variant="outline" disabled={!validCents(uniformCents)}
          onClick={() => apply(rows, () => ({value: centsText(uniformCents)}))}>应用到全部行</Button>
      </div>}

      {mode === 'spec' && <>
        <div className="price-adjustment-options">
          <label>本店价格预设 <select value={selectedPreset?.name || ''} onChange={event => setPresetName(event.target.value)}>
            <option value="">{presetState ? '选择可用预设' : '正在读取预设…'}</option>
            {presets.map(preset => <option key={preset.name} value={preset.name}>{preset.name}</option>)}
          </select></label>
          <Button variant="outline" disabled={!selectedPreset} onClick={() => applyPreset('target_daily')}>按预设·目标日常价填入</Button>
          <Button variant="outline" disabled={!selectedPreset} onClick={() => applyPreset('floor')}>按预设·希望出单价填入</Button>
          {presetState && !presets.length && <small>{presetState.error || '本店暂无可用价格预设。'}</small>}
        </div>
        <div className="price-adjustment-specs">
          {groups.map(([key, group]) => {
            const amount = priceInput(specPrices[key]);
            return <div className="price-adjustment-options" key={key}>
              <label>{group.label}（{group.rows.length}行） <input inputMode="decimal" value={specPrices[key] || ''}
                onChange={event => setSpecPrices(previous => ({...previous, [key]: event.target.value}))}/></label>
              <Button variant="outline" disabled={!validCents(amount)}
                onClick={() => apply(group.rows, () => ({value: centsText(amount)}))}>应用到该规格</Button>
            </div>;
          })}
        </div>
      </>}

      {mode === 'original' && <div className="price-adjustment-options">
        <label>调价方式 <select value={adjustment} onChange={event => setAdjustment(event.target.value as Adjustment)}>
          <option value="amount">固定加/减金额（元）</option>
          <option value="percent">按折扣/比例（%）</option>
        </select></label>
        <label>{adjustment === 'amount' ? '调整金额（如 -5 或 +3）' : '调整比例（如 90）'} <input inputMode="decimal"
          value={changes[adjustment]} onChange={event => setChanges({...changes, [adjustment]: event.target.value})}/></label>
        <Button variant="outline" disabled={units === null} onClick={applyOriginal}>按原申报价计算填入</Button>
        {missingOriginals > 0 && <small>{missingOriginals} 行原申报价缺失或不一致，需手动填写。</small>}
      </div>}
      {feedback && <small role="status">{feedback}</small>}
    </fieldset>

    <section className="price-adjustment-step" aria-label="导出明细预览">
      <h3>第 3 步 · 核对导出明细</h3>
      <p>站点固定填写「美国站」。第 4 列「调整后活动申报价（若未参加活动可不填）」保持留空。</p>
      {skippedUnjoined > 0 && <p className="panelnote" role="status">已自动跳过 {skippedUnjoined} 个未加站（核价未通过）规格</p>}
      {invalid.length > 0 && <details>
        <summary>{invalid.length} 条明细缺少有效数字 {TYPE_LABELS[productType]}，已剔除</summary>
        <ul>{invalid.map((item, index) => <li key={index}>{item}</li>)}</ul>
      </details>}
      {smartMode && smartPlan && <SmartExclusions plan={smartPlan}/>}
      {!smartMode && preparedRows.length > rows.length && <p>{dualBoostReason}（{preparedRows.length - rows.length} 行）</p>}
      <p role="status">共 {exportRows.length} 行可导出 · 已填有效价格 {filled} / {exportRows.length} 行{batches.length > 1 ? ` · 将自动拆分为 ${batches.length} 个 .xlsx 文件（每批最多 ${BATCH_SIZE} 行）` : ''}</p>
      {exportRows.length > MAX_ROWS && <p role="alert">单次最多处理 {MAX_ROWS} 行，请缩小调价范围后分批导出。</p>}
      {exportRows.length > 0 && <div className="tablewrap price-adjustment-preview" tabIndex={0} aria-label="调价明细表">
        <table>
          <thead><tr><th>{TYPE_LABELS[productType]}</th><th>SPU</th><th>规格</th><th>原申报价</th><th>站点</th>
            {smartMode && <th>整款档位与目标策略</th>}<th>调整后日常申报价</th><th>活动申报价</th></tr></thead>
          <tbody>{exportRows.map(row => {
            const smart = smartMode ? smartPlan?.targets.get(row.id) : undefined;
            const price = prices[row.id] || '';
            const original = originalCents(row);
            const invalidPrice = Boolean(price) && !validCents(priceInput(price));
            const issue = invalidPrice ? '请输入正数金额，最多两位小数，最高 9999999 元。' :
              issues[row.id] || (mode === 'original' && original === null && !price ? '原申报价缺失或不一致，请手动填写。' : '');
            return <tr key={row.id} data-needs-price={Boolean(issue)}>
              <td>{row.id}</td><td>{[...row.spus].join('、')}</td><td>{specificationLabel(row.specifications)}</td>
              <td>{smart && original === null ? smartOriginalRange(row) :
                original === null ? (row.originals.size > 1 ? '待核对' : '待采集') : centsText(original)}</td><td>{US_SITE}</td>
              {smart && <td>{smart.strategies}{smart.presets && <small>{smart.presets}</small>}</td>}
              <td>{smart ? centsText(smart.cents) : <><input aria-label={`调整后日常申报价 ${row.id}`} inputMode="decimal" value={price} disabled={exporting}
                aria-invalid={invalidPrice} aria-describedby={issue ? `price-issue-${row.id}` : undefined} onChange={event => {
                  setPrices({...prices, [row.id]: event.target.value});
                  setIssues({...issues, [row.id]: ''});
                  setError('');
                }}/>{issue && <small id={`price-issue-${row.id}`}>{issue}</small>}</>}</td>
              <td>留空</td>
            </tr>;
          })}</tbody>
        </table>
      </div>}
      {error && <p role="alert">{error}</p>}
      <Button disabled={exporting || !exportRows.length || exportRows.length > MAX_ROWS || filled !== exportRows.length} onClick={exportWorkbook}>
        {exporting ? '正在生成调价表格…' : batches.length > 1 ? `导出 Temu 调价表格（共 ${batches.length} 个 .xlsx，每批≤${BATCH_SIZE}行）` : '导出 Temu 调价表格（.xlsx）'}
      </Button>
      {exportedFiles.length > 1 && <div className="price-adjustment-options" style={{marginTop: 8}}>
        <small>如浏览器拦截了连续下载，可单独重下：</small>
        {exportedFiles.map(file => <Button key={file.index} variant="outline" onClick={() => triggerDownload(file.blob, file.filename)}>
          重下第 {file.index} 批 · {file.filename}（{file.count}行）
        </Button>)}
      </div>}
    </section>
  </>;
}

function smartOriginalRange(row: PriceRow) {
  const prices = row.variants.flatMap(({original}) => original === null ? [] : [original]);
  return prices.length ? centsText(Math.min(...prices)) + ' ～ ' + centsText(Math.max(...prices)) : '待采集';
}

function SmartExclusions({plan}: {plan: ReturnType<typeof smartRows>}) {
  const belowBare = plan.skipped.filter(item => item.belowBare);
  const dualBoost = plan.skipped.filter(item => isDualBoostRow(item.row));
  const needsReview = plan.skipped.filter(item => !item.belowBare && !isDualBoostRow(item.row));
  const label = (row: PriceRow) => 'SPU ' + [...row.spus].join('、') + ' · ' + row.id;
  return <>
    {belowBare.length > 0 && <details>
      <summary className="red">含低于裸跑价 · 整款跳过（{belowBare.length} 行）</summary>
      <ul>{belowBare.map(({row, reason}) => <li key={row.id}>{label(row)} · {reason}</li>)}</ul>
    </details>}
    {dualBoost.length > 0 && <details>
      <summary>双扶持运行中 · 已跳过（{dualBoost.length} 行）</summary>
      <ul>{dualBoost.map(({row, reason}) => <li key={row.id}>{label(row)} · {reason}</li>)}</ul>
    </details>}
    {needsReview.length > 0 && <details>
      <summary>待核对 · 已跳过（{needsReview.length} 行）</summary>
      <ul>{needsReview.map(({row, reason}) => <li key={row.id}>{label(row)} · {reason}</li>)}</ul>
    </details>}
    {plan.aligned.length > 0 && <details>
      <summary>无需调价（已对齐标准价）· {plan.aligned.length} 行</summary>
      <ul>{plan.aligned.map(row => <li key={row.id}>{label(row)}</li>)}</ul>
    </details>}
  </>;
}
