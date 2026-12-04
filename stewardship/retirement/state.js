function createShelterRetirementState(runtime, context) {
  let loaded = false;
  let key;
  let writes = Promise.resolve();
  return {
    async load() {
      if (loaded || !context.getView()) return;
      const view = context.getView();
      if (view.vaultNo == null || view.state.seed == null || !context.storage) {
        if (runtime.enabled) throw new Error('生育退休：缺少避难所身份或持久化存储，暂不执行');
        return;
      }
      key = `shelterLevelingRetirement:${view.vaultNo}:${view.state.seed}`;
      const saved = (await context.storage.get(key))[key];
      if (saved) {
        if (![1, 2].includes(saved.version) || !Array.isArray(saved.entries) ||
            saved.version === 2 && !Array.isArray(saved.flows)) throw new Error('生育退休：恢复记录格式不支持，请核对记录');
        runtime.flows = saved.version === 1 ? (saved.flow ? [saved.flow] : []) : saved.flows;
        for (const flow of runtime.flows) {
          flow.id ??= crypto.randomUUID();
          flow.beforeBirthIds ??= [];
          flow.eligiblePairs ??= [{ parentIds: [...flow.parentIds], roomId: flow.roomId }];
        }
        runtime.entries = saved.entries;
        for (const entry of runtime.entries) entry.flowId ??= runtime.flows.find(flow => flow.parentIds.includes(entry.residentId))?.id ?? null;
        runtime.pending = saved.pending ?? null;
        if (runtime.pending) runtime.pending.flowId ??= runtime.flows.find(flow => runtime.pending.action.type === 'retire'
          ? flow.target?.id === runtime.pending.action.residentId : flow.parentIds.includes(runtime.pending.action.residentId))?.id ?? null;
        runtime.message = '已恢复生育退休队列，先核对上次结果';
      }
      loaded = true;
    },
    async save() {
      if (!key) throw new Error('生育退休：存储尚未就绪');
      const snapshot = runtime.flows.length || runtime.hasPending()
        ? JSON.parse(JSON.stringify({ version: 2, flows: runtime.flows, entries: runtime.entries, pending: runtime.pending })) : null;
      writes = writes.catch(() => {}).then(() => snapshot ? context.storage.set({ [key]: snapshot }) : context.storage.remove(key));
      await writes;
    }
  };
}
