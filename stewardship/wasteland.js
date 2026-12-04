// 废土检查与原配置续派复用托管动作入口，由主轮明确安排执行顺序。
function createShelterWasteland(task, context, recallEvents) {
  function deployment(explorer) {
    if (!task.deployments[explorer.id]) {
      const departure = explorer.log.find(entry => entry.at === explorer.startedAt);
      const count = departure?.text.match(/带着\s*(\d+)\s*支治疗针/);
      if (!count) throw new Error(`探险 ${explorer.id} 缺少出发治疗针记录，无法原样再次派出`);
      task.deployments[explorer.id] = { residentId: explorer.residentId, tier: explorer.tier, abyss: explorer.abyss, stimpaks: Number(count[1]) };
    }
    return task.deployments[explorer.id];
  }
  return async () => {
    let view = context.getView();
    const { stopped, log } = context;
    const act = async action => {
      try { return await context.act(action); }
      finally { view = context.getView(); }
    };
    log(view.state.explorers.length ? `废土检查：${view.state.explorers.length} 名探险者。` : '没有外出探险人员，跳过废土检查。');
    for (const original of [...view.state.explorers]) {
      if (stopped()) break;
      const explorer = view.state.explorers.find(item => item.id === original.id);
      const config = deployment(explorer);
      const resident = view.state.residents.find(item => item.id === explorer.residentId);
      if (resident.deadAt !== null) { log(`废土：${resident.name} 已倒下，请手动救回。`); continue; }
      if (explorer.returnAt !== null && explorer.returnAt <= view.serverTime) {
        if (!await act({ type: 'explore_claim', explorerId: explorer.id })) break;
        if (view.state.explorers.some(item => item.id === explorer.id)) throw new Error('探险领取结果未确认');
        task.pendingDispatch[resident.id] = { ...config, healed: false };
        delete task.deployments[explorer.id];
        log(`废土：${resident.name} 已到家并领取，准备原样再次派出。`);
      } else if (explorer.recalledAt !== null) log(`废土：${resident.name} 正在返程。`);
      else {
        // events 是服务端实际事件次数，不包含 startedAt 对应的初始出发日志。
        if (!Number.isInteger(explorer.events)) throw new Error('废土事件计数格式已变化');
        log(`废土：${resident.name} 已触发 ${explorer.events}/${recallEvents} 次事件（不含出发日志）。`);
        if (explorer.events >= recallEvents) {
          if (!await act({ type: 'explore_recall', explorerId: explorer.id })) break;
          if (view.state.explorers.find(item => item.id === explorer.id)?.recalledAt == null) throw new Error('召回结果未确认');
          log(`废土：已召回 ${resident.name}。`);
        }
      }
    }
    for (const [id,{ healed, ...config }] of Object.entries(task.pendingDispatch)) {
      if (stopped()) break;
      const resident = view.state.residents.find(item => item.id === Number(id));
      if (!resident || resident.locked || resident.giftOffer) { delete task.pendingDispatch[id]; continue; }
      if (resident.away !== null) { log(`废土：${resident.name} 已外出，停止本条重复派出。`); delete task.pendingDispatch[id]; continue; }
      // 按游戏规则计算血量上限，每次归来只用一针，等待再次出发时不重复治疗。
      const level = Math.min(50, 1 + Math.floor(Math.sqrt(Math.max(0, resident.xp) / 3)));
      const maxHp = Math.round(100 + (level - 1) * (2 + 0.5 * resident.stats.end));
      if (!healed && resident.hp < maxHp * 0.6) {
        if (view.state.resources.stimpak < 1) { log(`废土：${resident.name} 血量低于 60%，治疗针不足，等待下轮治疗。`); continue; }
        if (!await act({ type: 'stimpak', residentId: resident.id })) break;
        task.pendingDispatch[id].healed = true;
        log(`废土：${resident.name} 血量低于 60%，已使用 1 支治疗针。`);
      }
      if (view.state.resources.stimpak < config.stimpaks) { log(`废土：${resident.name} 原配置需 ${config.stimpaks} 支治疗针，库存不足，保留配置等待下轮。`); continue; }
      if (!await act({ type: 'explore_start', ...config })) break;
      const expedition = view.state.explorers.find(item => item.residentId === Number(id));
      if (!expedition) throw new Error('再次派出结果未确认');
      task.deployments[expedition.id] = config;
      delete task.pendingDispatch[id];
      log(`废土：${resident.name} 已按原区域、${config.stimpaks} 支治疗针、${config.abyss ? '深渊' : '普通'}模式再次出发。`);
    }
  };
}
