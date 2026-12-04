async function restoreShelterRetirementParents(runtime, context) {
  try { return await restoreShelterLeveling(runtime, context); }
  finally { await runtime.store.save(); }
}

async function reconcileShelterRetirementAction(runtime, context) {
  if (!runtime.pending) return;
  const type = runtime.pending.action.type;
  try { await runtime.actions.reconcile(); }
  catch (error) {
    if (error.permanent && type === 'retire' && context.getView().state.residents.some(item => item.id === runtime.flow.target.id)) {
      runtime.flow.phase = 'preparing';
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
    if (!runtime.flow && !runtime.hasPending()) return;
    await context.read();
    await reconcileShelterRetirementAction(runtime, context);
    if (!runtime.flow) { await restoreShelterRetirementParents(runtime, context); return; }
    if (runtime.flow.phase === 'preparing') runtime.flow.phase = 'returning';
    const { birth, child } = shelterRetirementReplacement(runtime, context.getView());
    if (runtime.flow.phase === 'awaiting-pregnancy' && shelterRetirementConfirmed(runtime.flow, context.getView()) && (birth || child)) {
      runtime.flow.phase = 'awaiting-birth';
    }
    if (runtime.flow.phase !== 'awaiting-pregnancy') await restoreShelterRetirementParents(runtime, context);
    if (runtime.flow.phase === 'returning' && !runtime.hasPending()) {
      runtime.flow = null;
      runtime.message = '已取消本次退休准备并恢复亲本原岗';
    } else runtime.message = '已保存生育退休进度，下次托管继续补员与归岗';
    await runtime.store.save();
    context.log(`生育退休：${runtime.message}。`);
  } catch (error) {
    runtime.message = `收尾等待：${error.message}`;
    context.log(`生育退休：${runtime.message}；记录保留。`);
  } finally { runtime.cleanup = false; }
}
