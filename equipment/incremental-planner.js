// 从现有穿戴扩展必要替换链，链内仍使用原服装匹配器。
function planShelterEquipmentIncremental(view, options) {
  const model = shelterEquipmentModel(view);
  if (typeof options.weapons !== 'boolean' || typeof options.outfits !== 'boolean' || (!options.weapons && !options.outfits)) {
    throw new Error('请至少选择武器或服装');
  }
  const targets = new Map(model.candidates.map(resident => [resident.id,
    { residentId: resident.id, weaponId: resident.weaponId, outfitId: resident.outfitId }]));
  if (options.outfits) {
    const taken = new Set();
    for (const group of shelterResidentPriorityGroups(model.candidates)) {
      const ids = new Set(group.map(resident => resident.id));
      const outfits = model.available.filter(item => item.slot === 'outfit' && !taken.has(item.id));
      const itemById = new Map(outfits.map(item => [item.id, item]));
      const score = shelterOutfitScorer(model, group.length);
      const scores = new Map();
      const value = (resident, itemId) => {
        let row = scores.get(resident.id);
        if (!row) scores.set(resident.id, row = new Map());
        if (!row.has(itemId)) row.set(itemId, score(resident, itemById.get(itemId)));
        return row.get(itemId);
      };
      const active = new Set();
      for (;;) {
        const owners = new Map([...targets.values()].filter(target => target.outfitId !== null)
          .map(target => [target.outfitId, target.residentId]));
        let best = null;
        const consider = (resident, item, owner, gain) => {
          if (gain > 0 && (!best || gain > best.gain)) best = { resident, item, owner, gain };
        };
        for (const resident of group) {
          const current = targets.get(resident.id).outfitId;
          for (const item of outfits) {
            if (item.id === current) continue;
            const owner = owners.get(item.id);
            if (owner === undefined || !ids.has(owner)) {
              consider(resident, item, owner, value(resident, item.id) - value(resident, current));
            } else if (!active.size || active.has(resident.id) || active.has(owner)) {
              const other = model.residents.get(owner);
              consider(resident, item, owner, value(resident, item.id) + value(other, current) -
                value(resident, current) - value(other, item.id));
            }
          }
        }
        if (!best) break;
        active.add(best.resident.id);
        if (ids.has(best.owner)) active.add(best.owner);
        const candidates = group.filter(resident => active.has(resident.id));
        // 其他居民保持当前穿戴；后优先组的装备仍可按原规则让给前组。
        const available = outfits.filter(item => !ids.has(owners.get(item.id)) || active.has(owners.get(item.id)));
        const planned = planShelterEquipment(view, { weapons: false, outfits: true },
          { ...model, candidates, available });
        for (const target of planned.targets) {
          const owner = owners.get(target.outfitId);
          if (owner !== undefined && !active.has(owner)) targets.get(owner).outfitId = null;
        }
        let changed = false;
        for (const target of planned.targets) {
          const previous = targets.get(target.residentId);
          changed ||= previous.outfitId !== target.outfitId;
          previous.outfitId = target.outfitId;
        }
        if (!changed) break;
      }
      for (const resident of group) {
        const id = targets.get(resident.id).outfitId;
        if (id !== null) taken.add(id);
      }
    }
  }
  if (options.weapons) {
    // 原规划只确定各优先层应有的档位，同层尽量保留当前持有人。
    const updated = { ...view, state: { ...view.state, residents: view.state.residents.map(resident =>
      targets.has(resident.id) ? { ...resident, outfitId: targets.get(resident.id).outfitId } : resident) } };
    const weapons = planShelterEquipment(updated, { weapons: true, outfits: false });
    for (const [residentId, weaponId] of shelterIncrementalWeaponAssignments(model, weapons)) {
      targets.get(residentId).weaponId = weaponId;
    }
  }
  const changes = [];
  for (const slot of ['outfit', 'weapon']) {
    const field = model.fields[slot];
    for (const target of targets.values()) {
      const resident = model.residents.get(target.residentId);
      if (resident[field] !== target[field]) changes.push({ residentId: resident.id, slot,
        itemId: target[field], previousId: resident[field] });
    }
  }
  return { targets: [...targets.values()], changes, excluded: model.excluded, residents: model.candidates.length };
}

// 同一优先层内，先保留目标档位中的原武器，再给确需变化的人补齐剩余档位。
function shelterIncrementalWeaponAssignments(model, plan) {
  const strength = itemId => itemId === null ? null :
    model.items.get(itemId).damage[0] + model.items.get(itemId).damage[1];
  const desired = new Map(plan.targets.map(target => [target.residentId, strength(target.weaponId)]));
  const available = model.available.filter(item => item.slot === 'weapon');
  const availableIds = new Set(available.map(item => item.id));
  const groups = shelterResidentPriorityGroups(model.candidates).flatMap(group => [true, false]
    .map(guard => group.filter(resident => (model.rooms.get(resident.roomId)?.type === 'door') === guard))
    .filter(residents => residents.length).map(residents => {
      const needed = new Map();
      for (const resident of residents) {
        const value = desired.get(resident.id);
        needed.set(value, (needed.get(value) ?? 0) + 1);
      }
      return { residents, needed };
    }));
  const assigned = new Map(), used = new Set();
  // 所有层先完成保留，避免先处理的层拿走后层本可继续使用的同档武器。
  for (const { residents, needed } of groups) {
    for (const resident of residents) {
      const itemId = resident.weaponId;
      if (itemId !== null && !availableIds.has(itemId)) continue;
      const value = strength(itemId);
      if (!(needed.get(value) > 0)) continue;
      assigned.set(resident.id, itemId);
      needed.set(value, needed.get(value) - 1);
      if (itemId !== null) used.add(itemId);
    }
  }
  const remaining = new Map();
  for (const item of available.filter(item => !used.has(item.id)).sort((left, right) =>
    Number(model.owners.has(left.id)) - Number(model.owners.has(right.id)) || left.id - right.id)) {
    const value = strength(item.id);
    if (!remaining.has(value)) remaining.set(value, []);
    remaining.get(value).push(item.id);
  }
  for (const { residents, needed } of groups) {
    const grades = [...needed].filter(([value, count]) => value !== null && count > 0)
      .sort(([left], [right]) => right - left).flatMap(([value, count]) => Array(count).fill(value));
    const pending = residents.filter(resident => !assigned.has(resident.id)).sort((left, right) =>
      (desired.get(right.id) ?? -1) - (desired.get(left.id) ?? -1) || left.id - right.id);
    for (const resident of pending) {
      const value = grades.shift();
      if (value === undefined) { assigned.set(resident.id, null); continue; }
      const itemId = remaining.get(value)?.shift();
      if (itemId === undefined) throw new Error('武器档位与可用装备不一致，未提交分配');
      assigned.set(resident.id, itemId);
    }
  }
  return assigned;
}
