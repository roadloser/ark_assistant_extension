(() => {
  if (globalThis.__fengbaoShelterAuto?.running || globalThis.__fengbaoWorkAssignment?.running) return;
  const task = { running: true, message: '正在检查房间并规划整理顺序…',
    moved: 0, split: 0, merged: 0, rooms: [], excluded: [], rates: null };
  globalThis.__fengbaoWorkAssignment = task;

  function waitForConfirmation() {
    task.pendingRoomConfirmation = true;
    return new Promise(resolve => {
      globalThis.__fengbaoConfirmRoomPlan = approved => {
        task.pendingRoomConfirmation = false;
        delete globalThis.__fengbaoConfirmRoomPlan;
        resolve(approved === true);
      };
    });
  }

  const counts = ({ split, moved, merged }) => `拆分 ${split} 次、移动 ${moved} 次、恢复自动合并 ${merged} 次`;
  (async () => {
    try {
      if (globalThis.__fengbaoDormAssignment?.monitoring) throw new Error('配对挂载仍有待归岗居民，请先在配对页结束挂载并完成归岗，再整理房间');
      const auto = globalThis.__fengbaoShelterAuto;
      if ([...(auto?.parentReturns ?? []), ...(auto?.incidentSnapshot ?? [])].some(entry => entry.status === 'waiting')) {
        throw new Error('托管仍有待归岗居民，请先重新开启托管并完成归岗，再整理房间');
      }
      if (location.origin !== 'https://game.arkengine.me' || !/^\/shelter\/?$/.test(location.pathname)) throw new Error('请在自己的避难所页面使用');
      if (globalThis.__fengbaoDormAssignment?.running || globalThis.__fengbaoResidentRename?.running || globalThis.__fengbaoEquipmentAssignment?.running) {
        throw new Error('其他居民任务正在运行，请等待完成');
      }
      const order = globalThis.__fengbaoRoomOrder;
      const mergeTypes = globalThis.__fengbaoRoomMergeTypes;
      let view = await readShelterRooms();
      const { names, rooms, blockedFloors } = shelterRoomModel(view);
      const skipped = blockedFloors.size ? `\n${[...blockedFloors.values()].join('；')}，暂未整理。` : '';
      const initialRooms = view.state.rooms.length;
      const fixedRooms = initialRooms - rooms.length;
      const composition = shelterRoomComposition(view);
      const showPlan = rooms => {
        task.rooms = Array.from({ length: view.state.depth }, (_, i) => {
          const floor = i + 1;
          const list = rooms.filter(room => room.floor === floor).sort((a, b) => a.col - b.col);
          return `${floor} 层：${list.map(room => describeShelterRoom(room, names)).join('、') || '空层'}`;
        });
      };
      const plan = planShelterRooms(view, order, mergeTypes);
      const keptSeparate = shelterRoomMergeTypes().filter(item => !plan.mergeTypes.includes(item.key)).map(item => item.name);
      const mergeNote = keptSeparate.length ? `可整理楼层中未勾选合并的类型：${keptSeparate.join('、')}，整理后保持拆分。` : '所有房间类型均允许合并。';
      showPlan(plan.rooms);
      if (plan.steps.length) {
        task.message = `规划完成，以下为预计楼层分配（从左到右）。\n预计${counts(shelterRoomCounts(plan.steps))}，房间数 ${initialRooms} → ${plan.rooms.length + fixedRooms}（含大门、电梯）。\n${mergeNote}必要时利用至少 1 格空位中转。尚未执行任何操作，请确认执行或取消。${skipped}`;
        if (!await waitForConfirmation()) {
          task.message = '已取消整理，未拆分、移动或合并任何房间。以下为未执行的规划。';
          return;
        }
        view = await executeShelterRoomPlan(task, view, plan, names, composition);
      }
      const currentRooms = view.state.rooms.filter(room => !['door', 'elevator'].includes(room.type));
      showPlan(currentRooms);
      task.message = `整理完成：${counts(task)}，房间数 ${initialRooms} → ${view.state.rooms.length}（含大门、电梯）。\n${mergeNote}超过 6 格或等级不同的房间保留分开。${skipped}`;
    } catch (error) {
      task.message = `整理停止：${error.message}。已完成${counts(task)}，不自动回滚。`;
    } finally {
      task.running = false;
    }
  })();
})();
