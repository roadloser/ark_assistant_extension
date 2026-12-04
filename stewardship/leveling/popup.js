const shelterCollectionScripts = [
  'pairing/skip-unavailable.js', 'stewardship/birth-placement.js',
  'stewardship/leveling/room-collection.js', 'stewardship/leveling/return-policy.js', 'stewardship/leveling/positions.js',
  'stewardship/leveling/name-policy.js', 'stewardship/leveling/policy.js',
  'stewardship/leveling/actions.js', 'stewardship/leveling/restore.js',
  'stewardship/leveling/runner.js', 'stewardship/leveling/coordination.js',
  'stewardship/leveling/integration.js',
  'stewardship/retirement/policy.js', 'stewardship/retirement/state.js',
  'stewardship/retirement/actions.js', 'stewardship/retirement/cleanup.js',
  'stewardship/retirement/placement.js', 'stewardship/retirement/pipeline.js', 'stewardship/retirement/settlement.js',
  'stewardship/retirement/runner.js', 'stewardship/retirement/integration.js'
];

// 面板逻辑单独维护，托管主面板只调用 initialize / update / refresh / options。
const shelterCollectionPanel = (() => {
  const leveling = document.getElementById('collection-leveling');
  const retirement = document.getElementById('collection-retirement');
  const section = document.getElementById('leveling-section');
  const description = document.getElementById('leveling-status');
  const restore = document.getElementById('leveling-restore');
  let latest = null;
  let locked = false;

  function update(running = locked) {
    locked = running;
    const pending = latest?.pending === true;
    leveling.disabled = running || pending;
    retirement.disabled = running || pending || !leveling.checked;
    restore.hidden = !pending;
    restore.disabled = latest?.busy === true || running;
    document.getElementById('collection-note').textContent = pending ? '存在练级归岗记录，完成归岗后才能修改练级设置。'
      : leveling.checked ? '练级开启：有可练目标时优先练级；没有可练目标时沿用普通自动收取。' : '未开启练级，托管继续原有自动收获。';
  }
  leveling.addEventListener('change', () => {
    if (leveling.checked) section.open = true;
    update();
  });
  restore.addEventListener('click', async () => {
    restore.disabled = true;
    try {
      await chrome.scripting.executeScript({ target: { tabId }, func: async () => {
        await globalThis.__fengbaoShelterAuto?.resumeLevelingCleanup?.();
      } });
      await refresh();
    } catch (error) { description.textContent = `继续归岗失败：${error.message}`; }
    finally { update(); }
  });
  return {
    initialize() { section.open = leveling.checked; update(false); },
    update,
    options() { return normalizeShelterCollectionOptions({ mode: leveling.checked ? 'leveling' : 'normal', retirementEnabled: retirement.checked }); },
    refresh(task) {
      latest = task?.collection ?? null;
      if (task?.running || latest?.pending) {
        const options = task.collectionOptions ?? latest?.options;
        if (options) { leveling.checked = options.mode === 'leveling'; retirement.checked = options.retirementEnabled === true; }
      }
      const targets = latest?.targets?.map(target => `${target.name}：${target.level}/${target.targetLevel}级，总属性${target.total}${target.reason ? `（${target.reason}）` : ''}`).join('；');
      description.textContent = [latest?.message, targets, task?.retirement?.message].filter(Boolean).join('\n') || '识别 @30、@40、@50 目标（裸 @ 默认为50级），先练目标等级高的；目标等级相同再按基础属性总和从低到高，最多两名。';
      update(Boolean(task?.running));
      return latest?.pending === true;
    }
  };
})();
