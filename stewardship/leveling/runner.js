async function runShelterLevelingRound(runtime, context) {
  if (runtime.busy) return;
  runtime.busy = true;
  runtime.visited = new Set();
  runtime.stats = { rooms: 0, batches: 0, experience: 0 };
  try {
    if (runtime.hasPending() && !await runtime.restore()) return;
    let view = context.getView();
    if (context.blocked()) { runtime.message = '事件或归岗处理中，等待后再练级'; return; }
    let selection = shelterLevelingSelection(view, runtime.options);
    if (selection.error) { runtime.message = selection.error; context.log(`指定居民练级：${runtime.message}。`); return; }
    const showTargets = () => {
      view = context.getView();
      selection = shelterLevelingSelection(view, runtime.options);
      runtime.targets = selection.matched.map(resident => ({ name: resident.name, xp: resident.xp,
        level: Math.min(50, 1 + Math.floor(Math.sqrt(Math.max(0, resident.xp) / 3))),
        reason: resident.xp >= 7203 ? '已满级' : shelterLevelingResidentReason(view, resident, runtime) }));
    };
    showTargets();
    const available = selection.targets.filter(resident => !shelterLevelingResidentReason(view, resident, runtime));
    if (!available.length) {
      runtime.state = selection.matched.length && selection.matched.every(resident => resident.xp >= 7203) ? 'completed' : 'idle';
      runtime.message = runtime.targets.length ? '目标已满级或暂时无法调动，等待下一轮检查' : '没有匹配的居民，请给目标姓名加上 @ 前缀';
      context.log(`指定居民练级：${runtime.message}${runtime.targets.length ? '；' + runtime.targets.map(target => `${target.name}：${target.reason || '等待'}`).join('；') : ''}。`);
      return;
    }
    runtime.activeIds = new Set(available.map(resident => resident.id));
    runtime.state = 'collecting';
    context.log(`指定居民练级：本轮目标 ${available.map(resident => resident.name).join('、')}，开始查找可收房间。`);
    let iterations = 0;
    while (!context.stopped() && !context.blocked() && ++iterations <= view.state.rooms.length + 1) {
      showTargets();
      if (selection.error) throw new Error(selection.error);
      const retired = new Set([...runtime.activeIds].filter(id => {
        const resident = view.state.residents.find(item => item.id === id);
        return !resident || resident.xp >= 7203 || !shelterLevelingNameMatches(resident, runtime.options);
      }));
      if (retired.size) {
        for (const id of retired) runtime.activeIds.delete(id);
        const activeRoom = view.state.residents.find(resident => runtime.activeIds.has(resident.id))?.roomId;
        if (!await runtime.restore(activeRoom ?? null, retired)) break;
      }
      view = context.getView();
      const targets = [...runtime.activeIds].map(id => view.state.residents.find(item => item.id === id));
      if (!targets.length) break;
      if (targets.some(resident => shelterLevelingResidentReason(view, resident, runtime))) throw new Error('目标状态改变，本轮先归岗');
      const candidates = view.state.rooms.filter(room => !runtime.visited.has(room.id))
        .map(room => shelterLevelingRoomPlan(view, room, targets, runtime)).filter(Boolean)
        .sort((left, right) => right.batches - left.batches || left.room.floor - right.room.floor || left.room.col - right.room.col || left.room.id - right.room.id);
      const next = candidates[0];
      if (!next) break;
      for (const resident of targets) runtime.remember(resident, 'target');
      for (const worker of next.workers) {
        if (context.stopped()) break;
        await runtime.move(runtime.remember(worker, 'worker'), null);
      }
      if (context.stopped()) break;
      for (const resident of targets) {
        if (context.stopped()) break;
        await runtime.move(runtime.entries.find(entry => entry.residentId === resident.id && entry.status === 'waiting'), next.room.id);
      }
      if (context.stopped()) break;
      if (!await runtime.restore(next.room.id)) break;
      runtime.state = 'collecting';
      const before = new Map(targets.map(resident => [resident.id, context.getView().state.residents.find(item => item.id === resident.id).xp]));
      const result = await context.act({ type: 'collect', roomId: next.room.id }, 'leveling');
      if (!result) throw new Error('本房收取未确认');
      runtime.visited.add(next.room.id);
      runtime.stats.rooms++;
      runtime.stats.batches += next.batches;
      const changes = targets.map(resident => {
        const after = context.getView().state.residents.find(item => item.id === resident.id);
        const gained = after.xp - before.get(resident.id);
        runtime.stats.experience += gained;
        if (gained + 1e-7 < Math.min(next.batches * 2, 7203 - before.get(resident.id))) throw new Error('经验增量小于预期，停止后续收取');
        return `${after.name} +${Number(gained.toFixed(2))}经验`;
      });
      context.log(`指定居民练级：${next.room.floor}层收取${next.batches}批，${changes.join('，')}。`);
    }
    runtime.message = `本轮收取${runtime.stats.rooms}间、${runtime.stats.batches}批，目标合计获得${Number(runtime.stats.experience.toFixed(2))}经验`;
    if (view.state.handies?.length) runtime.message += '；管家负责楼层已跳过，楼层数据不明时不调度';
    showTargets();
    context.log(`指定居民练级：${runtime.message}。`);
  } catch (error) {
    runtime.message = `指定居民练级暂停：${error.message}`;
    context.log(runtime.message);
  } finally {
    try {
      if (runtime.hasPending()) await runtime.restore();
      if (!runtime.hasPending() && runtime.state !== 'completed') runtime.state = 'idle';
    } catch (error) {
      runtime.state = 'blocked'; runtime.message = `已暂停，待归岗：${error.message}`; context.log(runtime.message);
    }
    runtime.activeIds.clear();
    runtime.busy = false;
  }
}
