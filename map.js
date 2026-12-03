const map = L.map('map', {zoomSnap: 0.25}).setView([39.74, -105.43], 9);
L.control.scale({imperial:false}).addTo(map);
new ResizeObserver(() => map.invalidateSize({pan:false})).observe(document.getElementById('map'));
const byId = id => document.getElementById(id);
const picker = byId('county');
const scenario = byId('scenario');
const layerControl = name => document.querySelector('[data-layer="' + name + '"]');
const palette = [
  ['Other mapped land cover', '#cdd7cb'], ['Lower proximity', '#68a0a7'],
  ['Moderate proximity', '#f5bc56'], ['Higher proximity', '#b94725'],
  ['Previously observed damage', '#60264f'], ['Unknown land cover', '#79847f']
];
const countyLayers = new Map();
let bounds, summary;
const images = {};
const layers = {};
const attributedDamage = 'Damage: USDA Forest Service and survey partners';
const number = new Intl.NumberFormat('en-US', {maximumFractionDigits: 2});

for (const [name, z] of [['coverage', 350], ['pine', 360], ['boundaries', 410], ['damage', 430]]) {
  map.createPane(name).style.zIndex = z;
}
layers.imagery = L.tileLayer('https://basemap.nationalmap.gov/arcgis/rest/services/USGSImageryOnly/MapServer/tile/{z}/{y}/{x}',
  {attribution: 'Imagery: USGS National Map', maxNativeZoom: 16, maxZoom: 19});
const census = 'https://tigerweb.geo.census.gov/arcgis/rest/services/TIGERweb/tigerWMS_Current/MapServer/82/query';
const censusQuery = new URLSearchParams({where:"GEOID IN ('08019','08047','08059')",outFields:'GEOID,NAME',returnGeometry:'true',outSR:'4326',f:'geojson'});
const local = path => getJSON(path);

async function getJSON(url) {
  const res = await fetch(url, {signal: AbortSignal.timeout(12000)});
  if (!res.ok) throw new Error('Unable to load ' + url);
  return res.json();
}

function activeRaster() {
  return images[scenario.value === 'base' ? 'susceptibility' : 'alternate'];
}

function displayLayer(name) {
  const layer = name === 'rating' ? activeRaster()?.layer : layers[name];
  if (layer) {
    if (layerControl(name).checked) layer.addTo(map);
    else layer.remove();
  }
}

function row(tag, text) {
  const element = document.createElement(tag);
  element.textContent = text;
  return element;
}

function renderLegend() {
  const [near, far] = scenario.value === 'base' ? [1,3] : [0.75,2.5];
  const distance = ['', ' · beyond ' + far + ' km', ' · ' + near + '–' + far + ' km', ' · within ' + near + ' km'];
  const rows = [3,2,1,4,0,5].map(i => {
    const p = row('p', palette[i][0] + (distance[i] ?? ''));
    const swatch = document.createElement('i');
    swatch.className = 'swatch';
    swatch.style.background = palette[i][1];
    p.prepend(swatch);
    return p;
  });
  byId('classes').replaceChildren(...rows);
}

function renderSummary() {
  if (!summary) return;
  const counties = picker.value ? [countyLayers.get(picker.value).feature.properties.NAME] : Object.keys(summary.by_county);
  const table = document.querySelector('#summary tbody');
  const results = scenario.value === 'base' ? summary.by_county : summary.alternate_by_county;
  byId('table-title').textContent = counties.length === 1 ? counties[0] : 'All three counties';
  table.replaceChildren(...[3,2,1,4,0,5].map(i => {
    const totals = counties.reduce(([area, overlap], name) => {
      const item = Object.values(results[name])[i];
      return [area + item.area_km2, overlap + item.observed_2024_overlap_km2];
    }, [0,0]);
    const tr = document.createElement('tr');
    const heading = row('th', palette[i][0]);
    heading.scope = 'row';
    tr.append(heading, ...totals.map(n => row('td', number.format(n))));
    return tr;
  }));
  byId('scenario-note').textContent = number.format(summary.alt_changed_km2) + ' km² of mapped pine changes class under the alternate thresholds across the study area. Overlap describes mapped 2024 damage only.';
}

let priorityMarker;
function renderPriorities() {
  byId('priority-note').textContent = number.format(summary.priority_km2) + ' km² of pine stayed in the higher class under both distance rules. ' +
    'The table ranks connected patches within county boundaries by area. The 2024 observations were kept out of this ranking.';
  byId('priority-table').replaceChildren(...summary.priority_patches.slice(0, 5).map(patch => {
    const tr = document.createElement('tr');
    const position = [patch.lat, patch.lng];
    const label = patch.lat.toFixed(4) + '°, ' + patch.lng.toFixed(4) + '°';
    const button = row('button', label);
    button.type = 'button';
    button.className = 'patch-link';
    button.setAttribute('aria-label', 'Show priority patch at ' + label);
    button.addEventListener('click', () => {
      layerControl('priority').checked = true;
      displayLayer('priority');
      priorityMarker?.remove();
      priorityMarker = L.circleMarker(position, {color:'#fff', weight:3, fillColor:'#16392d',
        fillOpacity:1, radius:7, pane:'damage'}).addTo(map);
      priorityMarker.bindTooltip(patch.county + ' · ' + number.format(patch.area_km2) + ' km²');
      byId('map').scrollIntoView({block:'start'});
      map.setView(position, 12);
      priorityMarker.openTooltip();
      byId('detail').textContent = patch.county + ' · high under both scenarios · ' + number.format(patch.area_km2) + ' km² patch';
    });
    const cell = document.createElement('td');
    cell.append(button);
    tr.append(cell, row('td', patch.county), row('td', number.format(patch.area_km2)));
    return tr;
  }));
}

function raster(name, pane, opacity) {
  const image = new Image();
  const url = name + '.png';
  const layer = L.imageOverlay(url, summary.bounds, {opacity, pane, attribution:'Vegetation: LANDFIRE 2023'});
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d', {willReadFrequently:true});
  image.addEventListener('load', () => {
    canvas.width = image.width;
    canvas.height = image.height;
    context.drawImage(image, 0, 0);
  });
  image.src = url;
  return {layer, canvas, context};
}

function coordinateClass(latlng) {
  const raster = activeRaster();
  if (!raster?.canvas.width) return '';
  const point = map.options.crs.project(latlng);
  const extent = raster.layer.getBounds();
  const northwest = map.options.crs.project(extent.getNorthWest());
  const southeast = map.options.crs.project(extent.getSouthEast());
  const x = Math.floor((point.x - northwest.x) / (southeast.x - northwest.x) * raster.canvas.width);
  const y = Math.floor((point.y - northwest.y) / (southeast.y - northwest.y) * raster.canvas.height);
  if (x < 0 || y < 0 || x >= raster.canvas.width || y >= raster.canvas.height) return '';
  const [r,g,b,a] = raster.context.getImageData(x,y,1,1).data;
  const hex = '#' + [r,g,b].map(v => v.toString(16).padStart(2,'0')).join('');
  return a ? palette.find(([, color]) => hex === color)?.[0] ?? '' : '';
}

function identify(latlng, properties) {
  const label = coordinateClass(latlng);
  const point = latlng.lat.toFixed(4) + '°, ' + latlng.lng.toFixed(4) + '°';
  byId('detail').textContent = [
    label || 'Outside the classified study area',
    properties?.survey_year ? 'Survey polygon: ' + properties.survey_year : '',
    properties?.host ? 'Reported host: ' + properties.host : '',
    point
  ].filter(Boolean).join(' · ');
}

map.on('click', ({latlng}) => identify(latlng));
picker.addEventListener('change', () => {
  if (bounds) map.fitBounds(countyLayers.get(picker.value)?.getBounds() ?? bounds, {padding:[26,26]});
  renderSummary();
});
scenario.addEventListener('change', () => {
  images.susceptibility?.layer.remove();
  images.alternate?.layer.remove();
  displayLayer('rating');
  renderLegend();
  renderSummary();
  byId('detail').textContent = 'Click the map to identify a location under the selected thresholds.';
});
document.querySelectorAll('[data-layer]').forEach(box => box.addEventListener('change', async () => {
  if (box.dataset.layer === 'tiger' && box.checked && !layers.tiger) {
    box.disabled = true;
    try {
      const live = await getJSON(census + '?' + censusQuery);
      if (!live.features?.length) throw new Error('No live boundaries');
      layers.tiger = L.geoJSON(live, {pane:'boundaries', interactive:false,
        style:{color:'#08777c', weight:3, dashArray:'8 6', fill:false},
        attribution:'Live county boundaries: U.S. Census Bureau TIGERweb'});
      byId('status').textContent = 'Live Census boundaries loaded.';
    } catch {
      box.checked = false;
      byId('status').textContent = 'Live Census boundaries unavailable. Study outlines are available.';
    } finally {
      box.disabled = false;
    }
  }
  displayLayer(box.dataset.layer);
}));

async function initialize() {
  renderLegend();
  displayLayer('imagery');
  const [stats,counties,history,later] = await Promise.all([
    local('analysis-summary.json?v=field-priorities'), local('counties.geojson'),
    local('damage-2021-2023.geojson'), local('damage-2024.geojson')
  ]);
  summary = stats;
  for (const [name,pane,opacity] of [['susceptibility','coverage',.83], ['alternate','coverage',.83], ['pine-vegetation','pine',.72], ['priority','pine',.94]]) {
    images[name] = raster(name,pane,opacity);
  }
  layers.pine = images['pine-vegetation'].layer;
  layers.priority = images.priority.layer;
  layers.counties = L.geoJSON(counties, {
    pane:'boundaries', interactive:false, style:{color:'#163d36', weight:2.3, fill:false},
    attribution:'Study boundaries: U.S. Census Bureau TIGERweb',
    onEachFeature(feature, layer) {
      countyLayers.set(feature.properties.GEOID, layer);
      picker.add(new Option(feature.properties.NAME, feature.properties.GEOID));
    }
  });
  for (const [key,geo,color] of [['history',history,'#60264f'], ['validation',later,'#a121da']]) {
    layers[key] = L.geoJSON(geo, {pane:'damage',
      style:{color,weight:1.5,fillOpacity:.43,bubblingMouseEvents:false},
      attribution:attributedDamage,
      onEachFeature(feature, layer) {
        layer.on('click', ({latlng}) => identify(latlng, feature.properties));
      }
    });
  }
  ['counties','rating','pine','priority','history','validation'].forEach(displayLayer);
  bounds = layers.counties.getBounds();
  map.fitBounds(bounds, {padding:[26,26]});
  renderSummary();
  renderPriorities();
  byId('status').textContent = 'Map and county results loaded.';
}
initialize().catch(error => {
  console.error(error);
  byId('status').textContent = 'A local project layer could not load. Refresh to retry.';
});
