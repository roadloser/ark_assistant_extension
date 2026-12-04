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
        if (saved.version !== 1 || !Array.isArray(saved.entries)) throw new Error('生育退休：恢复记录格式不支持，请核对记录');
        runtime.flow = saved.flow;
        runtime.entries = saved.entries;
        runtime.pending = saved.pending ?? null;
        runtime.message = '已恢复生育退休记录，先核对上次结果';
      }
      loaded = true;
    },
    async save() {
      if (!key) throw new Error('生育退休：存储尚未就绪');
      const snapshot = runtime.flow || runtime.hasPending() ? JSON.parse(JSON.stringify({ version: 1, flow: runtime.flow, entries: runtime.entries, pending: runtime.pending })) : null;
      writes = writes.catch(() => {}).then(() => snapshot ? context.storage.set({ [key]: snapshot }) : context.storage.remove(key));
      await writes;
    }
  };
}
