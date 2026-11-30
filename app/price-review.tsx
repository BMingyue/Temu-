'use client';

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
type Preset = {
  name:string; scope:'shop'|'global'; updated:string;
  config:{category?:string; discount_rate?:string; size_prices:Record<string,{floor:string; target_daily?:string}>};
};
type ReviewState = {
  mall_id:string; groups:Product[]; counts:Record<Classification,number>; active_preset:string;
  shops:{mall_id:string; name:string}[]; price_presets:Preset[];
};
type Draft = {
  source:string; name:string; category:string; rate:string;
  rules:{spec:string; floor:string}[];
};

const emptyDraft = ():Draft => ({source:'', name:'', category:'', rate:'0.75', rules:[{spec:'',floor:''}]});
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
  const query = search.trim().toLowerCase();
  const results = groups.filter(product => (!classification || product.classification === classification) &&
    (!followUp || product.follow_up === followUp) &&
    (!category || product.records.some(record => JSON.stringify([record.category,record.preset_name]) === category)) &&
    (!query || [product.title,product.spu_id,...product.records.flatMap(record => [
      record.skc_id, ...record.rows.flatMap(sku => [sku.sku_id,sku.spec,sku.site]),
    ])].some(value => value.toLowerCase().includes(query))));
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

    <section className="panel">
      <div className="sectionhead"><h2>核价记录</h2><span className="tag">{results.length} 款</span></div>
      <div className="buttons price-review-filters" aria-label="核价分类筛选">
        <Button aria-pressed={!classification} variant={classification ? 'outline' : 'default'} onClick={() => chooseClassification('')}>全部</Button>
        {(Object.entries(labels) as [Classification,string][]).map(([key,label]) =>
          <Button key={key} aria-pressed={classification === key} variant={classification === key ? 'default' : 'outline'}
            onClick={() => chooseClassification(key)}>{label}（{scoped?.counts[key] || 0}）</Button>)}
      </div>
      <div className="formgrid">
        {!preferredMall && <label className="field"><span>店铺</span><select value={mall} disabled={busy} onChange={event => switchMall(event.target.value)}>
          <option value="">全部店铺</option>{data?.shops.map(shop => <option key={shop.mall_id} value={shop.mall_id}>{shop.name}</option>)}
        </select></label>}
        <label className="field"><span>类目预设</span><select value={category} onChange={event => setCategory(event.target.value)}>
          <option value="">全部类目预设</option>{[...presetFilters].map(([key,label]) => <option key={key} value={key}>{label}</option>)}
        </select></label>
        <label className="field"><span>跟进状态</span><select value={followUp} onChange={event => setFollowUp(event.target.value as FollowUp|'')}>
          <option value="">全部跟进状态</option><option value="pending">待处理</option><option value="done">已处理</option>
        </select></label>
        <label className="field"><span>搜索核价记录</span><input value={search} onChange={event => setSearch(event.target.value)} placeholder="标题、SPU、SKC、SKU 或规格"/></label>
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
    </section>

    {scoped && mall ? <PresetEditor key={mall} mall={mall} data={scoped} onSave={refresh}/> :
      <section className="panel"><h2>核价价格预设管理</h2><p className="panelnote">{mall ? '正在读取店铺预设…' : '选择单个店铺后可编辑价格预设。'}</p></section>}
    <section className="panel">
      <h2>核价策略速查</h2>
      <ul>
        <li>平台价达到严格活动线时接受该报价，归入可报名活动档。</li>
        <li>平台价达到希望出单价但低于活动线时直接接受，归入仅裸跑档。</li>
        <li>平台价低于希望出单价时，第 1 轮参考原申报价减 ¥5.00，第 2 轮参考活动线加 ¥1.00，第 3 轮参考裸跑价加 ¥1.00。第 4 次起放弃调整报价。</li>
        <li>自动还价须达到希望出单价、高于平台价且低于原申报价。托底仍无法满足时，转人工核对。</li>
      </ul>
    </section>
  </>;
}

function fromPreset(preset?:Preset):Draft {
  if (!preset) return emptyDraft();
  return {
    source:preset.name, name:preset.name, category:preset.config.category || '', rate:preset.config.discount_rate || '0.75',
    rules:Object.entries(preset.config.size_prices).map(([spec,rule]) => ({spec,floor:rule.floor})),
  };
}

function PresetEditor({mall,data,onSave}:{mall:string; data:ReviewState; onSave:()=>void}) {
  const [draft,setDraft] = useState(() => fromPreset(data.price_presets.find(preset => preset.name === data.active_preset)));
  const [reference,setReference] = useState('');
  const [result,setResult] = useState({text:'', success:false});
  const [busy,setBusy] = useState(false);
  const [baseline,setBaseline] = useState<string|null>(() =>
    data.price_presets.find(preset => preset.name === data.active_preset)?.updated || null);
  const original = priceCents(reference);
  const source = data.price_presets.find(preset => preset.name === draft.source);
  function load(name:string) {
    const preset = data.price_presets.find(preset => preset.name === name);
    setDraft(fromPreset(preset));
    setBaseline(preset?.updated || null);
    setResult({text:'',success:false});
  }
  function editRule(index:number, field:'spec'|'floor', value:string) {
    setDraft(old => ({...old,rules:old.rules.map((rule,position) => position === index ? {...rule,[field]:value} : rule)}));
  }
  async function save(event:React.FormEvent) {
    event.preventDefault();
    setResult({text:'',success:false});
    setBusy(true);
    try {
      if (!discountUnits(draft.rate)) throw Error('活动折扣须大于 0.10 且不超过 0.99，最多四位小数。');
      const name = draft.name.trim();
      if (draft.source !== name && data.price_presets.some(preset => preset.name === name))
        throw Error('该名称已存在，请先从预设列表载入再编辑。');
      const prices:Record<string,{floor:string; target_daily?:string}> = Object.create(null);
      for (const rule of draft.rules) {
        const spec = rule.spec.trim();
        const bare = priceCents(rule.floor);
        const line = activityLineCents(bare,draft.rate);
        if (!spec || !bare || !line) throw Error('请填写有效规格和正数希望出单价，金额最多两位小数。');
        if (prices[spec]) throw Error('规格重复：' + spec);
        const savedTarget = source?.config.size_prices[spec]?.target_daily;
        prices[spec] = {floor:centsText(bare), ...(savedTarget ? {target_daily:savedTarget} : {})};
      }
      const saved = await api<{active_preset:string; preset_updated:string}>('preset',undefined,{
        mall_id:mall, preset_name:name, preset_updated:draft.source === name ? baseline : null,
        config:{category:draft.category.trim() || name, discount_rate:draft.rate, size_prices:prices},
      });
      setDraft(old => ({...old,source:saved.active_preset,name:saved.active_preset}));
      setBaseline(saved.preset_updated);
      setResult({text:'价格预设已保存，并成为当前店铺的使用预设。',success:true});
      onSave();
    } catch (error) {
      setResult({text:(error as Error).message,success:false});
    } finally {
      setBusy(false);
    }
  }

  return <section className="panel">
    <div className="sectionhead"><div><h2>核价价格预设管理</h2><p>与活动作业、发起调价共用店铺预设。保存时会保留达标的活动标价，并将低于活动线的活动标价提高到活动线。</p></div>
      <span className="tag">当前预设 {data.active_preset || '未设置'}</span></div>
    <form onSubmit={save}>
      <fieldset disabled={busy} style={{border:0,padding:0,margin:0,minWidth:0}}>
        <div className="formgrid">
          <label className="field"><span>载入已有预设</span><select value={draft.source} onChange={event => load(event.target.value)}>
            <option value="">新建预设</option>{data.price_presets.map(preset => <option key={preset.name} value={preset.name}>
              {preset.name}{preset.scope === 'global' ? '（旧全局预设）' : ''}
            </option>)}
          </select></label>
          <label className="field"><span>预设名称</span><input required maxLength={60} value={draft.name} onChange={event => setDraft({...draft,name:event.target.value})}/></label>
          <label className="field"><span>商品类目</span><input maxLength={60} value={draft.category} placeholder="留空时使用预设名称" onChange={event => setDraft({...draft,category:event.target.value})}/></label>
          <label className="field"><span>活动折扣</span><input required inputMode="decimal" value={draft.rate} onChange={event => setDraft({...draft,rate:event.target.value})} placeholder="0.75"/></label>
          <label className="field"><span>参考原申报价（可选）</span><input inputMode="decimal" value={reference} onChange={event => setReference(event.target.value)} placeholder="输入后预览托底策略"/></label>
        </div>
        <div className="tablewrap"><table className="activity-rule-table"><thead><tr>
          <th>规格</th><th>希望出单价</th><th>严格活动线</th><th>第 1 轮</th><th>第 2 轮</th><th>第 3 轮</th><th>操作</th>
        </tr></thead><tbody>{draft.rules.map((rule,index) => {
          const bare = priceCents(rule.floor);
          const line = activityLineCents(bare,draft.rate);
          const round = (values:number[]) => {
            const price = values.find(value => Number.isSafeInteger(value) && (original === null || value < original));
            return price == null ? '需人工核对' : money(price);
          };
          const bounds = bare && line ? [bare + 100,bare] : [];
          const first = bare && line && original !== null ?
            round([...(original - 500 >= bare + 100 ? [original - 500] : []), ...bounds]) : '原价 − ¥5.00';
          return <tr key={index}>
            <td><input required aria-label={`核价规格 ${index+1}`} value={rule.spec} onChange={event => editRule(index,'spec',event.target.value)} placeholder="如 60.21×39.86cm"/></td>
            <td><input required aria-label={`希望出单价 ${index+1}`} inputMode="decimal" value={rule.floor} onChange={event => editRule(index,'floor',event.target.value)}/></td>
            <td>{money(line)}</td><td>{first}</td><td>{line === null ? '—' : round([line + 100,line,...bounds])}</td><td>{line === null ? '—' : round(bounds)}</td>
            <td><Button type="button" variant="ghost" disabled={draft.rules.length === 1}
              onClick={() => setDraft({...draft,rules:draft.rules.filter((_,position) => index !== position)})}>移除</Button></td>
          </tr>;
        })}</tbody></table></div>
        <p className="panelnote">还价预演按平台价低于希望出单价计算。活动线精确向上取整到分。</p>
        <div className="buttons">
          <Button type="button" variant="outline" onClick={() => load('')}>新建空白预设</Button>
          <Button type="button" variant="outline" disabled={draft.rules.length >= 100}
            onClick={() => setDraft({...draft,rules:[...draft.rules,{spec:'',floor:''}]})}>添加规格</Button>
          <Button type="submit">{busy ? '正在保存…' : '保存并生效'}</Button>
        </div>
        {result.text && <p className={'banner ' + (result.success ? 'success' : 'danger')} role={result.success ? 'status' : 'alert'}>{result.text}</p>}
      </fieldset>
    </form>
  </section>;
}
