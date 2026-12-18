"""Local collector commands and per-browser extension heartbeats."""
import json,re,uuid,threading,os,tempfile,math,sqlite3,time
from datetime import datetime,timezone
from pathlib import Path
from sync_audit import ads_date_range, orders_date_range, validated_mall
LOCK=threading.RLock()
def now():return datetime.now(timezone.utc).isoformat()
def version_at_least(value,minimum):
 try:return tuple(int(part) for part in str(value).split('.'))>=minimum
 except (TypeError,ValueError):return False

def _atomic_write(path, content):
 with tempfile.NamedTemporaryFile(dir=path.parent, prefix=path.name+'.', suffix='.tmp', delete=False) as stream:
  temporary=Path(stream.name)
  try:
   stream.write(content)
   stream.flush()
   os.fsync(stream.fileno())
   stream.close()
   for attempt in range(6):
    try:
     temporary.replace(path)
     break
    except PermissionError:
     if attempt==5:raise
     time.sleep(0.015*(2**attempt))
  finally:
   stream.close()
   temporary.unlink(missing_ok=True)

def _decode(content):
 state=json.loads(content.decode('utf-8'))
 if not isinstance(state,dict):
  raise ValueError('采集控制文件必须是 JSON 对象')
 for field,default in (('commands',[]),('clients',{}),('task_runs',[]),('auto_policies',{})):
  records=state.setdefault(field,default)
  if not isinstance(records,type(default)):
   raise ValueError('采集控制文件字段无效：'+field)
  if not all(isinstance(record,dict) for record in (records.values() if isinstance(records,dict) else records)):
   raise ValueError('采集控制文件记录无效：'+field)
 state['auto_policies'].setdefault('default',{'enabled':True,'interval_minutes':60,'silent_mode':True,'revision':1,'updated_at':'2026-11-26T00:00:00+00:00'})
 for command in state['commands']:
  if command.get('status') in ('queued','running'):
   timestamp=datetime.fromisoformat(command.get('started',command.get('created','')))
   if timestamp.tzinfo is None:
    raise ValueError('采集任务时间缺少时区')
 return state

def _encode(state):
 return json.dumps(state,ensure_ascii=False).encode('utf-8')

def _load(path):
 backup=path.with_suffix('.bak')
 raw=None
 try:
  raw=path.read_bytes()
  return _decode(raw)
 except FileNotFoundError:
  if not backup.exists():
   return _decode(b'{}')
 except (ValueError,TypeError):
  pass

 try:
  state=_decode(backup.read_bytes())
 except (FileNotFoundError,ValueError,TypeError):
  state=_decode(b'{}')
 # A backup may predate a claim or completion. Old commands must never be issued again.
 for command in state['commands']:
  if command.get('status') in ('queued','running'):
   command.update(status='failed',finished=now(),message='采集控制文件已恢复，请核对快照后重新发起采集')
 if raw is not None:
  evidence=path.with_name('collector-control.corrupt-'+uuid.uuid4().hex+'.json')
  _atomic_write(evidence,raw)
 _atomic_write(path,_encode(state))
 return state

STAGE_LABELS = {
    'products': '在售商品', 'activities': '当前活动报名', 'accelerators': '加速器状态',
    'flow': '店铺流量', 'ads': '商品推广', 'daily_audit': '每日必做巡检',
    'orders': '订单与出单价', 'order_deadlines': '订单时效',
}
LEGACY_FULL_SYNC = ['products', 'activities', 'accelerators', 'flow']
PARALLEL_FULL_SYNC_VERSION = (0,31,0)
TASK_STAGES = {
    'product_status': ['products', 'activities'], 'accelerator_status': ['accelerators'],
    'full_sync': [*LEGACY_FULL_SYNC, 'ads', 'orders'],
    'orders': ['orders'], 'order_deadlines': ['order_deadlines'],
    'flow': ['flow'], 'ads': ['ads'], 'analytics': ['flow', 'ads'], 'daily_audit': ['daily_audit'],
}
MIN_VERSION = {'product_status': (0,19,2), 'accelerator_status': (0,20,10),
               'full_sync': (0,21,0), 'daily_audit': (0,18,3), 'ads': (0,28,7), 'analytics': (0,28,7),
               'orders': (0,29,0), 'order_deadlines': (0,33,9)}
LIVE = {'queued', 'running'}
TERMINAL = {'finished', 'partial', 'cancelled', 'failed'}


def age_seconds(timestamp):
    try:
        return (datetime.now(timezone.utc) - datetime.fromisoformat(timestamp)).total_seconds()
    except (TypeError, ValueError, OverflowError):
        return math.inf


def initial_progress(keys):
    return {
        'percent': 0, 'stage_index': 0, 'stage_total': len(keys), 'stage_key': '', 'stage_label': '',
        'current': 0, 'total': 0, 'unit': '', 'items_collected': 0, 'items_total': 0,
        'elapsed_sec': 0, 'eta_sec': None, 'stages': [
            {'key': key, 'label': STAGE_LABELS[key], 'status': 'pending', 'summary': '',
             'current': 0, 'total': 0, 'items_collected': 0, 'items_total': 0, 'unit': '',
             'duration_sec': 0, 'error': ''} for key in keys
        ], 'running_stages': [], 'failed_stages': [], 'cancel_requested': False,
    }


def command_progress(command):
    if 'progress_state' not in command:
        kind = command.get('kind')
        defaults = LEGACY_FULL_SYNC if kind == 'full_sync' and command.get('status') != 'queued' else TASK_STAGES.get(kind, [])
        keys = command.get('stages') or defaults
        command['progress_state'] = initial_progress(keys)
    return command['progress_state']


def apply_progress(command, body):
    progress = command_progress(command)
    value = body.get('progress_state')
    incoming = value if isinstance(value, dict) else {}
    allowed = {stage['key']: stage for stage in progress['stages']}
    for field in ('current', 'total', 'items_collected', 'items_total', 'elapsed_sec', 'eta_sec', 'percent'):
        number = incoming.get(field)
        if type(number) in (int, float) and math.isfinite(number):
            progress[field] = max(0, min(100, number) if field == 'percent' else number)
        elif field == 'eta_sec' and field in incoming and number is None:
            progress[field] = None
    key = incoming.get('stage_key')
    if isinstance(key, str) and key in allowed:
        progress.update(stage_key=key, stage_label=STAGE_LABELS[key], stage_index=list(allowed).index(key)+1)
    if isinstance(incoming.get('unit'), str):
        progress['unit'] = incoming['unit'][:24]
    stages = incoming.get('stages')
    for item in stages if isinstance(stages, list) else []:
        if not isinstance(item, dict) or not isinstance(item.get('key'), str) or item['key'] not in allowed:
            continue
        stage = allowed[item['key']]
        if item.get('status') in ('pending','queued','running','finished','done','success','completed','failed','cancelled','skipped'):
            stage['status'] = item['status']
        for field in ('summary', 'error'):
            if field in item:
                stage[field] = str(item[field] or '')[:500]
        for field in ('duration_sec', 'current', 'total', 'items_collected', 'items_total'):
            number = item.get(field)
            if type(number) in (int, float) and math.isfinite(number):
                stage[field] = max(0, number)
        if isinstance(item.get('unit'), str):
            stage['unit'] = item['unit'][:24]
    progress['running_stages'] = [key for key, stage in allowed.items() if stage['status'] == 'running']
    failed = body.get('failed_stages', incoming.get('failed_stages', progress['failed_stages']))
    progress['failed_stages'] = [key for key, stage in allowed.items()
                                 if stage['status'] == 'failed' or (isinstance(failed,list) and key in failed)]
    progress['cancel_requested'] = bool(command.get('cancel_requested'))
    command['failed_stages'] = progress['failed_stages']


def finish(command, status, message):
    progress = command_progress(command)
    if status == 'finished':
        progress.update(percent=100, eta_sec=0, failed_stages=[])
        for stage in progress['stages']:
            stage['status'] = 'finished'
    elif status == 'cancelled':
        for stage in progress['stages']:
            if stage['status'] in ('running','pending','queued'):
                stage['status'] = 'cancelled'
    elif status in ('failed', 'partial'):
        for stage in progress['stages']:
            if stage['key'] in progress['failed_stages'] or stage['status'] == 'running':
                stage.update(status='failed', error=stage['error'] or message)
        # Older extensions cannot prove which steps succeeded. Retrying their whole kind is safest.
        progress['failed_stages'] = [s['key'] for s in progress['stages'] if s['status']=='failed']
    progress['running_stages'] = []
    command.update(status=status, finished=now(), message=message, failed_stages=progress['failed_stages'])


def command_run(command, state):
    client_id = command.get('claimed_by') or command.get('target_client','')
    client = state['clients'].get(client_id, {})
    progress = command_progress(command)
    return {
        'id': command['id'], 'command_id': command['id'], 'mall_id': command['mall_id'],
        'client_id': client_id, 'browser': command.get('claimed_browser') or client.get('browser',''),
        'scheduled': command.get('scheduled') is True,
        'store_name': command.get('store_name',''), 'taskMode': command.get('kind'), 'kind': command.get('kind'),
        'created_at': command['created'], 'startedAt': command.get('started'), 'endedAt': command.get('finished'),
        'updated_at': command.get('finished') or command.get('updated_at') or command.get('started') or command['created'],
        'status': command['status'], 'message': command.get('message',''), 'progress': progress['percent'],
        **{key: command[key] for key in ('start_date', 'end_date', 'cancel_requested_at', 'last_progress_at')
           if key in command},
        'progress_state': progress, 'cancel_requested': progress['cancel_requested'], 'failed_stages': progress['failed_stages'],
    }


def update_runs(state):
    # Merge by command ID so progress, retries of a final receipt, and legacy control files never double-count a run.
    runs = {run['id']: run for run in state['task_runs'] if run.get('id')}
    for command in state['commands']:
        runs[command['id']] = command_run(command, state)
    ordered = sorted(runs.values(), key=lambda run: str(run.get('updated_at','')), reverse=True)
    state['task_runs'] = [run for index, run in enumerate(ordered) if index < 200 or run.get('status') in LIVE]


def status_counts(records):
    counts = dict.fromkeys(('queued','running','finished','partial','cancelled','failed'), 0)
    for rec in records:
        status = {'done':'finished','paused':'running'}.get(rec.get('status'),rec.get('status','failed'))
        counts[status] = counts.get(status, 0) + 1
    return counts


def read(data):
    with LOCK:
        state = _load(Path(data) / 'collector-control.json')
        for key, client in list(state['clients'].items()):
            age = age_seconds(client.get('at'))
            if age > 7 * 86400:
                del state['clients'][key]
            else:
                client['online'] = age <= 120
        for command in state['commands']:
            stamp = command.get('started') or command['created']
            timeout = 1800
            timeout_message = '等待或执行超过 30 分钟，请检查插件并重新同步'
            if command['status'] == 'running':
                stamp = command.get('updated_at') or stamp
                if command.get('cancel_requested'):
                    cancel_stamp = command.get('cancel_requested_at') or stamp
                    if age_seconds(cancel_stamp) > 20:
                        finish(command, 'cancelled', '插件未及时响应取消请求，已自动中止采集任务')
                    continue
                stamp = command.get('last_progress_at') or stamp
                claimed_ver = command.get('claimed_version') or state['clients'].get(command.get('claimed_by', ''), {}).get('version')
                if version_at_least(claimed_ver, (0,24,0)):
                    timeout = 180
                    timeout_message = '采集任务超过 3 分钟未收到插件进度更新，已自动中止，请重新采集'
            if command['status'] in LIVE and age_seconds(stamp) > timeout:
                finish(command, 'failed', timeout_message)
            if command['status'] == 'queued' and command.get('target_client'):
                target = state['clients'].get(command['target_client'], {})
                if not target.get('online') or target.get('mall_id') != command['mall_id']:
                    command['target_client'] = ''
        update_runs(state)
        active = [run for run in state['task_runs'] if run.get('command_id') and run['status']=='running']
        for client in state['clients'].values():
            task = client.get('task_state') or {}
            if client['online'] and task.get('status') in ('running','paused'):
                active.append({key: client.get(key) for key in ('client_id','browser','mall_id','store_name','at')} | task)
        state['active_tasks'] = active
        active_clients = len({run.get('client_id') for run in active})
        state['summary'] = dict(status_counts(state['commands']), total=len(state['commands']), active_clients=active_clients)
        state['task_summary'] = dict(status_counts(state['task_runs']), total=len(state['task_runs']), active_clients=active_clients)
        return state


def write(data,state):
    path = Path(data) / 'collector-control.json'
    with LOCK:
        update_runs(state)
        persisted = {key:value for key,value in state.items() if key not in ('active_tasks','summary','task_summary')}
        if path.exists():
            previous = path.read_bytes()
            _decode(previous)
            _atomic_write(path.with_suffix('.bak'),previous)
        _atomic_write(path,_encode(persisted))

def set_auto_policy(data,body):
 with LOCK:
  s=read(data)
  raw_client=str(body.get('client_id') or '').strip()
  raw_mall=str(body.get('mall_id') or '').strip()
  scope=str(body.get('scope') or '').strip()
  if not scope:
   scope=raw_client or (f'mall:{raw_mall}' if re.fullmatch(r'\d+',raw_mall) else 'default')
  if scope!='default' and not re.fullmatch(r'(?:mall:\d+|[A-Za-z0-9_-]{8,80})',scope):
   raise ValueError('浏览器或店铺标识无效')
  policies=s.setdefault('auto_policies',{})
  base=dict(policies.get(scope) or (policies.get(f'mall:{raw_mall}') if raw_mall else None) or policies.get('default') or {'enabled':True,'interval_minutes':60,'silent_mode':True,'revision':1})
  enabled=body.get('enabled')
  if enabled is not None:base['enabled']=bool(enabled)
  if 'interval_minutes' in body and body['interval_minutes'] is not None:
   interval=int(body['interval_minutes'])
   if interval<15 or interval>360:raise ValueError('自动采集间隔须在 15 至 360 分钟之间')
   base['interval_minutes']=interval
  if 'silent_mode' in body and body['silent_mode'] is not None:
   base['silent_mode']=bool(body['silent_mode'])
  base['reset_backoff']=bool(body.get('reset_backoff',True))
  base['revision']=int(base.get('revision',0))+1
  base['updated_at']=now()
  policies[scope]=base
  if re.fullmatch(r'\d+',raw_mall):
   mall_key=f'mall:{raw_mall}'
   mall_prev=policies.get(mall_key) or {}
   policies[mall_key]={**base,'revision':max(int(mall_prev.get('revision',0))+1,base['revision'])}
  if scope=='default':
   for key,item in list(policies.items()):
    if key!='default':
     policies[key]={**item,'enabled':base['enabled'],'interval_minutes':base['interval_minutes'],'silent_mode':base['silent_mode'],'reset_backoff':base['reset_backoff'],'revision':max(int(item.get('revision',0)),base['revision'])+1,'updated_at':base['updated_at']}
  write(data,s)
  return {'ok':True,'scope':scope,'policy':policies[scope],'message':'已更新静默自动采集设置，浏览器插件将在数秒内自动应用'}

def _policy_for(state,client,mall=''):
 policies=state.get('auto_policies') or {}
 if client and client in policies:return policies[client]
 if mall and f'mall:{mall}' in policies:return policies[f'mall:{mall}']
 return policies.get('default') or {'enabled':True,'interval_minutes':60,'silent_mode':True,'revision':1}


def requested_stages(kind, requested):
    if requested is None:
        return TASK_STAGES[kind].copy()
    if not isinstance(requested, list) or not requested or any(key not in TASK_STAGES[kind] for key in requested):
        raise ValueError('采集步骤与任务类型不匹配')
    return [key for key in TASK_STAGES[kind] if key in requested]


def command_minimum(command):
    minimum = MIN_VERSION.get(command['kind'])
    if command['kind'] == 'full_sync' and any(stage not in LEGACY_FULL_SYNC for stage in command.get('stages', [])):
        return PARALLEL_FULL_SYNC_VERSION
    return max((0,24,0), minimum or ()) if command.get('stages') else minimum


def compatible(command, version):
    minimum = command_minimum(command)
    return not minimum or version_at_least(version, minimum)


def request(data, body):
    with LOCK:
        state = read(data)
        mall = str(body.get('mall_id') or '').strip()
        client_id = str(body.get('client_id') or '').strip()
        kind = str(body.get('task_type') or 'flow').strip()
        if not re.fullmatch('[0-9]+', mall):
            raise ValueError('请选择有效店铺后再采集')
        if kind not in TASK_STAGES:
            raise ValueError('不支持的采集任务')
        if kind == 'orders':
            validated_mall(body)
        keys = requested_stages(kind, body.get('stages'))
        if client_id and not re.fullmatch('[A-Za-z0-9_-]{8,80}', client_id):
            raise ValueError('浏览器标识无效')
        target = state['clients'].get(client_id, {})
        if not target.get('online') or target.get('mall_id') != mall:
            client_id = ''
        legacy_full_sync = (kind == 'full_sync' and body.get('stages') is None and client_id
                            and not version_at_least(target.get('version'), PARALLEL_FULL_SYNC_VERSION))
        if legacy_full_sync:
            keys = LEGACY_FULL_SYNC
        running = next((c for c in state['commands'] if c['status'] == 'running' and c['mall_id'] == mall), None)
        blocking_message = ''
        if running:
            progress = command_progress(running)
            running_stage = progress['stage_key']
            running_label = progress['stage_label'] or next((stage['label'] for stage in progress['stages']), '采集任务')
            blocking_message = f'当前浏览器正在执行「{STAGE_LABELS.get(running_stage) or running_label}」，完成后将自动开始'
        command = {
            'id': uuid.uuid4().hex, 'kind': kind, 'mall_id': mall, 'target_client': client_id,
            'created': now(), 'status': 'queued', 'cancel_requested': False, 'failed_stages': [],
            'progress_state': initial_progress(keys),
            'message': blocking_message or '等待登录这家店的浏览器插件领取采集任务',
        }
        if legacy_full_sync and not blocking_message:
            command['message'] = '等待旧版插件领取 4 项采集，重载 0.31.0 可启用全部 6 项'
        if body.get('stages') is not None:
            command['stages'] = keys
        if kind in ('ads', 'orders') and ('start_date' in body or 'end_date' in body):
            validate = orders_date_range if kind == 'orders' else ads_date_range
            start, end = validate(body.get('start_date'), body.get('end_date'))
            command.update(start_date=start.isoformat(), end_date=end.isoformat())
        if client_id and not compatible(command, target.get('version')):
            minimum = command_minimum(command)
            raise ValueError('请将当前浏览器的采集助手重新加载到 ' + '.'.join(map(str, minimum)))
        # A manual request arriving during a scheduled stage gets its own queue
        # entry. The owning browser will check this queue before the next stage.
        existing = next((c for c in state['commands'] if not c.get('scheduled')
                         and c['status'] in LIVE and c['mall_id']==mall), None)
        if existing:
            return {'command_id': existing['id'], 'status': existing['status'], 'message': '这家店已有采集请求等待或执行中，请查看记录'}
        state['commands'].insert(0, command)
        state['commands'] = [item for index,item in enumerate(state['commands']) if index < 30 or item['status'] in LIVE]
        write(data, state)
        return {'command_id': command['id'], 'status': 'queued', 'message': blocking_message or
                (command['message'] if legacy_full_sync else '已请求立即采集，等待同店插件领取')}


def cancel(data, body):
    with LOCK:
        state = read(data)
        command_id = body.get('command_id')
        mall = str(body.get('mall_id') or '').strip()
        if not command_id and not re.fullmatch('[0-9]+', mall):
            raise ValueError('请指定要取消的任务或店铺')
        command = next((item for item in state['commands']
                        if (not mall or item['mall_id']==mall)
                        and (item['id']==command_id if command_id else item['status'] in LIVE)), None)
        if not command:
            raise ValueError('找不到指定采集任务')
        if command['status'] in LIVE:
            command['cancel_requested'] = command_progress(command)['cancel_requested'] = True
            if command['status']=='queued':
                finish(command, 'cancelled', '已取消排队中的采集任务')
            else:
                command.setdefault('cancel_requested_at', now())
                if body.get('force') is True:
                    finish(command, 'cancelled', '已强制停止采集任务')
                elif not state['clients'].get(command.get('claimed_by', ''), {}).get('online'):
                    finish(command, 'cancelled', '插件当前离线，已直接取消采集任务')
                else:
                    command['message'] = '已请求取消，正在等待插件停止采集'
            write(data, state)
        return {'command_id':command['id'], 'status':command['status'], 'message':command['message'],
                'cancel_requested':bool(command.get('cancel_requested'))}


def retry(data, body):
    with LOCK:
        state = read(data)
        command = next((run for run in state['task_runs'] if run.get('command_id')==body.get('command_id') and run.get('command_id')), None)
        if not command:
            raise ValueError('找不到要重试的采集任务')
        if command['status'] not in TERMINAL:
            raise ValueError('请先等待当前采集任务结束')
        return request(data, {'mall_id': command['mall_id'], 'task_type': command['kind'],
                              'client_id': command['client_id'], 'stages': command.get('failed_stages') or None,
                              **{key: command[key] for key in ('start_date', 'end_date') if key in command}})


TASK_FIELDS = ('status','taskMode','phase','message','progress','eta','startedAt','endedAt','stats')
AUTO_FIELDS = ('enabled','interval_minutes','silent_mode','policy_revision','product_error','flow_error',
               'flow_finished_at','flow_retry_at','product_finished_at','product_retry_at','accelerator_error',
               'accelerator_finished_at','accelerator_retry_at','ads_error','ads_finished_at','ads_retry_at',
               'sidebar_checked_at','sidebar_error',
               'sidebar_probe','last_auto_stage','auth_paused','auth_paused_at','auth_reason')


def known_store(data, state, mall):
    if not mall:
        return ''
    for client in state['clients'].values():
        if client.get('mall_id') == mall and client.get('store_name'):
            return client['store_name']
    path = Path(data) / 'workbench.sqlite3'
    if not path.is_file():
        return ''
    try:
        db = sqlite3.connect(path.resolve().as_uri() + '?mode=ro', uri=True, timeout=0.05)
        try:
            row = db.execute('SELECT name FROM collector_shops WHERE mall_id=?', (mall,)).fetchone()
            return (row[0] or '') if row else ''
        finally:
            db.close()
    except sqlite3.OperationalError:
        # Pairing can precede schema creation. A heartbeat must also survive a temporarily busy DB.
        return ''


def update_client(state, body, identity):
    client_id = identity['client_id']
    previous = state['clients'].get(client_id, {})
    same_store = previous.get('mall_id') == identity['mall_id']
    task = dict(previous.get('task_state') or {}) if same_store else {}
    auto = dict(previous.get('auto_state') or {}) if same_store else {}
    if isinstance(body.get('task_state'),dict):
        task = {key:body['task_state'][key] for key in TASK_FIELDS if key in body['task_state']}
    if isinstance(body.get('auto_state'),dict):
        auto = {key:body['auto_state'][key] for key in AUTO_FIELDS if key in body['auto_state']}
    # Daily audit also emits legacy task_state events. The enclosing command owns the run in this case.
    commanded = any(c['status']=='running' and c.get('claimed_by')==client_id and c['mall_id']==identity['mall_id']
                    and c['kind']==task.get('taskMode') for c in state['commands'])
    client = {**identity, 'task_state': {} if commanded else task, 'auto_state': auto, 'online':True}
    state['clients'][client_id] = client
    if not commanded and isinstance(body.get('task_state'),dict) and task.get('status') and task.get('startedAt'):
        run_id = f"{client_id}:{task.get('taskMode','unknown')}:{task['startedAt']}"
        run = next((run for run in state['task_runs'] if run.get('id')==run_id), None)
        if run is None:
            run = {'id':run_id, 'created_at':identity['at']}
            state['task_runs'].append(run)
        run.update(**identity, updated_at=identity['at'])
        run.update(task)
    return client


def scheduled_command(state, identity, client, stages):
    """Register only locally due work, atomically with the authenticated claim."""
    mall = identity['mall_id']
    policy = _policy_for(state, identity['client_id'], mall)
    auto = client['auto_state']
    if (not mall or not version_at_least(identity['version'], (0,24,0))
            or auto.get('auth_paused') or not auto.get('enabled') or not policy.get('enabled')
            or auto.get('policy_revision') != policy.get('revision')):
        return None
    if any(item['mall_id']==mall and item['status'] in LIVE for item in state['commands']):
        return None
    if not isinstance(stages, list) or not stages or not all(isinstance(key,str) for key in stages):
        return None
    kind = next((kind for kind in ('product_status','accelerator_status','flow','ads','order_deadlines')
                 if all(key in TASK_STAGES[kind] for key in stages)), None)
    if not kind or not compatible({'kind':kind, 'stages':stages}, identity['version']):
        return None
    due = requested_stages(kind, stages)
    # Separate Chrome/Edge profiles have independent local schedules. A recent
    # successful stage (or explicit cancellation) applies to the whole shop.
    interval = policy.get('interval_minutes', 60) * 60
    for run in state['task_runs']:
        if run.get('mall_id')!=mall or not run.get('command_id') or run['status'] not in TERMINAL:
            continue
        age = age_seconds(run.get('endedAt'))
        for stage in run.get('progress_state', {}).get('stages', []):
            key = stage['key']
            if key not in due:
                continue
            completed = stage['status']=='finished' or run['status']=='cancelled'
            if age < (interval if completed else 180):
                due.remove(key)
    if not due:
        return None
    command = {
        'id':uuid.uuid4().hex, 'kind':kind, 'mall_id':mall, 'target_client':identity['client_id'],
        'created':identity['at'], 'status':'queued', 'scheduled':True, 'stages':due,
        'cancel_requested':False, 'failed_stages':[], 'progress_state':initial_progress(due),
    }
    state['commands'].insert(0, command)
    state['commands'] = [item for index,item in enumerate(state['commands']) if index < 30 or item['status'] in LIVE]
    return command


def claim_command(command, identity):
    legacy_full_sync = (command['kind'] == 'full_sync' and not command.get('stages')
                        and not version_at_least(identity['version'], PARALLEL_FULL_SYNC_VERSION))
    if command['kind'] == 'full_sync' and not command.get('stages'):
        keys = LEGACY_FULL_SYNC if legacy_full_sync else TASK_STAGES['full_sync']
        command['progress_state'] = initial_progress(keys)
        command['stages'] = keys.copy()
    command.update(status='running', started=identity['at'], updated_at=identity['at'],
                   last_progress_at=identity['at'], claimed_version=identity['version'],
                   claimed_by=identity['client_id'], claimed_browser=identity['browser'],
                   store_name=identity['store_name'],
                   message=f'{identity["browser"] or "浏览器"} 已领取采集任务，正在静默检查 {identity["store_name"] or identity["mall_id"]}'
                   + ('；当前扩展采集 4 项，重载 0.31.0 可启用全部 6 项' if legacy_full_sync else ''))


def bridge(data, body):
    with LOCK:
        state = read(data)
        client_id = str(body.get('client_id') or '').strip()
        if not re.fullmatch('[A-Za-z0-9_-]{8,80}', client_id):
            return {'command':None, 'pending':False, 'cancel_requested':False, 'auto_policy':_policy_for(state,'')}
        mall = str(body.get('mall_id') or '').strip()
        if not re.fullmatch('[0-9]+', mall):
            mall = ''
        browser = str(body.get('browser') or '')[:30]
        store = str(body.get('store_name') or '').strip()[:120] or known_store(data, state, mall)
        message = str(body.get('message') or '')[:500]
        identity = {'client_id':client_id, 'mall_id':mall, 'browser':browser, 'store_name':store,
                    'version':str(body.get('version') or ''), 'message':message, 'at':now()}
        client = update_client(state, body, identity)
        state['heartbeat'] = identity
        command = None
        cancel_requested = False
        progress_id = body.get('progress_id')
        finished_id = body.get('finished_id')
        for item in state['commands']:
            if item.get('claimed_by') != client_id:
                continue
            if item['status'] == 'cancelled' and item['mall_id'] == mall and item['id'] == progress_id:
                # The worker may still be running when the server forces cancellation.
                cancel_requested = True
            if item['status'] != 'running':
                continue
            if item['id'] in (progress_id, finished_id):
                if item['mall_id'] != mall:
                    continue
                if item['id'] == finished_id:
                    status = body.get('status')
                    if status not in TERMINAL:
                        status = 'failed' if body.get('error') else 'finished'
                    apply_progress(item, body)
                    finish(item, status, str(body.get('error') or message or '采集完成')[:500])
                else:
                    apply_progress(item, body)
                    item.update(message=message or item['message'], updated_at=identity['at'],
                                last_progress_at=identity['at'])
            else:
                declared_idle = 'active_command_id' in body and str(body.get('active_command_id') or '') != item['id']
                legacy_poll = (body.get('claim') is True
                               and not any(key in body for key in ('active_command_id', 'progress_id', 'finished_id')))
                stamp = item.get('last_progress_at') or item.get('updated_at') or item.get('started') or item['created']
                if declared_idle or (legacy_poll and (item.get('cancel_requested') or age_seconds(stamp) >= 15)):
                    if item.get('cancel_requested'):
                        finish(item, 'cancelled', '插件已重新连接，已自动取消中断的采集任务')
                    else:
                        finish(item, 'failed', '浏览器插件已重启或连接重置，上次未完成的采集已自动中止，可重新采集')
            if item['status'] == 'running' and item['mall_id'] == mall and item.get('cancel_requested'):
                cancel_requested = True
        can_claim = (body.get('claim') and not client['auto_state'].get('auth_paused')
                     and not any(item['status'] == 'running' and (item['mall_id'] == mall or item.get('claimed_by') == client_id)
                                 for item in state['commands']))
        for item in state['commands']:
            if item['mall_id'] != mall:
                continue
            if item['status']!='queued' or (item.get('target_client') and item['target_client']!=client_id):
                continue
            if not compatible(item, identity['version']):
                continue
            if body.get('blocked_reason') and not body.get('claim'):
                item.update(message=str(body['blocked_reason'])[:500], updated_at=identity['at'])
            elif can_claim:
                claim_command(item, identity)
                command = item
                break
        if command is None and can_claim and body.get('claim') is True and not body.get('blocked_reason') and body.get('scheduled_stages'):
            command = scheduled_command(state, identity, client, body['scheduled_stages'])
            if command:
                claim_command(command, identity)
        pending = any(item['status'] in LIVE and item['mall_id']==mall and compatible(item,identity['version'])
                      and (not item.get('target_client') or item['target_client']==client_id)
                      and (not item.get('claimed_by') or item['claimed_by']==client_id) for item in state['commands'])
        write(data, state)
        return {'command':command, 'pending':pending, 'cancel_requested':cancel_requested, 'supports_schedule':True, 'supports_order_deadlines':True,
                'auto_policy':_policy_for(state,client_id,mall)}
