function shelterLevelingTaskSnapshot(task) {
  return task?.collection?.snapshot() ?? null;
}

function shelterLevelingCoordination(auto, view) {
  const runtime = auto?.collection;
  const entries = runtime?.entries.filter(entry => entry.status === 'waiting') ?? [];
  return { entries, ids: auto?.running || runtime?.busy ? runtime?.protectedIds(view) ?? new Set() : new Set(entries.map(entry => entry.residentId)) };
}

function shelterLevelingBaseline(task, residents) {
  const records = task.collection?.entries.filter(entry => entry.status === 'waiting') ?? [];
  const original = new Map(records.map(entry => [entry.residentId, entry.originalRoomId]));
  return residents.map(resident => ({ residentId: resident.id, roomId: original.has(resident.id) ? original.get(resident.id) : resident.roomId }));
}

function createShelterCollectionRuntime(options, context) {
  const config = normalizeShelterCollectionOptions(options);
  const runtime = {
    options: config, sessionId: crypto.randomUUID(), entries: [], pending: null, state: 'idle', message: '', targets: [], busy: false,
    cleanup: false, activeIds: new Set(), stats: { rooms: 0, batches: 0, experience: 0 },
    positionStorageKey: 'shelterLevelingPositions', savedPositions: {}, positionsLoaded: false, positionWrites: Promise.resolve(),
    storage: context.storage, otherProtected: context.otherProtected,
    async loadSavedPositions() {
      if (this.positionsLoaded) return;
      if (!this.storage) { this.positionsLoaded = true; return; }
      const saved = (await this.storage.get(this.positionStorageKey))[this.positionStorageKey];
      if (saved && typeof saved === 'object' && !Array.isArray(saved)) this.savedPositions = saved;
      this.positionsLoaded = true;
    },
    async persistSavedPositions() {
      if (!this.storage) return;
      const snapshot = { ...this.savedPositions };
      this.positionWrites = this.positionWrites.catch(() => {}).then(() => this.storage.set({ [this.positionStorageKey]: snapshot }));
      await this.positionWrites;
    },
    reconcileSavedPositions(view) { return reconcileShelterLevelingPositions(this, context, view); },
    async syncSavedPositions() {
      for (const [id, saved] of Object.entries(this.savedPositions)) {
        const entry = this.entries.find(item => item.residentId === Number(id) && item.status === 'waiting');
        if (entry) { saved.expectedRoomId = entry.expectedRoomId; saved.kind = entry.kind; }
        else delete this.savedPositions[id];
      }
      await this.persistSavedPositions();
    },
    hasPending() { return Boolean(this.pending) || this.entries.some(entry => entry.status === 'waiting'); },
    blocksRound() { return shelterLevelingBlocksRound(this, context.getView()); },
    returnDeferred(entry, view) { return shelterLevelingReturnDeferred(this, view, entry); },
    protectedIds() {
      const ids = new Set(this.entries.filter(entry => entry.status === 'waiting').map(entry => entry.residentId));
      if (this.busy) for (const id of this.activeIds) ids.add(id);
      return ids;
    },
    snapshot() {
      return { options: config, state: this.state, message: this.message, pending: this.blocksRound(), waitingReturns: this.hasPending(), busy: this.busy,
        targets: this.targets, stats: this.stats, entries: this.entries.filter(entry => entry.status === 'waiting').map(entry => ({ ...entry })) };
    },
    remember(resident, kind) { return rememberShelterLevelingPosition(this, context, resident.id, kind); },
    intercepts(action, mode) {
      if (mode === 'leveling-fallback') return action.type === 'collect_all';
      if (mode === 'leveling' || mode === 'leveling-cleanup') return true;
      if (['collect', 'collect_all'].includes(action.type)) return config.mode !== 'normal';
      return Number.isInteger(action.residentId) && this.protectedIds(context.getView()).has(action.residentId);
    },
    async dispatch(action, mode) {
      if (mode !== 'leveling' && mode !== 'leveling-cleanup' && mode !== 'leveling-fallback') return false;
      return this.actions.execute(action, mode);
    },
    validateAction(action, mode) {
      const view = context.getView();
      if (!this.busy || config.mode !== 'leveling') throw new Error('练级动作未获得运行实例授权');
      if (mode === 'leveling-fallback') {
        if (action.type !== 'collect_all' || this.cleanup || context.stopped() || this.blocksRound()) throw new Error('普通收取回退未获得授权');
        const available = shelterLevelingSelection(view, config).targets
          .filter(resident => !shelterLevelingResidentReason(view, resident, this));
        if (available.length) throw new Error('仍有可练目标，禁止回退普通收取');
        return;
      }
      if (action.type === 'collect') {
        if (this.cleanup || context.stopped()) throw new Error('正在关闭，停止新增收取');
        const room = view.state.rooms.find(item => item.id === action.roomId);
        const targets = [...this.activeIds].map(id => view.state.residents.find(item => item.id === id));
        if (!targets.length || targets.some(resident => !resident || resident.roomId !== action.roomId || resident.xp >= shelterLevelingTargetExperience(resident) ||
          !shelterLevelingNameMatches(resident, config) || shelterLevelingResidentReason(view, resident, this))) throw shelterLevelingUnavailable('目标状态已变化，取消本房收取');
        const reason = shelterLevelingCollectionReason(view, room);
        if (reason) throw shelterLevelingUnavailable(`房间复核失败：${reason}`);
        return;
      }
      if (action.type !== 'assign') throw new Error('练级模块只允许调岗和单房收取');
      const entry = this.entries.find(item => item.residentId === action.residentId && item.status === 'waiting' && item.sessionId === this.sessionId);
      const resident = view.state.residents.find(item => item.id === action.residentId);
      if (!entry || resident?.roomId !== entry.expectedRoomId) throw shelterLevelingUnavailable('岗位已变化，跳过本房调动');
      const reason = shelterLevelingResidentReason(view, resident, this, this.cleanup);
      if (reason) throw shelterLevelingUnavailable(reason);
      if (context.stopped() && !this.cleanup) throw new Error('托管正在关闭');
      if (this.cleanup && action.roomId !== entry.originalRoomId && action.roomId !== null) throw new Error('归岗授权仅允许原岗或休息区');
      if (action.roomId !== null) {
        const room = view.state.rooms.find(item => item.id === action.roomId);
        const reasons = workforceRoomReasons(room, view.serverTime);
        if (room?.craft) reasons.push('制作中');
        if (reasons.length) throw shelterLevelingUnavailable(reasons.join('、'));
        const except = new Set([resident.id]);
        const released = this.cleanup ? new Set() : shelterLevelingReleasedReservations(view, room.id, this);
        if (shelterLevelingReservedOccupancy(view, room.id, except, released) >= room.width * 2) {
          throw Object.assign(shelterLevelingUnavailable('房间满员或存在原岗预约'), { assignmentRoomFull: true });
        }
      }
    },
    async move(entry, roomId, restoring = false) {
      const resident = context.getView().state.residents.find(item => item.id === entry.residentId);
      if (resident?.roomId === roomId) return true;
      const beforeCleanup = this.cleanup;
      this.cleanup = restoring;
      try {
        const result = await context.act({ type: 'assign', residentId: entry.residentId, roomId }, restoring ? 'leveling-cleanup' : 'leveling');
        if (!result || context.getView().state.residents.find(item => item.id === entry.residentId)?.roomId !== roomId) throw shelterLevelingUnavailable('居民调动后位置已变化');
        return true;
      } finally { this.cleanup = beforeCleanup; }
    },
    async restore(exceptRoomId, targetsOnly) {
      const beforeCleanup = this.cleanup;
      this.cleanup = true;
      try { return await restoreShelterLeveling(this, context, exceptRoomId, targetsOnly); }
      finally { this.cleanup = beforeCleanup; await this.syncSavedPositions(); }
    },
    async finishStop() {
      if (this.busy) return false;
      this.busy = true;
      this.cleanup = true;
      try {
        await context.read();
        await this.reconcileSavedPositions(context.getView());
        if (!this.hasPending()) return true;
        await this.restore();
        const released = await releaseShelterLevelingReturns(this, context);
        const done = !this.hasPending();
        this.state = done ? 'completed' : this.blocksRound() ? 'blocked' : 'waiting-return';
        if (done) this.message = released ? '练级临时调动已结束，已交还普通安排，可以调整练级设置' : '已完成练级归岗，可以调整练级设置';
        return done;
      } catch (error) {
        this.state = 'blocked'; this.message = `已暂停，待归岗：${error.message}`;
        context.log(this.message); return false;
      } finally { this.busy = false; this.cleanup = false; }
    }
  };
  runtime.actions = createShelterLevelingActions(runtime, context);
  runtime.runRound = () => runShelterLevelingRound(runtime, context);
  runtime.collect = async () => {
    if (config.mode === 'normal') return context.act({ type: 'collect_all' });
    await runtime.runRound();
  };
  return runtime;
}
