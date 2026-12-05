// 增量模式以真实现岗为起点，容量冲突只释放本组超出的岗位。
function workforceIncrementalSeed(current, capacities, empty) {
  const occupied = capacities.map(() => 0);
  return current.map(position => position === empty || occupied[position]++ >= capacities[position] ? empty : position);
}

// 首次识别可改善的调动，随后仅继续检查这些居民及其影响到的岗位。
function workforceIncrementalSearch(targets) {
  const active = new Set(), rooms = new Set();
  let first = true, globalEffect = false;
  function touch(index, from, destination, other) {
    active.add(index);
    if (other >= 0) active.add(other);
    rooms.add(from);
    rooms.add(destination);
    if (targets[from]?.type === 'radio' || targets[destination]?.type === 'radio') globalEffect = true;
  }
  return {
    allows(index, from, destination, other = -1) {
      return first || globalEffect || active.has(index) || active.has(other) || rooms.has(from) || rooms.has(destination);
    },
    observe(index, from, destination, other) { touch(index, from, destination, other); },
    commit(index, from, destination, other) {
      touch(index, from, destination, other);
      first = false;
    }
  };
}

function planWorkforceHighestIncremental(view, model) {
  const { workers, rooms, types, options } = model;
  const roomById = new Map(rooms.map(room => [room.id, room]));
  const keys = ['str', 'per', 'end', 'cha', 'int', 'agi', ...(rooms.some(room => room.type === 'sorter') ? ['lck'] : [])];
  const entries = workers.map(worker => {
    const highest = Math.max(...keys.map(key => worker.stats[key]));
    return { worker, highest, stats: keys.filter(key => worker.stats[key] === highest) };
  });
  const occupants = new Map(rooms.map(room => [room.id, workers.filter(worker => worker.roomId === room.id)]));
  const active = new Set(), affected = new Set();
  function include(entry, room) {
    active.add(entry.worker.id);
    if (entry.worker.roomId !== null) affected.add(entry.worker.roomId);
    if (room) affected.add(room.id);
  }
  for (const entry of entries) {
    const current = roomById.get(entry.worker.roomId);
    if (!current || occupants.get(current.id).length > current.width * 2 - model.reserved(current) ||
        current.type === 'training' && !workforceTrainingAllowed(entry.worker, current, options)) include(entry);
    for (const room of rooms) {
      if (room.type === 'training' || room.id === current?.id) continue;
      const stat = types[room.type].stat;
      const free = room.width * 2 - model.reserved(room) - occupants.get(room.id).length;
      const higher = entry.stats.includes(stat);
      const improves = !current || current.type === 'training' || !entry.stats.includes(types[current.type].stat) ||
        (types[current.type].stat === stat && (room.level > current.level || (room.type === 'workshop' && current.type === 'medbay')));
      if (free > 0 && (higher && improves || !current)) include(entry, room);
      if (!higher) continue;
      for (const other of occupants.get(room.id)) {
        if (entry.highest <= other.stats[stat]) continue;
        if (improves || current?.type !== 'training' && types[current?.type]?.stat === stat && room.level > current.level) {
          include(entry, room);
          active.add(other.id);
        }
      }
    }
    // 属性已训满或生产空位不足时，保留原训练门槛及补位规则。
    if (!current || current.type === 'training') {
      for (const room of rooms.filter(room => room.type === 'training')) {
        if (room.width * 2 > model.reserved(room) + occupants.get(room.id).length &&
            workforceTrainingAllowed(entry.worker, room, options) &&
            (!current || current.type !== 'training' || !workforceTrainingAllowed(entry.worker, current, options) || room.level > current.level)) include(entry, room);
      }
    }
  }
  // 同一受影响房间中的居民一并交给原策略，避免占位阻断必要的交换。
  for (const worker of workers) if (affected.has(worker.roomId)) active.add(worker.id);
  if (!active.size) return workers.map(worker => ({ residentId: worker.id, roomId: worker.roomId }));
  const fixed = workers.filter(worker => !active.has(worker.id));
  const reserved = room => model.reserved(room) + fixed.filter(worker => worker.roomId === room.id).length;
  const scoped = { ...model, workers: workers.filter(worker => active.has(worker.id)), reserved };
  const planned = planWorkforceHighest(view, options, scoped).assignments;
  return fixed.map(worker => ({ residentId: worker.id, roomId: worker.roomId })).concat(planned);
}
