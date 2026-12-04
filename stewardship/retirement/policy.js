function shelterRetirementResidentReason(runtime, view, resident, existingPair = false, restoring = false) {
  if (!resident || resident.deadAt !== null || resident.away !== null || resident.adultAt > view.serverTime) return '居民当前不在家或未成年';
  if (resident.locked || resident.giftOffer || resident.awaitingAssignment) return '居民已锁定、赠送或待安排';
  const coordination = shelterCoordination(view);
  if (coordination.quests.has(resident.id) || runtime.task.pendingDispatch[resident.id]) return '居民有外出任务';
  const own = new Set(runtime.entries);
  const birthReturns = existingPair ? new Set(runtime.task.parentReturns) : new Set();
  if (coordination.entries.some(entry => entry.residentId === resident.id && !own.has(entry) && !birthReturns.has(entry))) return '居民有其他归岗预约';
  if (runtime.task.collection.activeIds.has(resident.id)) return '居民正在练级';
  if ((runtime.task.incidentSnapshot ?? []).some(entry => entry.residentId === resident.id && ['waiting', 'deferred'].includes(entry.status))) return '居民有事件归岗预约';
  const room = view.state.rooms.find(item => item.id === resident.roomId);
  if (room && (room.craft || workforceRoomReasons(room, view.serverTime).length)) return '所在房间暂不可调动';
  if (!restoring && room?.type === 'door' && workforceDoorGuardRequired(view)) return '大门值守中';
  if (!restoring && (resident.familyCooldownUntil > view.serverTime || view.state.births.some(birth => birth.parents.includes(resident.id)))) return '家庭冷却或待产中';
  return '';
}

function shelterRetirementTargets(runtime, view) {
  return shelterLevelingSelection(view, runtime.task.collectionOptions).matched
    .filter(resident => resident.xp >= shelterLevelingTargetExperience(resident) && shelterLevelingResidentLevel(resident) >= 30 &&
      !resident.romance && !shelterRetirementResidentReason(runtime, view, resident))
    .sort((left, right) => shelterLevelingTargetLevel(right) - shelterLevelingTargetLevel(left) ||
      shelterLevelingAttributeTotal(left) - shelterLevelingAttributeTotal(right) || left.id - right.id);
}

function shelterRetirementPairActive(view, left, right) {
  const room = view.state.rooms.find(item => item.id === left?.roomId);
  return Boolean(left && right && left.romance?.partnerId === right.id && right.romance?.partnerId === left.id &&
    left.roomId === right.roomId && room?.type === 'quarters' && !workforceRoomReasons(room, view.serverTime).length &&
    [left, right].every(resident => resident.deadAt === null && resident.away === null && resident.adultAt <= view.serverTime &&
      !resident.awaitingAssignment && resident.happiness >= 50 && !(resident.familyCooldownUntil > view.serverTime)));
}

function shelterRetirementBirthPlan(runtime, view) {
  const { birth } = runtime;
  const candidates = view.state.residents.filter(resident => !shelterLevelingNameMatches(resident) &&
    !(runtime.task.pairFailedUntil[resident.id] > view.serverTime) &&
    !runtime.entries.some(entry => entry.residentId === resident.id && entry.status === 'waiting') &&
    !shelterRetirementResidentReason(runtime, view, resident, true) && resident.happiness >= 50);
  const byId = new Map(candidates.map(resident => [resident.id, resident]));
  const pairs = [];
  for (const left of candidates) {
    const right = byId.get(left.romance?.partnerId);
    if (right && left.id < right.id && birth.birthPairAllowed(left, right) && shelterRetirementPairActive(view, left, right)) pairs.push([left, right]);
  }
  for (const pair of runtime.task.autoPairs) {
    const members = pair.ids.map(id => byId.get(id));
    if (members.length === 2 && members.every(Boolean) && members.every(member => !member.romance) &&
        members[0].roomId === pair.roomId && members[1].roomId === pair.roomId && birth.birthPairAllowed(...members) &&
        !pairs.some(items => items.some(item => item.id === members[0].id))) pairs.push(members);
  }
  pairs.sort((a, b) => (b[0].romance?.progress ?? 0) - (a[0].romance?.progress ?? 0) || a[0].id - b[0].id);
  if (pairs.length) return { members: pairs[0], roomId: pairs[0][0].roomId };
  const rooms = view.state.rooms.filter(room => room.type === 'quarters' && !workforceRoomReasons(room, view.serverTime).length && birth.freePairSlots(room) > 0)
    .sort((a, b) => b.level - a.level || b.width - a.width || a.floor - b.floor || a.id - b.id);
  const available = candidates.filter(birth.availableForNewBirth);
  const choices = birth.selectBirthPairs(available, Math.floor(available.length / 2));
  for (const room of rooms) {
    const members = choices.find(pair => birth.safeBirthRoom(room.id, pair));
    if (members) return { members, roomId: room.id };
  }
  return null;
}

function shelterRetirementSameParents(parents, expected) {
  return Array.isArray(parents) && parents.length === 2 && expected.length === 2 && expected.every(id => parents.includes(id));
}

function shelterRetirementReplacement(runtime, view, flow = runtime.flow) {
  const birth = view.state.births.find(item => (!flow.birthId || item.id === flow.birthId) &&
    !(flow.beforeBirthIds ?? []).includes(item.id) && shelterRetirementSameParents(item.parents, flow.parentIds));
  const child = view.state.residents.find(item => item.deadAt === null && !flow.beforeIds.includes(item.id) && shelterRetirementSameParents(item.parents, flow.parentIds));
  return { birth, child };
}

function shelterRetirementReady(runtime, view) {
  const flow = runtime.flow;
  const target = view.state.residents.find(item => item.id === flow.target.id);
  if (!target || target.name !== flow.target.name || shelterLevelingTargetLevel(target) !== flow.target.targetLevel ||
      target.xp < shelterLevelingTargetExperience(target) || target.romance || shelterRetirementResidentReason(runtime, view, target)) return false;
  const members = flow.parentIds.map(id => view.state.residents.find(item => item.id === id));
  if (members.some(member => !member || shelterRetirementResidentReason(runtime, view, member, true))) return false;
  if (!runtime.birth.birthPairAllowed(...members) || !shelterRetirementPairActive(view, ...members) ||
      members.some(member => member.roomId !== flow.roomId || !(member.romance.progress >= 1))) return false;
  // 多组可以同时培养感情，但上一笔退休结果未确认前不再释放人口名额。
  if (runtime.pending || runtime.flows.some(item => item !== flow && item.phase === 'awaiting-pregnancy')) return false;
  return runtime.birth.populationState().full && !runtime.task.collection.blocksRound();
}

function shelterRetirementConfirmed(flow, view) {
  return !view.state.residents.some(item => item.id === flow.target.id) && (view.state.legacy?.hall ?? []).some(entry =>
    entry.name === flow.target.name && entry.level === flow.retireLevel && entry.at >= flow.issuedAt &&
    !flow.beforeHall.includes(JSON.stringify(entry)));
}

// 退休前保存可能接收空位的合格配对，按实际待产父母认领，不假设服务端选择顺序。
function shelterRetirementEligiblePairs(runtime, view) {
  const residents = new Map(view.state.residents.map(member => [member.id, member]));
  return view.state.residents.flatMap(left => {
    const right = residents.get(left.romance?.partnerId);
    if (!right || left.id >= right.id || shelterLevelingNameMatches(left) || shelterLevelingNameMatches(right) ||
        !runtime.birth.birthPairAllowed(left, right) || !shelterRetirementPairActive(view, left, right)) return [];
    return [{ parentIds: [left.id, right.id], roomId: left.roomId }];
  });
}

function shelterRetirementUnclaimedTargets(runtime, view) {
  const claimed = new Set(runtime.flows.filter(flow => ['preparing', 'awaiting-pregnancy'].includes(flow.phase))
    .map(flow => flow.target?.id));
  return shelterRetirementTargets(runtime, view).filter(target => !claimed.has(target.id));
}
