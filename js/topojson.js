// Minimal TopoJSON decoder — just enough to extract polygon rings
// from world-atlas data as [lon, lat] coordinate arrays.

export function extractRings(topology, objectName) {
  const t = topology.transform;

  // Decode delta-encoded, quantized arcs into absolute [lon, lat] points.
  const arcs = topology.arcs.map((arc) => {
    let x = 0;
    let y = 0;
    return arc.map(([dx, dy]) => {
      x += dx;
      y += dy;
      return t
        ? [x * t.scale[0] + t.translate[0], y * t.scale[1] + t.translate[1]]
        : [x, y];
    });
  });

  // A ring is a list of arc indices; negative index ~i means arc i reversed.
  function buildRing(arcIndexes) {
    const pts = [];
    for (const idx of arcIndexes) {
      const arc = idx < 0 ? arcs[~idx].slice().reverse() : arcs[idx];
      // Consecutive arcs share their join point — skip the duplicate.
      pts.push(...(pts.length ? arc.slice(1) : arc));
    }
    return pts;
  }

  const rings = [];
  for (const geom of topology.objects[objectName].geometries) {
    if (geom.type === 'Polygon') {
      for (const r of geom.arcs) rings.push(buildRing(r));
    } else if (geom.type === 'MultiPolygon') {
      for (const poly of geom.arcs) {
        for (const r of poly) rings.push(buildRing(r));
      }
    }
  }
  return rings;
}
