function shelterLevelingOtherProtected(task, view) {
  const positions = new Map(view.state.residents.map(resident => [resident.id, resident.roomId]));
  const ids = new Set([...(task.autoPairs ?? []).flatMap(pair => pair.ids),
    ...Object.keys(task.pendingDispatch ?? {}).map(Number),
    ...(task.incidentSnapshot ?? []).map(entry => entry.residentId),
    ...(task.incidentRestore ?? []).filter(entry => positions.has(entry.residentId) &&
      positions.get(entry.residentId) !== entry.roomId).map(entry => entry.residentId)]);
  for (const [id, at] of Object.entries(task.recentMoves ?? {})) if (at + 60000 > view.serverTime) ids.add(Number(id));
  for (const [id, until] of Object.entries(task.evictHoldUntil ?? {})) if (until > view.serverTime) ids.add(Number(id));
  return ids;
}

function initializeShelterCollection(task, options, context) {
  task.collectionOptions = normalizeShelterCollectionOptions(options);
  task.collection = createShelterCollectionRuntime(task.collectionOptions, context);
  task.collection.announce = () => {
    if (task.collectionOptions.mode === 'leveling') context.log('指定居民练级已开启：识别 @30/@40/@50（裸 @ 默认为50级），先按目标等级从高到低、同等级再按基础属性总和从低到高选择最多2名；无可练目标时沿用普通收取。');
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
    await task.collection.reconcileSavedPositions(context.getView());
    const incidentsActive = context.getView().state.rooms.some(room => workforceIncidentBlocksAutomation(room, context.getView()));
    if (task.collection.hasPending() && !incidentsActive) await task.collection.finishStop();
    reportShelterLevelingReturns(task.collection, context);
    if (task.collectionOptions.mode === 'normal' && !task.collection.blocksRound()) await context.act({ type: 'collect_all' });
  };
  task.collection.afterIncidents = async () => {
    if (!context.stopped() && task.collectionOptions.mode === 'leveling') await task.collection.runRound();
    return !task.collection.blocksRound();
  };
  task.collection.beforeQuick = async () => {
    if (!task.collection.hasPending()) return false;
    await context.read();
    if (!context.getView().state.rooms.some(room => workforceIncidentBlocksAutomation(room, context.getView()))) await task.collection.finishStop();
    reportShelterLevelingReturns(task.collection, context);
    return task.collection.blocksRound();
  };
}
