function normalizeShelterCollectionOptions(options = {}) {
  const mode = options.mode ?? 'normal';
  if (!['normal', 'leveling'].includes(mode)) throw new Error('练级配置无效');
  return { mode, prefix: '@' };
}

function shelterLevelingNameMatches(resident) {
  return resident.name.startsWith('@');
}

function shelterPreserveLevelingName(oldName, generated) {
  if (oldName.includes('★')) return oldName;
  return oldName.startsWith('@') && !generated.startsWith('@') ? '@' + generated : generated;
}
