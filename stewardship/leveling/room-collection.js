function shelterLevelingUnavailable(message) {
  return Object.assign(new Error(message), { code: 'SHELTER_LEVELING_ROOM_UNAVAILABLE' });
}

// 房间队列保持本轮快照，腾位计划随最新岗位变化重新计算。
async function prepareShelterLevelingRoom(runtime, context, next) {
  for (let remaining = next.room.width * 2; remaining >= 0; remaining--) {
    if (context.stopped()) return false;
    await runtime.actions.reconcile();
    await context.read();
    const view = context.getView();
    await runtime.reconcileSavedPositions(view);
    const room = view.state.rooms.find(item => item.id === next.room.id);
    const targets = next.targets.map(target => view.state.residents.find(item => item.id === target.id));
    if (targets.some(target => !target)) throw shelterLevelingUnavailable('练级目标已不存在');
    const plan = shelterLevelingRoomAvailability(view, room, targets, runtime);
    if (typeof plan === 'string') throw shelterLevelingUnavailable(plan);
    next.batches = plan.batches;
    if (!plan.workers.length) return true;
    if (!remaining) throw shelterLevelingUnavailable('房间人员持续变化，本次腾位尚未完成');
    const entry = await runtime.remember(plan.workers[0], 'worker');
    const worker = context.getView().state.residents.find(item => item.id === entry.residentId);
    if (worker?.roomId === room.id) await runtime.move(entry, null);
  }
  return false;
}

function shelterLevelingCapacityDetail(runtime, view, roomId) {
  const room = view.state.rooms.find(item => item.id === roomId);
  if (!room) return '房间已不存在';
  const actual = view.state.residents.filter(resident => resident.roomId === roomId && resident.deadAt === null && resident.adultAt <= view.serverTime);
  const released = shelterLevelingReleasedReservations(view, roomId, runtime);
  const occupied = shelterLevelingReservedOccupancy(view, roomId, new Set(), released);
  return `实际${actual.length}/${room.width * 2}人（${actual.map(resident => `${resident.name}#${resident.id}`).join('、') || '空房'}），计入预约后${occupied}人`;
}

async function collectShelterLevelingRoom(runtime, context, next) {
  try {
    for (const resident of next.targets) await runtime.remember(resident, 'target');
    for (const resident of next.targets) {
      for (let attempt = 0; attempt < 2; attempt++) {
        if (!await prepareShelterLevelingRoom(runtime, context, next)) return null;
        try {
          const entry = await runtime.remember(resident, 'target');
          await runtime.move(entry, next.room.id);
          break;
        } catch (error) {
          if (!error.assignmentRoomFull || runtime.pending || context.stopped()) throw error;
          const detail = shelterLevelingCapacityDetail(runtime, context.getView(), next.room.id);
          if (attempt) { error.message += `（${detail}）`; throw error; }
          context.log(`指定居民练级：${next.room.floor}层房间${next.room.id}调入报满，提交前${detail}；按最新现状重新腾位一次。`);
        }
      }
    }
    if (context.stopped()) return null;
    if (!await runtime.restore(next.room.id)) return { paused: runtime.message || '临时居民尚不能安全恢复' };
    runtime.state = 'collecting';
    const before = new Map(next.targets.map(resident => [resident.id, context.getView().state.residents.find(item => item.id === resident.id).xp]));
    const activeIds = runtime.activeIds;
    runtime.activeIds = new Set(next.targets.map(resident => resident.id));
    let result;
    try { result = await context.act({ type: 'collect', roomId: next.room.id }, 'leveling'); }
    finally { runtime.activeIds = activeIds; }
    if (!result) throw new Error('本房收取未确认');
    return { before };
  } catch (error) {
    if (error.code !== 'SHELTER_LEVELING_ROOM_UNAVAILABLE' || runtime.pending || context.stopped()) throw error;
    const restored = await runtime.restore();
    reportShelterLevelingReturns(runtime, context);
    if (!restored && runtime.blocksRound()) throw new Error(`本房暂不可用且临时调岗未能全部恢复：${error.message}`);
    return { skipped: error.message };
  }
}
