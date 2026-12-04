async function reconcileShelterLevelingPositions(runtime, context, view) {
  await runtime.loadSavedPositions();
  // 在途动作仍须先用原幂等键确认，不能把自己的未确认调动当成手动改岗。
  if (runtime.pending) return;
  let changed = false;
  const residents = new Map(view.state.residents.map(resident => [resident.id, resident]));
  for (const entry of runtime.entries.filter(item => item.status === 'waiting')) {
    const resident = residents.get(entry.residentId);
    if (resident && resident.roomId === entry.expectedRoomId && resident.name === entry.name) continue;
    entry.status = resident?.roomId === entry.originalRoomId ? 'returned' : 'cancelled';
    entry.note = resident ? '现状已变化，取消旧归岗记录' : '居民已不存在';
    delete runtime.savedPositions[entry.residentId];
    changed = true;
    if (resident && entry.status === 'cancelled') context.log(`指定居民练级：${resident.name}#${resident.id} 位置或姓名已变化，已更新现状；下次调动从当前位置记录原岗。`);
  }
  for (const [id, saved] of Object.entries(runtime.savedPositions)) {
    const residentId = Number(id);
    if (runtime.entries.some(entry => entry.residentId === residentId && entry.status === 'waiting')) continue;
    const resident = residents.get(residentId);
    if (!resident || !saved || typeof saved !== 'object' || !Object.prototype.hasOwnProperty.call(saved, 'originalRoomId') ||
        !Object.prototype.hasOwnProperty.call(saved, 'expectedRoomId') || saved.name && saved.name !== resident.name ||
        resident.roomId === saved.originalRoomId || resident.roomId !== saved.expectedRoomId) {
      delete runtime.savedPositions[id];
      changed = true;
      continue;
    }
    runtime.entries.push({ residentId, name: resident.name, kind: saved.kind === 'worker' ? 'worker' : 'target', originalRoomId: saved.originalRoomId,
      expectedRoomId: saved.expectedRoomId, status: 'waiting', owner: 'leveling', sessionId: runtime.sessionId, note: '' });
  }
  if (changed) await runtime.persistSavedPositions();
}

async function rememberShelterLevelingPosition(runtime, context, residentId, kind) {
  await runtime.actions.reconcile();
  await context.read();
  const view = context.getView();
  await runtime.reconcileSavedPositions(view);
  const resident = view.state.residents.find(item => item.id === residentId);
  if (!resident) throw shelterLevelingUnavailable('居民已不存在，取消本房调动');
  let entry = runtime.entries.find(item => item.residentId === residentId && item.status === 'waiting');
  if (!entry) {
    entry = { residentId, name: resident.name, kind, originalRoomId: resident.roomId, expectedRoomId: resident.roomId,
      status: 'waiting', owner: 'leveling', sessionId: runtime.sessionId, note: '' };
    runtime.entries.push(entry);
  } else if (kind === 'target') entry.kind = 'target';
  runtime.savedPositions[residentId] = { name: resident.name, kind: entry.kind, originalRoomId: entry.originalRoomId, expectedRoomId: entry.expectedRoomId };
  await runtime.persistSavedPositions();
  return entry;
}
