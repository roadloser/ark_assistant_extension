function createShelterRetirementRuntime(task, options, context, birth) {
  const runtime = {
    task, birth, enabled: options.retirementEnabled === true, flow: null, entries: [], pending: null,
    busy: false, cleanup: false, message: '', state: 'idle',
    snapshot() { return { enabled: this.enabled, phase: this.flow?.phase ?? 'idle', message: this.message }; },
    needsQuick() { return this.enabled || Boolean(this.flow) || this.hasPending(); },
    say(message) {
      this.message = message;
      context.logQuiet(`retirement:${this.flow?.target.id ?? 'idle'}:${message}`, `生育退休：${message}。`, 10 * 60000);
    }
  };
  runtime.store = createShelterRetirementState(runtime, context);
  runtime.load = async () => {
    await runtime.store.load();
    if (!runtime.flow) return;
    const ids = new Set(runtime.flow.parentIds);
    // 接管已有自动生育配对时沿用其原岗；持久化之后才转移记录所有权。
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
      if (!runtime.enabled && !runtime.flow && !runtime.hasPending()) return;
      await context.read();
      await reconcileShelterRetirementAction(runtime, context);
      if (!runtime.flow && runtime.hasPending()) await restoreShelterRetirementParents(runtime, context);
      if (!runtime.enabled && !runtime.flow) return;
      let view = context.getView();
      if (!runtime.flow && !await beginShelterRetirementPair(runtime, context)) return;
      let flow = runtime.flow;
      view = context.getView();
      if (flow.phase === 'preparing') {
        const target = view.state.residents.find(member => member.id === flow.target.id);
        const replacement = shelterRetirementReplacement(runtime, view);
        if (!runtime.enabled || !target || target.name !== flow.target.name || shelterLevelingTargetLevel(target) !== flow.target.targetLevel ||
            target.xp < shelterLevelingTargetExperience(target) || replacement.birth || replacement.child) {
          flow.phase = 'returning';
          runtime.say('本次准备条件已改变，先恢复亲本原岗');
          await runtime.store.save();
        } else {
          if (!await runtime.placeParents()) return;
          flow = runtime.flow;
          await context.read();
          view = context.getView();
          if (!shelterRetirementReady(runtime, view)) {
            const progress = flow.parentIds.map(id => view.state.residents.find(member => member.id === id)?.romance?.progress ?? 0);
            runtime.say(`等待亲本感情和退休条件就绪（感情 ${Math.floor(Math.min(...progress) * 100)}%）`);
            return;
          }
          flow.phase = 'awaiting-pregnancy';
          flow.beforeIds = view.state.residents.map(member => member.id);
          flow.beforeHall = (view.state.legacy?.hall ?? []).map(entry => JSON.stringify(entry));
          flow.issuedAt = view.serverTime;
          flow.retireLevel = shelterLevelingResidentLevel(view.state.residents.find(member => member.id === flow.target.id));
          try { await context.act({ type: 'retire', residentId: flow.target.id }, 'retirement'); }
          catch (error) {
            if (!runtime.pending && context.getView().state.residents.some(member => member.id === flow.target.id)) { flow.phase = 'preparing'; await runtime.store.save(); }
            throw error;
          }
          await context.read();
          runtime.say(`${flow.target.name} 已提交退休，核对名人堂与生育补员`);
        }
      }
      view = context.getView();
      if (flow.phase === 'awaiting-pregnancy') {
        if (!shelterRetirementConfirmed(flow, view)) { runtime.say('退休结果尚未确认，保留记录并停止后续退休'); return; }
        const replacement = shelterRetirementReplacement(runtime, view);
        if (!replacement.birth && !replacement.child) {
          runtime.say('已确认退休，等待对应亲本进入待产；若电台新人占位，沿用现有新人遣散规则，不再退休其他居民');
          return;
        }
        flow.phase = 'awaiting-birth';
        flow.birthId = replacement.birth?.id ?? null;
        flow.dueAt = replacement.birth?.dueAt ?? null;
        await runtime.store.save();
        runtime.say('对应亲本已生育或进入待产，补员名额已占住，亲本开始归岗');
      }
      if (flow.phase === 'awaiting-birth' || flow.phase === 'returning') {
        await restoreShelterRetirementParents(runtime, context);
        const { birth: pendingBirth, child } = shelterRetirementReplacement(runtime, context.getView());
        if (flow.phase === 'awaiting-birth' && !child) {
          runtime.say(pendingBirth ? `等待新生儿出生${Number.isFinite(pendingBirth.dueAt) ? `（预计 ${new Date(pendingBirth.dueAt).toLocaleTimeString('zh-CN', { hour12: false })}）` : ''}` : '待产记录暂未确认，保留事务，等待对应亲本的新生儿');
          return;
        }
        if (flow.phase === 'returning') {
          await skipShelterRetirementPair(runtime, context, '本组配对已取消');
          return;
        }
        if (runtime.entries.some(entry => flow.parentIds.includes(entry.residentId) && entry.status === 'waiting')) { runtime.say('生育事务已完成，等待亲本恢复原岗'); return; }
        runtime.say(flow.phase === 'awaiting-birth' && child ? `已确认对应新生儿 ${child.name}（ID ${child.id}），本次退休补员完成` : '本次准备已取消，亲本已恢复原岗');
        runtime.flow = null;
        await runtime.store.save();
      }
    } catch (error) {
      if (error.fatal || error.stopped || context.stopped()) throw error;
      runtime.say(`本模块暂停：${error.message}；保留记录，其他托管步骤继续`);
    } finally { runtime.busy = false; }
  };
  return runtime;
}
