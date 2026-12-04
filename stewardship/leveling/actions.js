// 动作只经托管 act 的授权接点进入；每次操作保留同一个幂等键。
function createShelterLevelingActions(runtime, context) {
  async function request(pending) {
    let last;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const response = await fetch('/api/shelter/action', {
          method: 'POST', credentials: 'same-origin', signal: AbortSignal.timeout(20000),
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ action: pending.action, idempotencyKey: pending.key })
        });
        const data = await response.json().catch(() => ({}));
        if (response.redirected || response.status === 401 || response.status === 403) throw Object.assign(new Error('登录已失效'), { permanent: true, fatal: true });
        if (!response.ok || data.code === 'retry') {
          const error = new Error(data.error || `练级操作未确认（HTTP ${response.status}）`);
          error.permanent = response.status >= 400 && response.status < 500 && ![408, 429].includes(response.status) && data.code !== 'retry';
          if (error.permanent && pending.action.type === 'assign' && /房间(?:已)?满|没有空位|位置(?:已)?满/.test(error.message)) {
            error.code = runtime.assignmentUnavailableCode ?? 'SHELTER_LEVELING_ROOM_UNAVAILABLE';
            error.assignmentRoomFull = true;
          }
          throw error;
        }
        context.assertView(data.view);
        context.setView(data.view);
        if (pending.action.type === 'assign') {
          const entry = runtime.entries.find(item => item.residentId === pending.action.residentId && item.status === 'waiting');
          if (entry) {
            entry.expectedRoomId = pending.action.roomId;
            if (runtime.savedPositions[entry.residentId]) {
              runtime.savedPositions[entry.residentId].expectedRoomId = entry.expectedRoomId;
              await runtime.persistSavedPositions();
            }
          }
        }
        runtime.pending = null;
        await runtime.persistPending?.();
        return data;
      } catch (error) {
        if (error.permanent) { runtime.pending = null; await runtime.persistPending?.(); throw error; }
        last = error;
      }
    }
    throw last;
  }

  return {
    async execute(action, mode) {
      if (runtime.pending) throw new Error('上次操作结果未确认，先处理归岗记录');
      await context.read();
      runtime.validateAction(action, mode);
      runtime.pending = { action: { ...action }, key: crypto.randomUUID() };
      await runtime.persistPending?.();
      return request(runtime.pending);
    },
    async reconcile() {
      if (!runtime.pending) return;
      // 原动作同键确认，绝不创建第二次收取；返回后重新读，避免旧幂等响应覆盖新状态。
      const pending = runtime.pending;
      await request(pending);
      await context.read();
    }
  };
}
