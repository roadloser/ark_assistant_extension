function createShelterRetirementPlacement(runtime, context) {
  const place = createShelterBirthPlacement({
    ...context,
    check(ids, skipping) {
      const view = context.getView();
      const members = ids.map(id => view.state.residents.find(item => item.id === id));
      for (const member of members) {
        const entry = runtime.entries.find(item => item.residentId === member?.id && item.status === 'waiting');
        const reason = shelterRetirementResidentReason(runtime, view, member, true);
        if (reason || !entry || member.roomId !== entry.expectedRoomId || member.romance && !ids.includes(member.romance.partnerId)) throw skipping.unavailable(reason || '亲本位置或伴侣已变化');
      }
      if (!runtime.birth.birthPairAllowed(...members) || !runtime.birth.safeBirthRoom(runtime.flow.roomId, members)) throw skipping.unavailable('亲本或宿舍状态已变化');
      return members;
    },
    remember: () => runtime.store.save(),
    async move(member, roomId) {
      try { return await context.act({ type: 'assign', residentId: member.id, roomId }, 'retirement'); }
      catch (error) {
        if (error.code === 'SHELTER_BIRTH_PAIR_UNAVAILABLE' && !runtime.pending) error.skipDormPair = true;
        throw error;
      }
    },
    complete: () => runtime.store.save(),
    skip: (pair, error) => skipShelterRetirementPair(runtime, context, error.message)
  });
  return async () => {
    const flow = runtime.flow;
    return flow && !context.stopped() ? place({ ids: flow.parentIds, roomId: flow.roomId }) : false;
  };
}

async function skipShelterRetirementPair(runtime, context, reason) {
  const flow = runtime.flow;
  if (!flow || runtime.pending) return;
  const now = context.getView().serverTime;
  const key = [...flow.parentIds].sort((a, b) => a - b).join('-');
  runtime.task.pairAttempts[key] = { at: now, until: now + 30 * 60000, roomId: flow.roomId };
  for (const id of flow.parentIds) runtime.task.pairFailedUntil[id] = now + 30 * 60000;
  flow.phase = 'returning';
  await runtime.store.save();
  runtime.say(`跳过本组亲本：${reason}；恢复或暂离宿舍后继续寻找其他组`);
  await restoreShelterRetirementParents(runtime, context);
  const view = context.getView();
  const leftInDorm = runtime.entries.some(entry => flow.parentIds.includes(entry.residentId) && entry.status === 'waiting' &&
    view.state.residents.find(item => item.id === entry.residentId)?.roomId === flow.roomId);
  if (!leftInDorm && !runtime.pending && !runtime.entries.some(entry => entry.flowId === flow.id && entry.status === 'waiting')) {
    runtime.flows = runtime.flows.filter(item => item !== flow);
    runtime.flow = null;
    await runtime.store.save();
  }
}

async function beginShelterRetirementPair(runtime, context) {
  const view = context.getView();
  const targets = shelterRetirementUnclaimedTargets(runtime, view);
  if (!targets.length) { runtime.say('没有已达目标且可退休的 @ 居民'); return false; }
  if (!runtime.birth.populationState().full) { runtime.say('人口尚有空位，先沿用现有补员，暂不退休'); return false; }
  const plan = shelterRetirementBirthPlan(runtime, view);
  if (!plan) { runtime.say('有达标居民，等待合格亲本和可用宿舍'); return false; }
  const target = targets[0];
  runtime.flow = { id: crypto.randomUUID(), phase: 'preparing', target: { id: target.id, name: target.name, targetLevel: shelterLevelingTargetLevel(target) },
    parentIds: plan.members.map(member => member.id), roomId: plan.roomId,
    beforeIds: view.state.residents.map(member => member.id), beforeBirthIds: view.state.births.map(item => item.id),
    beforeHall: [], issuedAt: null, retireLevel: null };
  runtime.flows.push(runtime.flow);
  runtime.entries = runtime.entries.filter(entry => entry.status === 'waiting').concat(plan.members.map(member => {
    const original = runtime.task.parentReturns.find(entry => entry.residentId === member.id && entry.status === 'waiting');
    return { residentId: member.id, name: member.name, flowId: runtime.flow.id, kind: 'retirement-parent', owner: 'retirement', status: 'waiting',
      originalRoomId: original ? original.originalRoomId : member.roomId, expectedRoomId: member.roomId, note: '' };
  }));
  await runtime.store.save();
  await runtime.load();
  runtime.say(`为 ${target.name}#${target.id} 准备亲本 ${plan.members.map(member => member.name).join(' ＋ ')}`);
  return true;
}
