function createShelterRetirementRuntime(task, options, context, birth) {
  const runtime = {
    task, birth, enabled: options.retirementEnabled === true, flows: [], flow: null, entries: [], pending: null,
    busy: false, cleanup: false, message: '', state: 'idle',
    snapshot() {
      return { enabled: this.enabled, phase: this.pending ? 'confirming' : this.flows.length ? 'processing' : 'idle',
        message: this.message, preparing: this.flows.filter(flow => flow.phase === 'preparing').length,
        awaitingBirth: this.flows.filter(flow => flow.phase === 'awaiting-birth').length };
    },
    needsQuick() { return this.enabled || this.flows.length > 0 || this.hasPending(); },
    say(message) {
      this.message = message;
      context.logQuiet(`retirement:${this.flow?.id ?? 'queue'}:${message}`, `生育退休：${message}。`, 10 * 60000);
    }
  };
  runtime.store = createShelterRetirementState(runtime, context);
  runtime.load = async () => {
    await runtime.store.load();
    if (!runtime.flows.length) return;
    const ids = new Set(runtime.flows.flatMap(flow => flow.parentIds));
    // 组记录先落盘后再转移普通自动生育的归岗所有权，所有预备组使用原岗。
    task.parentReturns = task.parentReturns.filter(entry => !ids.has(entry.residentId));
    task.autoPairs = task.autoPairs.filter(pair => !pair.ids.some(id => ids.has(id)));
    for (const id of ids) if (!task.autoParents.includes(id)) task.autoParents.push(id);
    task.autoAssigned = task.autoAssigned.filter(id => !ids.has(id));
  };
  initializeShelterRetirementActions(runtime, context);
  runtime.placeParents = createShelterRetirementPlacement(runtime, context);
  runtime.finishStop = () => stopShelterRetirement(runtime, context);
  runtime.step = async () => {
    if (runtime.busy || context.stopped()) return;
    runtime.busy = true;
    try {
      await runtime.load();
      if (!runtime.enabled && !runtime.flows.length && !runtime.hasPending()) return;
      await context.read();
      await reconcileShelterRetirementAction(runtime, context);
      const confirmed = await maintainShelterRetirementFlows(runtime, context);
      if (!runtime.enabled || context.stopped()) return;
      // 已就绪的组先消费，不为补齐其他预备组额外等待。
      if (confirmed) await retireShelterReadyFlows(runtime, context);
      await prepareShelterRetirementFlows(runtime, context);
      if (confirmed && !context.stopped()) await retireShelterReadyFlows(runtime, context);
      runtime.flow = null;
      reportShelterRetirementPipeline(runtime, context);
    } catch (error) {
      if (error.fatal || error.stopped || context.stopped()) throw error;
      runtime.say(`本模块暂停：${error.message}；保留队列，其他托管步骤继续`);
    } finally { runtime.flow = null; runtime.busy = false; }
  };
  return runtime;
}
