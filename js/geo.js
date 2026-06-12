// State polygon geometry: point-in-state tests and distance-to-border.
// Inside the state = perfect guess; outside = km to the nearest border.
import { haversineKm } from './globe.js';

let STATE_POLYS = null; // name -> flat array of rings ([[lon,lat], ...])

export async function loadStatePolygons() {
  try {
    const r = await fetch('./data/us-states-110m.geojson');
    const gj = await r.json();
    STATE_POLYS = {};
    for (const f of gj.features) {
      const admin = f.properties?.admin;
      if (admin && admin !== 'United States of America') continue;
      const name = f.properties?.name;
      if (!name || !f.geometry) continue;
      const polys =
        f.geometry.type === 'Polygon' ? [f.geometry.coordinates]
        : f.geometry.type === 'MultiPolygon' ? f.geometry.coordinates
        : [];
      // Even-odd testing over all rings handles outer rings and holes alike.
      STATE_POLYS[name] = (STATE_POLYS[name] || []).concat(polys.flat());
    }
  } catch {
    STATE_POLYS = null; // fall back to centroid distance
  }
}

function inRings(lon, lat, rings) {
  let inside = false;
  for (const ring of rings) {
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [xi, yi] = ring[i];
      const [xj, yj] = ring[j];
      if (
        (yi > lat) !== (yj > lat) &&
        lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi
      ) {
        inside = !inside;
      }
    }
  }
  return inside;
}

// Distance from a point to a border segment via a local planar frame —
// plenty accurate at state scales.
function segDistKm(lat, lon, [lon1, lat1], [lon2, lat2]) {
  const k = Math.max(0.05, Math.cos((lat * Math.PI) / 180));
  const ax = (lon1 - lon) * k;
  const ay = lat1 - lat;
  const dx = (lon2 - lon) * k - ax;
  const dy = lat2 - lat - ay;
  const len2 = dx * dx + dy * dy;
  let t = len2 ? -(ax * dx + ay * dy) / len2 : 0;
  t = Math.max(0, Math.min(1, t));
  const nLat = lat + ay + t * dy;
  const nLon = lon + (ax + t * dx) / k;
  return haversineKm(lat, lon, nLat, nLon);
}

export function stateDistanceKm(lat, lon, stateName, fallbackLat, fallbackLon) {
  const rings = STATE_POLYS?.[stateName];
  if (!rings?.length) return haversineKm(lat, lon, fallbackLat, fallbackLon);
  if (inRings(lon, lat, rings)) return 0;
  let best = Infinity;
  for (const ring of rings) {
    for (let i = 1; i < ring.length; i++) {
      const d = segDistKm(lat, lon, ring[i - 1], ring[i]);
      if (d < best) best = d;
    }
  }
  return best;
}
