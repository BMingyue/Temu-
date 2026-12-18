// The command owns cancellation. Each domain owns one worker and progress stream.
const wbStageDefinitions = {
  products: ['在售商品', 3, '页'], activities: ['当前活动报名', 2, '页'],
  accelerators: ['加速器状态', 4, '批'], flow: ['店铺流量', 2, '个范围'],
  ads: ['商品推广', 2, '天'], orders: ['订单与出单价', 3, '天'],
  order_deadlines: ['订单时效', 1, '单'],
  daily_audit: ['每日必做巡检', 1, '步'],
};
const wbCommandStages = {
  product_status: ['products','activities'], accelerator_status: ['accelerators'],
  full_sync: ['products','activities','accelerators','flow','ads','orders'],
  order_deadlines: ['order_deadlines'],
  flow: ['flow'], ads: ['ads'], analytics: ['flow','ads'], orders: ['orders'], daily_audit: ['daily_audit'],
};
const wbCollectorTracks = [['products','activities'], ['flow','accelerators'], ['orders','order_deadlines'], ['ads'], ['daily_audit']];
let wbActiveCommand = null;

function wbExecuteCommand(tab, command, context, identity) {
  const run = () => wbRunCommand(tab, command, context, identity);
  return typeof wbWithKeepAlive === 'function' ? wbWithKeepAlive(run) : run();
}

async function wbRunCommand(tab, command, context, identity) {
  const allowed = wbCommandStages[command.kind];
  const keys = command.stages?.length ? command.stages : allowed;
  if (!allowed || !keys?.length || new Set(keys).size !== keys.length || keys.some(key => !allowed.includes(key)) ||
      !/^\d+$/.test(command.mall_id) || String(identity.current_mall_id) !== command.mall_id) throw Error('采集指令的店铺或阶段无效');
  const stages = keys.map(key => ({key, label:wbStageDefinitions[key][0], unit:wbStageDefinitions[key][2], status:'pending',
    current:0, total:0, items_collected:0, items_total:0, summary:'', duration_sec:0, error:''}));
  const byKey = new Map(stages.map(stage => [stage.key, stage]));
  const weight = stage => wbStageDefinitions[stage.key][1];
  const totalWeight = stages.reduce((sum, stage) => sum + weight(stage), 0);
  const started = Date.now();
  const state = {percent:0, stage_index:0, stage_total:stages.length, stage_key:'', stage_label:'',
    current:0, total:0, unit:'', items_collected:0, items_total:0, elapsed_sec:0,
    eta_sec:null, stages, running_stages:[], failed_stages:[], cancel_requested:false};
  const countFields = ['current','total','items_collected','items_total'];
  const tracksByTab = new Map();
  const controller = new AbortController();
  let featuredStage, lastSent = -Infinity, lastPercent = -1, stoppedFor = '';
  let queue = Promise.resolve(), pending = false, finished = false, cleanup = Promise.resolve();
  let resolveProducts;
  const productsSettled = new Promise(resolve => { resolveProducts = resolve; });
  const tracks = wbCollectorTracks.map(track => ({
    stages:track.map(key => byKey.get(key)).filter(Boolean),
    identity, command, scheduled:command.scheduled===true, collection:controller, signal:controller.signal,
    onWorkerTab(id) {
      if (this.workerTabId != null) tracksByTab.delete(this.workerTabId);
      this.workerTabId = id;
      if (id != null) tracksByTab.set(id,this);
    },
    cancelled: () => controller.signal.aborted,
    checkCancelled() { if (controller.signal.aborted) throw controller.signal.reason; },
  })).filter(track => track.stages.length);
  function abort(reason, cancelled=false) {
    if (controller.signal.aborted) return;
    state.cancel_requested = cancelled;
    stoppedFor = reason;
    controller.abort(Error(reason));
    resolveProducts();
    cleanup = Promise.allSettled(tracks.map(track => wbReleaseStageWorker(track)));
  }
  function updateClock() {
    const now = Date.now();
    state.elapsed_sec = Math.round((now-started)/1000);
    const running = tracks.filter(track => track.currentStage?.status === 'running');
    for (const track of running) track.currentStage.duration_sec = (now-track.stageStarted)/1000;
    state.running_stages = stages.filter(stage => stage.status === 'running').map(stage => stage.key);
    state.failed_stages = stages.filter(stage => stage.status === 'failed').map(stage => stage.key);
    const display = featuredStage?.status === 'running' ? featuredStage : running[0]?.currentStage || featuredStage;
    if (display) {
      Object.assign(state,{stage_key:display.key,stage_label:display.label,stage_index:stages.indexOf(display)+1,unit:display.unit});
      for (const key of countFields) state[key] = display[key];
    }
    const completedWeight = stages.reduce((sum, stage) => {
      const fraction = stage.status === 'finished' || stage.status === 'failed' ? 1 :
        stage.total > 0 ? Math.min(1,stage.current/stage.total) : 0;
      return sum + weight(stage)*fraction;
    }, 0);
    state.percent = Math.min(100, Math.round(1000*completedWeight/totalWeight)/10);
    state.eta_sec = state.percent > 0 ? Math.round(state.elapsed_sec*(100-state.percent)/state.percent) : null;
    return display;
  }
  function publish(force=false) {
    if (finished) return queue;
    updateClock();
    if (!force && (pending || Date.now()-lastSent < 800 && Math.abs(state.percent-lastPercent)<2)) return queue;
    pending = true;
    lastSent = Date.now();
    lastPercent = state.percent;
    queue = queue.then(async () => {
      pending = false;
      const display = updateClock();
      const result = await wbControlPost({...context, claim:false, progress_id:command.id, active_command_id:command.id,
        message:display?.summary, progress_state:state});
      if (result.cancel_requested) abort('用户已取消采集',true);
    }).catch(() => {}); // The next heartbeat sends the latest stage snapshots.
    return queue;
  }
  function report(stage,message,counts) {
    if (stage.status !== 'running' || controller.signal.aborted) return queue;
    if (message) stage.summary = message;
    for (const key of countFields) {
      if (Number.isFinite(counts?.[key]) && counts[key] >= 0) stage[key] = counts[key];
    }
    if (typeof counts?.unit === 'string') stage.unit = counts.unit;
    featuredStage = stage;
    return publish();
  }
  const active = {
    commandId:command.id,
    heartbeat:() => pending ? queue : publish(true),
    abortAuth:() => abort(WB_AUTH_REQUIRED),
    progress(id, data) {
      const track = tracksByTab.get(id), stage = track?.currentStage;
      if (stage?.status !== 'running') return;
      if (stage.key === 'orders' && ['orders','money'].includes(data?.stage)) {
        if (track.orderProgress) void report(stage,data.message,track.orderProgress(data));
      } else if (data?.stage === stage.key && ['products','activities','ads'].includes(data.stage)) {
        void report(stage,data.message,{...data,items_collected:data.items_collected ?? data.rows});
      }
    },
  };
  async function runTrack(track) {
    try {
      for (const stage of track.stages) {
        // Validate accelerator results against the latest durable catalog.
        if (stage.key === 'accelerators' && byKey.has('products')) await productsSettled;
        if (track.cancelled()) break;
        track.currentStage = stage;
        track.stage = stage.key;
        track.stageStarted = Date.now();
        stage.status = 'running';
        stage.summary = '正在采集'+stage.label;
        featuredStage = stage;
        try {
          await publish();
          track.checkCancelled();
          const reportStage = (message,counts) => report(stage,message,counts);
          let result;
          switch (stage.key) {
            case 'products':
            case 'activities':
              result = await wbProductStatusTick(tab,true,command.mall_id,reportStage,track);
              break;
            case 'flow': result = await wbAutoTick(tab,true,command.mall_id,reportStage,track); break;
            case 'accelerators': result = await wbAcceleratorStatusTick(tab,true,command.mall_id,reportStage,track); break;
            case 'order_deadlines':
            case 'orders': result = await wbOrdersTick(tab,true,command.mall_id,reportStage,track); break;
            case 'ads': result = await wbAdsTick(tab,true,command.mall_id,reportStage,track); break;
            case 'daily_audit': result = await wbRunDailyAudit(tab,command,context,reportStage,track); break;
          }
          track.checkCancelled();
          const reason = stage.key === 'ads' ? result.adsError : stage.key === 'accelerators' ? result.acceleratorError :
            ['activities','products'].includes(stage.key) ? result.productError : '';
          const completedAt = stage.key === 'ads' ? result.adsFinishedAt :
            stage.key === 'accelerators' ? result.acceleratorFinishedAt : result.finishedAt;
          if (result.authPaused || result.scopeMismatch || reason || (result.error && !completedAt)) {
            throw Object.assign(Error(result.authPaused ? WB_AUTH_REQUIRED : reason || result.error || '店铺校验失败'),
              {stop:result.authPaused || result.scopeMismatch});
          }
          if (['orders','order_deadlines'].includes(stage.key) && !completedAt) throw Error('订单阶段未确认完成');
          stage.status = 'finished';
          stage.summary = result.message || stage.label+'已完成';
        } catch (error) {
          if (state.cancel_requested) { stage.status = 'cancelled'; break; }
          stage.status = 'failed';
          stage.error = String(stoppedFor || error.message || error);
          stage.summary = stage.error;
          if (error.stop || (stage.key !== 'ads' && (error.scopeMismatch || error.authExpired || wbScopeMismatch(error)))) {
            abort(stage.error);
          }
        } finally {
          stage.duration_sec = (Date.now()-track.stageStarted)/1000;
          if (stage.key === 'products') resolveProducts();
        }
        void publish(true);
      }
    } finally {
      await wbReleaseStageWorker(track);
    }
  }

  wbActiveCommand = active;
  const timer = setInterval(() => { if (Date.now()-lastSent >= 1500) void active.heartbeat(); },1500);
  try {
    const results = await Promise.allSettled(tracks.map(runTrack));
    for (const [index,result] of results.entries()) {
      if (result.status !== 'rejected' || state.cancel_requested) continue;
      const stage = tracks[index].currentStage;
      if (!stage) continue;
      stage.status = 'failed';
      stage.error = String(result.reason?.message || result.reason);
      stage.summary = stage.error;
    }
    await queue;
  } finally {
    clearInterval(timer);
    finished = true;
    await cleanup;
    wbActiveCommand = null;
  }
  for (const stage of stages) {
    if (!['pending','running'].includes(stage.status)) continue;
    if (state.cancel_requested) stage.status = 'cancelled';
    else if (stoppedFor) {
      stage.status = 'failed';
      stage.error = '本轮已中止，需重新验证店铺后采集';
      stage.summary = stage.error;
    }
  }
  updateClock();
  state.eta_sec = null;
  const status = state.cancel_requested ? 'cancelled' : !state.failed_stages.length ? 'finished' :
    stages.some(stage => stage.status === 'finished') ? 'partial' : 'failed';
  const error = stages.filter(stage => stage.error).map(stage => stage.label+'：'+stage.error).join('；');
  const message = {cancelled:'任务已取消',finished:['ads','orders','order_deadlines'].includes(command.kind) ? stages[0].summary : '已完成'+stages.map(stage => stage.label).join('、'),
    failed:error,partial:'部分完成；'+error}[status];
  await wbAutoWrite({controlError:error});
  return {status, message, error, progress_state:state, failed_stages:state.failed_stages, stopped:Boolean(stoppedFor)};
}
