// 默认排序同时供面板控件和整理规划使用，训练室按训练属性分别排序。
function shelterRoomOrder() {
  const names = { power: '发电站', diner: '餐厅', water: '净水站', medbay: '医务室', workshop: '工坊', scrap: '废料回收站', sorter: '垃圾分拣站', training: '训练室', radio: '电台', armory: '武器工坊', tailor: '服装工坊', quarters: '宿舍', storage: '仓库' };
  const stats = { str: '力量', per: '感知', end: '耐力', cha: '魅力', int: '智力', agi: '敏捷', lck: '幸运' };
  return Object.entries(names).flatMap(([type, name]) => type === 'training'
    ? Object.entries(stats).map(([stat, label]) => ({ key: `training:${stat}`, name: `${name}（${label}）`, weight: 10 }))
    : [{ key: `${type}:`, name, weight: type === 'storage' ? -100 : type === 'quarters' ? -20 : ['power', 'diner', 'water', 'medbay', 'workshop', 'scrap', 'sorter'].includes(type) ? 100 : 10 }]);
}

function shelterRoomMergeTypes() {
  const types = new Map();
  for (const { key, name } of shelterRoomOrder()) {
    const type = key.split(':', 1)[0];
    if (!types.has(type)) types.set(type, name.replace(/（[^）]*）$/, ''));
  }
  return [...types].map(([key, name]) => ({ key, name }));
}

// 夜间大门掠夺者事件在游戏内冻结，不能阻塞房间整理。
function shelterRoomIncidentBlocks(room, serverTime) {
  if (!room?.incident) return false;
  const date = new Date(serverTime);
  const doorGuardRequired = !Number.isFinite(date.getTime()) || new Date(date.getTime() + 8 * 3600000).getUTCHours() >= 8;
  return !(room.type === 'door' && room.incident.kind === 'raiders' && !doorGuardRequired);
}

// 纯规划：先得到全部移动步骤，不在计算过程中调用游戏接口。
function shelterRoomModel(view, order = shelterRoomOrder().map(item => item.key)) {
  const names = { power: '发电站', diner: '餐厅', water: '净水站', medbay: '医务室', workshop: '工坊', scrap: '废料回收站', sorter: '垃圾分拣站', training: '训练室', radio: '电台', armory: '武器工坊', tailor: '服装工坊', quarters: '宿舍', storage: '仓库' };
  const types = Object.keys(names);
  const stats = ['str', 'per', 'end', 'cha', 'int', 'agi', 'lck'];
  const { state, serverTime } = view;
  if (!state || !Array.isArray(state.rooms) || !Array.isArray(state.residents) ||
      !Number.isInteger(state.depth) || !Number.isFinite(serverTime)) throw new Error('避难所数据格式已变化');
  if (view.switches?.frozen) throw new Error('避难所正在维护');
  const blockedFloors = new Map();
  for (const room of state.rooms) {
    const reason = room.builtAt > serverTime ? '施工' : room.upgradeAt != null || room.upgradeQueuedAt !== undefined ? '升级' : shelterRoomIncidentBlocks(room, serverTime) ? '事件' : room.craft ? '制作' : '';
    if (reason && !blockedFloors.has(room.floor)) {
      blockedFloors.set(room.floor, `${room.floor} 层${names[room.type] || room.type}（#${room.id}）正在${reason}`);
    }
  }
  const rooms = state.rooms.filter(room => !['door', 'elevator'].includes(room.type));
  for (const room of rooms) {
    if (!types.includes(room.type) || ![1, 2, 3, 4, 5, 6].includes(room.width) || ![1, 2, 3].includes(room.level) ||
        !Number.isInteger(room.id) || !Number.isInteger(room.floor) || !Number.isInteger(room.col) ||
        room.col < 2 || room.floor < 1 || room.floor > state.depth ||
        (room.type === 'training' && !stats.includes(room.trainStat))) throw new Error('房间类型或位置格式已变化，无法规划');
  }
  for (let floor = 1; floor <= state.depth; floor++) {
    if (!state.rooms.some(room => room.floor === floor && room.col === 1 && room.type === 'elevator')) {
      throw new Error(`第 ${floor} 层没有可用电梯，无法整理`);
    }
    let col = 2;
    for (const room of rooms.filter(room => room.floor === floor).sort((a, b) => a.col - b.col)) {
      if (room.col !== col) throw new Error(`第 ${floor} 层通道不连续，无法整理`);
      col += room.width;
    }
    if (col > 8) throw new Error(`第 ${floor} 层房间超过 6 格`);
  }
  const group = room => `${room.type}:${room.type === 'training' ? room.trainStat : ''}`;
  const compare = (a, b) => order.indexOf(group(a)) - order.indexOf(group(b)) || b.level - a.level;
  return { names, rooms, group, compare, blockedFloors };
}

// 不依赖合并时保留哪个 ID；每一步按楼层和位置重新定位，并核对结构。
function shelterRoomLayout(rooms) {
  return JSON.stringify(rooms.filter(room => !['door', 'elevator'].includes(room.type))
    .slice().sort((a, b) => a.floor - b.floor || a.col - b.col)
    .map(room => [room.floor, room.col, room.type, room.level, room.width, room.type === 'training' ? room.trainStat : null, Boolean(room.separate)]));
}

function planShelterRooms(view, order = shelterRoomOrder().map(item => item.key), mergeTypes = shelterRoomMergeTypes().map(item => item.key)) {
  const defaults = shelterRoomOrder();
  if (!Array.isArray(order) || order.length !== defaults.length || new Set(order).size !== defaults.length ||
      order.some(key => !defaults.some(item => item.key === key))) throw new Error('房间排序无效，请重新调整');
  const mergeOptions = shelterRoomMergeTypes().map(item => item.key);
  if (!Array.isArray(mergeTypes) || new Set(mergeTypes).size !== mergeTypes.length ||
      mergeTypes.some(type => !mergeOptions.includes(type))) throw new Error('房间合并类型无效，请重新选择');
  const { rooms, group, compare, blockedFloors } = shelterRoomModel(view, order);
  const depth = view.state.depth;
  const floors = Array.from({ length: depth }, (_, i) => i + 1).filter(floor => !blockedFloors.has(floor));
  if (!floors.length) throw new Error([...blockedFloors.values()].join('；'));
  const state = rooms.map(room => ({ ...room, members: Array.from({ length: room.width }, (_, i) => `${room.id}:${i}`) }));
  const editableRooms = state.filter(room => !blockedFloors.has(room.floor));
  const floorWeight = new Map(order.map((key, i) => [key, defaults[i].weight]));
  const assigned = planShelterRoomDestinations(editableRooms, floors, group, compare, floorWeight);
  return { ...planShelterRoomMoves(state, assigned, floors, group, compare, new Set(mergeTypes)), mergeTypes: [...mergeTypes] };
}
