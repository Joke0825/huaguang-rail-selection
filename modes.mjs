export function mergeGeography(base, added) {
  return {
    ...Object.fromEntries(['provinces','henanCities','regions'].filter((key) => key in base).map((key) => [key,base[key]])),
    ...added,
    stations: {...(added.stations ?? {})},
    corridors: {type:'FeatureCollection', features:[...(added.corridors?.features ?? [])]},
  };
}

export function restoreSelection(saved, routes) {
  const ids = new Set(routes.map((route) => route.id));
  const selected = (saved?.selected ?? []).filter((id) => ids.has(id));
  return {selected, focus:selected.includes(saved?.focus) ? saved.focus : selected[0] ?? null};
}

export function arrivalLabel(offset) {
  return offset > 1 ? `第 ${offset + 1} 天 ` : offset === 1 ? '次日 ' : '';
}

export function filterChoices(choices, query) {
  const term = String(query ?? '').normalize('NFKC').trim().toLocaleLowerCase();
  return choices.filter(({label}) => label.normalize('NFKC').toLocaleLowerCase().includes(term));
}
