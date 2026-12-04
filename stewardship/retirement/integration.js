function shelterRetirementCoordination(task, view) {
  const runtime = task?.retirement;
  const entries = runtime?.entries.filter(entry => entry.status === 'waiting') ?? [];
  const ids = new Set(entries.map(entry => entry.residentId));
  if (task?.running) for (const flow of runtime?.flows ?? []) {
    if (flow.target && ['preparing', 'awaiting-pregnancy'].includes(flow.phase)) ids.add(flow.target.id);
  }
  return { entries, ids };
}

function initializeShelterRetirement(task, options, context, birth) {
  task.retirement = createShelterRetirementRuntime(task, options, context, birth);
  const announce = task.collection.announce;
  task.collection.announce = () => {
    announce();
    if (task.retirement.enabled) context.log('达标生育退休已开启：多对合格亲本提前培养感情，满100%后逐名退休；按实际父母确认待产占位后继续下一名，出生及归岗后台跟踪；电台新人仍由现有新人遣散配置处理。');
  };
  const beforeIncidents = task.collection.beforeIncidents;
  task.collection.beforeIncidents = async () => {
    await task.retirement.load();
    return beforeIncidents();
  };
  const afterIncidents = task.collection.afterIncidents;
  task.collection.afterIncidents = async () => {
    if (context.stopped()) return false;
    await task.retirement.step();
    if (context.stopped()) return false;
    return afterIncidents();
  };
}
