import type {ClipboardEvent} from 'react';

type SearchField = string | number | null | undefined;
type ParsedQuery =
  | {mode: 'empty' | 'single'; raw: string; tokens: string[]}
  | {mode: 'batch'; raw: string; tokens: string[]; rawTokens: number};

const separators = /\r\n|\n|[\t,，、;；|]/;
const isCode = (value: string) => /^[a-z0-9][a-z0-9._-]{2,}$/i.test(value) && /\d/.test(value);
export const batchSearchPlaceholder = '批量 SPU / SKC / SKU（空格、换行或逗号）';

export function parseBatchSearchQuery(raw: string): ParsedQuery {
  raw = raw.trim();
  if (!raw) return {mode: 'empty', raw: '', tokens: []};

  const explicitTokens = raw.split(separators).map(token => token.trim()).filter(Boolean);
  const spaceTokens = raw.split(/\s+/);
  const tokens = explicitTokens.length >= 2 ? explicitTokens
    : !separators.test(raw) && spaceTokens.every(isCode) ? spaceTokens : [];
  if (tokens.length >= 2) {
    return {mode: 'batch', raw, tokens: [...new Set(tokens.map(token => token.toLowerCase()))], rawTokens: tokens.length};
  }
  return {mode: 'single', raw, tokens: [raw.toLowerCase()]};
}

export function matchesBatchSearch(query: string | ParsedQuery, fields: readonly SearchField[]): boolean {
  const parsed = typeof query === 'string' ? parseBatchSearchQuery(query) : query;
  if (parsed.mode === 'empty') return true;
  return fields.some(field => {
    if (field == null || field === '') return false;
    const text = String(field).toLowerCase();
    return parsed.tokens.some(token => text.includes(token));
  });
}

export function handleBatchSearchPaste(
  event: ClipboardEvent<HTMLInputElement>, currentValue: string, setValue: (value: string) => void,
) {
  const text = event.clipboardData.getData('text/plain');
  if (!/[\r\n\t]/.test(text)) return;
  event.preventDefault();
  const {selectionStart, selectionEnd} = event.currentTarget;
  const start = selectionStart ?? currentValue.length;
  const end = selectionEnd ?? start;
  setValue(currentValue.slice(0, start) + text.replace(/[ \r\n\t]*[\r\n\t][ \r\n\t]*/g, ' ') + currentValue.slice(end));
}

export function batchSearchHint(query: string | ParsedQuery): string {
  const parsed = typeof query === 'string' ? parseBatchSearchQuery(query) : query;
  return parsed.mode === 'batch' ? `已识别 ${parsed.tokens.length} 个批量编码` : '';
}

export function skuSearchFields(product: {
  skuId?: SearchField; skuCode?: SearchField; skuIds?: SearchField[] | null; skuCodes?: SearchField[] | null;
  skus?: readonly {skuId?: SearchField; skuCode?: SearchField; specification?: SearchField}[] | null;
}): SearchField[] {
  return [product.skuId, product.skuCode, ...(product.skuIds || []), ...(product.skuCodes || []),
    ...(product.skus || []).flatMap(sku => [sku.skuId, sku.skuCode, sku.specification])];
}
