function shelterRetirementPreparationValid(runtime, view, flow) {
  const target = view.state.residents.find(member => member.id === flow.target?.id);
  return target && target.name === flow.target.name && shelterLevelingTargetLevel(target) === flow.target.targetLevel &&
    target.xp >= shelterLevelingTargetExperience(target) && shelterLevelingResidentLevel(target) >= 30;
}

async function prepareShelterRetirementFlows(runtime, context) {
  // 旧记录先核对；暂时不可调由原入住/跳组机制处理，不能只剩单人等待。
  for (const flow of [...runtime.flows]) {
    if (context.stopped() || runtime.pending) return;
    if (flow.phase !== 'preparing') continue;
    runtime.flow = flow;
    await runtime.placeParents();
  }
  // 跳组后即使只有一名待退休者，也继续找下一对；失败组已有原冷却标记。
  const attempts = Math.floor(context.getView().state.residents.length / 2);
  for (let index = 0; index < attempts && !context.stopped() && !runtime.pending; index++) {
    await context.read();
    if (!await beginShelterRetirementPair(runtime, context)) break;
    await runtime.placeParents();
  }
}

async function maintainShelterRetirementFlows(runtime, context) {
  let confirmed = true;
  for (const flow of [...runtime.flows]) {
    runtime.flow = flow;
    if (flow.phase === 'awaiting-pregnancy') {
      if (!await settleShelterRetirementFlow(runtime, context, flow)) { confirmed = false; continue; }
    }
    const view = context.getView();
    if (flow.phase === 'preparing') {
      const replacement = shelterRetirementReplacement(runtime, view, flow);
      if (runtime.enabled && !context.stopped() && shelterRetirementPreparationValid(runtime, view, flow) &&
          !replacement.birth && !replacement.child) continue;
      flow.phase = 'returning';
      await runtime.store.save();
      runtime.say('准备条件已改变，取消本组退休准备并恢复亲本原岗');
    }
    if (!['awaiting-birth', 'returning'].includes(flow.phase)) continue;
    try { await restoreShelterRetirementParents(runtime, context, flow); }
    catch (error) {
      if (runtime.pending || error.fatal || error.stopped || context.stopped()) throw error;
      runtime.say(`本组归岗暂缓：${error.message}，其余退休准备继续`);
    }
    const { birth, child } = shelterRetirementReplacement(runtime, context.getView(), flow);
    const waiting = runtime.entries.some(entry => entry.flowId === flow.id && entry.status === 'waiting');
    if (flow.phase === 'awaiting-birth') {
      if (!child) {
        if (!birth) confirmed = false;
        runtime.say(birth ? `本笔补员已占名额，后台等待出生${Number.isFinite(birth.dueAt)
          ? `（预计 ${new Date(birth.dueAt).toLocaleTimeString('zh-CN', { hour12: false })}）` : ''}；其他达标居民继续处理`
          : '本笔待产暂未确认，保留补员记录，暂停新增退休');
        continue;
      }
      if (waiting) { runtime.say(`已确认新生儿 ${child.name}#${child.id}，本组亲本等待归岗，不阻塞其他组`); continue; }
      runtime.say(`已确认新生儿 ${child.name}#${child.id}及本组亲本归岗，本笔退休补员完成`);
    } else if (waiting) continue;
    runtime.flows = runtime.flows.filter(item => item !== flow);
    await runtime.store.save();
  }
  await restoreShelterRetirementParents(runtime, context, null);
  return confirmed;
}

async function retireShelterReadyFlows(runtime, context) {
  // 按已有准备组数限定本次推进；每次只允许一笔未确认的退休动作。
  const attempts = runtime.flows.filter(flow => flow.phase === 'preparing').length;
  for (let index = 0; index < attempts && !context.stopped() && !runtime.pending; index++) {
    await context.read();
    if (runtime.flows.some(flow => flow.phase === 'awaiting-pregnancy')) return;
    const view = context.getView();
    const order = new Map(shelterRetirementTargets(runtime, view).map((target, rank) => [target.id, rank]));
    const flow = runtime.flows.filter(item => item.phase === 'preparing')
      .sort((left, right) => (order.get(left.target?.id) ?? Infinity) - (order.get(right.target?.id) ?? Infinity)).find(item => {
      runtime.flow = item;
      return shelterRetirementReady(runtime, view);
    });
    if (!flow) return;
    runtime.flow = flow;
    flow.phase = 'awaiting-pregnancy';
    try { await context.act({ type: 'retire', residentId: flow.target.id }, 'retirement'); }
    catch (error) {
      if (!runtime.pending && context.getView().state.residents.some(member => member.id === flow.target.id)) {
        flow.phase = 'preparing';
        await runtime.store.save();
      }
      throw error;
    }
    await context.read();
    if (!await settleShelterRetirementFlow(runtime, context, flow)) return;
  }
}

function reportShelterRetirementPipeline(runtime, context) {
  const view = context.getView();
  const preparing = runtime.flows.filter(flow => flow.phase === 'preparing');
  const ready = preparing.filter(flow => {
    const members = flow.parentIds.map(id => view.state.residents.find(member => member.id === id));
    return members.every(Boolean) && shelterRetirementPairActive(view, ...members) && members.every(member => member.romance.progress >= 1);
  }).length;
  const pendingBirths = runtime.flows.filter(flow => flow.phase === 'awaiting-birth').length;
  const unconfirmed = runtime.flows.filter(flow => flow.phase === 'awaiting-pregnancy').length;
  runtime.say(`队列：待退休 ${shelterRetirementTargets(runtime, view).length} 人，预备亲本 ${preparing.length} 对（感情满100% ${ready} 对），` +
    `待确认退休 ${unconfirmed} 笔，后台补员 ${pendingBirths} 笔`);
}
