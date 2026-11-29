async function readShelterRooms() {
  const response = await fetch('/api/shelter', { credentials: 'same-origin', cache: 'no-store', signal: AbortSignal.timeout(15000) });
  if (!response.ok || response.redirected) throw new Error(`读取避难所失败（HTTP ${response.status}）`);
  const view = await response.json();
  if (!Array.isArray(view?.state?.rooms) || !Array.isArray(view?.state?.residents)) {
    throw new Error('避难所数据格式已变化');
  }
  return view;
}

async function submitShelterRoomAction(action) {
  let response;
  try {
    response = await fetch('/api/shelter/action', {
      method: 'POST', credentials: 'same-origin', signal: AbortSignal.timeout(15000),
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action, idempotencyKey: crypto.randomUUID() })
    });
  } catch (error) {
    throw new Error(`请求结果未确认，请先核对游戏页面（${error.message}）`);
  }
  if (response.redirected) throw new Error('操作请求被重定向，请检查登录状态');
  const data = await response.json().catch(() => null);
  const detail = [data?.error?.message ?? data?.error ?? data?.message, data?.code]
    .filter(value => typeof value === 'string' && value).join(' · ');
  const status = `HTTP ${response.status}${detail ? ` · ${detail}` : ''}`;
  if (response.status >= 500 || response.status === 202 || data?.code === 'retry') {
    throw new Error(`请求结果未确认，请先核对游戏页面（${status}）`);
  }
  if (!response.ok || data?.error || data?.ok === false) throw new Error(`游戏拒绝操作（${status}）`);
  // 成功响应可直接核对。返回未附带完整状态时，读取一次实况确认。
  return Array.isArray(data?.view?.state?.rooms) && Array.isArray(data?.view?.state?.residents)
    ? data.view : readShelterRooms();
}

function shelterRoomComposition(view) {
  const totals = new Map();
  for (const room of view.state.rooms) {
    const key = `${room.type}:${room.level}:${room.type === 'training' ? room.trainStat : ''}`;
    totals.set(key, (totals.get(key) ?? 0) + room.width);
  }
  return JSON.stringify([...totals].sort(([a], [b]) => a.localeCompare(b)));
}

function assertShelterRoomResidents(before, after, step = null) {
  const residents = new Map(after.state.residents.map(resident => [resident.id, resident.roomId]));
  const previousRooms = new Map(before.state.rooms.map(room => [room.id, room]));
  const targets = new Map(after.state.rooms.map(room => [`${room.floor}:${room.col}`, room.id]));
  const transitions = new Map((step?.transitions ?? []).map(item => [`${item.floor}:${item.col}`, item.targets]));
  if (before.state.residents.length !== residents.size) throw new Error('居民名单已变化，请重新规划');
  for (const { id, roomId } of before.state.residents) {
    const room = previousRooms.get(roomId);
    const positions = room && transitions.get(`${room.floor}:${room.col}`);
    const expected = positions ? positions.map(([floor, col]) => targets.get(`${floor}:${col}`)) : [roomId];
    if (!residents.has(id) || !expected.includes(residents.get(id))) {
      throw new Error('居民位置发生非预期变化，请核对游戏页面');
    }
  }
}

function verifyShelterRoomStep(before, after, step, composition) {
  if (shelterRoomLayout(after.state.rooms) !== step.afterLayout) throw new Error('游戏返回的房间布局与计划不一致');
  if (shelterRoomComposition(after) !== composition) throw new Error('房间总格数或类型等级发生变化');
  assertShelterRoomResidents(before, after, step);
}

function shelterRoomStepAction(view, step) {
  const at = ({ floor, col }) => view.state.rooms.find(room => room.floor === floor && room.col === col);
  const source = at(step.source);
  const before = step.before && at(step.before);
  if (!source || (step.before && !before)) throw new Error('房间位置已变化，请重新规划');
  return step.type === 'move_room'
    ? { type: step.type, roomId: source.id, floor: step.floor, beforeRoomId: before?.id ?? null }
    : { type: step.type, roomId: source.id };
}

function shelterRoomCounts(steps) {
  const counts = { moved: 0, split: 0, merged: 0 };
  for (const step of steps) countShelterRoomStep(counts, step);
  return counts;
}

function countShelterRoomStep(task, step) {
  const counter = { move_room: 'moved', split_room: 'split', auto_merge: 'merged' }[step.type];
  task[counter]++;
}

function describeShelterRoom(room, names) {
  const stat = { str: '力量', per: '感知', end: '耐力', cha: '魅力', int: '智力', agi: '敏捷', lck: '幸运' };
  return `${names[room.type]}${room.type === 'training' ? `（${stat[room.trainStat]}）` : ''} ${room.level} 级 ×${room.width}`;
}

function describeShelterRoomStep(step, names) {
  const source = `第 ${step.source.floor} 层第 ${step.source.col - 1} 格的${describeShelterRoom(step.source, names)}`;
  if (step.type === 'split_room') return `拆分${source}`;
  if (step.type === 'auto_merge') return `为${source}恢复自动合并`;
  const target = step.before ? `第 ${step.before.col - 1} 格的${describeShelterRoom(step.before, names)}之前` : '层末';
  return `将${source}移动到第 ${step.floor} 层${target}`;
}

async function executeShelterRoomPlan(task, view, plan, names, composition) {
  // 预览与确认之间可能发生变化。确认后的读取得到首步所用的房间 ID。
  const current = await readShelterRooms();
  assertShelterRoomResidents(view, current);
  view = current;
  for (const [index, step] of plan.steps.entries()) {
    const label = `第 ${index + 1}/${plan.steps.length} 步（${describeShelterRoomStep(step, names)}）`;
    let phase = '核对当前布局';
    task.message = `正在整理房间 ${index + 1}/${plan.steps.length}：${step.type === 'move_room' ? `移动到第 ${step.floor} 层` : step.type === 'split_room' ? '拆成单格房间' : '恢复自动合并'}…`;
    try {
      const { blockedFloors } = shelterRoomModel(view);
      const blocked = blockedFloors.get(step.source.floor) ?? blockedFloors.get(step.floor);
      if (blocked) throw new Error(blocked);
      if (shelterRoomLayout(view.state.rooms) !== step.beforeLayout) throw new Error('房间布局已变化');
      if (shelterRoomComposition(view) !== composition) throw new Error('房间总格数或类型等级发生变化');
      phase = '提交操作';
      const after = await submitShelterRoomAction(shelterRoomStepAction(view, step));
      phase = '核对结果';
      verifyShelterRoomStep(view, after, step, composition);
      countShelterRoomStep(task, step);
      view = after;
    } catch (error) {
      throw new Error(`${label}的${phase}失败 · ${error.message}`);
    }
  }
  return view;
}
