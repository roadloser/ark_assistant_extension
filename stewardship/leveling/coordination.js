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
    async reconcileSavedPositions(view) {
      await this.loadSavedPositions();
      let changed = false;
      for (const [id, saved] of Object.entries(this.savedPositions)) {
        const residentId = Number(id);
        const resident = view.state.residents.find(item => item.id === residentId);
        if (!resident) continue;
        if (!saved || typeof saved !== 'object' || !Object.prototype.hasOwnProperty.call(saved, 'originalRoomId') ||
            !Object.prototype.hasOwnProperty.call(saved, 'expectedRoomId') || saved.name && saved.name !== resident.name ||
            resident.roomId === saved.originalRoomId || resident.roomId !== saved.expectedRoomId) {
          delete this.savedPositions[id];
          changed = true;
          continue;
        }
        if (!this.entries.some(entry => entry.residentId === residentId && entry.status === 'waiting')) {
          this.entries.push({ residentId, name: resident.name, kind: 'target', originalRoomId: saved.originalRoomId,
            expectedRoomId: saved.expectedRoomId, status: 'waiting', owner: 'leveling', sessionId: this.sessionId, note: '' });
        }
      }
      if (changed) await this.persistSavedPositions();
    },
    async syncSavedPositions() {
      for (const [id, saved] of Object.entries(this.savedPositions)) {
        const entry = this.entries.find(item => item.residentId === Number(id) && item.status === 'waiting' && item.kind === 'target');
        if (entry) saved.expectedRoomId = entry.expectedRoomId;
        else delete this.savedPositions[id];
      }
      await this.persistSavedPositions();
    },
    hasPending() { return Boolean(this.pending) || this.entries.some(entry => entry.status === 'waiting'); },
    protectedIds(view) {
      const ids = new Set(this.entries.filter(entry => entry.status === 'waiting').map(entry => entry.residentId));
      if (view && config.mode === 'leveling') for (const resident of shelterLevelingSelection(view, config).targets) ids.add(resident.id);
      return ids;
    },
    snapshot() {
      return { options: config, state: this.state, message: this.message, pending: this.hasPending(), busy: this.busy,
        targets: this.targets, stats: this.stats, entries: this.entries.filter(entry => entry.status === 'waiting').map(entry => ({ ...entry })) };
    },
    async remember(resident, kind) {
      await this.loadSavedPositions();
      let entry = this.entries.find(item => item.residentId === resident.id && item.status === 'waiting');
      if (!entry) {
        const saved = kind === 'target' ? this.savedPositions[resident.id] : null;
        entry = { residentId: resident.id, name: resident.name, kind, originalRoomId: saved && Object.prototype.hasOwnProperty.call(saved, 'originalRoomId') ? saved.originalRoomId : resident.roomId,
          expectedRoomId: resident.roomId, status: 'waiting', owner: 'leveling', sessionId: this.sessionId, note: '' };
        this.entries.push(entry);
        if (kind === 'target') {
          this.savedPositions[resident.id] = { name: resident.name, originalRoomId: entry.originalRoomId, expectedRoomId: entry.expectedRoomId };
          await this.persistSavedPositions();
        }
      }
      return entry;
    },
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
        if (action.type !== 'collect_all' || this.cleanup || context.stopped() || this.hasPending()) throw new Error('普通收取回退未获得授权');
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
          !shelterLevelingNameMatches(resident, config) || shelterLevelingResidentReason(view, resident, this))) throw new Error('目标状态已变化，取消本房收取');
        if (!shelterLevelingRoomPlan(view, room, targets, this)) {
          const reason = shelterLevelingRoomReason(view, room, targets, this);
          const error = new Error(`房间复核失败：${reason || '当前状态不满足收取条件'}`);
          error.code = 'SHELTER_LEVELING_ROOM_UNAVAILABLE';
          throw error;
        }
        return;
      }
      if (action.type !== 'assign') throw new Error('练级模块只允许调岗和单房收取');
      const entry = this.entries.find(item => item.residentId === action.residentId && item.status === 'waiting' && item.sessionId === this.sessionId);
      const resident = view.state.residents.find(item => item.id === action.residentId);
      if (!entry || resident?.roomId !== entry.expectedRoomId) throw new Error('岗位已变化，停止自动调动');
      const reason = shelterLevelingResidentReason(view, resident, this, this.cleanup);
      if (reason) throw new Error(reason);
      if (context.stopped() && !this.cleanup) throw new Error('托管正在关闭');
      if (this.cleanup && action.roomId !== entry.originalRoomId && action.roomId !== null) throw new Error('归岗授权仅允许原岗或休息区');
      if (action.roomId !== null) {
        const room = view.state.rooms.find(item => item.id === action.roomId);
        const reasons = workforceRoomReasons(room, view.serverTime);
        if (room?.craft) reasons.push('制作中');
        if (reasons.length) throw new Error(reasons.join('、'));
        const except = new Set([resident.id]);
        const released = this.cleanup ? new Set() : shelterLevelingReleasedReservations(view, room.id, this);
        if (shelterLevelingReservedOccupancy(view, room.id, except, released) >= room.width * 2) throw new Error('房间满员或存在原岗预约');
      }
    },
    async move(entry, roomId, restoring = false) {
      const resident = context.getView().state.residents.find(item => item.id === entry.residentId);
      if (resident?.roomId === roomId) return true;
      const beforeCleanup = this.cleanup;
      this.cleanup = restoring;
      try {
        const result = await context.act({ type: 'assign', residentId: entry.residentId, roomId }, restoring ? 'leveling-cleanup' : 'leveling');
        if (!result || context.getView().state.residents.find(item => item.id === entry.residentId)?.roomId !== roomId) throw new Error('居民调动结果未确认');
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
        const done = await this.restore();
        this.state = done ? 'completed' : 'blocked';
        if (done) this.message = '已完成练级归岗，可以调整练级设置';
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
