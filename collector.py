"""Receive normalized output from the user's existing collector, without credentials.
Unknown time-dimension and currency semantics remain explicit rather than guessed.
"""
import json,re,math,hashlib,sqlite3
from unicodedata import category
from urllib.parse import urlparse
from datetime import datetime,timezone,date,timedelta

ORDER_NODES = ('createdAt', 'readyAt', 'shipBy', 'shippedAt', 'deliverBy', 'signedAt')
PATHS={
 '/api/client/order-deadlines':('order_deadlines','rows'),
 '/api/client/shop-alerts':('shop_alerts','rows'),
 '/api/client/products/upload':('products','rows'),
 '/api/client/products/activities/upload':('activities','rows'),
 '/api/client/orders/upload':('orders','rows'),
 '/api/client/returns/upload':('returns','rows'),
 '/api/client/shipping/upload':('shipping','rows'),
 '/api/client/ads/save':('ads','reports'),
 '/api/client/flow-overviews':('flow','items'),
 '/api/client/daily-audits':('daily','rows'),
 '/api/client/products/accelerators/upload':('accelerators','rows'),
}
LABELS={'order_deadlines':'订单时效','products':'商品目录','activities':'活动价格','orders':'订单明细','returns':'退货退款','shipping':'精准物流费用','ads':'广告日报','flow':'店铺流量','daily':'每日必做巡检','accelerators':'商品加速器状态','shop_alerts':'店铺菜单提醒'}
SITE_JOIN_FIELDS=('siteJoinDate','siteJoinTime','siteJoinSource')
SKU_SITE_REVIEW_FIELDS=('sitePriceReviewStatus','skuSiteReviewState','skuSiteJoined','skuSiteReviewSource')
US_FLUX_URL = 'https://agentseller-us.temu.com/main/flux-analysis'
BEIJING = timezone(timedelta(hours=8))
FIELDS={
 'order_deadlines':['parentOrderSn', 'fulfillmentMode', 'queryType', 'stage', *ORDER_NODES],
 'shop_alerts':['kind','status','count','countLowerBound','evidence','source','sourceUrl','targetUrl'],
 'products':['spuId','skcId','skuId','skuCode','title','imageUrl','declaredPrice','skuCategory','properties','specification','lifecycleStatus','priceAdjustable','onSale','saleStatusSource','currency','categoryId','categoryName','categoryPath','categoryIds','categorySource','productCreatedDate','productCreatedTime','availableStock','stockSource',*SITE_JOIN_FIELDS,*SKU_SITE_REVIEW_FIELDS],
 'activities':['enrollId','spuId','skcId','skuId','skuCode','siteId','siteName','activityType','activityTypeName','activityName','statusKey','sessionStatus','sessionStatusTag','cancelReviewStatus','sessionStartTime','sessionEndTime','enrollTime','activityStock','remainingStock','currency','dailyPrice','activityPrice','discountRate','properties'],
 'orders':['fulfillmentMode','queryType','parentOrderSn','orderSn','skuId','temuSkuId','productSkcId','productSpuId','extCodeList','originQuantity','parentConfirmTimeStr','money','recoveredFromReturnRefund',*ORDER_NODES],
 'returns':['parentAfterSalesSn','afterSalesSn','parentOrderSn','orderSn','productSkuId','temuSkuId','productSkcId','productSpuId','afterSalesType','afterSalesTypeDesc','afterSalesStatus','afterSalesStatusDesc','createdAt','completedAt','applyReturnGoodsNumber','returnGoodsNumber','rejectGoodsNumber','orderGoodsNumber','reasonCode','reasonDesc','goodsName','goodsSpec'],
 'shipping':['parent_order_sn','package_sn','tracking_no','carrier','service_name','lookup_status','online_shipping_amount_usd','source'],
 'ads':['date','response_ok','values'], 'flow':['time_dimension','data'],
 'daily':['date','captured_at','status','traffic','consultations','orders','steps','warnings','source_urls'],
 'accelerators':['spuId','skcId','skuId','siteName','status','price','currency','priceKind','sourceUrl','evidence',
                 'longTermBoost','flowGrowMode','flowGrowDays','flowGrowEndTime',
                 'trafficAttention','flowLimitStatus','trafficAttentionSource','trafficAttentionLabel','fluxListed','fluxFallbackChecked','dailyFlow','realtimeFlow',*SITE_JOIN_FIELDS],
}

def sanitize(value,depth=0):
 if depth>30:raise ValueError('数据嵌套过深')
 if isinstance(value,float) and not math.isfinite(value):raise ValueError('数据包含无效数字')
 if isinstance(value,list):return [sanitize(v,depth+1) for v in value]
 if isinstance(value,dict):return {k:sanitize(v,depth+1) for k,v in value.items() if not re.search(r'phone|password|cookie|token|authorization|requestheaders|anti.content',k,re.I)}
 return value

def timestamp(value):
 try:
  d=datetime.fromisoformat(str(value).replace('Z','+00:00'))
  if not d.tzinfo:raise ValueError()
  return d.astimezone(timezone.utc).isoformat()
 except ValueError:raise ValueError('采集时间需要包含时区')

def parse_site_join_date(value):
 if isinstance(value,str) and re.fullmatch(r'[0-9]{4}-[0-9]{2}-[0-9]{2}',value):
  try:return date.fromisoformat(value)
  except ValueError:pass
 return None


def valid_site_join_time(value):
 if not isinstance(value,str):return False
 try:datetime.fromisoformat(value.replace('Z','+00:00'))
 except ValueError:return False
 return True


CHINA = timezone(timedelta(hours=8))
ORDER_US_ORIGIN = 'https://agentseller-us.temu.com'
FLOW_METRICS = ('impressionCount', 'clickCount', 'orderPayOrderNum', 'orderPayGoodsNum',
                'clickImpressionRate', 'clickOrderRatio', 'orderPayImpressionRate')
PRODUCT_FLOW_METRICS = (*FLOW_METRICS, 'addCartCount', 'visitorCount')


def order_day(value):
    """Order page timestamps without an offset use the requested UTC+8 zone."""
    if not isinstance(value, str) or not re.match(r'^\d{4}-\d{2}-\d{2}(?:$|[ T])', value):
        return None
    try:
        moment = datetime.fromisoformat(value.replace('Z', '+00:00'))
        if moment.tzinfo is None:
            moment = moment.replace(tzinfo=CHINA)
        return moment.astimezone(CHINA).date().isoformat()
    except (ValueError, OverflowError):
        return None


def positive_money(value):
    return type(value) in (float, int) and value > 0 and (type(value) is int or math.isfinite(value))


def validate_product_flow(flow):
    if not isinstance(flow, dict) or set(flow).difference(PRODUCT_FLOW_METRICS, {'statDate'}):
        raise ValueError('单品流量指标格式无效')
    for field in PRODUCT_FLOW_METRICS:
        value = flow.get(field)
        if value is not None and (type(value) not in (float, int) or value < 0 or
                                  (type(value) is float and not math.isfinite(value))):
            raise ValueError('单品流量指标须为有限非负数：' + field)
    if flow.get('statDate') not in (None, '') and not parse_site_join_date(flow['statDate']):
        raise ValueError('单品流量统计日期无效')


def save_product_flows(db, mall, rows, observed):
    capture_day = datetime.fromisoformat(observed).astimezone(CHINA).date()
    observations = []
    for row in rows:
        for field, dimension in (('dailyFlow', 1), ('realtimeFlow', 0)):
            flow = row.get(field)
            if not flow or all(flow.get(metric) is None for metric in PRODUCT_FLOW_METRICS):
                continue
            day = flow.get('statDate') or (capture_day - timedelta(days=dimension)).isoformat()
            observations.append((mall, str(row['spuId']), day, dimension, json.dumps(flow), observed))
    # Closed calendar days are immutable. Realtime samples can advance
    # within the open Beijing day. A daily report has its own dimension.
    today = datetime.now(CHINA).date().isoformat()
    db.executemany('''INSERT INTO product_daily_flow VALUES(?,?,?,?,?,?)
        ON CONFLICT(mall_id,spu_id,stat_date,dimension) DO UPDATE SET
        payload=excluded.payload,captured=excluded.captured
        WHERE excluded.dimension=0 AND excluded.stat_date=?
          AND excluded.captured>product_daily_flow.captured''',
        ((*observation, today) for observation in observations))


def validated_growth(row):
    """Check derived fields against the native days and end time, including legacy rows."""
    enabled = row.get('status') == 'enabled'
    days = row.get('flowGrowDays')
    end = row.get('flowGrowEndTime')
    if days is not None and (not enabled or type(days) is not int or not -1 <= days <= 36500):
        raise ValueError('加速器天数无效')
    if end is not None and (not enabled or type(end) is not int or not 1514764800000 <= end <= 9999999999999):
        raise ValueError('加速器截止时间无效')
    expected = None
    if not enabled or (days is not None and days > 0):
        expected = False
    elif days == -1 or (days is None and end is not None and end >= 4070880000000):
        expected = True
    mode = ('long_term' if expected else 'standard') if enabled and expected is not None else ''
    if row.get('longTermBoost', expected) is not expected or row.get('flowGrowMode', mode) != mode:
        raise ValueError('加速器长期标记与原生证据不一致')
    return expected is True, mode, days, end


def key_for(kind,row):
 needed={'order_deadlines':['parentOrderSn'],'products':['spuId','skcId'],'activities':['enrollId','skuId'],'orders':['parentOrderSn','orderSn','skuId'],'returns':['afterSalesSn','productSkuId'],'shipping':['parent_order_sn'],'ads':['date'],'flow':['time_dimension'],'daily':['date'],'accelerators':['spuId','siteName'],'shop_alerts':['kind']}[kind]
 for key in needed:
  if row.get(key) is None or str(row[key]).strip()=='':raise ValueError(f'{LABELS[kind]}缺少标识：{key}')
 if kind in ('products','accelerators'):
  join_date,join_time,source=(row.get(field) for field in SITE_JOIN_FIELDS)
  if join_date not in (None,'') and parse_site_join_date(join_date) is None:raise ValueError('加站日期格式无效')
  if join_time not in (None,'') and not valid_site_join_time(join_time):raise ValueError('加站时间格式无效')
  if source not in (None,'') and (not join_date or not isinstance(source,str) or len(source)>100 or any(category(c)=='Cc' for c in source)):
   raise ValueError('加站时间来源无效')
 if kind=='products' and 'onSale' in row and not isinstance(row['onSale'],bool):raise ValueError('在售状态必须为布尔值')
 if kind=='products':
  stock=row.get('availableStock')
  if stock is not None and (type(stock) is not int or not 0<=stock<=10_000_000):
   raise ValueError('店铺可售库存须为非负整数或未知')
  source=row.get('stockSource','')
  if not isinstance(source,str) or len(source)>100 or any(category(c)=='Cc' for c in source):
   raise ValueError('库存来源无效')
  created_date,created_time=row.get('productCreatedDate'),row.get('productCreatedTime')
  if created_date not in (None,'') and parse_site_join_date(created_date) is None:raise ValueError('商品创建日期格式无效')
  if created_time not in (None,'') and not valid_site_join_time(created_time):raise ValueError('商品创建时间格式无效')
  if 'title' in row and (not isinstance(row['title'],str) or len(row['title'])>500 or any(ord(c)<32 for c in row['title'])):
   raise ValueError('商品标题格式无效')
  for field in ('categoryId','categoryName','categorySource'):
   if field in row and (not isinstance(row[field],str) or len(row[field])>200 or any(ord(c)<32 for c in row[field])):raise ValueError('商品类目字段无效：'+field)
  for field in ('categoryPath','categoryIds'):
   if field in row and (not isinstance(row[field],list) or len(row[field])>30 or any(not isinstance(value,str) or not value.strip() or len(value)>200 or any(ord(c)<32 for c in value) for value in row[field])):raise ValueError('商品类目路径无效：'+field)
  if row.get('categoryId') and not re.fullmatch(r'\d{1,40}',row['categoryId']):raise ValueError('商品类目标识无效')
  if any(not re.fullmatch(r'\d{1,40}',value) for value in row.get('categoryIds',[])):raise ValueError('商品类目路径标识无效')
 if kind=='accelerators':
  validated_growth(row)
  for field in ('dailyFlow','realtimeFlow'):
   if field in row:validate_product_flow(row[field])
  for field in ('fluxListed','fluxFallbackChecked'):
   if field in row and type(row[field]) is not bool:raise ValueError('流量页存在证据必须为布尔值：'+field)
  if row.get('status') not in ('enabled','eligible','max_eligible','disabled','unknown'):raise ValueError('加速器状态无效')
  if row.get('price') is not None and (not row.get('currency') or row.get('priceKind') not in ('current','offer')):raise ValueError('加速器价格缺少币种或报价类型')
  if not str(row.get('sourceUrl','')).startswith(('https://agentseller.temu.com/','https://agentseller-us.temu.com/')):raise ValueError('加速器证据来源无效')
  if any(field in row for field in ('trafficAttention','flowLimitStatus','trafficAttentionSource','trafficAttentionLabel')):
   flag=row.get('trafficAttention');code=row.get('flowLimitStatus');source=row.get('trafficAttentionSource','');label=row.get('trafficAttentionLabel','')
   if flag is not None and type(flag) is not bool:raise ValueError('流量待关注状态必须为布尔值或未知')
   if not isinstance(source,str) or not isinstance(label,str) or len(label)>100 or any(ord(c)<32 for c in label):raise ValueError('流量待关注来源或标签无效')
   if flag is None:
    if code is not None or source or label:raise ValueError('未知流量待关注不能携带已确认标记')
   else:
    if type(code) is not int or code not in (0,1,2,3) or flag!=(code==2) or source!='temu_native_flow_limit_v1':raise ValueError('流量待关注原生证据不一致')
    origin=urlparse(str(row.get('sourceUrl','')))
    if origin.scheme!='https' or origin.hostname!='agentseller-us.temu.com' or origin.path!='/main/flux-analysis' or row.get('siteName')!='美国站':raise ValueError('流量待关注证据必须来自美国站原生流量列表')
 if kind=='flow':
  if type(row['time_dimension']) is not int or row['time_dimension'] not in range(6) or not isinstance(row.get('data'),dict):raise ValueError('流量维度或报表格式发生变化')
 if kind=='ads':
  date.fromisoformat(row['date'])
  if row.get('response_ok') is not True or not isinstance(row.get('values'),dict):raise ValueError('广告日报未成功返回')
 if kind=='daily':
  date.fromisoformat(row['date'])
  if row.get('status') not in ('finished','partial','failed'):raise ValueError('每日巡检状态无效')
  for section in ('traffic','consultations','orders'):
   if not isinstance(row.get(section),dict):raise ValueError('每日巡检缺少结果：'+section)
 if kind=='shop_alerts':
  if row.get('kind') not in ('customer_service','cancellations','refunds','order_center'):raise ValueError('无效店铺提醒类型')
  status=row.get('status');count=row.get('count')
  if status not in ('attention','clear','unknown'):raise ValueError('无效店铺提醒状态')
  if count is not None and (type(count) is not int or not 0<=count<=9999999):raise ValueError('店铺提醒数量无效')
  if (status=='clear' and count!=0) or (status=='unknown' and count is not None) or (status=='attention' and count==0):raise ValueError('店铺提醒状态与数量矛盾')
  if type(row.get('countLowerBound',False)) is not bool:raise ValueError('店铺提醒数量范围无效')
  if row.get('countLowerBound') and (status!='attention' or count is None):raise ValueError('店铺提醒下限数量无效')
  if row.get('source')!='temu_sidebar_badge_v1' or row.get('evidence') not in ('leaf','group_badge','not_visible','unstable','loading'):raise ValueError('店铺提醒证据无效')
  if status=='attention' and row.get('evidence') not in ('leaf','group_badge'):raise ValueError('红点缺少菜单证据')
  if status=='clear' and row.get('evidence') not in ('leaf','group_badge'):raise ValueError('未确认菜单不能判定无提醒')
  for field in ('sourceUrl','targetUrl'):
   page=urlparse(str(row.get(field) or ''))
   if page.scheme!='https' or page.netloc not in ('agentseller.temu.com','agentseller-us.temu.com') or not page.path.startswith('/') or page.query or page.fragment:raise ValueError('店铺提醒来源无效')
 for key in ['declaredPrice','dailyPrice','activityPrice','money','originQuantity','applyReturnGoodsNumber','returnGoodsNumber','online_shipping_amount_usd','price']:
  val=row.get(key)
  if val is not None and (isinstance(val,bool) or not isinstance(val,(int,float)) or val<0):raise ValueError('商品/订单数值无效：'+key)
 identifiers={'order_deadlines':['parentOrderSn'],'products':['spuId','skcId','skuId'],'activities':['enrollId','skuId','siteId'],'orders':['parentOrderSn','orderSn','skuId'],'returns':['afterSalesSn','productSkuId'],'shipping':['parent_order_sn','package_sn','tracking_no'],'ads':['date'],'flow':['time_dimension'],'daily':['date'],'accelerators':['spuId','siteName','skuId'],'shop_alerts':['kind']}[kind]
 return json.dumps([str(row.get(k,'')) for k in identifiers],ensure_ascii=False)

# Keep the four-column archive format used by older workbenches. The expression
# index lets both legacy and current payloads participate without rewriting JSON.
ARCHIVE_MALL_SQL = "CASE WHEN json_valid(body) THEN trim(CAST(json_extract(body,'$.mall_id') AS TEXT)) END"
RECEIPT_MALL_SQL = "CAST(json_extract(payload,'$.mall_id') AS TEXT)"
RECEIPT_DATASET_SQL = "json_extract(payload,'$.dataset')"
TIME_RETAINED_PATHS = ('/api/client/flow-overviews', '/api/client/daily-audits', '/api/client/ads/save')


def archive_candidates(path, cutoff, mall=None):
    """Return a rowid query shared by online pruning and offline maintenance."""
    if path not in PATHS:
        raise ValueError('未知归档路径')
    if path in TIME_RETAINED_PATHS:
        # Ingest normalizes to UTC. The extra day also covers legacy UTC offsets.
        candidates = """SELECT rowid FROM collector_payloads
            WHERE source_path=? AND observed_at<? AND julianday(observed_at)<julianday(?)"""
        upper_bound = datetime.fromisoformat(cutoff) + timedelta(days=1)
        params = (path, upper_bound.date().isoformat() + 'T23:59:59', cutoff)
    else:
        keep = 1 if path == '/api/client/shop-alerts' else 10
        if mall is None:
            candidates = f"""SELECT archive_rowid FROM (
                SELECT rowid AS archive_rowid, {ARCHIVE_MALL_SQL} AS shop,
                       row_number() OVER (PARTITION BY {ARCHIVE_MALL_SQL}
                                          ORDER BY observed_at DESC, id DESC) AS position
                FROM collector_payloads WHERE source_path=?
            ) WHERE length(shop) BETWEEN 1 AND 40 AND shop NOT GLOB '*[^0-9]*'
                AND position>?"""
            params = (path, keep)
        else:
            candidates = f"""SELECT rowid FROM collector_payloads
                WHERE source_path=? AND {ARCHIVE_MALL_SQL}=?
                ORDER BY observed_at DESC, id DESC LIMIT -1 OFFSET ?"""
            params = (path, mall, keep)
    # Filter *after* ranking. A protected old batch is additional to the
    # most recent ten. Some legacy IDs occur at multiple observation times.
    return (f"""SELECT archive.rowid FROM collector_payloads AS archive
                WHERE archive.rowid IN ({candidates})
                AND NOT EXISTS (SELECT 1 FROM collector_snapshots AS snapshot
                                WHERE snapshot.batch_id=archive.id)""", params)


def prune_archive(db, path, mall):
    cutoff = (datetime.now(timezone.utc) - timedelta(days=35)).isoformat()
    # Expire timed snapshots even for stores that have stopped uploading.
    paths = TIME_RETAINED_PATHS if path in TIME_RETAINED_PATHS else (path, *TIME_RETAINED_PATHS)
    for source in paths:
        query, params = archive_candidates(source, cutoff, mall)
        db.execute(f'DELETE FROM collector_payloads WHERE rowid IN ({query})', params)


def init_traffic_attention_events(db):
    db.execute("""CREATE TABLE IF NOT EXISTS product_traffic_attention_events(
        mall_id TEXT NOT NULL, spu_id TEXT NOT NULL,
        first_date TEXT NOT NULL, first_captured TEXT NOT NULL,
        last_date TEXT NOT NULL, last_captured TEXT NOT NULL,
        PRIMARY KEY(mall_id, spu_id))""")


def _attention_event(mall, row, captured):
    if (not isinstance(row, dict) or row.get('siteName') != '美国站'
            or row.get('sourceUrl') != US_FLUX_URL
            or not (row.get('trafficAttention') is True or row.get('flowLimitStatus') == 2)):
        return None
    spu = str(row.get('spuId') or '')
    if not mall or not re.fullmatch(r'[0-9]{1,40}', spu):
        return None
    try:
        observed = datetime.fromisoformat(timestamp(captured))
    except ValueError:
        return None
    day = observed.astimezone(BEIJING).date().isoformat()
    return (mall, spu, day, observed.isoformat(), day, observed.isoformat())


def _save_attention_events(db, observations):
    db.executemany("""INSERT INTO product_traffic_attention_events VALUES(?,?,?,?,?,?)
        ON CONFLICT(mall_id,spu_id) DO UPDATE SET
            first_date=min(first_date,excluded.first_date),
            first_captured=min(first_captured,excluded.first_captured),
            last_date=max(last_date,excluded.last_date),
            last_captured=max(last_captured,excluded.last_captured)
        WHERE excluded.first_captured < first_captured OR excluded.last_captured > last_captured""",
        (event for mall, row, captured in observations if (event := _attention_event(mall, row, captured))))


def _backfill_attention_events(db):
    migration = 'traffic_attention_events_v1'
    db.execute('CREATE TABLE IF NOT EXISTS collector_migrations(name TEXT PRIMARY KEY)')
    if db.execute('SELECT 1 FROM collector_migrations WHERE name=?', (migration,)).fetchone():
        return

    def observations():
        for mall, payload, captured in db.execute(
                "SELECT mall_id,payload,captured FROM collector_records WHERE dataset='accelerators'"):
            try:
                yield mall, json.loads(payload), captured
            except (TypeError, ValueError):
                continue

    try:
        db.execute('SAVEPOINT traffic_attention_backfill')
        try:
            _save_attention_events(db, observations())
            db.execute('INSERT OR IGNORE INTO collector_migrations VALUES(?)', (migration,))
        except Exception:
            db.execute('ROLLBACK TO traffic_attention_backfill')
            raise
        finally:
            db.execute('RELEASE traffic_attention_backfill')
    except sqlite3.OperationalError as error:
        if 'readonly' not in str(error).lower():
            raise


def init(db):
 try:
  _init(db)
 except sqlite3.OperationalError as error:
  if 'readonly' not in str(error).lower():
   raise


def _init(db):
 db.executescript('''CREATE TABLE IF NOT EXISTS collector_records(dataset TEXT,mall_id TEXT,item_key TEXT,payload TEXT,captured TEXT,PRIMARY KEY(dataset,mall_id,item_key));
 CREATE TABLE IF NOT EXISTS collector_receipts(id TEXT PRIMARY KEY,observed_at TEXT,payload TEXT);
 CREATE TABLE IF NOT EXISTS collector_payloads(id TEXT,observed_at TEXT,source_path TEXT,body TEXT,PRIMARY KEY(id,observed_at));
 CREATE TABLE IF NOT EXISTS collector_shops(mall_id TEXT PRIMARY KEY,name TEXT,captured TEXT);
 CREATE TABLE IF NOT EXISTS collector_snapshots(dataset TEXT,mall_id TEXT,batch_id TEXT,captured TEXT,row_count INTEGER,source_total INTEGER,payload TEXT,PRIMARY KEY(dataset,mall_id));
 CREATE TABLE IF NOT EXISTS collector_current_items(dataset TEXT,mall_id TEXT,item_key TEXT,batch_id TEXT,captured TEXT,PRIMARY KEY(dataset,mall_id,item_key));
 CREATE TABLE IF NOT EXISTS collector_flux_site_joins(mall_id TEXT,spu_id TEXT,join_date TEXT,join_time TEXT,captured TEXT,PRIMARY KEY(mall_id,spu_id));
 CREATE TABLE IF NOT EXISTS product_daily_flow(
   mall_id TEXT NOT NULL,spu_id TEXT NOT NULL,stat_date TEXT NOT NULL,dimension INTEGER NOT NULL,
   payload TEXT NOT NULL,captured TEXT NOT NULL,PRIMARY KEY(mall_id,spu_id,stat_date,dimension));
 CREATE INDEX IF NOT EXISTS idx_product_daily_flow_mall_date ON product_daily_flow(mall_id,stat_date DESC);
 CREATE TABLE IF NOT EXISTS collector_order_days(
   mall_id TEXT NOT NULL,order_date TEXT NOT NULL,captured TEXT NOT NULL,complete INTEGER NOT NULL,
   PRIMARY KEY(mall_id,order_date));
 CREATE INDEX IF NOT EXISTS collector_payloads_path_obs ON collector_payloads(source_path, observed_at DESC);
 CREATE INDEX IF NOT EXISTS collector_receipts_obs ON collector_receipts(observed_at DESC);
 CREATE INDEX IF NOT EXISTS collector_snapshots_batch ON collector_snapshots(batch_id);''')
 db.execute(f'''CREATE INDEX IF NOT EXISTS collector_payloads_shop_obs
                ON collector_payloads(source_path, {ARCHIVE_MALL_SQL}, observed_at DESC, id DESC)''')
 db.execute(f'''CREATE INDEX IF NOT EXISTS collector_receipts_shop_dataset_obs
                ON collector_receipts({RECEIPT_MALL_SQL}, {RECEIPT_DATASET_SQL}, observed_at DESC, id DESC)''')
 bootstrap_current_snapshots(db)
 init_traffic_attention_events(db)
 _backfill_attention_events(db)
 import product_tracking
 product_tracking.init(db)

def current_activity_scope(rows,source_meta):
 # Official enrollment filter 10 includes both scheduled (1) and active (2).
 # Active-only or unchecked filters cannot prove absence of current campaigns.
 return (source_meta.get('enrollment_scope')=='current'
         and type(source_meta.get('session_status_filter')) is int
         and source_meta['session_status_filter']==10
         and all(type(row.get('sessionStatus')) is int and row['sessionStatus'] in (1,2) for row in rows))

def complete_snapshot(kind,rows,source_meta):
 if kind not in ('products','activities') or not isinstance(source_meta,dict) or source_meta.get('complete') is not True:return False
 if kind=='activities' and source_meta.get('enrollment_scope')=='current' and not current_activity_scope(rows,source_meta):return False
 identity='skcId' if kind=='products' else 'enrollId'
 count_key='collected_skc_count' if kind=='products' else 'enrollment_count'
 identities={str(row.get(identity,'')).strip() for row in rows if str(row.get(identity,'')).strip()}
 try:announced=int(source_meta.get(count_key));total=int(source_meta.get('total'))
 except (TypeError,ValueError):return False
 return announced>=0 and total>=0 and len(identities)==announced==total

def bootstrap_current_snapshots(db):
 paths={'products':('/api/client/products/upload','rows','skcId','collected_skc_count'),'activities':('/api/client/products/activities/upload','rows','enrollId','enrollment_count')}
 for kind,(path,array,identity,count_key) in paths.items():
  existing={row[0] for row in db.execute('SELECT mall_id FROM collector_snapshots WHERE dataset=?',(kind,))}
  # Sort only the small archive keys: including body makes SQLite copy all
  # historical JSON into its temporary sort, delaying cold startup for large DBs.
  for archived in db.execute('SELECT id,observed_at FROM collector_payloads WHERE source_path=? ORDER BY observed_at DESC',(path,)):
   payload=db.execute('SELECT body FROM collector_payloads WHERE id=? AND observed_at=?',(archived['id'],archived['observed_at'])).fetchone()
   if payload is None:continue
   try:body=json.loads(payload['body'])
   except (TypeError,ValueError,json.JSONDecodeError):continue
   if not isinstance(body,dict):continue
   mall=str(body.get('mall_id','')).strip()
   if mall in existing or not re.fullmatch(r'\d{1,40}',mall):continue
   try:rows=body.get(array,[]);meta=body.get('crawl_result',{});total=int(meta.get('total'));identities={str(row.get(identity,'')).strip() for row in rows if isinstance(row,dict) and str(row.get(identity,'')).strip()}
   except (TypeError,ValueError,json.JSONDecodeError):continue
   if meta.get('source')!='browser_extension' or total<0 or len(identities)!=total:continue
   if str(meta.get('source_mall_id') or '')!=mall or meta.get('complete') is False:continue
   if kind=='activities' and meta.get('enrollment_scope')=='current' and not complete_snapshot(kind,rows,meta):continue
   keys=[]
   try:
    for row in rows:keys.append(key_for(kind,{k:v for k,v in row.items() if k in FIELDS[kind]}))
   except (TypeError,ValueError):continue
   inferred={**meta,'complete':True,count_key:len(identities),'completion_reason':'legacy_full_batch_inferred'}
   db.execute('DELETE FROM collector_current_items WHERE dataset=? AND mall_id=?',(kind,mall))
   db.executemany('INSERT OR IGNORE INTO collector_current_items VALUES(?,?,?,?,?)',((kind,mall,key,archived['id'],archived['observed_at']) for key in keys))
   db.execute('INSERT OR REPLACE INTO collector_snapshots VALUES(?,?,?,?,?,?,?)',(kind,mall,archived['id'],archived['observed_at'],len(set(keys)),total,json.dumps(inferred,ensure_ascii=False)))
   existing.add(mall)

def _current_filter(kind, mall, spu_id=None):
 params = [kind]
 conditions = ["records.dataset=?"]
 if mall:
  conditions.append("records.mall_id=?")
  params.append(mall)
 if spu_id is not None:
  conditions.append("CAST(json_extract(records.payload,'$.spuId') AS TEXT)=?")
  params.append(spu_id)
 conditions.append("""(
   NOT EXISTS(SELECT 1 FROM collector_snapshots snapshots WHERE snapshots.dataset=records.dataset AND snapshots.mall_id=records.mall_id)
   OR EXISTS(SELECT 1 FROM collector_current_items current WHERE current.dataset=records.dataset AND current.mall_id=records.mall_id AND current.item_key=records.item_key)
  )""")
 return " FROM collector_records records WHERE " + " AND ".join(conditions), params


def current_records(db, kind, mall='', *, spu_id=None):
 # With a fixed read snapshot, start from current keys rather than walking
 # every historical row. Keep the single-statement fallback for other callers.
 if mall and db.in_transaction and db.execute(
     "SELECT 1 FROM collector_snapshots WHERE dataset=? AND mall_id=?", (kind, mall)).fetchone():
  query = '''SELECT records.* FROM collector_current_items current
             CROSS JOIN collector_records records
             WHERE current.dataset=? AND current.mall_id=?
               AND records.dataset=current.dataset AND records.mall_id=current.mall_id
               AND records.item_key=current.item_key'''
  params = [kind, mall]
  if spu_id is not None:
   query += " AND CAST(json_extract(records.payload,'$.spuId') AS TEXT)=?"
   params.append(spu_id)
  return db.execute(query + " ORDER BY records.captured DESC, records.item_key", params)
 selection, params = _current_filter(kind, mall, spu_id)
 return db.execute("SELECT records.*" + selection + " ORDER BY records.captured DESC,records.item_key", params)


def _preview(db, kind, mall, limit):
 # Sort keys only. Large JSON payloads are read for the selected rows only.
 selection, params = _current_filter(kind, mall)
 rows = db.execute("""
  SELECT r.payload, r.mall_id, r.item_key, r.captured
  FROM (SELECT records.rowid AS id, records.captured, records.item_key
  """ + selection + """
  ORDER BY records.captured DESC, records.item_key, records.rowid LIMIT ?) page
  JOIN collector_records r ON r.rowid=page.id
  ORDER BY page.captured DESC, page.item_key, page.id""", [*params, limit])
 return [{**json.loads(row['payload']), '_mall_id': row['mall_id'],
          '_key': row['item_key'], '_captured': row['captured']} for row in rows]


def _current_count(db, kind, mall):
 selection, params = _current_filter(kind, mall)
 return db.execute("SELECT COUNT(*)" + selection, params).fetchone()[0]


def record_attempt(connect,status,message):
 with connect() as db:
  db.execute("INSERT OR REPLACE INTO settings VALUES('collector_last_attempt',?)",(json.dumps({'at':datetime.now(timezone.utc).isoformat(),'status':status,'message':str(message)[:240]},ensure_ascii=False),))


def existing_records(db, kind, mall, keys):
    # Use fewer than 999 bound parameters, including dataset and shop. Most
    # datasets only compare timestamps. Sidebar transitions also need payloads.
    fields = 'item_key,captured,payload' if kind in ('shop_alerts', 'orders') else 'item_key,captured'
    existing = {}
    for offset in range(0, len(keys), 500):
        chunk = keys[offset:offset + 500]
        parameters = ','.join('?' for _ in chunk)
        rows = db.execute(f'''SELECT {fields} FROM collector_records
            WHERE dataset=? AND mall_id=? AND item_key IN ({parameters})''', (kind, mall, *chunk))
        existing.update((row['item_key'], row) for row in rows)
    return existing


def check_mall_fields(value, mall):
    for field in ('mallId', 'mallid', 'mall_id', 'sourceMallId', 'source_mall_id'):
        if field in value and str(value[field]).strip() != mall:
            raise ValueError('采集来源店铺与目标店铺不一致')

def validate_deadlines(body, mall, observed):
    if str(body.get('source_mall_id')) != mall or body.get('source_origin') != ORDER_US_ORIGIN:
        raise ValueError('订单时效来源不匹配')
    start = date.fromisoformat(str(body.get('start_date')))
    end = date.fromisoformat(str(body.get('end_date')))
    captured = datetime.fromisoformat(observed)
    if (end - start).days != 89 or (captured.astimezone(BEIJING).date() - end).days not in (0, 1):
        raise ValueError('订单时效采集区间无效')
    if captured > datetime.now(timezone.utc) + timedelta(minutes=2):
        raise ValueError('订单时效采集时间超前')
    counts = {'0:2': 0, '0:4': 0, '1:2': 0, '1:4': 0}
    identities = set()
    for row in body['rows']:
        parent = row.get('parentOrderSn')
        if not isinstance(parent, str) or not re.fullmatch(r'[A-Za-z0-9-]{1,80}', parent) or parent in identities:
            raise ValueError('订单时效父订单标识无效或重复')
        identities.add(parent)
        pool = f"{row.get('fulfillmentMode')}:{row.get('queryType')}"
        if pool not in counts or row.get('stage') not in ('ship','deliver','closed','review'):
            raise ValueError('订单时效状态无效')
        counts[pool] += 1
        for field in ORDER_NODES:
            if field in row:
                row[field] = timestamp(row[field])
    meta = body.get('crawl_result')
    if (not isinstance(meta, dict) or meta.get('complete') is not True or meta.get('pools') != counts
            or meta.get('total') != len(identities)):
        raise ValueError('订单时效分页不完整，保留上次结果')
    check_mall_fields(meta, mall)
    body['crawl_result'] = {'complete': True, 'pools': counts, 'total': len(identities)}


def ingest(envelope,connect):
 if not isinstance(envelope,dict) or envelope.get('path') not in PATHS:raise ValueError('不支持的采集结果类型')
 cid=envelope.get('id','')
 if not isinstance(cid,str) or not re.fullmatch('[a-f0-9]{64}',cid):raise ValueError('本地同步批次 ID 无效')
 observed=timestamp(envelope.get('observed_at'))
 body=sanitize(envelope.get('body'))
 if not isinstance(body,dict):raise ValueError('采集载荷为空')
 kind,array=PATHS[envelope['path']]
 mall=str(body.get('mall_id','')).strip()
 if not re.fullmatch(r'[0-9]{1,40}',mall):raise ValueError('店铺 ID 无效')
 check_mall_fields(body,mall)
 rows=body.get(array)
 if not isinstance(rows,list) or len(rows)>100000:raise ValueError('记录列表格式或大小无效')
 for row in rows:
  if not isinstance(row,dict):raise ValueError('记录必须是对象')
  check_mall_fields(row,mall)
 if kind == 'order_deadlines':
  body = {k:v for k,v in body.items() if k in ('mall_id','source_mall_id','store_name','collector_browser',
          'collector_client_id','rows','source_origin','start_date','end_date','crawl_result')}
  body['rows'] = [{k:v for k,v in row.items() if k in FIELDS[kind]} for row in rows]
  validate_deadlines(body, mall, observed)
 if kind=='shop_alerts':
  body={k:v for k,v in body.items() if k in ('mall_id','source_mall_id','store_name','collector_browser','collector_client_id','rows')}
  if isinstance(body.get('rows'),list):body['rows']=[{k:v for k,v in row.items() if k in FIELDS[kind]} if isinstance(row,dict) else row for row in body['rows']]
 fingerprint=hashlib.sha256(json.dumps([envelope['path'],body],sort_keys=True,ensure_ascii=False,allow_nan=False).encode()).hexdigest()
 rows=body.get(array)
 normalized={}
 for row in rows:
  row={k:v for k,v in row.items() if k in FIELDS[kind]}
  key=key_for(kind,row)
  if key in normalized and normalized[key]!=row:raise ValueError('同批记录有冲突的重复标识')
  normalized[key]=row
 source_meta=body.get('crawl_result',{}) if isinstance(body.get('crawl_result'),dict) else {}
 if kind=='shop_alerts' and str(body.get('source_mall_id') or '')!=mall:raise ValueError('店铺提醒来源店铺未确认')
 check_mall_fields(source_meta,mall)
 order_days = []
 if kind=='orders' and ('complete' in body or 'complete' in source_meta):
  from sync_audit import orders_date_range
  complete = body.get('complete', source_meta.get('complete'))
  if type(complete) is not bool or ('complete' in source_meta and source_meta['complete'] is not complete):
   raise ValueError('订单采集完成标记无效')
  if str(body.get('source_mall_id') or source_meta.get('source_mall_id') or '') != mall:
   raise ValueError('订单来源店铺未确认')
  start,end=orders_date_range(body.get('start_date'),body.get('end_date'))
  for row in normalized.values():
   day=order_day(row.get('parentConfirmTimeStr'))
   if day and not start.isoformat() <= day <= end.isoformat():
    raise ValueError('订单确认日期超出本次采集区间')
   if not day:complete=False
  verified_us = (body.get('source_origin') == ORDER_US_ORIGIN
                 or source_meta.get('source_origin') == ORDER_US_ORIGIN
                 or str(source_meta.get('source_url', '')).startswith(ORDER_US_ORIGIN + '/'))
  day_status = 0
  if complete:
   day_status = 2 if verified_us else int(bool(normalized))
  order_days=[(mall,(start+timedelta(days=n)).isoformat(),observed,day_status) for n in range((end-start).days+1)]
 is_complete=kind=='order_deadlines' or complete_snapshot(kind,list(normalized.values()),source_meta)
 if kind=='activities' and source_meta.get('enrollment_scope')=='current' and not is_complete:raise ValueError('当前活动筛选或分页未确认完整，保留上次状态')
 receipt={'id':cid,'fingerprint':fingerprint,'dataset':kind,'label':LABELS[kind],'mall_id':mall,'shop':str(body.get('store_name',''))[:200], 'browser':str(body.get('collector_browser',''))[:40],'client_id':str(body.get('collector_client_id',''))[:80],'observed_at':observed,'rows':len(normalized),'source_path':envelope['path'],'start_date':body.get('start_date'),'end_date':body.get('end_date'),'coverage':'完整当前快照' if is_complete else '采集器本批结果，未确认全量','source_meta':source_meta,'source_total':body.get('total_count')}
 with connect() as db:
  # Serialize duplicate detection, the stale comparison, snapshot promotion
  # and pruning with concurrent uploads of the same shop or batch.
  if not db.in_transaction:db.execute('BEGIN IMMEDIATE')
  old=db.execute('SELECT observed_at,payload FROM collector_receipts WHERE id=?',(cid,)).fetchone()
  if old and json.loads(old['payload']).get('fingerprint')!=fingerprint:raise ValueError('同一同步批次 ID 对应了不同数据')
  if old and old['observed_at']==observed:return {**json.loads(old['payload']),'duplicate':True}
  db.execute('INSERT OR IGNORE INTO collector_payloads VALUES(?,?,?,?)',(cid,observed,envelope['path'],json.dumps(body,ensure_ascii=False,allow_nan=False)))
  if kind=='accelerators':
   save_product_flows(db,mall,normalized.values(),observed)
   _save_attention_events(db, ((mall, row, observed) for row in normalized.values()))
   # Missing dates in later badge reads must not erase the latest dated observation.
   db.executemany('''INSERT INTO collector_flux_site_joins VALUES(?,?,?,?,?)
      ON CONFLICT(mall_id,spu_id) DO UPDATE SET join_date=excluded.join_date,
       join_time=excluded.join_time,captured=excluded.captured
      WHERE excluded.captured>=collector_flux_site_joins.captured''',
      ((mall,str(row['spuId']),row['siteJoinDate'],row.get('siteJoinTime') or '',observed)
       for row in normalized.values() if row.get('siteName')=='美国站' and row.get('siteJoinDate')))
  stale=0
  unrecognized_page_skipped=0
  unrecognized_sidebar=(kind=='shop_alerts' and bool(normalized) and
   all(row.get('status')=='unknown' and row.get('evidence') in ('not_visible','group_badge') for row in normalized.values()))
  existing=existing_records(db,kind,mall,list(normalized))
  updates=[]
  for key,row in normalized.items():
   current=existing.get(key)
   if current and current['captured']>observed:stale+=1;continue
   if kind=='orders' and current and not positive_money(row.get('money')):
    known_price=json.loads(current['payload']).get('money')
    if positive_money(known_price):row['money']=known_price
   if kind=='shop_alerts':
    previous=json.loads(current['payload']) if current else {}
    # A separate page without a recognized navigation cannot contradict the
    # observed menu on another page. Preserve its original capture timestamp
    # so normal freshness expiry still applies, including to old red dots.
    if (unrecognized_sidebar and previous.get('status') in ('clear','attention') and
        previous.get('sourceUrl') and previous['sourceUrl']!=row.get('sourceUrl')):
     unrecognized_page_skipped+=1
     continue
    # A clear/unknown -> attention transition is a new incident. Repeated
    # observations of the same dot preserve a local acknowledgement.
    increased=(type(row.get('count')) is int and type(previous.get('count')) is int and row['count']>previous['count'])
    row['episodeStartedAt']=(previous.get('episodeStartedAt') or observed) if row['status']=='attention' and previous.get('status')=='attention' and not increased else observed if row['status']=='attention' else ''
   updates.append((kind,mall,key,json.dumps(row,ensure_ascii=False),observed))
  db.executemany('INSERT OR REPLACE INTO collector_records VALUES(?,?,?,?,?)',updates)
  db.executemany('''INSERT INTO collector_order_days VALUES(?,?,?,?)
     ON CONFLICT(mall_id,order_date) DO UPDATE SET captured=excluded.captured,complete=excluded.complete
     WHERE excluded.captured>collector_order_days.captured
        OR (excluded.captured=collector_order_days.captured AND excluded.complete>collector_order_days.complete)''',order_days)
  promoted=False
  if is_complete:
   active=db.execute('SELECT captured FROM collector_snapshots WHERE dataset=? AND mall_id=?',(kind,mall)).fetchone()
   if not active or active['captured']<=observed:
    db.execute('DELETE FROM collector_current_items WHERE dataset=? AND mall_id=?',(kind,mall))
    db.executemany('INSERT INTO collector_current_items VALUES(?,?,?,?,?)',((kind,mall,key,cid,observed) for key in normalized))
    db.execute('INSERT OR REPLACE INTO collector_snapshots VALUES(?,?,?,?,?,?,?)',(kind,mall,cid,observed,len(normalized),int(source_meta.get('total',0)),json.dumps(source_meta,ensure_ascii=False)))
    promoted=True
  name=str(body.get('store_name','')).strip()[:200]
  if name:db.execute('INSERT INTO collector_shops VALUES(?,?,?) ON CONFLICT(mall_id) DO UPDATE SET name=excluded.name,captured=excluded.captured WHERE excluded.captured>=collector_shops.captured',(mall,name,observed))
  receipt['empty_flow_rows']=sum(empty_flow(r) for r in normalized.values()) if kind=='flow' else 0
  receipt['stale_rows_skipped']=stale
  if kind=='shop_alerts':receipt['unrecognized_page_rows_skipped']=unrecognized_page_skipped
  receipt['current_snapshot']=promoted
  receipt['message']=f'已接收 {len(normalized)} 条{LABELS[kind]}，旧版本跳过 {stale} 条'+('；已设为当前完整快照' if promoted else '')
  if not old or old['observed_at']<=observed:
   db.execute('INSERT OR REPLACE INTO collector_receipts VALUES(?,?,?)',(cid,observed,json.dumps(receipt,ensure_ascii=False)))
  prune_archive(db,envelope['path'],mall)
 return receipt

def empty_flow(row):
 result=row.get('data',{}).get('result',{})
 return not any(type(result.get(k)) in (int,float) for k in FLOW_METRICS)

def display_flow(db,row):
 if not empty_flow(row):return row
 warning={'latest_attempt':row['_captured'],'message':'最新后台汇总全部为空，不能视为零销量或零曝光。','fallback':False}
 for archived in db.execute("SELECT observed_at,body FROM collector_payloads WHERE source_path='/api/client/flow-overviews' AND observed_at<=? ORDER BY observed_at DESC",(row['_captured'],)):
  body=json.loads(archived['body'])
  if str(body.get('mall_id'))!=row['_mall_id']:continue
  for candidate in body.get('items',[]):
   if candidate.get('time_dimension')!=row['time_dimension'] or empty_flow(candidate):continue
   # Do not borrow a different source/site or mix fields from two captures.
   old=candidate.get('data',{});new=row.get('data',{})
   old_host=urlparse(old.get('source_page') or '').hostname;new_host=urlparse(new.get('source_page') or '').hostname
   if old.get('site_label')!=new.get('site_label'):continue
   if old_host!=new_host and not (new_host=='agentseller.temu.com' and old_host=='agentseller-us.temu.com'):continue
   if old_host!=new_host:warning['source_warning']='最新空报表来自通用后台，当前展示历史美国后台报表；站点标识未记录。'
   return {**candidate,'_mall_id':row['_mall_id'],'_key':row['_key'],'_captured':archived['observed_at'],'_quality':{**warning,'fallback':True,'message':'最新后台汇总全部为空，已保留同店铺、同范围的上次有效报表；下方时间为有效报表采集时间。'}}
 return {**row,'_quality':warning}

def _shops(db):
 shops = [dict(row) for row in db.execute('SELECT * FROM collector_shops ORDER BY name')]
 # Ads-only stores may not yet have a named shop record.
 known = {row['mall_id'] for row in shops}
 # Skip to the next distinct key using the existing (dataset, mall_id, item_key)
 # primary key. Repeated polls should scale with shops, not order or SKU count.
 pairs = db.execute('''WITH RECURSIVE datasets(kind) AS (
    SELECT min(dataset) FROM collector_records
    UNION ALL
    SELECT (SELECT min(dataset) FROM collector_records WHERE dataset > kind)
    FROM datasets WHERE kind IS NOT NULL
   ), shops(kind,shop) AS (
    SELECT kind,(SELECT min(mall_id) FROM collector_records WHERE dataset IS kind)
    FROM datasets
    UNION ALL
    SELECT kind,(SELECT min(mall_id) FROM collector_records WHERE dataset IS kind AND mall_id > shop)
    FROM shops WHERE shop IS NOT NULL
   )
   SELECT kind,shop FROM shops WHERE shop IS NOT NULL ORDER BY kind,shop''')
 for _, mall_id in pairs:
  if mall_id not in known:
   shops.append({'mall_id': mall_id, 'name': '店铺 ' + mall_id})
   known.add(mall_id)
 return shops


def snapshot(connect, mall='', *, dataset='', preview=''):
 if preview and preview not in LABELS:
  raise ValueError('未知采集类别')
 limit = 200
 with connect() as db:
  # Keep the counts and preview on the same snapshot during an incoming sync.
  if not db.in_transaction:
   db.execute('BEGIN')
  shops = _shops(db)
  if dataset == 'shops':
   return {'shops': shops}

  receipts = [json.loads(row['payload']) for row in db.execute(
      'SELECT payload FROM collector_receipts ORDER BY observed_at DESC LIMIT 100')]
  if mall:
   receipts = [row for row in receipts if row['mall_id'] == mall]
  flow = [display_flow(db, row) for row in _preview(db, 'flow', mall, limit)]
  if dataset == 'flow':
   return {'shops': shops, 'records': {'flow': flow},
           'receipts': [row for row in receipts if row.get('dataset') == 'flow']}

  diagnostic = db.execute("SELECT value FROM settings WHERE key='collector_last_attempt'").fetchone()
  counts = {kind: _current_count(db, kind, mall) for kind in LABELS}
  records = {}
  for kind in LABELS:
   if preview and kind not in ('flow', preview):
    continue
   records[kind] = flow if kind == 'flow' else _preview(db, kind, mall, limit)
  if 'daily' in records:
   records['daily'] = [display_daily(row) for row in records['daily']]
 return {'diagnostic': json.loads(diagnostic['value']) if diagnostic else None,
         'shops': shops, 'counts': counts, 'records': records, 'receipts': receipts,
         'source': 'Temu 数据采集助手', 'record_limit': limit}


def flow_history(connect,mall='',day=''):
 if not re.fullmatch(r'\d{1,40}',mall):raise ValueError('请选择店铺')
 if day and not re.fullmatch(r'\d{4}-\d{2}-\d{2}',day):raise ValueError('日期格式无效')
 with connect() as db:
  where="source_path='/api/client/flow-overviews' AND CAST(json_extract(body,'$.mall_id') AS TEXT)=?"
  dates=[r[0] for r in db.execute("SELECT DISTINCT date(observed_at,'+8 hours') FROM collector_payloads WHERE "+where+" ORDER BY 1 DESC",(mall,))]
  chosen=day or (dates[0] if dates else '')
  entries=[]
  for r in db.execute("SELECT id,observed_at,body FROM collector_payloads WHERE "+where+" AND date(observed_at,'+8 hours')=? ORDER BY observed_at DESC,id",(mall,chosen)):
   body=json.loads(r['body'])
   entries.append({'id':r['id']+'@'+r['observed_at'],'captured':r['observed_at'],'records':[{**item,'_mall_id':mall,'_captured':r['observed_at']} for item in body.get('items',[])]})
 return {'day':chosen,'dates':dates,'snapshots':entries,'timezone':'Asia/Shanghai'}

def ads_records(connect,mall):
 if not re.fullmatch(r'[0-9]{1,40}',mall):raise ValueError('请选择店铺')
 with connect() as db:
  rows=db.execute("""SELECT item_key,payload,captured FROM collector_records
      WHERE dataset='ads' AND mall_id=? ORDER BY item_key DESC LIMIT 400""",(mall,))
  return {'records':{'ads':[{**json.loads(r['payload']),'_mall_id':mall,
      '_key':r['item_key'],'_captured':r['captured']} for r in rows]}}

def ads_history(connect,mall='',day=''):
 if not re.fullmatch(r'[0-9]{1,40}',mall):raise ValueError('请选择店铺')
 if day:
  try:
   if datetime.strptime(day,'%Y-%m-%d').date().isoformat()!=day:raise ValueError()
  except ValueError:raise ValueError('日期格式无效') from None
 with connect() as db:
  where=f"source_path='/api/client/ads/save' AND {ARCHIVE_MALL_SQL}=?"
  dates=[r[0] for r in db.execute("SELECT DISTINCT date(observed_at,'+8 hours') FROM collector_payloads WHERE "+where+" ORDER BY 1 DESC",(mall,)) if r[0]]
  chosen=day or (dates[0] if dates else '')
  entries=[]
  for r in db.execute("SELECT id,observed_at,body FROM collector_payloads WHERE "+where+" AND date(observed_at,'+8 hours')=? ORDER BY observed_at DESC,id",(mall,chosen)):
   entries.append({'id':r['id']+'@'+r['observed_at'],'captured':r['observed_at'],'reports':json.loads(r['body']).get('reports',[])})
 return {'day':chosen,'dates':dates,'snapshots':entries,'timezone':'Asia/Shanghai'}

def display_daily(row):
 result=dict(row)
 orders=dict(result.get('orders') or {})
 visible=orders.get('cancelled_visible_count')
 if isinstance(visible,(int,float)) and not isinstance(visible,bool) and visible>=0:
  original=orders.get('cancelled_count')
  if original!=visible:orders['cancelled_pool_count']=original
  orders['cancelled_count']=visible
  orders['cancelled_recent_count']=visible
 cancelled=[]
 for item in orders.get('cancelled_orders') or []:
  if isinstance(item,dict) and re.search(r'已取消|取消成功|cancelled|canceled',str(item.get('status','')),re.I):cancelled.append(item)
 orders['cancelled_orders']=cancelled
 result['orders']=orders
 consultations=dict(result.get('consultations') or {})
 if consultations.get('status')!='finished' or consultations.get('page_recognized') is not True:
  consultations['has_unreplied']=None
  consultations['unreplied_count']=None
 result['consultations']=consultations
 steps=[]
 for item in result.get('steps') or []:
  step=dict(item) if isinstance(item,dict) else item
  if isinstance(step,dict) and step.get('id')=='cancelled':step['message']=f"近30日检测到 {orders.get('cancelled_count',0)} 个已取消订单"
  if isinstance(step,dict) and step.get('id')=='exceptions':step['message']=f"检测到 {orders.get('logistics_exception_count',0)} 个物流异常订单"
  steps.append(step)
 result['steps']=steps
 return result

def daily_audits(connect,mall=''):
 if mall and not re.fullmatch(r'\d{1,40}',mall):raise ValueError('请选择有效店铺')
 where="dataset='daily'";params=[]
 if mall:where+=' AND mall_id=?';params.append(mall)
 with connect() as db:
  rows=[]
  for record in db.execute('SELECT mall_id,payload,captured FROM collector_records WHERE '+where+' ORDER BY captured DESC LIMIT 45',params):
   payload=json.loads(record['payload'])
   rows.append(display_daily({**payload,'_mall_id':record['mall_id'],'_captured':record['captured']}))
  shops={r['mall_id']:r['name'] for r in db.execute('SELECT mall_id,name FROM collector_shops')}
 return {'records':rows,'latest':rows[0] if rows else None,'shops':shops,'timezone':'Asia/Shanghai'}
