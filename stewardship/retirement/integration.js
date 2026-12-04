function shelterRetirementCoordination(task, view) {
  const runtime = task?.retirement;
  const entries = runtime?.entries.filter(entry => entry.status === 'waiting') ?? [];
  const ids = new Set(entries.map(entry => entry.residentId));
  if (runtime?.flow && ['preparing', 'awaiting-pregnancy'].includes(runtime.flow.phase) && task.running) ids.add(runtime.flow.target.id);
  return { entries, ids };
}

function initializeShelterRetirement(task, options, context, birth) {
  task.retirement = createShelterRetirementRuntime(task, options, context, birth);
  const announce = task.collection.announce;
  task.collection.announce = () => {
    announce();
    if (task.retirement.enabled) context.log('达标生育退休已开启：先准备合格亲本，感情满100%后退休一名达标居民；确认待产和新生儿后再处理下一人；电台新人仍由现有新人遣散配置处理。');
  };
  const beforeIncidents = task.collection.beforeIncidents;
  task.collection.beforeIncidents = async () => {
    await task.retirement.load();
    return beforeIncidents();
  };
  const afterIncidents = task.collection.afterIncidents;
  task.collection.afterIncidents = async () => {
    const done = await afterIncidents();
    if (done && !context.stopped()) await task.retirement.step();
    return done;
  };
}
