function planShelterRoomMoves(rooms, destinations, floors, group, compare, mergeTypes = new Set(shelterRoomMergeTypes().map(item => item.key))) {
  let state = rooms;
  const changes = [];
  const editable = new Set(floors);
  const floorRooms = floor => state.filter(room => room.floor === floor).sort((a, b) => a.col - b.col);
  const free = floor => 6 - floorRooms(floor).reduce((width, room) => width + room.width, 0);
  const targetFloor = room => destinations.get(room.members[0]);
  const position = ({ floor, col, type, width, level, trainStat }) => ({ floor, col, type, width, level, trainStat });

  function record(type, room, floor = room.floor, before = null) {
    const affected = new Set([room.floor, floor]);
    changes.push({
      type, source: position(room), floor, before: before && position(before), affected,
      rooms: state.filter(item => affected.has(item.floor))
    });
  }

  const canMerge = (a, b) => a && b && mergeTypes.has(a.type) && group(a) === group(b) && a.level === b.level && a.width + b.width <= 6;

  function normalize(list, floor) {
    const merged = [];
    for (const item of list) {
      const previous = merged.at(-1);
      if (canMerge(previous, item) && !previous.separate && !item.separate) {
        previous.width += item.width;
        previous.members.push(...item.members);
      } else merged.push({ ...item, members: [...item.members] });
    }
    let col = 2;
    for (const room of merged) {
      room.floor = floor;
      room.col = col;
      col += room.width;
    }
    return merged;
  }

  function split(room) {
    const singles = room.members.map((member, i) => ({
      ...room, col: room.col + i, width: 1, separate: true, members: [member]
    }));
    state = state.flatMap(item => item === room ? singles : [item]);
    record('split_room', room);
  }

  for (const room of [...state]) {
    if (editable.has(room.floor) && !mergeTypes.has(room.type) && room.width > 1) split(room);
  }

  function move(room, floor, before = null) {
    const affected = new Set([room.floor, floor]);
    const updated = state.filter(item => !affected.has(item.floor));
    for (const current of affected) {
      const list = floorRooms(current).filter(item => item !== room);
      if (current === floor) {
        list.splice(before ? list.indexOf(before) : list.length, 0, { ...room, separate: true });
      }
      updated.push(...normalize(list, current));
    }
    state = updated;
    record('move_room', room, floor, before);
  }

  function moveToTarget(room) {
    const floor = targetFloor(room);
    move(room, floor, floorRooms(floor).find(item => compare(room, item) < 0) ?? null);
  }

  while (true) {
    const mixed = state.find(room => room.members.some(member => destinations.get(member) !== targetFloor(room)));
    if (mixed) {
      split(mixed);
      continue;
    }
    const pending = state.filter(room => editable.has(room.floor) && room.floor !== targetFloor(room));
    if (!pending.length) break;
    const capacity = new Map(floors.map(floor => [floor, free(floor)]));
    if (![...capacity.values()].some(width => width > 0)) {
      throw new Error('跨层搬运需要至少 1 格中转空位，未执行任何操作');
    }
    const direct = pending.find(room => capacity.get(targetFloor(room)) >= room.width);
    if (direct) {
      moveToTarget(direct);
      continue;
    }
    // 中转一间错位房后，立刻把等待的房间移到目标层。
    let transferred = false;
    for (const room of pending) {
      const floor = targetFloor(room);
      const blocker = pending.find(item => item.floor === floor &&
        capacity.get(floor) + item.width >= room.width &&
        floors.some(spare => spare !== floor && capacity.get(spare) >= item.width));
      if (!blocker) continue;
      const spare = floors.find(value => value !== floor && capacity.get(value) >= blocker.width);
      const member = room.members[0];
      move(blocker, spare);
      const remaining = state.find(item => item.members.includes(member));
      if (remaining.width <= free(floor) && remaining.members.every(cell => destinations.get(cell) === floor)) {
        moveToTarget(remaining);
      }
      transferred = true;
      break;
    }
    if (transferred) continue;
    const wide = pending.find(room => room.width > 1);
    if (!wide) throw new Error('无法找到中转位置，未执行任何操作');
    split(wide);
  }

  for (const floor of floors) {
    const list = floorRooms(floor);
    const kept = shelterRoomsInOrder(list, compare);
    const target = list.slice().sort(compare);
    for (let i = target.length - 1; i >= 0; i--) {
      if (kept.has(target[i])) continue;
      const current = floorRooms(floor);
      // 移动后其他房间可能合并，用原来的格子身份找到当前整间房。
      const room = current.find(item => item.members.includes(target[i].members[0]));
      const next = target[i + 1];
      const before = next && current.find(item => item.members.includes(next.members[0]));
      if (room !== before && current[current.indexOf(room) + 1] !== before) move(room, floor, before);
    }
  }
  // 每层最后一次搬运后才合并，重新生成包含这些合并的逐步布局。
  const steps = [];
  const lastChange = new Map();
  changes.forEach(({ affected }, index) => {
    for (const floor of affected) lastChange.set(floor, index);
  });
  state = rooms;

  function finishFloor(floor) {
    while (true) {
      const list = floorRooms(floor);
      const room = list.find((item, i) => item.separate &&
        (canMerge(list[i - 1], item) || canMerge(item, list[i + 1])));
      if (!room) break;
      const updated = list.map(item => item === room ? { ...item, separate: false } : item);
      const after = [...state.filter(item => item.floor !== floor), ...normalize(updated, floor)];
      steps.push(shelterRoomMoveStep(state, after, 'auto_merge', position(room), floor, null));
      state = after;
    }
  }

  for (const floor of floors) if (!lastChange.has(floor)) finishFloor(floor);
  for (const [index, change] of changes.entries()) {
    const { affected, type, source, floor, before } = change;
    const after = [...state.filter(room => !affected.has(room.floor)), ...change.rooms];
    steps.push(shelterRoomMoveStep(state, after, type, source, floor, before));
    state = after;
    for (const touchedFloor of affected) {
      if (lastChange.get(touchedFloor) === index) finishFloor(touchedFloor);
    }
  }
  return { steps, finalLayout: shelterRoomLayout(state), rooms: state };
}

function shelterRoomsInOrder(rooms, compare) {
  const sequences = [];
  let best = [];
  for (const [i, room] of rooms.entries()) {
    let prefix = [];
    for (let j = 0; j < i; j++) {
      if (compare(rooms[j], room) <= 0 && sequences[j].length > prefix.length) prefix = sequences[j];
    }
    const sequence = [...prefix, room];
    sequences.push(sequence);
    if (sequence.length > best.length) best = sequence;
  }
  return new Set(best);
}

function shelterRoomMoveStep(previous, updated, type, source, floor, before) {
  const targets = new Map(updated.flatMap(room => room.members.map(member => [member, room])));
  const transitions = previous.map(room => ({
    floor: room.floor,
    col: room.col,
    targets: [...new Set(room.members.map(member => targets.get(member)))].map(next => [next.floor, next.col])
  }));
  return { type, source, floor, before, beforeLayout: shelterRoomLayout(previous),
    afterLayout: shelterRoomLayout(updated), transitions };
}
