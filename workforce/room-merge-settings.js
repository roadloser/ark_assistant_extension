function createShelterRoomMergeSettings() {
  const options = shelterRoomMergeTypes();
  const list = document.querySelector('#room-merge-types');
  let selected = options.map(item => item.key);
  try {
    const saved = JSON.parse(localStorage.getItem('shelterRoomMergeTypes') ?? 'null');
    if (Array.isArray(saved) && new Set(saved).size === saved.length &&
        saved.every(key => options.some(item => item.key === key))) selected = saved;
  } catch { /* 读取失败时默认允许所有类型合并。 */ }

  const controls = [];
  for (const option of options) {
    const label = document.createElement('label');
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.id = `room-merge-${option.key}`;
    input.value = option.key;
    input.checked = selected.includes(option.key);
    input.addEventListener('change', () => {
      selected = controls.filter(control => control.checked).map(control => control.value);
      try { localStorage.setItem('shelterRoomMergeTypes', JSON.stringify(selected)); } catch { /* 不影响本次整理。 */ }
    });
    label.append(input, document.createTextNode(option.name));
    list.append(label);
    controls.push(input);
  }

  return { controls, values: () => options.filter(item => selected.includes(item.key)).map(item => item.key) };
}
