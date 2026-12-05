// 已确认临时处于休息区的居民保留原岗记录，暂缓归岗；不阻断后续房间。
function shelterLevelingReturnDeferred(runtime, view, entry) {
  if (entry.status !== 'waiting' || !['target', 'worker'].includes(entry.kind) || entry.originalRoomId === null || entry.expectedRoomId !== null) return false;
  const resident = view.state.residents.find(item => item.id === entry.residentId);
  return resident?.roomId === null && !shelterLevelingResidentReason(view, resident, runtime, true);
}

// 位置已确认、但当前房间有事件的临时居民保留记录，只暂缓此人的归岗。
// 与休息区暂存区分：事件中的居民不能在轮末释放归岗记录。
function shelterLevelingIncidentReturnDeferred(runtime, view, entry) {
  if (entry.status !== 'waiting' || !['target', 'worker'].includes(entry.kind)) return false;
  const resident = view.state.residents.find(item => item.id === entry.residentId);
  if (!resident || resident.roomId !== entry.expectedRoomId) return false;
  const room = view.state.rooms.find(item => item.id === resident.roomId);
  return Boolean(room && workforceIncidentBlocksAutomation(room, view));
}

function shelterLevelingReturnCanWait(runtime, view, entry) {
  return shelterLevelingReturnDeferred(runtime, view, entry) || shelterLevelingIncidentReturnDeferred(runtime, view, entry);
}

function shelterLevelingBlocksRound(runtime, view) {
  return Boolean(runtime.pending) || runtime.entries.some(entry => entry.status === 'waiting' && !shelterLevelingReturnCanWait(runtime, view, entry));
}

function reportShelterLevelingReturns(runtime, context) {
  if (!runtime.hasPending()) return;
  const view = context.getView();
  const deferred = runtime.entries.filter(entry => shelterLevelingReturnDeferred(runtime, view, entry));
  if (deferred.length) context.logQuiet('leveling:deferred-returns',
    '指定居民练级：' + deferred.map(entry => `${entry.name}#${entry.residentId} ${entry.note || '等待原岗恢复'}`).join('；') +
    '；本轮暂存休息区，继续处理后续房间；本轮结束仍无法归岗时交还普通安排。', 60000);
  const incidentDeferred = runtime.entries.filter(entry => shelterLevelingIncidentReturnDeferred(runtime, view, entry));
  if (incidentDeferred.length) context.logQuiet('leveling:incident-returns',
    '指定居民练级：' + incidentDeferred.map(entry => `${entry.name}#${entry.residentId}`).join('、') +
    ' 所在房间有事件，保留这些居民的归岗记录，其余目标继续收取。', 60000);
  if (runtime.blocksRound()) context.logQuiet('leveling:blocked-returns',
    '指定居民练级：' + (runtime.message || '等待临时调岗恢复或上次动作确认，本轮暂停收取') + '。', 60000);
}

function shelterLevelingRestartBlocked(runtime) {
  if (!runtime) return false;
  if (runtime.blocksRound) return runtime.blocksRound();
  // 旧注入实例没有新门禁；休息区居民的持久化记录由新实例读取并重新核对。
  return Boolean(runtime.pending) || runtime.entries.some(entry => entry.status === 'waiting' &&
    !(['target', 'worker'].includes(entry.kind) && entry.originalRoomId !== null && entry.expectedRoomId === null));
}

// 只结束本轮已确认的临时调动；复用原岗位存储清理，让后续安排按当前位置接手。
async function releaseShelterLevelingReturns(runtime, context) {
  if (runtime.pending) return 0;
  const view = context.getView();
  const released = runtime.entries.filter(entry => shelterLevelingReturnDeferred(runtime, view, entry));
  if (!released.length) return 0;
  for (const entry of released) {
    entry.status = 'released';
    entry.note = '本轮临时调动结束，当前位置交还普通安排';
  }
  await runtime.syncSavedPositions();
  runtime.entries = runtime.entries.filter(entry => entry.status === 'waiting');
  context.log('指定居民练级：本轮临时调动结束，' + released.map(entry => `${entry.name}#${entry.residentId}`).join('、') +
    ' 暂留休息区，已释放练级保护和原岗预约，交给后续普通安排。');
  return released.length;
}
