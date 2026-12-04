// 装备和普通安排先满足普通居民；@ 与 A/B/C/D 亲本使用剩余资源。
function shelterResidentPriority(resident) {
  // 沿用一键改名的编号后大写后缀格式，A/B/C/D 为亲本标记。
  const suffix = resident.name.match(/\d(?:\([\d,]+\))?([A-Z]+)$/)?.[1] ?? '';
  return Number(resident.name.startsWith('@') || /[ABCD]/.test(suffix));
}

function shelterCompareResidentPriority(left, right) {
  return shelterResidentPriority(left) - shelterResidentPriority(right);
}

function shelterResidentPriorityGroups(residents) {
  return [residents.filter(resident => !shelterResidentPriority(resident)),
    residents.filter(resident => shelterResidentPriority(resident))].filter(group => group.length);
}

function shelterPreferResidentCandidate(resident, score, previous, previousScore) {
  if (!previous) return true;
  const priority = shelterCompareResidentPriority(resident, previous);
  if (priority) return priority < 0;
  for (let index = 0; index < score.length; index++) {
    if (score[index] !== previousScore[index]) return score[index] > previousScore[index];
  }
  return resident.id < previous.id;
}
