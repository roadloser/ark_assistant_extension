var shelterLevelingBatchSizes = { power: 30, diner: 25, water: 25, scrap: 30, medbay: 2, workshop: 3, sorter: 30 };
var shelterLevelingMaximum = 2;
var shelterLevelingAttributeKeys = ['str', 'per', 'end', 'cha', 'int', 'agi', 'lck'];

function shelterLevelingTargetExperience(resident) {
  const level = shelterLevelingTargetLevel(resident);
  return level === null ? 0 : 3 * (level - 1) ** 2;
}

function shelterLevelingResidentLevel(resident) {
  return Math.min(50, 1 + Math.floor(Math.sqrt(Math.max(0, resident.xp) / 3)));
}

function shelterLevelingAttributeTotal(resident) {
  const values = shelterLevelingAttributeKeys.map(key => resident.stats?.[key]);
  if (!values.every(Number.isFinite)) throw new Error(`居民「${resident.name}」的基础属性不完整，无法排序练级目标`);
  return values.reduce((sum, value) => sum + value, 0);
}

function shelterLevelingBatches(room) {
  const size = shelterLevelingBatchSizes[room?.type] * room?.width * ([0, 1, 1.5, 2.1][room?.level] ?? 0);
  return size > 0 && Number.isFinite(room.stored) ? Math.max(0, Math.floor(room.stored / size + 1e-9)) : 0;
}

function shelterLevelingSelection(view, options) {
  const matched = view.state.residents.filter(resident => resident.deadAt === null && shelterLevelingNameMatches(resident, options));
  const targets = matched.filter(resident => resident.xp < shelterLevelingTargetExperience(resident))
    .sort((left, right) => shelterLevelingTargetLevel(right) - shelterLevelingTargetLevel(left) ||
      shelterLevelingAttributeTotal(left) - shelterLevelingAttributeTotal(right) || left.id - right.id);
  return { matched, targets };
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

// 本轮已确认离岗的己方预约可供临时借用，原岗记录仍保留用于恢复。
// 只忽略虚拟预约，实际在岗者仍计入；其他任务的预约保持原样。
function shelterLevelingReleasedReservations(view, roomId, runtime) {
  return new Set(runtime.entries.filter(entry => entry.owner === 'leveling' && entry.sessionId === runtime.sessionId &&
    ['target', 'worker'].includes(entry.kind) && entry.status === 'waiting' && entry.originalRoomId === roomId &&
    view.state.residents.some(resident => resident.id === entry.residentId && resident.roomId === entry.expectedRoomId && resident.roomId !== roomId))
    .map(entry => entry.residentId));
}

function shelterLevelingCollectionReason(view, room) {
  if (!room) return '房间已不存在';
  if (!shelterLevelingBatchSizes[room.type]) return '房间类型不支持练级收取';
  const roomReasons = workforceRoomReasons(room, view.serverTime);
  if (roomReasons.length) return roomReasons.join('、');
  if (room.craft) return '房间正在制作';
  if (shelterLevelingBatches(room) < 1) return '存量未达到一批';
  const handies = view.state.handies ?? [];
  if (handies.some(handy => !Number.isInteger(handy.floor))) return '管家楼层数据不完整';
  if (handies.some(handy => handy.floor === room.floor)) return '游戏管家负责该楼层';
  return '';
}

function shelterLevelingRoomAvailability(view, room, targets, runtime) {
  const reason = shelterLevelingCollectionReason(view, room);
  if (reason) return reason;
  const targetIds = new Set(targets.map(resident => resident.id));
  const count = shelterLevelingReservedOccupancy(view, room.id, targetIds, shelterLevelingReleasedReservations(view, room.id, runtime));
  const needed = Math.max(0, count + targets.length - room.width * 2);
  const workers = view.state.residents.filter(resident => resident.roomId === room.id && !targetIds.has(resident.id) &&
    !runtime.activeIds.has(resident.id) && !shelterLevelingResidentReason(view, resident, runtime) &&
    !shelterCoordination(view).entries.some(entry => entry.residentId === resident.id))
    .sort((left, right) => left.id - right.id);
  if (workers.length < needed) return '没有可安全暂移的居民腾出所需岗位';
  return { room, workers: workers.slice(0, needed), batches: shelterLevelingBatches(room) };
}

function shelterLevelingRoomReason(view, room, targets, runtime) {
  const availability = shelterLevelingRoomAvailability(view, room, targets, runtime);
  return typeof availability === 'string' ? availability : '';
}

function shelterLevelingRoomPlan(view, room, targets, runtime) {
  const availability = shelterLevelingRoomAvailability(view, room, targets, runtime);
  return typeof availability === 'string' ? null : availability;
}
