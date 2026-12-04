async function restoreShelterLeveling(runtime, context, exceptRoomId = undefined, targetsOnly = null) {
  const restoringAll = exceptRoomId === undefined;
  runtime.state = 'restoring';
  await runtime.actions.reconcile();
  let view = context.getView();
  const ordered = runtime.entries.filter(entry => entry.status === 'waiting')
    .sort((left, right) => Number(right.kind === 'target') - Number(left.kind === 'target'));
  for (const entry of ordered) {
    if (!restoringAll && entry.kind === 'target' && !targetsOnly?.has(entry.residentId)) continue;
    if (!restoringAll && entry.kind !== 'target' && entry.originalRoomId === exceptRoomId) continue;
    view = context.getView();
    const resident = view.state.residents.find(item => item.id === entry.residentId);
    if (!resident) { entry.status = 'cancelled'; entry.note = '居民已不存在'; continue; }
    if (resident.roomId === entry.originalRoomId) { entry.status = 'returned'; entry.note = ''; continue; }
    if (resident.roomId !== entry.expectedRoomId) { entry.status = 'cancelled'; entry.note = '居民已被手动调岗，交还控制'; continue; }
    const reason = runtime.residentReason ? runtime.residentReason(view, resident, true) : shelterLevelingResidentReason(view, resident, runtime, true);
    if (reason) { entry.note = reason; continue; }
    const room = view.state.rooms.find(item => item.id === entry.originalRoomId);
    const reasons = entry.originalRoomId === null ? [] : workforceRoomReasons(room, view.serverTime);
    if (room?.craft) reasons.push('原岗正在制作');
    if (room && shelterLevelingReservedOccupancy(view, room.id, new Set([resident.id])) >= room.width * 2) reasons.push('原岗满员或已有预约');
    if (reasons.length) {
      entry.note = reasons.join('、');
      // 先释放临时房名额，让该房原居民可以回去，原岗预约仍保留。
      if (resident.roomId !== null && (entry.kind === 'target' || runtime.stageBlockedReturn?.(entry, resident, view))) await runtime.move(entry, null, true);
      continue;
    }
    if (await runtime.move(entry, entry.originalRoomId, true)) {
      entry.status = 'returned'; entry.note = '';
      context.log(`${runtime.restoreLabel ?? '指定居民练级'}：${resident.name}已回${entry.originalRoomId === null ? '休息区' : '原岗位'}。`);
    }
  }
  const relevant = runtime.entries.filter(entry => entry.status === 'waiting' &&
    (restoringAll || entry.kind !== 'target' && entry.originalRoomId !== exceptRoomId || targetsOnly?.has(entry.residentId)));
  if (relevant.length) {
    const blocked = relevant.some(entry => !runtime.returnDeferred?.(entry, view));
    runtime.state = blocked ? 'blocked' : 'waiting-return';
    runtime.message = (blocked ? '已暂停，待归岗：' : '已保留原岗记录并暂缓归岗，不影响继续练级：') +
      relevant.map(entry => `${entry.name}：${entry.note || '等待恢复'}`).join('；');
    return !blocked;
  }
  if (restoringAll) runtime.entries = runtime.entries.filter(entry => entry.status === 'waiting');
  runtime.state = runtime.hasPending() ? 'collecting' : 'idle';
  return true;
}
