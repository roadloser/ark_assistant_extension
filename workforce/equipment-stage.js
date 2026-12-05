// 沿用装备任务完成语义；一键安排持有原任务标记，其他入口仍受原互斥保护。
async function runWorkforceEquipment(task, options) {
  task.phase = 'equipment';
  task.message = '正在先分配装备，完成后继续安排居民…';
  const result = await startShelterEquipment({ weapons: true, outfits: true, incremental: options.incremental }, task);
  if (task.stopRequested || result?.status === 'stopped') {
    task.message = '已停止；已确认的装备分配保留，未开始居民安排。';
    return false;
  }
  if (result?.status !== 'completed') {
    task.message = `未开始居民安排：${globalThis.__fengbaoEquipmentAssignment?.message ?? '装备任务未完成'}`;
    return false;
  }
  task.phase = 'residents';
  return true;
}
