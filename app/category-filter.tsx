'use client';

import type {ReactNode} from 'react';
import {CircleMinus} from 'lucide-react';
import './category-filter.css';

export type CategoryFilter = {value: string; exclude: boolean};
export const allCategories: CategoryFilter = {value: '', exclude: false};

export function chooseCategory(filter: CategoryFilter, value: string) {
  return value ? {...filter, value} : allCategories;
}

export function matchesCategory(filter: CategoryFilter, category: string) {
  if (!filter.value) return true;
  return filter.exclude ? category !== filter.value : category === filter.value;
}

type CategoryControlProps = {
  label: string;
  filter: CategoryFilter;
  onChange: (next: CategoryFilter) => void;
};

export function ExcludeCategory({label, filter, onChange}: CategoryControlProps) {
  return <button type="button" className="site-join-chip category-exclude"
    aria-label={'排除' + label} aria-pressed={filter.exclude} disabled={!filter.value}
    title={!filter.value ? '请先选择一个类目' : filter.exclude ? '恢复为仅看所选类目' : '隐藏所选类目，保留其他商品'}
    onClick={() => onChange({...filter, exclude: !filter.exclude})}>
    <CircleMinus size={14} aria-hidden="true"/>
    {filter.exclude ? '已排除' : '排除'}
  </button>;
}

export function CategorySelect({label, filter, onChange, width, title, children}: CategoryControlProps & {
  width?: number; title?: string; children: ReactNode;
}) {
  return <div className="category-select" data-excluding={filter.exclude}>
    <select aria-label={label + '筛选'} style={{width, maxWidth:'100%'}} title={title}
      value={filter.value} onChange={event => onChange(chooseCategory(filter, event.target.value))}>
      {children}
    </select>
    <ExcludeCategory label={label} filter={filter} onChange={onChange}/>
  </div>;
}
