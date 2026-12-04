async function runShelterLevelingRound(runtime, context) {
  if (runtime.busy) return;
  runtime.busy = true;
  runtime.roundProgress = null;
  runtime.stats = { rooms: 0, batches: 0, experience: 0 };
  try {
    let view = context.getView();
    await runtime.reconcileSavedPositions(view);
    if (runtime.hasPending()) {
      if (context.incidentsActive() && runtime.blocksRound()) { runtime.message = '事故处理中，保留练级归岗记录'; context.log(runtime.message); return; }
      const restored = await runtime.restore();
      reportShelterLevelingReturns(runtime, context);
      if (!restored && runtime.blocksRound()) return;
    }
    view = context.getView();
    if (context.blocked()) { runtime.message = '事件归岗恢复处理中，等待后再练级'; context.log(`指定居民练级：${runtime.message}。`); return; }
    let selection = shelterLevelingSelection(view, runtime.options);
    const showTargets = () => {
      view = context.getView();
      selection = shelterLevelingSelection(view, runtime.options);
      runtime.targets = selection.matched.map(resident => ({ name: resident.name, xp: resident.xp,
        level: shelterLevelingResidentLevel(resident), targetLevel: shelterLevelingTargetLevel(resident),
        total: shelterLevelingAttributeTotal(resident),
        reason: resident.xp >= shelterLevelingTargetExperience(resident) ? '已达目标等级' : shelterLevelingResidentReason(view, resident, runtime) }));
    };
    showTargets();
    const available = selection.targets.filter(resident => !shelterLevelingResidentReason(view, resident, runtime)).slice(0, shelterLevelingMaximum);
    if (!available.length) {
      runtime.state = selection.matched.length && selection.matched.every(resident => resident.xp >= shelterLevelingTargetExperience(resident)) ? 'completed' : 'idle';
      runtime.message = selection.targets.length ? '当前没有可调动的未达目标居民，本轮沿用普通自动收获' : '当前没有未达目标的居民，本轮沿用普通自动收获';
      if (!runtime.blocksRound() && !context.stopped() && !context.incidentsActive()) {
        const result = await context.act({ type: 'collect_all' }, 'leveling-fallback');
        if (result) runtime.message += '，已完成普通收取';
      }
      context.log(`指定居民练级：${runtime.message}${runtime.targets.length ? '；' + runtime.targets.map(target => `${target.name}：${target.reason || '等待'}`).join('；') : ''}。`);
      return;
    }
    runtime.activeIds = new Set(available.map(resident => resident.id));
    runtime.state = 'collecting';
    context.log(`指定居民练级：本轮目标 ${available.map(resident => resident.name).join('、')}，开始查找可收房间。`);
    const roundRooms = view.state.rooms.filter(room => shelterLevelingBatchSizes[room.type] && shelterLevelingBatches(room) >= 1)
      .map(room => ({ roomId: room.id, floor: room.floor, col: room.col, initialBatches: shelterLevelingBatches(room), status: 'pending', reason: '' }))
      .sort((left, right) => right.initialBatches - left.initialBatches || left.floor - right.floor || left.col - right.col || left.roomId - right.roomId);
    runtime.roundProgress = { total: roundRooms.length, processed: 0 };
    let pauseReason = '';
    for (const roundRoom of roundRooms) {
      if (context.stopped() || context.blocked()) {
        pauseReason = context.stopped() ? '托管正在关闭' : '事件归岗恢复处理中';
        break;
      }
      showTargets();
      const retired = new Set([...runtime.activeIds].filter(id => {
        const resident = view.state.residents.find(item => item.id === id);
        return !resident || resident.xp >= shelterLevelingTargetExperience(resident) ||
          !shelterLevelingNameMatches(resident, runtime.options) || shelterLevelingResidentReason(view, resident, runtime);
      }));
      if (retired.size) {
        for (const id of retired) runtime.activeIds.delete(id);
        const activeRoom = view.state.residents.find(resident => runtime.activeIds.has(resident.id))?.roomId;
        if (!await runtime.restore(activeRoom ?? null, retired)) { pauseReason = runtime.message; break; }
      }
      const eligible = selection.targets.filter(resident => !shelterLevelingResidentReason(view, resident, runtime));
      for (const resident of eligible) {
        if (runtime.activeIds.size >= shelterLevelingMaximum) break;
        if (runtime.activeIds.has(resident.id)) continue;
        runtime.activeIds.add(resident.id);
        context.log(`指定居民练级：${resident.name}（基础属性总和 ${shelterLevelingAttributeTotal(resident)}）按候补顺序补入本轮。`);
      }
      view = context.getView();
      const targets = [...runtime.activeIds].map(id => view.state.residents.find(item => item.id === id));
      if (!targets.length) {
        roundRoom.reason = '本轮目标已达到个人等级或退出练级';
        roundRoom.status = 'deferred';
        continue;
      }
      if (targets.some(resident => !resident || shelterLevelingResidentReason(view, resident, runtime))) throw new Error('练级目标状态改变，本轮先归岗');
      const room = view.state.rooms.find(item => item.id === roundRoom.roomId);
      let next = shelterLevelingRoomPlan(view, room, targets, runtime);
      if (!next && targets.length > 1) {
        for (const resident of targets) {
          next = shelterLevelingRoomPlan(view, room, [resident], runtime);
          if (next) { next.targets = [resident]; break; }
        }
      } else if (next) next.targets = targets;
      if (!next) {
        roundRoom.status = 'skipped';
        roundRoom.reason = shelterLevelingRoomReason(view, room, targets, runtime);
        runtime.roundProgress.processed++;
        continue;
      }
      const outcome = await collectShelterLevelingRoom(runtime, context, next);
      if (!outcome || outcome.paused) {
        pauseReason = outcome?.paused || '托管正在关闭';
        break;
      }
      if (outcome.skipped) {
        roundRoom.status = 'skipped';
        roundRoom.reason = `调岗或提交前复核：${outcome.skipped}，未提交收取`;
        runtime.roundProgress.processed++;
        context.log(`指定居民练级：跳过${next.room.floor}层房间${next.room.id}，${roundRoom.reason}；继续检查本轮快照。`);
        continue;
      }
      const { before } = outcome;
      roundRoom.status = 'collected';
      runtime.roundProgress.processed++;
      runtime.stats.rooms++;
      runtime.stats.batches += next.batches;
      const changes = next.targets.map(resident => {
        const after = context.getView().state.residents.find(item => item.id === resident.id);
        const gained = after.xp - before.get(resident.id);
        runtime.stats.experience += gained;
        if (gained + 1e-7 < Math.min(next.batches * 2, shelterLevelingTargetExperience(resident) - before.get(resident.id))) throw new Error('经验增量小于预期，停止后续收取');
        return `${after.name} +${Number(gained.toFixed(2))}经验`;
      });
      context.log(`指定居民练级：${next.room.floor}层收取${next.batches}批，${changes.join('，')}。`);
    }
    showTargets();
    const stillEligible = selection.targets.filter(resident => !shelterLevelingResidentReason(view, resident, runtime));
    const unprocessedBeforeFallback = roundRooms.some(room => room.status === 'pending' || room.status === 'deferred');
    if (!stillEligible.length && unprocessedBeforeFallback && !context.stopped() && !context.blocked() && !context.incidentsActive()) {
      await runtime.restore();
      if (!runtime.blocksRound()) {
        const result = await context.act({ type: 'collect_all' }, 'leveling-fallback');
        if (result) {
          for (const room of roundRooms) if (room.status === 'pending' || room.status === 'deferred') room.status = 'collected-normal';
          context.log('指定居民练级：本轮已无可练目标，剩余产出沿用普通自动收获。');
        }
      }
    }
    const unprocessed = roundRooms.filter(room => room.status === 'pending' || room.status === 'deferred');
    const skipped = roundRooms.filter(room => room.status === 'skipped');
    runtime.message = `本轮快照 ${roundRooms.length} 间：已收 ${runtime.stats.rooms} 间/${runtime.stats.batches} 批，跳过 ${skipped.length} 间，未处理 ${unprocessed.length} 间；目标获得 ${Number(runtime.stats.experience.toFixed(2))} 经验`;
    if (skipped.length) runtime.message += `。跳过原因：${skipped.map(item => {
      const room = view.state.rooms.find(current => current.id === item.roomId);
      return `${room ? `${room.floor}层房间${room.id}` : `房间${item.roomId}`} ${item.reason}`;
    }).join('；')}`;
    if (unprocessed.length) runtime.message += `。本轮提前停止原因：${pauseReason || '目标状态发生变化'}；未处理快照将在下一轮重新扫描`;
    else runtime.message += roundRooms.length ? '。本轮快照队列已处理完毕（跳过房间详见原因）' : '。本轮快照时没有可收房间，等待下一个托管周期';
    if (view.state.handies?.length) runtime.message += '；管家负责楼层已跳过，楼层数据不明时不调度';
    showTargets();
    context.log(`指定居民练级：${runtime.message}。`);
  } catch (error) {
    runtime.message = `指定居民练级暂停：${error.message}`;
    context.log(runtime.message);
  } finally {
    try {
      if (runtime.hasPending()) await runtime.restore();
      if (await releaseShelterLevelingReturns(runtime, context)) runtime.message = '本轮练级已结束，无法归岗的居民已交还普通安排';
      if (!runtime.hasPending() && runtime.state !== 'completed') runtime.state = 'idle';
    } catch (error) {
      runtime.state = 'blocked'; runtime.message = `已暂停，待归岗：${error.message}`; context.log(runtime.message);
    }
    runtime.activeIds.clear();
    runtime.roundProgress = null;
    runtime.busy = false;
  }
}
