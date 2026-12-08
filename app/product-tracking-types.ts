export type TrackingTagMode = 'auto' | 'force_hot' | 'watch' | 'exclude_hot';
export type TrackingStage = 'new' | 'no_orders' | 'cold_start' | 'growing' | 'hot' | 'declining';
type Price = number | null;

export interface TrackingMark {
  tag_mode: TrackingTagMode;
  custom_label: string;
  note: string;
  pinned: boolean;
  updated_at: string;
}

export interface TrackingSettings {
  new_product_days: number;
  hot_avg7d_orders: number;
  hot_peak_day_orders: number;
  decline_drop_pct: number;
  decline_min_baseline: number;
  low_stock_threshold: number;
}

export interface TrackingSku {
  skuId: string;
  skcId: string;
  skuCode: string | null;
  specification: string | null;
  declaredPrice: Price;
  availableStock: number | null;
  stockSource: string | null;
  activeRemainingStock: number | null;
  skuSiteJoined?: boolean | null;
  skuSiteReviewState?: 'approved' | 'rejected' | 'other' | '';
  skuSiteReviewLabel?: string;
}

export interface TrackingProduct {
  spuId: string;
  title: string | null;
  images: string[] | null;
  skcIds: string[] | null;
  skuIds?: string[];
  skuCodes?: string[];
  skus?: TrackingSku[];
  firstTrafficAttentionDate?: string | null;
  categoryName: string | null;
  matchedPresetName: string | null;
  platformCategoryName: string | null;
  saleStatus: string | null;
  saleStatusLabel: string | null;
  siteJoinDate: string | null;
  productCreatedDate: string | null;
  productAgeDate: string | null;
  productAgeSource: string | null;
  productAgeDays: number | null;
  minDeclaredPrice: Price;
  maxDeclaredPrice: Price;
  minAvailableStock: number | null;
  totalAvailableStock: number | null;
  hasLowStock: boolean | null;
  hasLowActivityStock: boolean | null;
  stockThreshold: number | null;
  activityStatus: string | null;
  activityStatusLabel: string | null;
  acceleratorStatus: string | null;
  acceleratorStatusLabel: string | null;
  trafficAttentionStatus: string | null;
  trafficAttentionLabel: string | null;
  isHot: boolean;
  autoHot: boolean;
  isNew: boolean;
  hotSource: 'manual' | 'auto' | 'excluded' | '';
  trackingStage: TrackingStage;
  trackingStageLabel: string;
  mark: TrackingMark;
  decline: {complete: boolean; recentAvg: number | null; baselineAvg: number | null; dropPct: number | null; warning: boolean};
  todayOrders: number;
  yesterdayOrders: number;
  orders3d: number;
  orders7d: number;
  units7d: number;
  gmv7d?: number;
  totalOrders: number;
  totalUnits: number;
  totalGmv?: number;
  rangeOrders?: number;
  rangeUnits?: number;
  rangeGmv?: number;
  rangePricedOrders?: number;
  rangeAvgOrderPrice?: Price;
  peakDayOrders: number;
  peakOrderDate: string | null;
  firstOrderDate: string | null;
  latestOrderDate: string | null;
  latestOrderPrice: Price;
  avgOrderPrice7d: Price;
  avgOrderPrice30d: Price;
  sparkline?: {date: string; orders: number; units: number; avgPrice: Price; impressions: number | null}[];
}

export interface StorePriceDay {
  date: string;
  orderCount: number | null;
  unitCount: number | null;
  totalAmount: Price;
  avgOrderPrice: Price;
  minOrderPrice: Price;
  maxOrderPrice: Price;
  activeSpuCount: number | null;
  observedOrderCount: number | null;
  unpricedOrderCount: number | null;
  adsSalesAmount: Price;
  adsOrderCount: number | null;
  adsAvgOrderPrice: Price;
}

export interface StorePriceSummary {
  todayAvgOrderPrice: Price;
  yesterdayAvgOrderPrice: Price;
  changeAmount: Price;
  changePct: number | null;
  avgOrderPrice7d: Price;
  avgOrderPrice30d: Price;
  orderStartDate: string | null;
  orderEndDate: string | null;
  orderRecordCount: number;
  pricedOrderCount: number;
  adsTodayAvgOrderPrice: Price;
  adsYesterdayAvgOrderPrice: Price;
  adsChangeAmount: Price;
  adsChangePct: number | null;
  adsAvgOrderPrice7d: Price;
  adsAvgOrderPrice30d: Price;
  adsLatestDate: string | null;
  adsRecordCount: number;
  latestDate: string | null;
}

export interface TrackingOverview {
  success: boolean;
  mallId: string;
  generatedAt: string;
  settings: TrackingSettings;
  stageCounts: Partial<Record<TrackingStage, number>>;
  declineWindowCoverage: {verifiedDays: number; requiredDays: number; ready: boolean};
  storePriceSummary: StorePriceSummary;
  storeDailyPriceSeries: StorePriceDay[];
  dateRange?: {
    startDate: string;
    endDate: string;
    days: number;
    isDefault: boolean;
    availableStartDate: string | null;
    availableEndDate: string | null;
    totalOrders: number;
    totalUnits: number;
    totalGmv: number;
  };
  products: TrackingProduct[];
}
