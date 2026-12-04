// 自动生育和退休补员共用同一组入住过程；明确不可调动才交给既有跳组机制。
function createShelterBirthPlacement(context) {
  const skipping = globalThis.__fengbaoDormPairSkip(ids => context.check(ids, skipping), () => context.getView().state.residents);
  return async group => {
    let completed = false;
    let handled = false;
    await skipping.run([group], async (pair, members) => {
      try {
        await context.remember(pair, members);
        for (const id of pair.ids) {
          if (context.stopped()) return;
          await context.read();
          const current = context.check(pair.ids, skipping);
          const member = current.find(item => item.id === id);
          if (member.roomId === pair.roomId) continue;
          if (!await context.move(member, pair.roomId)) throw skipping.unavailable('亲本当前无法入住宿舍');
          if (context.getView().state.residents.find(item => item.id === id)?.roomId !== pair.roomId) throw skipping.unavailable('亲本入住位置已变化');
        }
        if (context.stopped()) return;
        await context.read();
        context.check(pair.ids, skipping);
        if (!pair.ids.every(id => context.getView().state.residents.find(item => item.id === id)?.roomId === pair.roomId)) throw skipping.unavailable('两名亲本未能同时留在同一间宿舍');
        await context.complete(pair);
        completed = true;
      } catch (error) {
        if (error.skipDormPair !== true) throw error;
        handled = true;
        await context.skip(pair, error);
      }
    });
    if (!completed && !handled && !context.stopped()) await context.skip(group, skipping.unavailable(skipping.summary().trim() || '本组当前无法配对'));
    return completed;
  };
}

function createShelterAutoBirthPlacement(task, context, birth) {
  let group;
  const place = createShelterBirthPlacement({
    ...context,
    check(ids, skipping) {
      const view = context.getView();
      const members = ids.map(id => view.state.residents.find(item => item.id === id));
      if (!birth.birthPairAllowed(...members) || !birth.safeBirthRoom(group.roomId, members)) throw skipping.unavailable('亲本属性或宿舍状态已变化');
      for (const member of members) {
        const reason = !member || member.deadAt !== null || member.away !== null || member.adultAt > view.serverTime || member.locked || member.giftOffer || member.awaitingAssignment ||
          member.familyCooldownUntil > view.serverTime || member.happiness < 50 || member.romance && !ids.includes(member.romance.partnerId);
        if (reason) throw skipping.unavailable('配对居民当前无法调动');
      }
      return members;
    },
    remember(pair, members) {
      for (const member of members) {
        birth.rememberReturn(member, task.parentReturns, 'birth');
        task.parentReturns.find(entry => entry.residentId === member.id && entry.status === 'waiting').groupKey = birth.pairKey(...members);
      }
    },
    move: (member, roomId) => context.act({ type: 'assign', residentId: member.id, roomId }, 'pair'),
    complete(pair) {
      for (const id of pair.ids) if (!task.autoParents.includes(id)) task.autoParents.push(id);
      task.autoAssigned = task.autoAssigned.filter(id => !pair.ids.includes(id));
      if (!task.autoPairs.some(item => item.ids.every(id => pair.ids.includes(id)))) task.autoPairs.push({ roomId: pair.roomId, ids: pair.ids });
    },
    async skip(pair, error) {
      const now = context.getView().serverTime;
      task.pairAttempts[[...pair.ids].sort((a, b) => a - b).join('-')] = { at: now, until: now + 30 * 60000, roomId: pair.roomId };
      for (const id of pair.ids) task.pairFailedUntil[id] = now + 30 * 60000;
      for (const entry of task.parentReturns) if (pair.ids.includes(entry.residentId)) entry.returnReady = true;
      await birth.returnPairedParents();
      context.log(`自动生育：跳过本组，${error.message}；继续其他配对。`);
    }
  });
  return async pair => { group = pair; return place(pair); };
}
