// A claimed command owns one worker context and one ordered progress stream.
const wbStageDefinitions = {
  products: ['在售商品', 3, '页'], activities: ['当前活动报名', 2, '页'],
  accelerators: ['加速器状态', 4, '批'], flow: ['店铺流量', 2, '个范围'],
  ads: ['商品推广', 2, '天'],
  orders: ['订单与出单价', 3, '天'],
  daily_audit: ['每日必做巡检', 1, '步'],
};
const wbCommandStages = {
  product_status: ['products','activities'], accelerator_status: ['accelerators'],
  full_sync: ['products','activities','accelerators','flow'], flow: ['flow'], daily_audit:['daily_audit'],
  ads: ['ads'], analytics: ['flow','ads'],
  orders: ['orders'],
};
let wbActiveCommand = null;

async function wbExecuteCommand(tab, command, context, identity) {
  const allowed = wbCommandStages[command.kind];
  const keys = command.stages?.length ? command.stages : allowed;
  if (!allowed || !keys?.length || keys.some(key => !allowed.includes(key)) ||
      !/^\d+$/.test(command.mall_id) || String(identity.current_mall_id) !== command.mall_id) throw Error('采集指令的店铺或阶段无效');
  const stages = keys.map(key => ({key, label:wbStageDefinitions[key][0], status:'pending',
    summary:'', duration_sec:0, error:''}));
  const weight = stage => wbStageDefinitions[stage.key][1];
  const totalWeight = stages.reduce((sum, stage) => sum + weight(stage), 0);
  const started = Date.now();
  const state = {percent:0, stage_index:0, stage_total:stages.length, stage_key:'', stage_label:'',
    current:0, total:0, unit:'', items_collected:0, items_total:0, elapsed_sec:0,
    eta_sec:null, stages, failed_stages:[], cancel_requested:false};
  let currentStage, stageStarted = started, workerId, lastSent = -Infinity, lastPercent = -1;
  let queue = Promise.resolve(), finished = false;
  const run = {
    identity, command, scheduled:command.scheduled===true, onWorkerTab(id) { workerId = id; },
    cancelled: () => state.cancel_requested,
    checkCancelled() { if (state.cancel_requested) throw Error('用户已取消采集'); },
  };
  function updateClock() {
    state.elapsed_sec = Math.round((Date.now()-started)/1000);
    if (currentStage?.status === 'running') currentStage.duration_sec = (Date.now()-stageStarted)/1000;
    const fraction = state.total > 0 ? Math.min(1,state.current/state.total) : 0;
    const completed = stages.reduce((sum, stage) => sum + weight(stage) *
      (stage.status === 'finished' || stage.status === 'failed' ? 1 : stage.status === 'running' ? fraction : 0), 0);
    state.percent = Math.max(state.percent, Math.min(100, Math.round(1000*completed/totalWeight)/10));
    state.eta_sec = state.percent > 0 ? Math.round(state.elapsed_sec*(100-state.percent)/state.percent) : null;
  }
  function report(message, counts, force=false) {
    if (finished) return queue;
    if (message && currentStage) currentStage.summary = message;
    for (const key of ['current','total','items_collected','items_total']) {
      if (Number.isFinite(counts?.[key]) && counts[key] >= 0) state[key] = counts[key];
    }
    if (typeof counts?.unit === 'string') state.unit = counts.unit;
    updateClock();
    if (!force && Date.now()-lastSent < 800 && Math.abs(state.percent-lastPercent)<2) return queue;
    lastSent = Date.now();
    lastPercent = state.percent;
    // Coalesce page updates while a previous POST is awaiting the local backend.
    if (active.pending && !force) return queue;
    active.pending = true;
    queue = queue.then(async () => {
      active.pending = false;
      const result = await wbControlPost({...context, claim:false, progress_id:command.id,
        message:currentStage?.summary, progress_state:state});
      if (result.cancel_requested && !state.cancel_requested) {
        state.cancel_requested = true;
        await wbReleaseStageWorker(run);
      }
    }).catch(() => {}); // The next heartbeat also carries the full progress state.
    return queue;
  }
  const active = {
    pending:false, heartbeat:() => active.pending ? queue : report('',null,true),
    progress(id, data) {
      if (id !== workerId || !currentStage || currentStage.status !== 'running') return;
      if (currentStage.key === 'orders' && ['orders','money'].includes(data?.stage)) {
        if(run.orderProgress)void report(data.message,run.orderProgress(data));
        return;
      }
      if (data?.stage !== currentStage.key || !['products','activities','ads'].includes(data.stage)) return;
      void report(data.message,{...data, items_collected:data.items_collected ?? data.rows});
    },
  };
  wbActiveCommand = active;
  const timer = setInterval(() => { if (Date.now()-lastSent >= 1500) void active.heartbeat(); },1500);
  let status;
  try {
    for (const [index, stage] of stages.entries()) {
      if (state.cancel_requested) break;
      currentStage = stage;
      run.stage = stage.key;
      stageStarted = Date.now();
      Object.assign(state,{stage_index:index+1,stage_key:stage.key,stage_label:stage.label,
        current:0,total:0,unit:wbStageDefinitions[stage.key][2],items_collected:0,items_total:0});
      stage.status = 'running';
      await report('正在采集'+stage.label,null,true);
      try {
        run.checkCancelled();
        const tick = {products:wbProductStatusTick,activities:wbProductStatusTick,
          accelerators:wbAcceleratorStatusTick,flow:wbAutoTick,
          ...(stage.key==='orders'?{orders:wbOrdersTick}:{}),
          ...(stage.key==='ads'?{ads:wbAdsTick}:{})}[stage.key];
        const result = tick ? await tick(tab,true,command.mall_id,report,run) :
          await wbRunDailyAudit(tab,command,context,report,run);
        run.checkCancelled();
        const reason = stage.key === 'ads' ? result.adsError : stage.key === 'accelerators' ? result.acceleratorError :
          ['activities','products'].includes(stage.key) ? result.productError : result.error;
        const completedAt = stage.key === 'ads' ? result.adsFinishedAt :
          stage.key === 'accelerators' ? result.acceleratorFinishedAt : result.finishedAt;
        if(stage.key==='orders' && !completedAt && !reason && !result.scopeMismatch && !result.authPaused)throw Error('订单阶段未确认完成');
        if (result.authPaused || result.scopeMismatch || reason || (result.error && !completedAt)) {
          throw Object.assign(Error(result.authPaused ? WB_AUTH_REQUIRED : reason || result.error || '店铺校验失败'),
            {stop:result.authPaused || result.scopeMismatch});
        }
        stage.status = 'finished';
        stage.summary = result.message || stage.label+'已完成';
      } catch (error) {
        if (state.cancel_requested) { stage.status = 'cancelled'; break; }
        stage.status = 'failed';
        stage.error = String(error.message || error);
        stage.summary = stage.error;
        state.failed_stages.push(stage.key);
        if (error.stop || error.scopeMismatch || error.authExpired || (await wbAutoRead()).authPaused) {
          for (const remaining of stages.slice(index+1)) {
            remaining.status = 'failed';
            remaining.error = '本轮已中止，需重新验证店铺后采集';
            state.failed_stages.push(remaining.key);
          }
          break;
        }
      } finally { stage.duration_sec = (Date.now()-stageStarted)/1000; }
      await report(stage.summary,null,true);
    }
    await queue;
    status = state.cancel_requested ? 'cancelled' : !state.failed_stages.length ? 'finished' :
      stages.some(stage => stage.status === 'finished') ? 'partial' : 'failed';
  } finally {
    clearInterval(timer);
    finished = true;
    await queue;
    try { await wbReleaseStageWorker(run); }
    finally { wbActiveCommand = null; }
  }
  updateClock();
  state.eta_sec = null;
  if (state.cancel_requested) status = 'cancelled';
  const error = stages.filter(stage => stage.error).map(stage => stage.label+'：'+stage.error).join('；');
  const message = {cancelled:'任务已取消',finished:['ads','orders'].includes(command.kind) ? stages[0].summary : '已完成'+stages.map(stage => stage.label).join('、'),
    failed:error,partial:'部分完成；'+error}[status];
  await wbAutoWrite({controlError:error});
  return {status, message, error, progress_state:state, failed_stages:state.failed_stages};
}
