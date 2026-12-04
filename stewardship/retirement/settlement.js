// 服务端决定哪对亲本先获得名额；按真实待产归属账本，未消耗的亲本留给下一名。
function bindShelterRetirementParents(runtime, view, flow, pair) {
  if (shelterRetirementSameParents(flow.parentIds, pair.parentIds)) return;
  const previous = { parentIds: flow.parentIds, roomId: flow.roomId };
  let holder = runtime.flows.find(item => item !== flow && ['preparing', 'returning'].includes(item.phase) &&
    shelterRetirementSameParents(item.parentIds, pair.parentIds));
  if (holder) {
    holder.parentIds = previous.parentIds;
    holder.roomId = previous.roomId;
    if (holder.phase === 'returning') {
      const target = runtime.enabled && !runtime.cleanup && !runtime.task.stopRequested
        ? shelterRetirementUnclaimedTargets(runtime, view)[0] : null;
      holder.phase = target ? 'preparing' : 'returning';
      holder.target = target ? { id: target.id, name: target.name, targetLevel: shelterLevelingTargetLevel(target) } : null;
      holder.beforeIds = view.state.residents.map(member => member.id);
      holder.beforeBirthIds = view.state.births.map(item => item.id);
    }
  } else {
    const target = runtime.enabled && !runtime.cleanup && !runtime.task.stopRequested
        ? shelterRetirementUnclaimedTargets(runtime, view)[0] : null;
    holder = { id: crypto.randomUUID(), ...previous, phase: target ? 'preparing' : 'returning',
      target: target ? { id: target.id, name: target.name, targetLevel: shelterLevelingTargetLevel(target) } : null,
      beforeIds: view.state.residents.map(member => member.id), beforeBirthIds: view.state.births.map(item => item.id),
      beforeHall: [], issuedAt: null, retireLevel: null };
    runtime.flows.push(holder);
  }
  for (const entry of runtime.entries) {
    if (entry.status !== 'waiting') continue;
    if (previous.parentIds.includes(entry.residentId)) entry.flowId = holder.id;
    else if (pair.parentIds.includes(entry.residentId)) entry.flowId = flow.id;
  }
  flow.parentIds = [...pair.parentIds];
  flow.roomId = pair.roomId;
}

async function settleShelterRetirementFlow(runtime, context, flow) {
  if (runtime.pending) return false;
  runtime.flow = flow;
  const view = context.getView();
  if (!shelterRetirementConfirmed(flow, view)) {
    runtime.say('退休结果尚未确认，保留记录并停止新增退休');
    return false;
  }
  let replacement;
  let matched;
  const pairs = flow.eligiblePairs ?? [{ parentIds: flow.parentIds, roomId: flow.roomId }];
  for (const pair of pairs) {
    const proof = shelterRetirementReplacement(runtime, view, { ...flow, parentIds: pair.parentIds });
    if (!proof.birth && !proof.child) continue;
    const used = runtime.flows.some(item => item !== flow && item.phase === 'awaiting-birth' &&
      (proof.birth && item.birthId === proof.birth.id || proof.child && item.childId === proof.child.id));
    if (used) continue;
    matched = pair;
    replacement = proof;
    break;
  }
  if (!matched) {
    runtime.say('已确认退休，等待合格亲本新增待产；人口即使被电台新人占满也不继续退休，沿用现有新人遣散规则');
    return false;
  }
  bindShelterRetirementParents(runtime, view, flow, matched);
  flow.phase = 'awaiting-birth';
  flow.birthId = replacement.birth?.id ?? null;
  flow.childId = replacement.child?.id ?? null;
  flow.dueAt = replacement.birth?.dueAt ?? null;
  await runtime.store.save();
  runtime.say(`${flow.target.name}#${flow.target.id} 退休已确认，亲本 ${flow.parentIds.join('＋')} 的补员已占名额；出生与归岗转后台，继续下一名`);
  return true;
}
