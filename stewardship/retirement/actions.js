function initializeShelterRetirementActions(runtime, context) {
  runtime.savedPositions = {};
  runtime.assignmentUnavailableCode = 'SHELTER_BIRTH_PAIR_UNAVAILABLE';
  runtime.stageBlockedReturn = (entry, resident, view) => (!resident.romance || runtime.flow?.phase === 'returning') &&
    view.state.rooms.some(room => room.id === resident.roomId && room.type === 'quarters');
  runtime.persistPending = () => {
    if (runtime.pending && !runtime.pending.flowId) runtime.pending.flowId = runtime.flow?.id ?? null;
    return runtime.store.save();
  };
  runtime.hasPending = () => Boolean(runtime.pending) || runtime.entries.some(entry => entry.status === 'waiting');
  runtime.residentReason = (view, resident, restoring) => shelterRetirementResidentReason(runtime, view, resident, false, restoring);
  runtime.restoreLabel = '生育退休';
  runtime.validateAction = (action, mode) => {
    const view = context.getView();
    const flow = runtime.flow;
    if ((!flow && mode !== 'retirement-cleanup') || !['retirement', 'retirement-cleanup'].includes(mode)) throw new Error('生育退休动作未获得授权');
    if (context.stopped() && !runtime.cleanup) throw new Error('托管正在关闭');
    if (action.type === 'retire') {
      if (!runtime.enabled || runtime.cleanup || mode !== 'retirement' || flow.phase !== 'awaiting-pregnancy' ||
          action.residentId !== flow.target.id || !shelterRetirementReady(runtime, view)) throw new Error('退休条件已变化，等待下一次检查');
      // 基线与校验使用同一次最新读取，并随原幂等键在请求前持久化。
      flow.beforeIds = view.state.residents.map(member => member.id);
      flow.beforeBirthIds = view.state.births.map(item => item.id);
      flow.beforeHall = (view.state.legacy?.hall ?? []).map(entry => JSON.stringify(entry));
      flow.eligiblePairs = shelterRetirementEligiblePairs(runtime, view);
      flow.issuedAt = view.serverTime;
      flow.retireLevel = shelterLevelingResidentLevel(view.state.residents.find(member => member.id === flow.target.id));
      return;
    }
    if (action.type !== 'assign') throw new Error('生育退休动作类型未授权');
    const entry = runtime.entries.find(item => item.residentId === action.residentId && item.status === 'waiting');
    const resident = view.state.residents.find(item => item.id === action.residentId);
    if (!entry || !resident || resident.roomId !== entry.expectedRoomId) throw Object.assign(new Error('亲本岗位已变化'), { code: 'SHELTER_BIRTH_PAIR_UNAVAILABLE' });
    const restoring = mode === 'retirement-cleanup';
    const reason = runtime.residentReason(view, resident, restoring);
    if (reason) throw Object.assign(new Error(reason), { code: 'SHELTER_BIRTH_PAIR_UNAVAILABLE' });
    if (!restoring && entry.flowId !== flow.id) throw new Error('亲本不属于当前准备组');
    if (restoring ? action.roomId !== entry.originalRoomId && action.roomId !== null : action.roomId !== flow.roomId || flow.phase !== 'preparing') throw new Error('亲本调动目标未授权');
    if (!restoring) {
      const members = flow.parentIds.map(id => view.state.residents.find(item => item.id === id));
      if (members.some(member => !member || shelterLevelingNameMatches(member) || member.happiness < 50 ||
          member.romance && member.romance.partnerId !== flow.parentIds.find(id => id !== member.id)) ||
          !runtime.birth.birthPairAllowed(...members) || !runtime.birth.safeBirthRoom(action.roomId, members)) throw Object.assign(new Error('亲本或宿舍状态已变化'), { code: 'SHELTER_BIRTH_PAIR_UNAVAILABLE' });
    }
    if (action.roomId !== null) {
      const room = view.state.rooms.find(item => item.id === action.roomId);
      if (workforceRoomReasons(room, view.serverTime).length || room.craft ||
          shelterLevelingReservedOccupancy(view, room.id, new Set([resident.id])) >= room.width * 2) throw Object.assign(new Error('目标岗位暂不可用或已满'), { code: 'SHELTER_BIRTH_PAIR_UNAVAILABLE' });
    }
  };
  runtime.actions = createShelterLevelingActions(runtime, context);
  runtime.intercepts = (action, mode) => action.type === 'retire' || mode.startsWith('retirement');
  runtime.dispatch = (action, mode) => runtime.actions.execute(action, mode);
  runtime.move = async (entry, roomId) => {
    const result = await context.act({ type: 'assign', residentId: entry.residentId, roomId }, 'retirement-cleanup');
    if (!result || context.getView().state.residents.find(item => item.id === entry.residentId)?.roomId !== roomId) throw new Error('亲本归岗结果未确认');
    return true;
  };
}
