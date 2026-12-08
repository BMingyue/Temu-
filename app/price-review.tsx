'use client';

import {batchSearchHint, batchSearchPlaceholder, handleBatchSearchPaste, matchesBatchSearch, parseBatchSearchQuery} from './batch-search';
import {useEffect, useState} from 'react';
import {Button} from '@/components/ui/button';
import {BatchSelectionTools, useBatchSelection} from './batch-selection';
import {MingyueNumber, MingyueSkeleton, mingyueToast} from './mingyue-motion';
import {activityLineCents, centsText, discountUnits, priceCents} from './price-review-money';

const labels = {
  activity_eligible:'可报名活动', bare_only:'不能报活动·仅裸跑', mixed:'混合档·部分可报活动部分裸跑',
  renegotiating:'核价博弈中', abandoned:'已放弃', manual:'待人工核对',
} as const;
const tiers = {activity:'可报活动', bare:'仅裸跑', renegotiating:'重新报价中', abandoned:'已放弃', manual:'待人工核对'};
const actions = {accept:'申请调整更新申报价格', requote:'重新调整报价', abandon:'放弃调整报价'};
type Classification = keyof typeof labels;
type FollowUp = 'pending' | 'done';
type Scope = {mall_id:string; skc_id:string};
type Sku = {
  sku_id:string; spec:string; site:string; adjustCount:number|null; platformCents:number|null;
  originalCents:number|null; bareCents:number|null; activityLineCents:number|null; enteredPriceCents:number|null;
  selectedAction:keyof typeof actions|null; tier:keyof typeof tiers; reason:string; warning:string;
  captured_at?:string; capture_kind?:'manual_sync'|'submit_click';
};
type Review = Scope & {
  title:string; preset_name:string; category:string; capture_kind:'manual_sync'|'submit_click';
  captured_at:string; rows:Sku[]; follow_up:FollowUp;
};
type Product = {
  key:string; title:string; mall_id:string; spu_id:string; classification:Classification; partial_passed:boolean;
  passed_sku_count:number; sku_count:number; captured_at:string; follow_up:FollowUp; records:Review[];
};
type SaveScope = 'shop'|'shared';
type PriceRule = {floor:string; activity_price?:string; target_daily?:string};
type ExtraActivityTier = {name:string; activity_price:string; floor:string};
type PresetConfig = {
  category?:string; discount_rate?:string; size_prices:Record<string,PriceRule>;
  category_match?:{keywords:string[]; platform_category_ids:string[]};
  extra_activity_tiers?:ExtraActivityTier[];
};
type Preset = {name:string; scope:SaveScope|'global'; updated:string; config:PresetConfig; has_shared_base?:boolean};
type SavedPreset = {preset_name:string; scope:SaveScope; preset_updated:string; config:PresetConfig};
type ReviewState = {
  mall_id:string; groups:Product[]; counts:Record<Classification,number>; active_preset:string;
  shops:{mall_id:string; name:string}[]; price_presets:Preset[]; shared_presets?:Preset[]; observed_categories?:string[];
};
type DraftRule = {spec:string; floor:string; activity:string};
type Draft = {
  source:Preset|null; name:string; category:string; rate:string; scope:SaveScope;
  keywords:string; categoryIds:string[]; mode:'specific'|'uniform'; rules:DraftRule[]; uniformRule:DraftRule;
  extraTiers:ExtraActivityTier[];
};

const UNIFORM_SPEC = '全部规格';
const MAX_EXTRA_TIERS = 10;
const blankRule = (spec = ''):DraftRule => ({spec, floor:'', activity:''});
const keywordsOf = (value:string) => [...new Set([...value.matchAll(/(?:^|[,，、\r\n])\s*(?:"((?:[^"]|"")*)"(?=\s*(?:[,，、\r\n]|$))|([^,，、\r\n]+))/g)]
  .map(([,quoted,plain]) => (quoted === undefined ? plain : quoted.replace(/""/g,'"')).trim()).filter(Boolean))];
const keywordsText = (words:string[]) => words.map(word => /["，、,\r\n]/.test(word) ? '"' + word.replace(/"/g,'""') + '"' : word).join(', ');
const money = (cents:number|null) => cents == null ? '—' : '¥' + centsText(cents);
const timestamp = (at:string) => new Date(at).toLocaleString('zh-CN', {timeZone:'Asia/Shanghai',hour12:false});
const collected = (source:Review['capture_kind']) => source === 'submit_click' ? '已点击提交，待平台确认' : '弹窗已同步，待核对提交';
const finalPrice = (sku:Sku) => sku.selectedAction === 'accept' ? sku.platformCents :
  sku.selectedAction === 'requote' ? sku.enteredPriceCents : null;

async function api<T>(endpoint:string, signal?:AbortSignal, body?:unknown):Promise<T> {
  const response = await fetch('/api/price-review/' + endpoint, body ? {
    method:'POST', headers:{'Content-Type':'application/json','X-Workbench':'local'}, body:JSON.stringify(body),
  } : {signal, cache:'no-store'});
  const data = await response.json() as T & {ok?:boolean; error?:string};
  if (!response.ok || !data.ok) throw Error(data.error || '核价数据请求失败');
  return data;
}

function exportCsv(products:Product[]) {
  const headers = ['店铺ID','SPU','SKC','SKU','商品标题','商品分类','类目','预设','规格','站点','改价次数',
    '原申报价','平台价','希望出单价','活动线','实际操作','最终报价','SKU档位','记录状态','跟进状态','核价时间','核对说明'];
  const rows = products.flatMap(product => product.records.flatMap(record => record.rows.map(sku => [
    product.mall_id, product.spu_id, record.skc_id, sku.sku_id, product.title, labels[product.classification],
    record.category, record.preset_name, sku.spec, sku.site, sku.adjustCount, centsText(sku.originalCents),
    centsText(sku.platformCents), centsText(sku.bareCents), centsText(sku.activityLineCents),
    sku.selectedAction ? actions[sku.selectedAction] : '', centsText(finalPrice(sku)), tiers[sku.tier],
    collected(sku.capture_kind || record.capture_kind), record.follow_up === 'done' ? '已处理' : '待处理',
    timestamp(sku.captured_at || record.captured_at), sku.reason || sku.warning,
  ])));
  const escape = (value:unknown) => {
    const text = String(value ?? '');
    const safe = /^[\s\uFEFF]*[=+@-]|^[\t\r\n]/.test(text) ? "'" + text : text;
    return '"' + safe.replace(/"/g, '""') + '"';
  };
  const url = URL.createObjectURL(new Blob(['\uFEFF', [headers,...rows].map(row => row.map(escape).join(',')).join('\r\n')],
    {type:'text/csv;charset=utf-8'}));
  const link = document.createElement('a');
  link.href = url;
  link.download = '上新核价分类.csv';
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export default function PriceReview({preferredMall = ''}:{preferredMall?:string}) {
  return <PriceReviewScope key={preferredMall} preferredMall={preferredMall}/>;
}

function PriceReviewScope({preferredMall}:{preferredMall:string}) {
  const [mall,setMall] = useState(preferredMall);
  const [data,setData] = useState<ReviewState|null>(null);
  const [version,setVersion] = useState(0);
  const [loading,setLoading] = useState(true);
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState('');
  const [message,setMessage] = useState('');
  const [category,setCategory] = useState('');
  const [classification,setClassification] = useState<Classification|''>('');
  const [followUp,setFollowUp] = useState<FollowUp|''>('');
  const [search,setSearch] = useState('');
  const [recordsOpen,setRecordsOpen] = useState(false);
  const refresh = () => setVersion(previous => previous + 1);
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError('');
    api<ReviewState>('state' + (mall ? '?mall_id=' + encodeURIComponent(mall) : ''), controller.signal)
      .then(value => {if (!controller.signal.aborted) setData(value);})
      .catch((error:Error) => {if (!controller.signal.aborted) setError(error.message);})
      .finally(() => {if (!controller.signal.aborted) setLoading(false);});
    return () => controller.abort();
  }, [mall, version]);
  const scoped = data?.mall_id === mall ? data : null;
  const groups = scoped?.groups || [];
  const presetFilters = new Map(groups.flatMap(product => product.records).map(record => [
    JSON.stringify([record.category,record.preset_name]),
    [record.category && record.category !== record.preset_name ? record.category : '', record.preset_name].filter(Boolean).join(' · '),
  ]));
  const query = parseBatchSearchQuery(search);
  const results = groups.filter(product => (!classification || product.classification === classification) &&
    (!followUp || product.follow_up === followUp) &&
    (!category || product.records.some(record => JSON.stringify([record.category,record.preset_name]) === category)) &&
    matchesBatchSearch(query,[product.title,product.spu_id,...product.records.flatMap(record => [
      record.skc_id,record.title,record.category,record.preset_name,
      ...record.rows.flatMap(sku => [sku.sku_id,sku.spec,sku.site]),
    ])]));
  const batch = useBatchSelection(results, JSON.stringify([mall,classification,followUp,category,query]), product => product.key);

  async function changeRecord(record:Review, remove = false) {
    if (remove && !window.confirm('删除工作台中的 SKC ' + record.skc_id + ' 核价记录？')) return;
    setBusy(true);
    setError('');
    setMessage('');
    try {
      await api(remove ? 'delete' : 'follow-up', undefined, {
        mall_id:record.mall_id, skc_id:record.skc_id, follow_up:record.follow_up === 'done' ? 'pending' : 'done',
      });
      const status = remove ? '已删除这条本地核价记录。' : '已更新跟进状态。';
      setMessage(status);
      mingyueToast({title: status, tone: 'jade', seal: '价'});
      refresh();
    } catch (error) {
      setError((error as Error).message);
    } finally {
      setBusy(false);
    }
  }

  function switchMall(value:string) {
    setMall(value);
    setCategory('');
    setMessage('');
  }

  function chooseClassification(next: Classification | '') {
    if (next === classification) return;
    setClassification(next);
    mingyueToast({title: next ? labels[next] : '全部核价记录', tone: 'celadon', seal: '价'});
  }

  const summary = [
    [labels.activity_eligible,scoped?.counts.activity_eligible || 0],
    [labels.bare_only,scoped?.counts.bare_only || 0],
    ['混合档',scoped?.counts.mixed || 0],
    ['博弈中与已放弃',(scoped?.counts.renegotiating || 0) + (scoped?.counts.abandoned || 0)],
  ] as const;

  return <>
    {scoped ? <PresetEditor key={mall} mall={mall} preferredMall={preferredMall} data={scoped} busyMall={busy}
      onSwitchMall={switchMall} onSave={refresh}/> :
      <section className="panel">
        <div className="sectionhead">
          <div><h2>核价价格预设管理</h2><p>全店通用模板可在任意店铺使用，同名时优先使用本店覆盖。</p></div>
        </div>
        <p className="panelnote">正在读取价格预设…</p>
      </section>}

    <section className="panel" aria-label="上新核价汇总">
      <div className="sectionhead">
        <div><h2>核价档位汇总</h2><p>同店按 SPU 汇总，缺少 SPU 时按 SKC 展示。档位依据弹窗实际选择和价格计算。</p></div>
        <div className="buttons">
          <a href="https://agentseller.temu.com/newon/product-select" target="_blank" rel="noreferrer">打开 Temu 核价页 ↗</a>
          <Button variant="outline" disabled={loading || busy} onClick={refresh}>{loading ? '读取中…' : '刷新'}</Button>
        </div>
      </div>
      <div className="metricgrid">{summary.map(([label,count]) => <div key={label}>
        {loading && !scoped ? <strong>—</strong> : <MingyueNumber as="strong" value={count} />}
        <span>{label} SPU</span>
      </div>)}</div>
      {error && <p className="banner danger" role="alert">{error}</p>}
      {message && <p className="banner success" role="status">{message}</p>}
    </section>

    <section className="panel" aria-label="核价记录">
      <div className="sectionhead">
        <div>
          <h2>核价记录</h2>
          <p>{recordsOpen ? '支持按档位、类目与跟进状态筛选，并批量复制 SPU / SKC / SKU 或导出 CSV。' : '默认收起，需要核对历史核价明细、复制编号或导出 CSV 时点击右侧展开。'}</p>
        </div>
        <div className="buttons">
          <span className="tag">{loading && !scoped ? '读取中' : results.length + ' 款'}</span>
          <Button type="button" variant="outline" aria-expanded={recordsOpen}
            onClick={() => setRecordsOpen(open => !open)}>{recordsOpen ? '收起核价记录' : '展开核价记录'}</Button>
        </div>
      </div>
      {recordsOpen && <>
        <div className="buttons price-review-filters" aria-label="核价分类筛选">
          <Button aria-pressed={!classification} variant={classification ? 'outline' : 'default'} onClick={() => chooseClassification('')}>全部</Button>
          {(Object.entries(labels) as [Classification,string][]).map(([key,label]) =>
            <Button key={key} aria-pressed={classification === key} variant={classification === key ? 'default' : 'outline'}
              onClick={() => chooseClassification(key)}>{label}（{scoped?.counts[key] || 0}）</Button>)}
        </div>
        <div className="formgrid">
          <label className="field"><span>类目预设</span><select value={category} onChange={event => setCategory(event.target.value)}>
            <option value="">全部类目预设</option>{[...presetFilters].map(([key,label]) => <option key={key} value={key}>{label}</option>)}
          </select></label>
          <label className="field"><span>跟进状态</span><select value={followUp} onChange={event => setFollowUp(event.target.value as FollowUp|'')}>
            <option value="">全部跟进状态</option><option value="pending">待处理</option><option value="done">已处理</option>
          </select></label>
          <label className="field"><span>搜索核价记录</span><input value={search} onChange={event => setSearch(event.target.value)} placeholder={batchSearchPlaceholder} onPaste={event => handleBatchSearchPaste(event, search, setSearch)}/></label>{batchSearchHint(query) && <small className="panelnote" role="status">{batchSearchHint(query)}</small>}
        </div>
        <BatchSelectionTools selection={batch} total={results.length} label="上新核价"
          copyFields={[
            {label:'SPU',value:product => product.spu_id}, {label:'SKC',value:product => product.records.map(record => record.skc_id)},
            {label:'SKU',value:product => product.records.flatMap(record => record.rows.map(sku => sku.sku_id))},
          ]} columns={[
            {label:'商品',value:product => product.title}, {label:'SPU',value:product => product.spu_id},
            {label:'SKC',value:product => product.records.map(record => record.skc_id).join('；')},
            {label:'SKU',value:product => product.records.flatMap(record => record.rows.map(sku => sku.sku_id)).filter(Boolean).join('；')},
            {label:'核价分类',value:product => labels[product.classification]},
          ]}/>
        <div className="buttons"><Button variant="outline" disabled={!batch.selectedRows.length}
          onClick={() => exportCsv(batch.selectedRows)}>导出所选 CSV</Button></div>
        {!results.length ? <>
          <p className="panelnote">{loading ? '正在读取核价记录…' : '当前筛选下暂无核价记录。'}</p>
          {loading && !scoped && <div className="price-review-skeleton">
            {[0, 1, 2].map(row => <MingyueSkeleton key={row} />)}
          </div>}
        </> :
          <div className="tablewrap"><table className="price-review-table"><thead><tr>
            <th>选择</th><th>商品 / 核价分类</th><th>SKC 与 SKU 明细</th>
          </tr></thead><tbody>{batch.visibleRows.map(product => <tr key={product.key} data-batch-selected={batch.isSelected(product)}>
            <td><input type="checkbox" className="batch-row-check" aria-label={'选择商品 ' + (product.spu_id || product.records[0].skc_id)}
              checked={batch.isSelected(product)} onChange={event => batch.toggle(product,event.target.checked)}/></td>
            <td>
              <strong>{product.title || '商品标题待补全'}</strong>
              <small>{data?.shops.find(shop => shop.mall_id === product.mall_id)?.name || product.mall_id}</small>
              <small>SPU {product.spu_id || '待补全'}</small>
              <span className={'tag' + (product.classification === 'activity_eligible' ? '' : ' amber')}>{labels[product.classification]}</span>
              {product.partial_passed && <small>部分通过 · {product.passed_sku_count}/{product.sku_count} 个 SKU</small>}
              <small>{timestamp(product.captured_at)}</small>
            </td>
            <td>{product.records.map(record => <details key={record.skc_id} open={product.records.length === 1}>
              <summary>SKC {record.skc_id} · {record.preset_name} · {record.rows.length} 个 SKU</summary>
              <p className="panelnote">{collected(record.capture_kind)} · {timestamp(record.captured_at)} · {record.follow_up === 'done' ? '已处理' : '待处理'}</p>
              {record.rows.map((sku,index) => <div key={sku.sku_id + ':' + sku.site + ':' + index} style={{marginBlock:8}}>
                <strong>{sku.spec || '规格待确认'}</strong> · {sku.site || '站点待确认'} · SKU {sku.sku_id || '待补全'} · <span className="tag">{tiers[sku.tier]}</span>
                <small>原申报 {money(sku.originalCents)} · 平台价 {money(sku.platformCents)} · 最终报价 {money(finalPrice(sku))} · 改价 {sku.adjustCount ?? '待核对'} 次</small>
                <small>{sku.selectedAction ? actions[sku.selectedAction] : '尚未确认操作'} · 希望出单价 {money(sku.bareCents)} · 活动线 {money(sku.activityLineCents)}</small>
                {sku.captured_at && sku.captured_at !== record.captured_at &&
                  <small>{collected(sku.capture_kind || record.capture_kind)} · {timestamp(sku.captured_at)}</small>}
                {(sku.reason || sku.warning) && <small>{sku.reason || sku.warning}</small>}
              </div>)}
              <div className="buttons">
                <Button variant="outline" disabled={busy} onClick={() => changeRecord(record)}>{record.follow_up === 'done' ? '恢复待处理' : '标记已处理'}</Button>
                <Button variant="ghost" disabled={busy} onClick={() => changeRecord(record,true)}>删除记录</Button>
              </div>
            </details>)}</td>
          </tr>)}</tbody></table></div>}
      </>}
    </section>

    <section className="panel">
      <h2>核价策略速查</h2>
      <ul>
        <li>自动按类目选择预设。本店同名覆盖优先。全规格统一价需要类目、标题或货号命中。</li>
        <li>平台价达到活动价格时接受，归入可报名活动档。达到裸跑价格但低于活动价格时接受，归入仅裸跑档。</li>
        <li>平台价低于裸跑价格时，第 1 轮参考原申报价减 ¥5.00，第 2 轮参考活动价格加 ¥1.00，第 3 轮参考裸跑价格加 ¥1.00。改价达到 4 次时放弃调整报价。</li>
        <li>自动还价须达到裸跑价格、高于平台价且低于原申报价。未填写活动价格的旧规则继续按活动折扣计算。</li>
      </ul>
    </section>
  </>;
}

type BuiltInPreset = {
  name:string; label:string; keywords:string[]; sizePrices:Record<string,{floor:string; activity_price:string}>;
  extra_activity_tiers:ExtraActivityTier[];
};
const builtInPresets:BuiltInPreset[] = [
  {
    name:'T恤', label:'预填 T恤（全规格 30 / 18）', keywords:['男装T恤','女装T恤','T恤','短袖T恤','t-shirt','tshirt','tee'],
    sizePrices:{[UNIFORM_SPEC]:{activity_price:'30.00',floor:'18.00'}},
    extra_activity_tiers:[{name:'利润期',activity_price:'26.00',floor:'22.00'}],
  },
  {
    name:'毛毯', label:'预填 毛毯（107/80 · 98/74 · 75/56）', keywords:['小盖毯、午休毯','毛毯','盖毯','午休毯','法兰绒毯','blanket'],
    extra_activity_tiers:[],
    sizePrices:{
      '60×80in':{activity_price:'107.00',floor:'80.00'},
      '50×60in':{activity_price:'98.00',floor:'74.00'},
      '40×50in':{activity_price:'75.00',floor:'56.00'},
    },
  },
  {
    name:'地垫', label:'预填 地垫（4 尺寸参考）', keywords:['门口地垫','地垫','门垫','户外地毯','doormat'],
    extra_activity_tiers:[],
    sizePrices:{
      '60×40cm':{activity_price:'38.00',floor:'28.00'},
      '80×50cm':{activity_price:'67.00',floor:'50.00'},
      '90×60cm':{activity_price:'94.00',floor:'70.00'},
      '120×45cm':{activity_price:'96.00',floor:'72.00'},
    },
  },
];

function fromPreset(mall:string, preset?:Preset):Draft {
  const config = preset?.config;
  const rules = Object.entries(config?.size_prices || {}).map(([spec,rule]) => ({
    spec, floor:rule.floor, activity:rule.activity_price || '',
  }));
  const specific = rules.filter(rule => rule.spec !== UNIFORM_SPEC && rule.spec !== '*');
  const uniform = rules.find(rule => rule.spec === UNIFORM_SPEC || rule.spec === '*');
  return {
    source:preset || null, name:preset?.name || '', category:config?.category || '', rate:config?.discount_rate || '0.75',
    scope:mall && preset?.scope !== 'shared' ? 'shop' : 'shared', keywords:keywordsText(config?.category_match?.keywords || []),
    categoryIds:config?.category_match?.platform_category_ids || [], mode:uniform && !specific.length ? 'uniform' : 'specific',
    rules:specific.length ? specific : [blankRule()], uniformRule:uniform ? {...uniform,spec:UNIFORM_SPEC} : blankRule(UNIFORM_SPEC),
    extraTiers:config?.extra_activity_tiers || [],
  };
}

function builtInConfig(template:BuiltInPreset):PresetConfig {
  const rules = Object.entries(template.sizePrices).map(([spec,rule]) => [spec,{...rule,target_daily:rule.activity_price}]);
  return {category:template.name,discount_rate:'0.75',
    extra_activity_tiers:template.extra_activity_tiers,
    category_match:{keywords:template.keywords,platform_category_ids:[]},size_prices:Object.fromEntries(rules)};
}

const optionKey = (preset:Preset) => JSON.stringify([preset.scope,preset.name]);
const presetSuffix = (preset:Preset) => preset.scope === 'shared' ? '（全店通用）' :
  preset.scope === 'global' ? '（旧全局预设）' : preset.has_shared_base ? '（本店覆盖）' : '（本店）';

function effectiveLine(rule:DraftRule, rate:string) {
  const bare = priceCents(rule.floor);
  if (!bare) return null;
  if (!rule.activity.trim()) return activityLineCents(bare,rate);
  const explicit = priceCents(rule.activity);
  return explicit !== null && explicit >= bare ? explicit : null;
}

function roundPreview(bare:number|null, line:number|null, original:number|null) {
  if (!bare || !line) return ['—','—','—'];
  const candidate = (values:number[]) => {
    const price = values.find(value => Number.isSafeInteger(value) && (original === null || value < original));
    return price == null ? '需人工核对' : money(price);
  };
  const bounds = [bare + 100,bare];
  const first = original === null ? '原价 − ¥5.00' :
    candidate([...(original - 500 >= bare + 100 ? [original - 500] : []), ...bounds]);
  return [first,candidate([line + 100,line,...bounds]),candidate(bounds)];
}

function PresetEditor({mall,preferredMall,data,busyMall,onSwitchMall,onSave}:{
  mall:string; preferredMall:string; data:ReviewState; busyMall:boolean; onSwitchMall:(value:string)=>void; onSave:()=>void;
}) {
  const [draft,setDraft] = useState(() => fromPreset(mall,data.price_presets.find(preset => preset.name === data.active_preset)));
  const [reference,setReference] = useState('');
  const [result,setResult] = useState({text:'', success:false});
  const [busy,setBusy] = useState(false);
  const original = priceCents(reference);
  const presets = [...new Map([...data.price_presets,...(data.shared_presets || [])]
    .map(preset => [optionKey(preset),preset])).values()];
  const source = draft.source;
  const liveSource = presets.find(preset => source && optionKey(preset) === optionKey(source)) || source;
  const removable = liveSource && (liveSource.scope === 'shared' || mall && liveSource.scope === 'shop');
  const removeLabel = liveSource?.has_shared_base ? '移除本店覆盖（恢复使用通用模板）' : '删除该预设';
  const quickSave = builtInPresets.slice(0,2).filter(template =>
    !presets.some(preset => preset.scope === 'shared' && preset.name === template.name));

  function load(preset?:Preset) {
    setDraft(fromPreset(mall,preset));
    setResult({text:'',success:false});
  }

  function prefill(template:BuiltInPreset) {
    const existing = presets.find(preset => preset.scope === draft.scope && preset.name === template.name);
    const prefilled = fromPreset(mall,{name:template.name,scope:draft.scope,updated:'',config:builtInConfig(template)});
    setDraft({...prefilled,source:existing || null,categoryIds:existing?.config.category_match?.platform_category_ids || []});
    setResult({text:'',success:false});
  }

  function editRule(index:number, field:keyof DraftRule, value:string) {
    setDraft(old => ({...old,rules:old.rules.map((rule,position) => position === index ? {...rule,[field]:value} : rule)}));
  }

  function editExtraTier(index:number, field:keyof ExtraActivityTier, value:string) {
    setDraft(old => ({...old,extraTiers:old.extraTiers.map((tier,position) =>
      position === index ? {...tier,[field]:value} : tier)}));
  }

  function toggleKeyword(keyword:string) {
    setDraft(old => {
      const words = keywordsOf(old.keywords);
      return {...old,keywords:keywordsText(words.includes(keyword) ? words.filter(word => word !== keyword) : [...words,keyword])};
    });
  }

  function saveRequest(scope:SaveScope, name:string, config:PresetConfig, updated:string|null) {
    return api<SavedPreset>('preset',undefined,{
      mall_id:scope === 'shop' ? mall : '', scope, preset_name:name, preset_updated:updated, config,
    });
  }

  async function save(event:React.FormEvent) {
    event.preventDefault();
    setResult({text:'',success:false});
    setBusy(true);
    try {
      if (!discountUnits(draft.rate)) throw Error('活动折扣须大于 0.10 且不超过 0.99，最多四位小数。');
      const name = draft.name.trim();
      const target = presets.find(preset => preset.scope === draft.scope && preset.name === name);
      if (target && (!source || optionKey(source) !== optionKey(target)))
        throw Error('该名称在所选保存范围已存在，请先载入对应预设。');
      const sourcePrices = source?.config.size_prices || {};
      const prices:Record<string,PriceRule> = Object.create(null);
      const editingUniform = draft.mode === 'uniform';
      const rows = editingUniform ? [draft.uniformRule] : draft.rules;
      for (const rule of rows) {
        const spec = rule.spec.trim();
        const bare = priceCents(rule.floor);
        const explicit = !!rule.activity.trim();
        const line = effectiveLine(rule,draft.rate);
        if (!spec || !bare) throw Error('请填写有效规格和正数裸跑价格，金额最多两位小数。');
        if ((explicit && line === null) || (editingUniform && !explicit && !sourcePrices[UNIFORM_SPEC] && !sourcePrices['*']))
          throw Error('活动价格须为正数、精确到分，且不能低于裸跑价格。');
        if (line === null) throw Error('按折扣计算的活动价格超出有效范围。');
        if (prices[spec]) throw Error('规格重复：' + spec);
        const saved = sourcePrices[spec] || (editingUniform ? sourcePrices['*'] : undefined);
        const activity = centsText(line);
        const savedTarget = saved?.target_daily;
        const targetPrice = explicit ? (!editingUniform && priceCents(saved?.activity_price) === line && savedTarget ?
          savedTarget : activity) : savedTarget;
        prices[spec] = {floor:centsText(bare), ...(explicit ? {activity_price:activity} : {}),
          ...(targetPrice ? {target_daily:targetPrice} : {})};
      }
      // A loaded mixed legacy preset may contain a fallback rule alongside specific prices.
      const sourceHasSpecific = Object.keys(sourcePrices).some(spec => spec !== UNIFORM_SPEC && spec !== '*');
      if (!editingUniform && sourceHasSpecific && !prices[UNIFORM_SPEC] && !prices['*']) {
        const fallback = sourcePrices[UNIFORM_SPEC] || sourcePrices['*'];
        if (fallback) prices[UNIFORM_SPEC] = fallback;
      }
      const inherited = draft.scope === 'shop' && !target ? data.price_presets.find(preset => preset.name === name) : undefined;
      const updated = source?.name === name && (source.scope === draft.scope || inherited?.scope === source.scope) ?
        source.updated : inherited?.scope === 'global' ? inherited.updated : null;
      const extraTiers = draft.extraTiers.map(tier => {
        const floor = priceCents(tier.floor);
        const activity = priceCents(tier.activity_price);
        if (!tier.name.trim() || !floor || !activity || activity < floor)
          throw Error('请填写档位名称和正数金额，活动申报价须精确到分且不低于活动底线价。');
        return {name:tier.name.trim(),floor:centsText(floor),activity_price:centsText(activity)};
      });
      const saved = await saveRequest(draft.scope,name,{
        category:draft.category.trim() || name, discount_rate:draft.rate, size_prices:prices,
        category_match:{keywords:keywordsOf(draft.keywords),platform_category_ids:draft.categoryIds},
        extra_activity_tiers:extraTiers,
      },updated);
      const next = {name:saved.preset_name, scope:saved.scope, updated:saved.preset_updated, config:saved.config};
      setDraft(old => ({...old,source:next,name:next.name,extraTiers:saved.config.extra_activity_tiers || []}));
      setResult({text:saved.scope === 'shared' ? '全店通用模板已保存。' : '本店价格预设已保存并生效。',success:true});
      onSave();
    } catch (error) {
      setResult({text:(error as Error).message,success:false});
    } finally {
      setBusy(false);
    }
  }

  async function saveBuiltIns() {
    setBusy(true);
    setResult({text:'',success:false});
    const saved:string[] = [];
    try {
      for (const template of quickSave) {
        await saveRequest('shared',template.name,builtInConfig(template),null);
        saved.push(template.name);
      }
      setResult({text:'已保存全店通用模板 ' + saved.join('、') + '。',success:true});
    } catch (error) {
      const prefix = saved.length ? '已保存 ' + saved.join('、') + '。' : '';
      setResult({text:prefix + (error as Error).message,success:false});
    } finally {
      onSave();
      setBusy(false);
    }
  }

  async function remove() {
    if (!liveSource || !removable || !window.confirm('确认' + removeLabel + '「' + liveSource.name + '」？')) return;
    setBusy(true);
    setResult({text:'',success:false});
    try {
      await api('preset/delete',undefined,{
        scope:liveSource.scope, mall_id:liveSource.scope === 'shop' ? mall : '', preset_name:liveSource.name,
      });
      const fallback = liveSource.has_shared_base ? presets.find(preset =>
        preset.name === liveSource.name && preset.scope === 'shared') : undefined;
      setDraft(fromPreset(mall,fallback));
      setResult({text:fallback ? '已移除本店覆盖，恢复使用全店通用模板。' : '已删除预设。',success:true});
      onSave();
    } catch (error) {
      setResult({text:(error as Error).message,success:false});
    } finally {
      setBusy(false);
    }
  }

  const uniformLine = effectiveLine(draft.uniformRule,draft.rate);
  const uniformRounds = roundPreview(priceCents(draft.uniformRule.floor),uniformLine,original);

  return <section className="panel">
    <div className="sectionhead">
      <div><h2>核价价格预设管理</h2><p>全店通用模板可在任意店铺使用，同名时优先使用本店覆盖。</p></div>
      {mall && <span className="tag">当前预设 {data.active_preset || '未设置'}</span>}
    </div>
    <form onSubmit={save}>
      <fieldset disabled={busy} style={{border:0,padding:0,margin:0,minWidth:0}}>
        <div className="buttons">
          {builtInPresets.map(template => <Button key={template.name} type="button" variant="outline"
            onClick={() => prefill(template)}>{template.label}</Button>)}
          {!!quickSave.length && <Button type="button" variant="secondary" onClick={saveBuiltIns}>
            一键保存 T恤＋毛毯 为全店通用模板
          </Button>}
        </div>
        <div className="formgrid" style={{gridTemplateColumns:'repeat(auto-fit, minmax(220px, 1fr))'}}>
          {!preferredMall && <label className="field"><span>店铺</span><select aria-label="店铺" value={mall} disabled={busy || busyMall}
            onChange={event => onSwitchMall(event.target.value)}>
            <option value="">全部店铺</option>{data.shops.map(shop => <option key={shop.mall_id} value={shop.mall_id}>{shop.name}</option>)}
          </select></label>}
          <label className="field"><span>载入已有预设</span><select aria-label="载入已有预设" value={source ? optionKey(source) : ''}
            onChange={event => load(presets.find(preset => optionKey(preset) === event.target.value))}>
            <option value="">新建预设</option>{presets.map(preset => <option key={optionKey(preset)} value={optionKey(preset)}>
              {preset.name}{presetSuffix(preset)}
            </option>)}
          </select></label>
          <label className="field"><span>保存范围</span><select aria-label="保存范围" value={draft.scope}
            onChange={event => setDraft({...draft,scope:event.target.value as SaveScope})}>
            <option value="shared">保存为全店通用模板（所有店铺共享）</option>
            {mall && <option value="shop">仅保存为当前店铺覆盖</option>}
          </select></label>
          <label className="field"><span>预设名称</span><input required maxLength={60} value={draft.name}
            onChange={event => setDraft({...draft,name:event.target.value})}/></label>
          <label className="field"><span>商品类目</span><input maxLength={60} value={draft.category} placeholder="留空时使用预设名称"
            onChange={event => setDraft({...draft,category:event.target.value})}/></label>
          <label className="field"><span>活动折扣</span><input required inputMode="decimal" value={draft.rate}
            onChange={event => setDraft({...draft,rate:event.target.value})} placeholder="0.75"/></label>
          <label className="field"><span>参考原申报价（可选）</span><input inputMode="decimal" value={reference}
            onChange={event => setReference(event.target.value)} placeholder="输入后预览托底策略"/></label>
          <label className="field"><span>自动匹配类目关键词</span><textarea rows={2} value={draft.keywords}
            onChange={event => setDraft({...draft,keywords:event.target.value})} placeholder="男装T恤, T恤, t-shirt"/></label>
          <label className="field"><span>定价方式</span><select aria-label="定价方式" value={draft.mode}
            onChange={event => setDraft({...draft,mode:event.target.value as Draft['mode']})}>
            <option value="specific">按规格分价（如毛毯/地垫）</option>
            <option value="uniform">全规格统一价（如T恤，不区分尺码颜色）</option>
          </select></label>
        </div>
        {!!data.observed_categories?.length && <div>
          <p className="panelnote">{mall ? '本店已采集类目快选' : '已采集类目快选'}</p>
          <div className="buttons" aria-label="已采集类目快选">
            {data.observed_categories.map(keyword => <Button key={keyword} type="button" variant="outline"
              aria-pressed={keywordsOf(draft.keywords).includes(keyword)} style={{borderRadius:'999px'}}
              onClick={() => toggleKeyword(keyword)}>{keyword}</Button>)}
          </div>
        </div>}
        {draft.mode === 'uniform' ? <>
          <div className="formgrid">
            <label className="field"><span>活动价格（元）</span><input inputMode="decimal" value={draft.uniformRule.activity}
              onChange={event => setDraft({...draft,uniformRule:{...draft.uniformRule,activity:event.target.value}})}/></label>
            <label className="field"><span>裸跑价格（元）</span><input required inputMode="decimal" value={draft.uniformRule.floor}
              onChange={event => setDraft({...draft,uniformRule:{...draft.uniformRule,floor:event.target.value}})}/></label>
          </div>
          <p className="panelnote" aria-label="全规格还价预演">生效活动线 {money(uniformLine)}
            {' · '}{uniformRounds.map((value,index) => '第 ' + (index + 1) + ' 轮 ' + value).join(' · ')}</p>
        </> : <div className="tablewrap"><table className="activity-rule-table"><thead><tr>
          <th>规格</th><th>活动价格</th><th>裸跑价格</th><th>生效活动线</th><th>第 1 轮</th><th>第 2 轮</th><th>第 3 轮</th><th>操作</th>
        </tr></thead><tbody>{draft.rules.map((rule,index) => {
          const line = effectiveLine(rule,draft.rate);
          const rounds = roundPreview(priceCents(rule.floor),line,original);
          return <tr key={index}>
            <td><input required aria-label={'核价规格 ' + (index + 1)} value={rule.spec}
              onChange={event => editRule(index,'spec',event.target.value)} placeholder="如 60×80in"/></td>
            <td><input aria-label={'活动价格 ' + (index + 1)} inputMode="decimal" value={rule.activity}
              onChange={event => editRule(index,'activity',event.target.value)}/></td>
            <td><input required aria-label={'裸跑价格 ' + (index + 1)} inputMode="decimal" value={rule.floor}
              onChange={event => editRule(index,'floor',event.target.value)}/></td>
            <td>{money(line)}</td>{rounds.map((value,round) => <td key={round}>{value}</td>)}
            <td><Button type="button" variant="ghost" disabled={draft.rules.length === 1}
              onClick={() => setDraft({...draft,rules:draft.rules.filter((_,position) => index !== position)})}>移除</Button></td>
          </tr>;
        })}</tbody></table></div>}
        <p className="panelnote">还价预演按平台价低于裸跑价格计算。旧预设的活动价格留空时，按活动折扣向上取整到分。</p>
        <section aria-labelledby="extra-activity-tiers-title" className="extra-activity-tiers">
          <h3 id="extra-activity-tiers-title">附加活动档（可选 · 后期利润期监控，如 T恤 26 / 22）</h3>
          {draft.extraTiers.map((tier,index) => <div className="formgrid extra-activity-tier-row" key={index}>
            <label className="field"><span>档位名称</span><input required maxLength={30}
              aria-label={'档位名称 ' + (index + 1)} value={tier.name}
              onChange={event => editExtraTier(index,'name',event.target.value)}/></label>
            <label className="field"><span>活动申报价（元）</span><input required inputMode="decimal"
              aria-label={'活动申报价 ' + (index + 1)} value={tier.activity_price}
              onChange={event => editExtraTier(index,'activity_price',event.target.value)}/></label>
            <label className="field"><span>活动底线价（元）</span><input required inputMode="decimal"
              aria-label={'活动底线价 ' + (index + 1)} value={tier.floor}
              onChange={event => editExtraTier(index,'floor',event.target.value)}/></label>
            <Button type="button" variant="ghost" aria-label={'移除附加活动档 ' + (index + 1)}
              onClick={() => setDraft(old => ({...old,extraTiers:old.extraTiers.filter((_,position) => position !== index)}))}>移除</Button>
          </div>)}
          <Button type="button" variant="outline" disabled={draft.extraTiers.length >= MAX_EXTRA_TIERS}
            onClick={() => setDraft(old => ({...old,extraTiers:[...old.extraTiers,{name:'',activity_price:'',floor:''}]}))}>添加附加活动档</Button>
        </section>
        <div className="buttons">
          <Button type="button" variant="outline" onClick={() => load()}>新建空白预设</Button>
          {draft.mode === 'specific' && <Button type="button" variant="outline" disabled={draft.rules.length >= 100}
            onClick={() => setDraft({...draft,rules:[...draft.rules,blankRule()]})}>添加规格</Button>}
          <Button type="submit">{busy ? '正在处理…' : '保存并生效'}</Button>
          {removable && <Button type="button" variant="outline" onClick={remove}>{removeLabel}</Button>}
        </div>
        {result.text && <p className={'banner ' + (result.success ? 'success' : 'danger')} role={result.success ? 'status' : 'alert'}>{result.text}</p>}
      </fieldset>
    </form>
  </section>;
}
