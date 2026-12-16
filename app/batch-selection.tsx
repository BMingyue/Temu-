'use client';
import {useEffect, useLayoutEffect, useRef, useState} from 'react';
import {Check} from 'lucide-react';
import {Button} from '@/components/ui/button';
import {mingyueToast} from './mingyue-motion';
import {playMingyueSound} from './mingyue-sound';
import './batch-selection.css';

export type BatchColumn<T> = {label: string; value: (row: T) => unknown};
export type BatchCopyField<T> = {label: string; value: (row: T) => unknown};
export function batchCellText(value: unknown):string {
  if(value == null) return '';
  if(typeof value === 'string') return value;
  if(typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint' || typeof value === 'symbol') return String(value);
  return JSON.stringify(value) || '';
}
const cellText=batchCellText;
const pageSizes = [20, 50, 100, 200, 0];

// Keep selections local to the exact shop, filter and row identities. A changed
// scope is invalid immediately, before an effect can run after the render.
export function useBatchSelection<T>(rows: T[], scope: string, keyOf: (row: T) => string, options?: {defaultPageSize?: number}) {
  const token = JSON.stringify([scope, rows.map(keyOf)]);
  const defaultPageSize = options?.defaultPageSize ?? 50;
  const [saved, setState] = useState({token, keys: new Set<string>(), only: false, page: 1,
    pageSize: pageSizes.includes(defaultPageSize) ? defaultPageSize : 50});
  const state = saved.token === token ? saved : {...saved, token, keys: new Set<string>(), only: false, page: 1};
  if (state !== saved) setState(state);
  const {keys, only: onlySelected, pageSize} = state;
  const selectedRows = rows.filter(row => keys.has(keyOf(row)));
  const allVisibleRows = onlySelected ? selectedRows : rows;
  const totalVisible = allVisibleRows.length;
  const pageCount = pageSize > 0 ? Math.max(1, Math.ceil(totalVisible / pageSize)) : 1;
  const currentPage = Math.min(Math.max(1, state.page), pageCount);
  const pageStart = totalVisible ? (currentPage - 1) * pageSize + 1 : 0;
  const pageEnd = pageSize > 0 ? Math.min(currentPage * pageSize, totalVisible) : totalVisible;
  const pageRows = pageSize > 0 ? allVisibleRows.slice((currentPage - 1) * pageSize, pageEnd) : allVisibleRows;
  const update = (next: Set<string>, only = onlySelected, page = currentPage) =>
    setState({...state, keys: next, only: next.size > 0 && only, page});
  return {
    scope: token, selectedRows, selectedKeys: keys, onlySelected,
    visibleRows: pageRows, allVisibleRows, pageRows, page: currentPage, pageSize, pageCount, totalVisible, pageStart, pageEnd,
    setPage: (next: number) => {
      if (Number.isFinite(next)) setState({...state, page: Math.min(Math.max(1, Math.trunc(next)), pageCount)});
    },
    setPageSize: (size: number) => {
      if (pageSizes.includes(size)) setState({...state, pageSize: size, page: 1});
    },
    isSelected: (row: T) => keys.has(keyOf(row)),
    toggle: (row: T, checked: boolean) => {const next = new Set(keys); if (checked) next.add(keyOf(row)); else next.delete(keyOf(row)); update(next);},
    selectAll: () => update(new Set(rows.map(keyOf))),
    invertSelection: () => {
      const next = new Set<string>();
      for (const row of rows) {
        const key = keyOf(row);
        if (!keys.has(key)) next.add(key);
      }
      update(next, onlySelected, 1);
    },
    selectCurrentPage: () => update(new Set(pageRows.map(keyOf))),
    clear: () => update(new Set(), false),
    toggleView: () => update(keys, !onlySelected, 1),
  };
}
export type BatchSelection<T> = ReturnType<typeof useBatchSelection<T>>;

type ToolsProps<T> = {
  selection: BatchSelection<T>; total: number; label: string;
  copyFields: BatchCopyField<T>[]; columns: BatchColumn<T>[];
};
export function BatchSelectionTools<T>(props:ToolsProps<T>){
  return <BatchSelectionToolsContent key={props.selection.scope} {...props}/>;
}
function fieldValues<T>(rows: T[], field: BatchCopyField<T>) {
  return [...new Set(rows.flatMap(row => {
    const value = field.value(row);
    return (Array.isArray(value) ? value : [value]).map(item => cellText(item).trim());
  }).filter(value => value && value !== '-' && value !== '—'))];
}

function BatchSelectionToolsContent<T>({selection, total, label, copyFields, columns}:ToolsProps<T>) {
  const [message, setMessage] = useState('');
  const [preview, setPreview] = useState<{field?: string; page?: {number: number; rows: T[]}} | null>(null);
  const [copied, setCopied] = useState<{key: string; page?: number; size: number}>();
  const copyTimer = useRef<number>(undefined);
  const mounted = useRef(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const jump = useRef<HTMLInputElement>(null);
  const count = selection.selectedRows.length;
  const {page, pageCount, pageSize, pageRows, totalVisible} = selection;
  const previewRows = preview?.page?.rows ?? selection.selectedRows;
  const validPreview = preview !== null && previewRows.length > 0;
  const previewField = copyFields.find(field => field.label === preview?.field) ?? copyFields[0];
  const pagedPreview = preview?.page;
  const firstOption = Math.max(2, Math.min(page - 98, pageCount - 198));
  const pageOptions = pageCount <= 200
    ? Array.from({length: pageCount}, (_, index) => index + 1)
    : [1, ...Array.from({length: 198}, (_, index) => firstOption + index), pageCount];
  useEffect(() => {
    if (validPreview) dialog.current?.showModal(); else dialog.current?.close();
  }, [validPreview]);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      window.clearTimeout(copyTimer.current);
    };
  }, []);
  async function copy(key: string, text: string, description: string, fallback: NonNullable<typeof preview>) {
    try {
      if (!navigator.clipboard?.writeText) throw Error('当前浏览器不支持自动复制');
      await navigator.clipboard.writeText(text);
      if (!mounted.current) return;
      setMessage('已复制' + description + '。');
      setCopied({key, page: fallback.page?.number, size: pageSize});
      window.clearTimeout(copyTimer.current);
      copyTimer.current = window.setTimeout(() => setCopied(undefined), 1600);
      mingyueToast({title:'已复制' + description, tone:'jade', seal:'复'});
      playMingyueSound('jade');
    } catch {
      if (!mounted.current) return;
      setPreview(fallback);
      setMessage('自动复制未成功，可在清单中选中编号后按 Ctrl+C。');
    }
  }
  const tableCell=(value:unknown)=>{const text=cellText(value).replace(/[\t\r\n]+/g,' ');return /^[=+@-]/.test(text)?"'"+text:text;};
  function copyTable() {
    if (!preview) return;
    const tableText = [
      columns.map(column => column.label).join('\t'),
      ...previewRows.map(row => columns.map(column => tableCell(column.value(row))).join('\t')),
    ].join('\n');
    copy('__table__', tableText, pagedPreview ? '本页表格，可粘贴到 Excel' : '所选表格，可粘贴到 Excel', preview);
  }
  function jumpToPage() {
    if (jump.current?.reportValidity()) selection.setPage(jump.current.valueAsNumber);
  }
  return <fieldset className="batch-selection" aria-label={label + '批量选择'}>
    <div className="batch-selection-actions">
      <strong>已选 {count} / {total} 条</strong>
      <Button variant="outline" disabled={!total} onClick={selection.selectAll}>全选当前筛选（{total}）</Button>
      <Button variant="outline" disabled={!total} onClick={selection.invertSelection}
        title="反转当前筛选下所有页的勾选状态">反选当前筛选</Button>
      <Button variant="outline" disabled={!count} onClick={selection.clear}>清空选择</Button>
      {copyFields.map(field => {
        const values = fieldValues(selection.selectedRows, field);
        const isCopied = copied?.key === field.label;
        return <Button key={field.label} variant="outline" disabled={!count || !values.length}
          data-copied={isCopied ? 'true' : undefined}
          onClick={() => copy(field.label, values.join('\n'), ' ' + values.length + ' 个 ' + field.label + '，每行一个，已去重', {field: field.label})}>
          {isCopied && <Check size={14} className="batch-copy-check" aria-hidden="true" />}复制所选 {field.label}
        </Button>;
      })}
      <Button variant="outline" disabled={!count} onClick={() => setPreview({})}>查看所选（{count}）</Button>
      <Button variant={selection.onlySelected ? 'default' : 'outline'} disabled={!count} onClick={selection.toggleView}>{selection.onlySelected ? '显示全部筛选结果' : '仅看所选'}</Button>
    </div>
    {total > 0 && <div className="batch-pagination-bar">
      <select aria-label={label + '每页条数'} value={pageSize} onChange={event => selection.setPageSize(Number(event.target.value))}>
        {pageSizes.map(size => <option key={size} value={size}>{size ? size + ' 条/页' : '全部（不分页）'}</option>)}
      </select>
      <Button variant="outline" size="sm" disabled={page <= 1} onClick={() => selection.setPage(page - 1)}>上一页</Button>
      <select aria-label={label + '页码筛选'} value={page} onChange={event => selection.setPage(Number(event.target.value))}>
        {pageOptions.map(number => {
          const start = pageSize ? (number - 1) * pageSize + 1 : 1;
          const end = pageSize ? Math.min(number * pageSize, totalVisible) : totalVisible;
          return <option key={number} value={number}>{`第 ${number} / ${pageCount} 页（${start}–${end}）`}</option>;
        })}
      </select>
      <Button variant="outline" size="sm" disabled={page >= pageCount} onClick={() => selection.setPage(page + 1)}>下一页</Button>
      {pageCount > 200 && <>
        <input key={page} ref={jump} type="number" min={1} max={pageCount} required defaultValue={page} aria-label={label + '跳转页码'}
          onKeyDown={event => {if (event.key === 'Enter') {event.preventDefault(); jumpToPage();}}}/>
        <Button variant="outline" size="sm" onClick={jumpToPage}>跳转</Button>
      </>}
      {pageCount > 1 && <Button variant="outline" size="sm" disabled={!pageRows.length} onClick={selection.selectCurrentPage}>只选本页（{pageRows.length}）</Button>}
      {copyFields.map(field => {
        const values = fieldValues(pageRows, field);
        const key = 'page:' + field.label;
        const isCopied = copied?.key === key && copied.page === page && copied.size === pageSize;
        return <Button key={key} variant="outline" size="sm" disabled={!values.length} data-copied={isCopied ? 'true' : undefined}
          onClick={() => copy(key, values.join('\n'), `第 ${page} 页的 ${values.length} 个 ${field.label}，每行一个，已去重`, {field: field.label, page: {number: page, rows: pageRows}})}>
          {isCopied && <Check size={14} className="batch-copy-check" aria-hidden="true" />}复制本页 {field.label}（{values.length}）
        </Button>;
      })}
    </div>}
    {message && <output className="batch-selection-note">{message}</output>}
    <dialog ref={dialog} className="batch-selection-dialog" aria-label={label + '所选清单'} onCancel={() => setPreview(null)} onClose={() => setPreview(null)}>
      {validPreview && <>
        <div className="sectionhead"><h2>{label} · {pagedPreview ? `第 ${pagedPreview.number} 页 · ${previewRows.length} 条` : `已选 ${count} 条`}</h2><Button autoFocus variant="outline" onClick={() => setPreview(null)}>关闭</Button></div>
        <div className="batch-selection-actions"><Button data-copied={copied?.key === '__table__' ? 'true' : undefined}
          onClick={copyTable}>
          {copied?.key === '__table__' && <Check size={14} className="batch-copy-check" aria-hidden="true" />}{pagedPreview ? '复制本页表格' : '复制所选表格'}
        </Button></div>
        <div className="tablewrap batch-selection-preview"><table><thead><tr>{columns.map(column => <th key={column.label}>{column.label}</th>)}</tr></thead><tbody>{previewRows.map((row, index) => <tr key={index}>{columns.map(column => <td key={column.label}>{cellText(column.value(row)) || '—'}</td>)}</tr>)}</tbody></table></div>
        {copyFields.length > 1 && <div className="batch-selection-actions">
          {copyFields.map(field => <Button key={field.label} variant={field === previewField ? 'default' : 'outline'} size="sm"
            aria-pressed={field === previewField} onClick={() => setPreview({...preview, field: field.label})}>{field.label}</Button>)}
        </div>}
        <label className="field"><span>{pagedPreview ? '本页编号' : '所选编号'}（可手动复制，每行一个）</span><textarea aria-label={label + '所选编号'} readOnly rows={5} value={previewField ? fieldValues(previewRows, previewField).join('\n') : ''} onFocus={event => event.target.select()}/></label>
      </>}
    </dialog>
  </fieldset>;
}
