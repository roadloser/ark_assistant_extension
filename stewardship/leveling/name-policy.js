function normalizeShelterCollectionOptions(options = {}) {
  const mode = options.mode ?? 'normal';
  if (!['normal', 'leveling'].includes(mode)) throw new Error('练级配置无效');
  return { mode, prefix: '@', retirementEnabled: mode === 'leveling' && options.retirementEnabled === true };
}

function shelterLevelingTargetLevel(resident) {
  const name = resident?.name;
  if (typeof name !== 'string' || !name.startsWith('@')) return null;
  const level = name.match(/^@(30|40|50)(?:$|-)/);
  return level ? Number(level[1]) : 50;
}

function shelterLevelingNameMatches(resident) {
  return shelterLevelingTargetLevel(resident) !== null;
}

function shelterPreserveLevelingName(oldName, generated) {
  if (oldName.includes('★')) return oldName;
  const level = oldName.match(/^@(30|40|50)(?:$|-)/);
  const marker = level ? `@${level[1]}-` : oldName.startsWith('@') ? '@' : '';
  return marker && !generated.startsWith(marker) ? marker + generated : generated;
}
