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

export function restoreCustomRegions(input, saved = {}, legacyVisible) {
  const regions = input.map((region) => ({...region}));
  const available = new Set(regions.map((region) => region.id));
  const initial = regions.filter((region) => typeof legacyVisible === 'boolean' ? legacyVisible : (region.defaultVisible ?? true)).map((region) => region.id);
  const ids = new Set((Array.isArray(saved.customRegionIds) ? saved.customRegionIds : initial).filter((id) => available.has(id)));
  const colors = Object.fromEntries(Object.entries(saved.customRegionColors ?? {}).filter(([id,color]) => available.has(id) && /^#[0-9a-f]{6}$/i.test(color)));
  const defaults = Object.fromEntries(regions.map((region) => [region.id,/^#[0-9a-f]{6}$/i.test(region.color ?? '') ? region.color : '#78985f']));
  for (const region of regions) if (colors[region.id]) region.color = colors[region.id];
  return {regions,ids,colors,defaults};
}

export function arrivalLabel(offset) {
  return offset > 1 ? `第 ${offset + 1} 天 ` : offset === 1 ? '次日 ' : '';
}

export function filterChoices(choices, query) {
  const term = String(query ?? '').normalize('NFKC').trim().toLocaleLowerCase();
  return choices.filter(({label}) => label.normalize('NFKC').toLocaleLowerCase().includes(term));
}
