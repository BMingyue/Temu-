'use client';

import {useEffect, useState} from 'react';
import './category-filter.css';

export type CategoryFilterMode = 'include' | 'exclude';
export type CategoryFilter = {mode: CategoryFilterMode; values: string[]};
export const allCategories: CategoryFilter = {mode: 'include', values: []};

export function matchesCategory(filter: CategoryFilter, category: string) {
  if (!filter.values.length) return true;
  const selected = filter.values.includes(category);
  return filter.mode === 'include' ? selected : !selected;
}

export function toggleCategory(filter: CategoryFilter, value: string): CategoryFilter {
  if (!value) return allCategories;
  const values = filter.values.includes(value)
    ? filter.values.filter(item => item !== value)
    : [...filter.values, value];
  return values.length ? {...filter, values} : allCategories;
}

export function quickExcludeCategory(filter: CategoryFilter, value: string): CategoryFilter {
  if (!value) return allCategories;
  return filter.mode === 'exclude' ? toggleCategory(filter, value) : {mode: 'exclude', values: [value]};
}

export function setCategoryMode(filter: CategoryFilter, mode: CategoryFilterMode): CategoryFilter {
  return filter.mode === mode ? filter : {...filter, mode};
}

export function pruneCategoryFilter(filter: CategoryFilter, validValues: readonly string[]): CategoryFilter {
  if (!filter.values.length) return filter;
  const valid = new Set(validValues);
  const values = filter.values.filter(value => valid.has(value));
  if (values.length === filter.values.length) return filter;
  return values.length ? {...filter, values} : allCategories;
}

export function useCategoryFilter(validValues: readonly string[]) {
  const [filter, setFilter] = useState(allCategories);
  const active = pruneCategoryFilter(filter, validValues);
  // Apply pruning immediately and forget removed values even if they reappear later.
  useEffect(() => {
    if (filter !== active) setFilter(active);
  }, [filter, active]);
  return [active, setFilter] as const;
}

type CategoryControlProps = {
  label: string;
  filter: CategoryFilter;
  onChange: (next: CategoryFilter) => void;
};

function CategoryModes({label, filter, onChange, compact}: CategoryControlProps & {compact?: boolean}) {
  return <span className="category-modes">
    {(['include', 'exclude'] as const).map(mode => {
      const action = mode === 'include' ? '仅看' : '排除';
      return <button type="button" key={mode} aria-pressed={filter.mode === mode}
        aria-label={compact ? action + label : undefined}
        onClick={() => onChange(setCategoryMode(filter, mode))}>
        {action}{!compact && '所选'}
      </button>;
    })}
  </span>;
}

type CategoryOption = {value: string; label: string; count?: number};

export function PatrolCategoryFilters({label, filter, options, onChange}: CategoryControlProps & {
  options: CategoryOption[];
}) {
  if (!options.length) return null;
  const excluding = filter.mode === 'exclude';
  const count = filter.values.length;
  return <div className="patrol-category-filter" role="group" aria-label={label + '类目筛选'} data-mode={filter.mode}>
    <CategoryModes label={label} filter={filter} onChange={onChange}/>
    <span className="category-summary" role="status">
      {count ? (excluding ? '已排除 ' : '仅看 ') + count + ' 类' : excluding ? '点击下方类目即可排除' : '可多选'}
    </span>
    <div className="category-choices">
      {options.map(option => {
        const {value, label, count} = option;
        const selected = value ? filter.values.includes(value) : !filter.values.length;
        const excluded = !!value && selected && excluding;
        return <span key={value} className="category-pill" data-state={excluded ? 'excluded' : selected ? 'included' : undefined}>
          <button type="button" className="category-choice" aria-pressed={selected}
            onClick={() => onChange(toggleCategory(filter, value))}>{label}（{count}）</button>
          {value && <button type="button" className="category-cross"
            aria-label={(excluded ? '取消排除 ' : '排除 ') + label}
            title={(excluded ? '取消排除 ' : '一步排除 ') + label}
            onClick={() => onChange(quickExcludeCategory(filter, value))}>×</button>}
        </span>;
      })}
    </div>
  </div>;
}

export function CategorySelect({label, filter, onChange, width, title, options, allLabel}: CategoryControlProps & {
  width?: number;
  title?: string;
  options: CategoryOption[];
  allLabel: string;
}) {
  const excluding = filter.mode === 'exclude';
  const selected = new Set(filter.values);
  const names = new Map(options.map(option => [option.value, option.label]));
  const prompt = selected.size ? label + ' · ' + selected.size + ' 类' : '排除' + label + '…';
  return <div className="category-select" role="group" aria-label={label + '条件'} data-mode={filter.mode}>
    <CategoryModes label={label} filter={filter} onChange={onChange} compact/>
    <select aria-label={label + '筛选'} style={{width}} title={title ?? '可多选，再选一次即可移除'}
      value={selected.size > 0 || excluding ? prompt : ''}
      onChange={event => onChange(toggleCategory(filter, event.target.value))}>
      <option value="">{allLabel}</option>
      {(selected.size > 0 || excluding) && <option disabled value={prompt}>{prompt}</option>}
      {options.map(({value, label, count}) => <option key={value} value={value}>
        {selected.has(value) && '✓ '}{label}{count != null && '（' + count + '）'}
      </option>)}
    </select>
    {selected.size > 0 && <div className="category-tags">
      <span>{excluding ? '已排除' : '仅看'}</span>
      {filter.values.map(value => {
        const name = names.get(value) ?? value;
        return <button type="button" key={value} className="category-tag" aria-label={'移除 ' + name}
          title={name} onClick={() => onChange(toggleCategory(filter, value))}>
          <span>{name}</span><span aria-hidden="true">×</span>
        </button>;
      })}
      <button type="button" className="category-clear" onClick={() => onChange(allCategories)}>清空</button>
    </div>}
  </div>;
}
