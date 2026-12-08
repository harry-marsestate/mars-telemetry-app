// The Reading dropdown, as data. Labels and order are the mockup's; each
// reading is backed by the engine panel that holds its real series at the
// estate-wide / default level (classic's default view for that panel).
// Deferred fields (docs/amber-deferred.md) are present and empty so adding
// them is a data change, not a rewrite:
//   info         hover/tap explanation text
//   optimalRange [lo, hi] band drawn behind the series
//   compareWith  a second reading on the same time axis
// `unit`: the mockup's unit label where it states the same quantity as the
// engine; `engineUnit: true` where the engine's own unit text must be used
// (it can change with the data, e.g. soil moisture in probe units).
// Soil moisture is percent volumetric water content (sensor vendor confirmed,
// 2026-11-20); values are used as stored. One constant for axis, tiles, tooltips.
export const SOIL_UNIT = '%VWC';
export const READINGS = [
  { id: 'airtemp',   label: 'Air temperature',     unit: '°F',       digits: 1, info: '', optimalRange: null },
  { id: 'gdd',       label: 'Growing degree days', unit: '°F·d',     digits: 0, info: '', optimalRange: null },
  { id: 'soilmoist', label: 'Soil moisture',       unit: SOIL_UNIT,  digits: 1, info: '', optimalRange: null },
  { id: 'soiltemp',  label: 'Soil temperature',    unit: '°F',       digits: 1, info: '', optimalRange: null },
  { id: 'rh',        label: 'Humidity',            unit: '%',        digits: 0, info: '', optimalRange: null },
  { id: 'vpd',       label: 'VPD',                 unit: 'kPa',      digits: 2, info: '', optimalRange: null },
  { id: 'dtr',       label: 'Diurnal range',       unit: '°F',       digits: 1, info: '', optimalRange: null },
  { id: 'precip',    label: 'Precipitation',       unit: 'in',       digits: 2, info: '', optimalRange: null },
  { id: 'et0',       label: 'Reference ET',        unit: 'in / day', digits: 3, info: '', optimalRange: null },
  // Powdery Mildew Index (docs/POWDERY-MILDEW-INDEX.md): a running seasonal total.
  { id: 'pmi',       label: 'Powdery Mildew Index', unit: 'PMI', digits: 2, info: '', optimalRange: null },
  { id: 'wind',      label: 'Wind speed and direction', unit: 'mph',      digits: 1, info: '', optimalRange: null },
  { id: 'solar',     label: 'Solar & UV',          unit: 'W/m²',     digits: 0, info: '', optimalRange: null },
];
export const readingById = (id) => READINGS.find((r) => r.id === id) ?? READINGS[0];
export const RANGES = ['1D', '5D', '30D', '1Y'];
// Range offset (previous/next period) is deferred: the chart takes it as a
// parameter already (always 0 today) and the engine keeps state.scrollDays.
export const DEFAULT_OFFSET = 0;

// Engine panels Amber renders (hidden) per tab; everything else classic
// renders is skipped. Also the P3 contract (window.__amberContract).
export const AMBER_PANELS = {
  vineyard: [...READINGS.map((r) => r.id), 'labhours', 'labcost'],
  winery: ['tanks', 'fruit', 'cellart', 'cellarh'],
};
