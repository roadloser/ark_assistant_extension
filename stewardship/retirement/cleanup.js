// 限定本组记录复用原归岗器，其他组仍留在宿舍培养感情。
async function restoreShelterRetirementParents(runtime, context, flow = runtime.flow) {
  const previousFlow = runtime.flow;
  const previousCleanup = runtime.cleanup;
  const scoped = Object.create(runtime);
  scoped.entries = runtime.entries.filter(entry => entry.status === 'waiting' && (flow ? entry.flowId === flow.id
    : !runtime.flows.some(item => item.id === entry.flowId)));
  scoped.hasPending = () => Boolean(runtime.pending) || scoped.entries.some(entry => entry.status === 'waiting');
  if (!scoped.entries.length && !runtime.pending) return true;
  runtime.flow = flow;
  runtime.cleanup = true;
  try { return await restoreShelterLeveling(scoped, context); }
  finally {
    runtime.entries = runtime.entries.filter(entry => entry.status === 'waiting');
    runtime.flow = previousFlow;
    runtime.cleanup = previousCleanup;
    await runtime.store.save();
  }
}

async function reconcileShelterRetirementAction(runtime, context) {
  if (!runtime.pending) return;
  const pending = runtime.pending;
  const flow = runtime.flows.find(item => item.id === pending.flowId);
  runtime.flow = flow ?? null;
  try { await runtime.actions.reconcile(); }
  catch (error) {
    if (error.permanent && pending.action.type === 'retire' && flow &&
        context.getView().state.residents.some(item => item.id === flow.target.id)) {
      flow.phase = 'preparing';
      await runtime.store.save();
    }
    throw error;
  }
}

async function stopShelterRetirement(runtime, context) {
  if (!context.getView()) return;
  runtime.cleanup = true;
  try {
    await runtime.load();
    if (!runtime.flows.length && !runtime.hasPending()) return;
    await context.read();
    await reconcileShelterRetirementAction(runtime, context);
    for (const flow of runtime.flows) if (flow.phase === 'preparing') flow.phase = 'returning';
    await runtime.store.save();
    await maintainShelterRetirementFlows(runtime, context);
    runtime.message = runtime.flows.length || runtime.hasPending()
      ? '已保存退休补员队列与归岗记录，下次托管继续确认'
      : '已取消未退休的准备组并恢复亲本原岗';
    context.log(`生育退休：${runtime.message}。`);
  } catch (error) {
    runtime.message = `收尾等待：${error.message}`;
    context.log(`生育退休：${runtime.message}；记录保留。`);
  } finally { runtime.flow = null; runtime.cleanup = false; }
}
