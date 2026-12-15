export type SectionId = 'patrol' | 'maintenance' | 'launch';
export const sections = [
  {id: 'patrol', title: '巡店', detail: '查预警 · 追单品 · 看数据', first: 'patrol'},
  {id: 'maintenance', title: '维护', detail: '商品状态 · 采集 · 资质', first: 'product-status'},
  {id: 'launch', title: '上新', detail: '上新工作台 · 生图画布', first: 'images'},
] as const;
export const tools = [
  {id:'patrol', title:'巡店预警', section:'patrol'},
  {id:'product-tracking', title:'单品追踪', section:'patrol'},
  {id:'analysis', title:'数据分析', section:'patrol'},
  {id:'product-status', title:'商品状态', section:'maintenance'},
  {id:'product-sync', title:'采集状态', section:'maintenance'},
  {id:'qualification', title:'商品资质与合规', section:'maintenance'},
  {id:'traffic-accelerator', title:'流量加速器', section:'maintenance', extra:true},
  {id:'features', title:'运营辅助', section:'maintenance', extra:true},
  {id:'delisting', title:'商品批量下架', section:'maintenance', extra:true},
  {id:'collector', title:'采集任务中心', section:'maintenance', extra:true},
  {id:'filetools', title:'长文件名迁移', section:'maintenance', extra:true},
  {id:'more', title:'辅助与设置', section:'maintenance', extra:true},
  {id:'images', title:'上新工作台', section:'launch'},
  {id:'image-stamp', title:'固定角标打标', section:'launch'},
  {id:'price-review', title:'上新核价分类', section:'launch'},
  {id:'traffic', title:'历史页面快照', section:'maintenance', extra:true},
  {id:'overview', title:'CSV 经营复盘', section:'maintenance', extra:true},
  {id:'catalog', title:'历史商品目录', section:'maintenance', extra:true},
  {id:'data', title:'数据中心', section:'maintenance', extra:true},
  {id:'reviews', title:'行动记录', section:'maintenance', extra:true},
  {id:'settings', title:'观察线设置', section:'maintenance', extra:true},
] as const;
export function sectionForTab(tab: string): SectionId {
  return tools.find(tool => tool.id === tab)?.section || 'maintenance';
}
