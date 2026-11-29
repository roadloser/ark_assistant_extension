function planShelterRoomDestinations(rooms, floors, group, compare, floorWeight) {
  const current = rooms.slice().sort((a, b) => a.floor - b.floor || a.col - b.col);
  if (current.every((room, i) => i === 0 || compare(current[i - 1], room) <= 0)) {
    return new Map(current.flatMap(room => room.members.map(member => [member, room.floor])));
  }

  const ordered = current.slice().sort(compare).flatMap(room => room.members.map(() => room));
  const key = room => `${group(room)}:${room.level}`;
  const roomsByFloor = new Map(floors.map(floor => [floor, current.filter(room => room.floor === floor)]));
  const memo = new Map();

  function pack(floorIndex, start) {
    if (floorIndex === floors.length) return { kept: 0, actions: 0, preference: 0 };
    const memoKey = `${floorIndex}:${start}`;
    if (memo.has(memoKey)) return memo.get(memoKey);

    const floor = floors[floorIndex];
    const here = roomsByFloor.get(floor);
    const restCapacity = 6 * (floors.length - floorIndex - 1);
    let best;
    let weight = 0;
    const demand = new Map();
    for (let end = start; end <= Math.min(start + 6, ordered.length); end++) {
      if (end > start) {
        const room = ordered[end - 1];
        const signature = key(room);
        demand.set(signature, (demand.get(signature) ?? 0) + 1);
        weight += floorWeight.get(group(room)) * floor;
      }
      if (ordered.length - end > restCapacity) continue;

      let kept = 0;
      let incoming = 0;
      for (const [signature, width] of demand) {
        const retained = pickShelterRoomsToKeep(here.filter(room => key(room) === signature), width);
        kept += retained.length;
        if (retained.reduce((sum, room) => sum + room.width, 0) < width) incoming++;
      }

      const rest = pack(floorIndex + 1, end);
      const groupContinues = end > start && end < ordered.length && group(ordered[end - 1]) === group(ordered[end]);
      const candidate = {
        end, kept: kept + rest.kept,
        actions: here.length - kept + incoming + rest.actions,
        preference: weight + (groupContinues ? 100000 : 0) + rest.preference
      };
      if (!best || candidate.kept > best.kept ||
          (candidate.kept === best.kept && (candidate.actions < best.actions ||
          (candidate.actions === best.actions && candidate.preference < best.preference)))) best = candidate;
    }
    memo.set(memoKey, best);
    return best;
  }

  let start = 0;
  const targetFloors = floors.map((_, floorIndex) => {
    const { end } = pack(floorIndex, start);
    const target = ordered.slice(start, end);
    start = end;
    return target;
  });
  return assignShelterRoomDestinations(current, targetFloors, key, floors);
}

function assignShelterRoomDestinations(rooms, targetFloors, key, floors) {
  const groups = new Map();
  for (const room of rooms) {
    const signature = key(room);
    if (!groups.has(signature)) groups.set(signature, { rooms: [], demand: new Map() });
    groups.get(signature).rooms.push(room);
  }
  for (const [index, cells] of targetFloors.entries()) {
    const floor = floors[index];
    for (const cell of cells) {
      const { demand } = groups.get(key(cell));
      demand.set(floor, (demand.get(floor) ?? 0) + 1);
    }
  }

  const destinations = new Map();
  for (const { rooms, demand } of groups.values()) {
    const remaining = new Set(rooms);
    const assign = (members, floor) => {
      for (const member of members) destinations.set(member, floor);
      demand.set(floor, demand.get(floor) - members.length);
    };
    const assignRoom = (room, floor) => {
      assign(room.members, floor);
      remaining.delete(room);
    };
    for (const [floor, width] of demand) {
      const current = rooms.filter(room => room.floor === floor);
      for (const room of pickShelterRoomsToKeep(current, width)) assignRoom(room, floor);
    }

    // 先安排宽房间，把整间房放进刚好或最接近的剩余需求。
    const widestFirst = [...remaining].sort((a, b) => b.width - a.width || a.floor - b.floor || a.col - b.col);
    for (const room of widestFirst) {
      let target;
      let available = Infinity;
      for (const [floor, width] of demand) {
        if (width >= room.width && width < available) {
          target = floor;
          available = width;
        }
      }
      if (target !== undefined) assignRoom(room, target);
    }

    // 需要拆开的房间先填本层缺口，再把剩余格子分到其他目标层。
    const fragments = [];
    for (const room of remaining) {
      const local = demand.get(room.floor) ?? 0;
      if (local) assign(room.members.slice(0, local), room.floor);
      fragments.push(...room.members.slice(local));
    }
    let assigned = 0;
    for (const [floor, width] of demand) {
      if (!width) continue;
      assign(fragments.slice(assigned, assigned + width), floor);
      assigned += width;
    }
  }
  return destinations;
}

function pickShelterRoomsToKeep(rooms, width) {
  const choices = new Map([[0, []]]);
  for (const room of rooms) {
    for (const [used, chosen] of [...choices]) {
      const total = used + room.width;
      if (total <= width && (choices.get(total)?.length ?? -1) < chosen.length + 1) {
        choices.set(total, [...chosen, room]);
      }
    }
  }
  let best = [];
  let bestWidth = 0;
  for (const [used, selected] of choices) {
    if (selected.length > best.length || (selected.length === best.length && used > bestWidth)) {
      best = selected;
      bestWidth = used;
    }
  }
  return best;
}
