// 分组复用原岗位算法；先前组的规划结果作为固定岗位计入下一组。
// 只改变可调居民的优先顺序，锁定、外出及其他任务保护仍由原模型处理。
function* planWorkforcePrioritySteps(view, model) {
  const groups = shelterResidentPriorityGroups(model.workers);
  const assignments = [];
  const movableIds = new Set(model.workers.map(resident => resident.id));
  const fixed = new Map();
  for (const workers of groups) {
    let phaseView = view;
    let phaseModel = model;
    if (groups.length > 1) {
      const activeIds = new Set(workers.map(resident => resident.id));
      phaseView = { ...view, state: { ...view.state, residents: view.state.residents.map(resident =>
        !movableIds.has(resident.id) || activeIds.has(resident.id) ? resident :
          { ...resident, roomId: fixed.get(resident.id) ?? null }) } };
      phaseModel = workforceModel(phaseView, model.options);
      phaseModel.workers = workers;
      const occupied = new Map();
      for (const roomId of fixed.values()) if (roomId !== null) occupied.set(roomId, (occupied.get(roomId) ?? 0) + 1);
      phaseModel.reserved = room => model.reserved(room) + (occupied.get(room.id) ?? 0);
    }
    const planned = model.options.strategy === 'highest'
      ? model.options.incremental ? planWorkforceHighestIncremental(phaseView, phaseModel)
        : planWorkforceHighest(phaseView, model.options, phaseModel).assignments
      : yield* planWorkforceProductionSteps(phaseView, phaseModel);
    for (const assignment of planned) {
      assignments.push(assignment);
      fixed.set(assignment.residentId, assignment.roomId);
    }
  }
  return assignments;
}
