"""Local collector commands and per-browser extension heartbeats."""
import json,re,uuid,threading,os,tempfile
from datetime import datetime,timezone
from pathlib import Path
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
   temporary.replace(path)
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

def read(data):
 p=Path(data)/'collector-control.json'
 with LOCK:
  s=_load(p)
 for c in s['commands']:
  if c['status'] in ('queued','running') and (datetime.now(timezone.utc)-datetime.fromisoformat(c.get('started',c['created']))).total_seconds()>1800:c.update(status='failed',message='等待或执行超过 30 分钟，请检查插件并重新同步')
 statuses={'queued':0,'running':0,'finished':0,'failed':0}
 for command in s['commands']:
  statuses[command.get('status','failed')]=statuses.get(command.get('status','failed'),0)+1
 active=[]
 for client in s['clients'].values():
  task=client.get('task_state') or {}
  if task.get('status') in ('running','paused','failed'):
   active.append({'client_id':client.get('client_id'),'browser':client.get('browser'),'mall_id':client.get('mall_id'),'store_name':client.get('store_name'),'at':client.get('at'),**task})
 s['summary']={**statuses,'total':len(s['commands']),'active_clients':len(active)}
 task_statuses={'queued':0,'running':0,'finished':0,'failed':0}
 for task in s['task_runs']:
  status='finished' if task.get('status') in ('done','finished') else task.get('status','failed')
  if status=='paused':status='running'
  task_statuses[status]=task_statuses.get(status,0)+1
 s['task_summary']={**task_statuses,'total':len(s['task_runs']),'active_clients':len(active)}
 s['active_tasks']=active
 return s
def write(data,state):
 p=Path(data)/'collector-control.json'
 with LOCK:
  if p.exists():
   previous=p.read_bytes()
   _decode(previous)
   _atomic_write(p.with_suffix('.bak'),previous)
  _atomic_write(p,_encode(state))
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

def request(data,body):
 with LOCK:
  s=read(data)
  mall=str(body.get('mall_id','')).strip()
  kind=str(body.get('task_type') or 'flow').strip()
  client=str(body.get('client_id','')).strip()
  if not re.fullmatch(r'\d+',mall):raise ValueError('请选择有效店铺后再采集')
  if kind not in ('flow','daily_audit','product_status','accelerator_status','full_sync'):raise ValueError('不支持的采集任务')
  if kind=='accelerator_status' and client and client in s['clients'] and not version_at_least(s['clients'][client].get('version'),(0,20,10)):raise ValueError('请先将当前浏览器的采集助手重新加载到 0.20.10，再更新全部在售商品的加速器状态')
  if kind=='full_sync' and client and client in s['clients'] and not version_at_least(s['clients'][client].get('version'),(0,21,0)):raise ValueError('请先在浏览器扩展管理页重新加载统一助手到 0.21.0，再运行一键全量静默同步')
  if kind=='product_status' and client and client in s['clients'] and not version_at_least(s['clients'][client].get('version'),(0,19,2)):raise ValueError('请先将当前浏览器的采集助手重新加载到 0.19.2，再更新商品状态')
  if client and not re.fullmatch(r'[A-Za-z0-9_-]{8,80}',client):raise ValueError('浏览器标识无效')
  if kind=='daily_audit' and client and client in s['clients'] and not version_at_least(s['clients'][client].get('version'),(0,18,3)):raise ValueError('当前浏览器的 Temu 数据采集助手需要重新加载到 0.18.3 后才能运行每日必做')
  if any(c['status'] in ('queued','running') and c.get('mall_id')==mall for c in s['commands']):return {'message':'这家店已有采集请求等待或执行中，请查看记录'}
  labels={'accelerator_status':'加速器状态采集','product_status':'商品状态采集','daily_audit':'每日必做巡检','full_sync':'全量静默同步（商品＋活动＋加速器＋流量）','flow':'流量采集'}
  label=labels[kind]
  s['commands'].insert(0,{'id':uuid.uuid4().hex,'kind':kind,'mall_id':mall,'target_client':client,'created':now(),'status':'queued','message':f'等待登录这家店的浏览器插件领取{label}；其他店铺不会领取'})
  s['commands']=s['commands'][:30];write(data,s);return {'message':'已请求立即采集（后台静默执行）；插件约 5 秒内响应','command_id':s['commands'][0]['id']}
def bridge(data,body):
 with LOCK:
  s=read(data)
  client=str(body.get('client_id','')).strip();mall=str(body.get('mall_id','')).strip()
  browser=str(body.get('browser',''))[:30];store=str(body.get('store_name',''))[:120]
  if client and re.fullmatch(r'[A-Za-z0-9_-]{8,80}',client):
   previous=s['clients'].get(client,{})
   task=body.get('task_state') if isinstance(body.get('task_state'),dict) else previous.get('task_state',{})
   safe_task={key:task.get(key) for key in ['status','taskMode','phase','message','progress','eta','startedAt','endedAt','stats'] if key in task}
   auto=body.get('auto_state') if isinstance(body.get('auto_state'),dict) else previous.get('auto_state',{})
   safe_auto={key:auto.get(key) for key in ['enabled','interval_minutes','silent_mode','policy_revision','product_error','flow_error','flow_finished_at','flow_retry_at','product_finished_at','product_retry_at','accelerator_error','accelerator_finished_at','accelerator_retry_at','sidebar_checked_at','sidebar_error','sidebar_probe','last_auto_stage','auth_paused','auth_paused_at','auth_reason'] if key in auto}
   s['clients'][client]={'client_id':client,'browser':browser,'mall_id':mall if re.fullmatch(r'\d+',mall) else '',
                         'store_name':store,'version':str(body.get('version','')),'message':str(body.get('message',''))[:500],'at':now(),'task_state':safe_task,'auto_state':safe_auto}
   if safe_task.get('status') and safe_task.get('startedAt'):
    run_id=f"{client}:{safe_task.get('taskMode','unknown')}:{safe_task['startedAt']}"
    record=next((item for item in s['task_runs'] if item.get('id')==run_id),None)
    update={'id':run_id,'client_id':client,'browser':browser,'mall_id':mall if re.fullmatch(r'\d+',mall) else '',
            'store_name':store,'updated_at':now(),**safe_task}
    if record:record.update(update)
    else:s['task_runs'].insert(0,{'created_at':now(),**update})
    s['task_runs']=sorted(s['task_runs'],key=lambda item:str(item.get('updated_at','')),reverse=True)[:200]
  s['heartbeat']={'at':now(),'version':str(body.get('version','')),'message':str(body.get('message',''))[:500],
                  'client_id':client,'browser':browser,'mall_id':mall,'store_name':store}
  if body.get('finished_id'):
   for c in s['commands']:
    if c['id']==body['finished_id'] and c['status']=='running' and (not c.get('claimed_by') or c.get('claimed_by')==client):c.update(status='failed' if body.get('error') else 'finished',finished=now(),message=str(body.get('error') or body.get('message') or '采集完成')[:500])
  if body.get('progress_id'):
   for c in s['commands']:
    if c['id']==body['progress_id'] and c['status']=='running' and c.get('claimed_by')==client:
     c.update(message=str(body.get('message') or '采集中')[:500],updated_at=now())
  if body.get('blocked_reason') and not body.get('claim'):
   for c in s['commands']:
    if c['status']=='queued' and c.get('mall_id')==mall and (not c.get('target_client') or c['target_client']==client):
     c.update(message=str(body['blocked_reason'])[:500],updated_at=now())
  command=None
  if body.get('claim') and client and re.fullmatch(r'\d+',mall):
   for c in s['commands']:
    compatible=(c.get('kind')!='accelerator_status' or version_at_least(body.get('version'),(0,20,10))) and (c.get('kind')!='full_sync' or version_at_least(body.get('version'),(0,21,0))) and (c.get('kind')!='daily_audit' or version_at_least(body.get('version'),(0,18,3))) and (c.get('kind')!='product_status' or version_at_least(body.get('version'),(0,19,2)))
    if c['status']=='queued' and compatible and c.get('mall_id')==mall and (not c.get('target_client') or c.get('target_client')==client):
     labels={'accelerator_status':'加速器状态采集','product_status':'商品状态采集','daily_audit':'每日必做巡检','full_sync':'全量静默同步','flow':'流量采集'}
     label=labels.get(c.get('kind'),'流量采集')
     c.update(status='running',started=now(),claimed_by=client,claimed_browser=browser,message=f'{browser or "浏览器"} 已领取{label}，正在静默检查 {store or mall}');command=dict(c);break
  pending=any(c['status'] in ('queued','running') and c.get('mall_id')==mall and (not c.get('target_client') or c['target_client']==client) for c in s['commands'])
  write(data,s);return {'command':command,'pending':pending,'auto_policy':_policy_for(s,client,mall)}
