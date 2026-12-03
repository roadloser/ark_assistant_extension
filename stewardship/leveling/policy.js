var shelterLevelingBatchSizes = { power: 30, diner: 25, water: 25, scrap: 30, medbay: 2, workshop: 3, sorter: 30 };
var shelterLevelingMaximum = 2;

function shelterLevelingBatches(room) {
  const size = shelterLevelingBatchSizes[room?.type] * room?.width * ([0, 1, 1.5, 2.1][room?.level] ?? 0);
  return size > 0 && Number.isFinite(room.stored) ? Math.max(0, Math.floor(room.stored / size + 1e-9)) : 0;
}

function shelterLevelingSelection(view, options) {
  const matched = view.state.residents.filter(resident => resident.deadAt === null && shelterLevelingNameMatches(resident, options));
  const targets = matched.filter(resident => resident.xp < 7203);
  return { matched, targets, error: targets.length > shelterLevelingMaximum
    ? `找到${targets.length}名未满级目标，本期最多2名，请调整 @ 标记` : '' };
}

function shelterLevelingResidentReason(view, resident, runtime, restoring = false) {
  if (!resident) return '居民已不存在';
  if (resident.deadAt !== null || resident.away !== null || resident.adultAt > view.serverTime) return '居民未成年、外出或倒下';
  if (resident.locked || resident.giftOffer) return '居民锁定或正在赠送';
  const coordination = shelterCoordination(view);
  if (coordination.quests.has(resident.id)) return '本周任务队员';
  if (coordination.entries.some(entry => entry.residentId === resident.id && entry.owner !== 'leveling')) return '已有配对或救援归岗记录';
  const own = runtime.entries.find(entry => entry.residentId === resident.id && entry.status === 'waiting');
  if (!restoring && !own && coordination.protectedIds.has(resident.id) && !runtime.protectedIds(view).has(resident.id)) return '其他任务已预约';
  if (view.state.births.some(birth => (birth.parents ?? []).includes(resident.id))) return '待产父母';
  if (!restoring && (resident.romance || resident.familyCooldownUntil > view.serverTime)) return '感情培养或家庭冷却中';
  if (!restoring && runtime.otherProtected().has(resident.id) && !own) return '托管调度保护中';
  const room = view.state.rooms.find(item => item.id === resident.roomId);
  if (room?.craft || room && workforceIncidentBlocksAutomation(room, view)) return '来源房间正在制作或处理事故';
  if (!restoring && room?.type === 'door' && workforceDoorGuardRequired(view)) return '大门值守中';
  return '';
}

function shelterLevelingReservedOccupancy(view, roomId, exceptIds = new Set(), releasedReservations = new Set()) {
  const ids = new Set(view.state.residents.filter(resident => !exceptIds.has(resident.id) && resident.deadAt === null &&
    resident.adultAt <= view.serverTime && resident.roomId === roomId).map(resident => resident.id));
  for (const entry of shelterCoordination(view).entries) if (entry.originalRoomId === roomId && !exceptIds.has(entry.residentId) && !releasedReservations.has(entry.residentId)) ids.add(entry.residentId);
  return ids.size;
}

// 只将本实例已成功腾到休息区的原居民预约借给练级目标。
// 只忽略虚拟预约，实际在岗者仍计入；全局保护及其他任务的预约保持原样。
function shelterLevelingReleasedReservations(view, roomId, runtime) {
  return new Set(runtime.entries.filter(entry => entry.owner === 'leveling' && entry.sessionId === runtime.sessionId &&
    entry.kind === 'worker' && entry.status === 'waiting' && entry.originalRoomId === roomId && entry.expectedRoomId === null &&
    view.state.residents.some(resident => resident.id === entry.residentId && resident.roomId === null))
    .map(entry => entry.residentId));
}

function shelterLevelingRoomPlan(view, room, targets, runtime) {
  if (!room || !shelterLevelingBatchSizes[room.type] || workforceRoomReasons(room, view.serverTime).length || room.craft || shelterLevelingBatches(room) < 1) return null;
  const handies = view.state.handies ?? [];
  if (handies.some(handy => !Number.isInteger(handy.floor) || handy.floor === room.floor)) return null;
  const targetIds = new Set(targets.map(resident => resident.id));
  const count = shelterLevelingReservedOccupancy(view, room.id, targetIds, shelterLevelingReleasedReservations(view, room.id, runtime));
  const needed = Math.max(0, count + targets.length - room.width * 2);
  const workers = view.state.residents.filter(resident => resident.roomId === room.id && !targetIds.has(resident.id) &&
    !runtime.protectedIds(view).has(resident.id) && !shelterLevelingResidentReason(view, resident, runtime) &&
    !shelterCoordination(view).entries.some(entry => entry.residentId === resident.id))
    .sort((left, right) => left.id - right.id);
  return workers.length < needed ? null : { room, workers: workers.slice(0, needed), batches: shelterLevelingBatches(room) };
}
