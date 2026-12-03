function shelterLevelingOtherProtected(task, view) {
  const ids = new Set([...(task.autoPairs ?? []).flatMap(pair => pair.ids),
    ...Object.keys(task.pendingDispatch ?? {}).map(Number),
    ...(task.incidentSnapshot ?? []).map(entry => entry.residentId)]);
  for (const [id, at] of Object.entries(task.recentMoves ?? {})) if (at + 60000 > view.serverTime) ids.add(Number(id));
  for (const [id, until] of Object.entries(task.evictHoldUntil ?? {})) if (until > view.serverTime) ids.add(Number(id));
  return ids;
}

function initializeShelterCollection(task, options, context) {
  task.collectionOptions = normalizeShelterCollectionOptions(options);
  task.collection = createShelterCollectionRuntime(task.collectionOptions, context);
  task.collection.announce = () => {
    if (task.collectionOptions.mode === 'leveling') context.log('指定居民练级已开启：识别 @ 前缀、最多2名未满50级居民；跳过原自动收获，按托管检查间隔逐轮运行。');
  };
  task.resumeLevelingCleanup = async () => {
    if (task.running || task.collection.busy) return;
    if ([globalThis.__fengbaoWorkAssignment, globalThis.__fengbaoDormAssignment,
      globalThis.__fengbaoEquipmentAssignment, globalThis.__fengbaoResidentRename].some(other => other?.running)) throw new Error('请等待其他居民任务完成');
    task.running = task.cycleRunning = true;
    try { await task.collection.finishStop(); }
    finally { task.running = task.cycleRunning = false; }
  };
  task.collection.beforeIncidents = async () => {
    if (task.collectionOptions.mode === 'normal') await context.act({ type: 'collect_all' });
    else if (task.collection.hasPending() && !context.getView().state.rooms.some(room => workforceIncidentBlocksAutomation(room, context.getView()))) await task.collection.finishStop();
  };
  task.collection.afterIncidents = async () => {
    if (task.collectionOptions.mode === 'leveling') await task.collection.runRound();
    return !task.collection.hasPending();
  };
  task.collection.beforeQuick = async () => {
    if (!task.collection.hasPending()) return false;
    await context.read();
    if (!context.getView().state.rooms.some(room => workforceIncidentBlocksAutomation(room, context.getView()))) await task.collection.finishStop();
    return task.collection.hasPending();
  };
}
