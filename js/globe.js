import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { extractRings } from './topojson.js';

const GLOBE_RADIUS = 1;

// lat/lon (degrees) -> position on sphere, matching equirectangular UV mapping
// of THREE.SphereGeometry.
export function latLonToVec3(lat, lon, radius = GLOBE_RADIUS) {
  const phi = ((90 - lat) * Math.PI) / 180;
  const theta = ((lon + 180) * Math.PI) / 180;
  return new THREE.Vector3(
    -radius * Math.sin(phi) * Math.cos(theta),
    radius * Math.cos(phi),
    radius * Math.sin(phi) * Math.sin(theta),
  );
}

export function vec3ToLatLon(v) {
  const r = v.length();
  const lat = 90 - (Math.acos(v.y / r) * 180) / Math.PI;
  let lon = (Math.atan2(v.z, -v.x) * 180) / Math.PI - 180;
  if (lon < -180) lon += 360;
  return { lat, lon };
}

export function haversineKm(lat1, lon1, lat2, lon2) {
  const R = 6371;
  const toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
}

const easeInOutCubic = (t) =>
  t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;

export class Globe {
  constructor(canvas, landRings, textures, stateRings = null) {
    this.canvas = canvas;
    this.landRings = landRings;
    this.stateRings = stateRings;
    this.textures = textures;
    this.pickEnabled = false;
    this.autoRotate = true;
    this.onPick = null; // callback(lat, lon)
    this.markers = new THREE.Group();
    this.pulses = [];
    this.cameraTween = null;

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(
      45,
      window.innerWidth / window.innerHeight,
      0.01,
      100,
    );
    // Narrow screens need more distance for the globe to fit horizontally.
    this.camera.position.set(0, 0.6, window.innerWidth < 640 ? 3.6 : 2.8);

    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.setSize(window.innerWidth, window.innerHeight);

    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.enablePan = false;
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.minDistance = 1.35;
    this.controls.maxDistance = 4.5;
    this.controls.rotateSpeed = 0.45;

    // Zoom is handled here, not by OrbitControls: its wheel handler steps a
    // fixed % per EVENT, so trackpads/panels that emit dozens of events per
    // flick slam from max to min zoom. Instead, scale a target distance by
    // the actual scroll delta and glide toward it each tick.
    this.controls.enableZoom = false;
    this._zoomTarget = null; // lazily synced to camera distance
    canvas.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        if (!this.controls.enabled) return; // camera tween owns the view
        this._zoomTarget ??= this.camera.position.length();
        let delta = e.deltaMode === 1 ? e.deltaY * 33 : e.deltaY; // lines→px
        if (e.ctrlKey) delta *= 3; // touchpad pinch arrives as small ctrl+wheel deltas
        this._zoomTarget = THREE.MathUtils.clamp(
          this._zoomTarget * Math.exp(delta * 0.0006),
          this.controls.minDistance,
          this.controls.maxDistance,
        );
        if (performance.now() - this._lastTick > 16) this._tick();
      },
      { passive: false },
    );

    // Touch pinch — OrbitControls' own dolly is disabled above, so two-finger
    // pinch must drive the same zoom target the wheel uses.
    const touchPts = new Map();
    let pinchDist = null;
    canvas.addEventListener('pointerdown', (e) => {
      if (e.pointerType !== 'touch') return;
      touchPts.set(e.pointerId, [e.clientX, e.clientY]);
      if (touchPts.size === 2) {
        const [a, b] = [...touchPts.values()];
        pinchDist = Math.hypot(a[0] - b[0], a[1] - b[1]);
      }
    });
    canvas.addEventListener('pointermove', (e) => {
      if (!touchPts.has(e.pointerId)) return;
      touchPts.set(e.pointerId, [e.clientX, e.clientY]);
      if (touchPts.size !== 2 || !pinchDist || !this.controls.enabled) return;
      const [a, b] = [...touchPts.values()];
      const d = Math.hypot(a[0] - b[0], a[1] - b[1]);
      if (d > 10) {
        this._zoomTarget ??= this.camera.position.length();
        this._zoomTarget = THREE.MathUtils.clamp(
          this._zoomTarget * (pinchDist / d),
          this.controls.minDistance,
          this.controls.maxDistance,
        );
        pinchDist = d;
        if (performance.now() - this._lastTick > 16) this._tick();
      }
    });
    const endTouch = (e) => {
      touchPts.delete(e.pointerId);
      if (touchPts.size < 2) pinchDist = null;
    };
    canvas.addEventListener('pointerup', endTouch);
    canvas.addEventListener('pointercancel', endTouch);

    this._buildScene();
    this._bindPicking();

    window.addEventListener('resize', () => {
      this.camera.aspect = window.innerWidth / window.innerHeight;
      this.camera.updateProjectionMatrix();
      this.renderer.setSize(window.innerWidth, window.innerHeight);
    });

    this._clock = new THREE.Clock();
    this._lastTick = 0;
    this.renderer.setAnimationLoop(() => this._tick());
    // Some embedded webviews throttle requestAnimationFrame (and timers) to
    // near zero, which would freeze the globe entirely. Worker timers are
    // exempt from that throttling, so use one as a ~30fps fallback that only
    // kicks in when rAF has gone quiet.
    const workerSrc = 'setInterval(() => postMessage(0), 33);';
    const worker = new Worker(
      URL.createObjectURL(new Blob([workerSrc], { type: 'text/javascript' })),
    );
    worker.onmessage = () => {
      if (performance.now() - this._lastTick > 200) this._tick();
    };
    // Render promptly on user input (wheel zoom, drag) even when the
    // environment starves the loop — otherwise several wheel notches pile
    // up invisibly and the view appears to jump on the next frame.
    this.controls.addEventListener('change', () => {
      if (performance.now() - this._lastTick > 16) this._tick();
    });
  }

  // ── scene construction ────────────────────────────────────────────

  _buildScene() {
    this.scene.add(new THREE.AmbientLight(0xffffff, 1.7));
    const sun = new THREE.DirectionalLight(0xfff4e0, 1.0);
    sun.position.set(-2, 1.5, 2);
    this.scene.add(sun);

    const globeMat = new THREE.MeshPhongMaterial({
      map: this.textures.map,
      bumpMap: this.textures.bump,
      bumpScale: 0.5,
      shininess: 8,
      specular: new THREE.Color(0x223a55),
    });
    this.globeMesh = new THREE.Mesh(
      new THREE.SphereGeometry(GLOBE_RADIUS, 128, 96),
      globeMat,
    );
    this.scene.add(this.globeMesh);

    // Border lines live on separate transparent shells so the lifelines
    // can toggle them instantly without touching the satellite texture.
    this.bordersMesh = this._makeOverlay(
      [{ rings: this.landRings, color: 'rgba(255, 220, 120, 0.85)', width: 1.8 }],
      GLOBE_RADIUS * 1.001,
    );
    this.scene.add(this.markers);

    // Atmosphere: fresnel-style additive glow on a back-facing shell.
    const atmosphere = new THREE.Mesh(
      new THREE.SphereGeometry(GLOBE_RADIUS * 1.12, 64, 48),
      new THREE.ShaderMaterial({
        vertexShader: `
          varying vec3 vNormal;
          void main() {
            vNormal = normalize(normalMatrix * normal);
            gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
          }`,
        fragmentShader: `
          varying vec3 vNormal;
          void main() {
            float intensity = pow(0.62 - dot(vNormal, vec3(0.0, 0.0, 1.0)), 3.5);
            gl_FragColor = vec4(0.25, 0.55, 1.0, 1.0) * intensity;
          }`,
        blending: THREE.AdditiveBlending,
        side: THREE.BackSide,
        transparent: true,
        depthWrite: false,
      }),
    );
    this.scene.add(atmosphere);

    // Starfield
    const starCount = 2200;
    const positions = new Float32Array(starCount * 3);
    for (let i = 0; i < starCount; i++) {
      const v = new THREE.Vector3()
        .randomDirection()
        .multiplyScalar(40 + Math.random() * 25);
      positions.set([v.x, v.y, v.z], i * 3);
    }
    const starGeo = new THREE.BufferGeometry();
    starGeo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    this.scene.add(
      new THREE.Points(
        starGeo,
        new THREE.PointsMaterial({
          color: 0xaac4e8,
          size: 0.13,
          sizeAttenuation: true,
          transparent: true,
          opacity: 0.8,
        }),
      ),
    );
  }

  // Rings that cross the antimeridian (e.g. Fiji, eastern Russia) would
  // smear across the whole map. Unwrap longitudes into a continuous run;
  // the renderer draws the path again shifted ±360° so both edges are covered.
  static _unwrapRings(rings) {
    return rings.map((ring) => {
      const out = [];
      let prev = ring[0][0];
      let shift = 0;
      for (const [lon, lat] of ring) {
        let l = lon + shift;
        if (l - prev > 180) {
          shift -= 360;
          l = lon + shift;
        } else if (l - prev < -180) {
          shift += 360;
          l = lon + shift;
        }
        out.push([l, lat]);
        prev = l;
      }
      const lons = out.map((p) => p[0]);
      return {
        pts: out,
        wrapsLeft: Math.min(...lons) < -180,
        wrapsRight: Math.max(...lons) > 180,
      };
    });
  }

  // Paint border lines onto a transparent equirectangular canvas.
  // `layers` is a list of { rings, color, width } drawn in order.
  _buildBordersTexture(layers) {
    const W = 4096;
    const H = 2048;
    const cv = document.createElement('canvas');
    cv.width = W;
    cv.height = H;
    const ctx = cv.getContext('2d');

    const px = ([lon, lat]) => [((lon + 180) / 360) * W, ((90 - lat) / 180) * H];

    const trace = (pts, dx) => {
      ctx.beginPath();
      const [x0, y0] = px(pts[0]);
      ctx.moveTo(x0 + dx, y0);
      for (let i = 1; i < pts.length; i++) {
        const [x, y] = px(pts[i]);
        ctx.lineTo(x + dx, y);
      }
      ctx.closePath();
    };

    for (const layer of layers) {
      const unwrapped = Globe._unwrapRings(layer.rings);
      const drawAll = (op) => {
        for (const ring of unwrapped) {
          trace(ring.pts, 0);
          op();
          if (ring.wrapsLeft) {
            trace(ring.pts, W);
            op();
          }
          if (ring.wrapsRight) {
            trace(ring.pts, -W);
            op();
          }
        }
      };
      // Dark halo first so the bright line reads on both ice and ocean.
      ctx.strokeStyle = 'rgba(0, 10, 20, 0.55)';
      ctx.lineWidth = layer.width + 2.2;
      drawAll(() => ctx.stroke());
      ctx.strokeStyle = layer.color;
      ctx.lineWidth = layer.width;
      drawAll(() => ctx.stroke());
    }

    const tex = new THREE.CanvasTexture(cv);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = this.renderer.capabilities.getMaxAnisotropy();
    return tex;
  }

  _makeOverlay(layers, radius) {
    const mesh = new THREE.Mesh(
      new THREE.SphereGeometry(radius, 128, 96),
      new THREE.MeshBasicMaterial({
        map: this._buildBordersTexture(layers),
        transparent: true,
        depthWrite: false,
      }),
    );
    mesh.visible = false;
    this.scene.add(mesh);
    return mesh;
  }

  setBorders(visible) {
    this.bordersMesh.visible = visible;
  }

  // USA-mode lifeline: state lines, with country borders dimmed for context.
  setStateBorders(visible) {
    if (visible && !this.statesMesh && this.stateRings) {
      this.statesMesh = this._makeOverlay(
        [
          { rings: this.landRings, color: 'rgba(255, 220, 120, 0.45)', width: 1.6 },
          { rings: this.stateRings, color: 'rgba(140, 220, 255, 0.9)', width: 1.6 },
        ],
        GLOBE_RADIUS * 1.0015,
      );
    }
    if (this.statesMesh) this.statesMesh.visible = visible;
  }

  // ── picking ───────────────────────────────────────────────────────

  _bindPicking() {
    const raycaster = new THREE.Raycaster();
    let down = null;
    this.canvas.addEventListener('pointerdown', (e) => {
      down = { x: e.clientX, y: e.clientY, t: performance.now() };
    });
    this.canvas.addEventListener('pointerup', (e) => {
      if (!down || !this.pickEnabled || !this.onPick) return;
      const moved = Math.hypot(e.clientX - down.x, e.clientY - down.y);
      const held = performance.now() - down.t;
      down = null;
      if (moved > 6 || held > 600) return; // it was a drag, not a tap

      const rect = this.canvas.getBoundingClientRect();
      const ndc = new THREE.Vector2(
        ((e.clientX - rect.left) / rect.width) * 2 - 1,
        -((e.clientY - rect.top) / rect.height) * 2 + 1,
      );
      raycaster.setFromCamera(ndc, this.camera);
      const hit = raycaster.intersectObject(this.globeMesh, false)[0];
      if (hit) {
        const { lat, lon } = vec3ToLatLon(hit.point);
        this.onPick(lat, lon);
      }
    });
  }

  // ── markers & arcs ────────────────────────────────────────────────

  addPin(lat, lon, colorHex, { pulse = false } = {}) {
    const group = new THREE.Group();
    const dir = latLonToVec3(lat, lon).normalize();

    const head = new THREE.Mesh(
      new THREE.SphereGeometry(0.016, 20, 16),
      new THREE.MeshBasicMaterial({ color: colorHex }),
    );
    head.position.copy(dir.clone().multiplyScalar(1.012));
    group.add(head);

    const ring = new THREE.Mesh(
      new THREE.RingGeometry(0.02, 0.027, 40),
      new THREE.MeshBasicMaterial({
        color: colorHex,
        side: THREE.DoubleSide,
        transparent: true,
        opacity: 0.9,
        depthWrite: false,
      }),
    );
    ring.position.copy(dir.clone().multiplyScalar(1.004));
    ring.lookAt(dir.clone().multiplyScalar(2));
    group.add(ring);

    if (pulse) this.pulses.push({ mesh: ring, t: 0 });
    this.markers.add(group);
    return group;
  }

  drawArc(lat1, lon1, lat2, lon2, colorHex = 0xffc14d) {
    const a = latLonToVec3(lat1, lon1).normalize();
    const b = latLonToVec3(lat2, lon2).normalize();
    const angle = a.angleTo(b);
    if (angle < 1e-4) return;
    const lift = THREE.MathUtils.clamp(angle * 0.22, 0.015, 0.28);

    const points = [];
    const steps = 72;
    const qa = new THREE.Quaternion();
    const qFull = new THREE.Quaternion().setFromUnitVectors(a, b);
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      qa.copy(new THREE.Quaternion()).slerp(qFull, t);
      const p = a.clone().applyQuaternion(qa);
      p.multiplyScalar(GLOBE_RADIUS * (1 + Math.sin(Math.PI * t) * lift));
      points.push(p);
    }
    const curve = new THREE.CatmullRomCurve3(points);
    const tube = new THREE.Mesh(
      new THREE.TubeGeometry(curve, 96, 0.0038, 8, false),
      new THREE.MeshBasicMaterial({ color: colorHex }),
    );
    this.markers.add(tube);
    return tube;
  }

  clearMarkers() {
    this.pulses.length = 0;
    for (const child of [...this.markers.children]) {
      child.traverse((o) => {
        if (o.geometry) o.geometry.dispose();
        if (o.material) o.material.dispose();
      });
      this.markers.remove(child);
    }
  }

  // ── camera ────────────────────────────────────────────────────────

  focusOn(lat, lon, { distance = null, duration = 900 } = {}) {
    const fromDir = this.camera.position.clone().normalize();
    const toDir = latLonToVec3(lat, lon).normalize();
    // While the tween owns the camera, user input must not fight it —
    // otherwise wheel zoom accumulates and slams in when the tween ends.
    this.controls.enabled = false;
    this.cameraTween = {
      fromDir,
      toDir,
      fromDist: this.camera.position.length(),
      toDist: distance ?? THREE.MathUtils.clamp(this.camera.position.length(), 1.9, 2.8),
      start: performance.now(),
      duration,
    };
  }

  // Frame both points: aim camera at the arc midpoint, zoomed out a bit.
  focusBetween(lat1, lon1, lat2, lon2) {
    const a = latLonToVec3(lat1, lon1).normalize();
    const b = latLonToVec3(lat2, lon2).normalize();
    let mid = a.clone().add(b);
    if (mid.lengthSq() < 1e-6) mid = a.clone(); // antipodal — just pick one
    mid.normalize();
    const angle = a.angleTo(b);
    const dist = THREE.MathUtils.clamp(1.9 + angle * 0.85, 1.9, 4.2);
    const { lat, lon } = vec3ToLatLon(mid);
    this.focusOn(lat, lon, { distance: dist, duration: 1100 });
  }

  _tick() {
    this._lastTick = performance.now();
    const dt = this._clock.getDelta();

    if (this.cameraTween) {
      const tw = this.cameraTween;
      const raw = (performance.now() - tw.start) / tw.duration;
      const t = easeInOutCubic(Math.min(1, raw));
      const q = new THREE.Quaternion().setFromUnitVectors(tw.fromDir, tw.toDir);
      const qt = new THREE.Quaternion().slerp(q, t);
      const dir = tw.fromDir.clone().applyQuaternion(qt).normalize();
      const dist = THREE.MathUtils.lerp(tw.fromDist, tw.toDist, t);
      this.camera.position.copy(dir.multiplyScalar(dist));
      this.camera.lookAt(0, 0, 0);
      if (raw >= 1) {
        this.cameraTween = null;
        // Hand the camera back to the user from a clean state; the zoom
        // glide must adopt the tween's landing distance or it would drag
        // the camera back toward the pre-tween zoom level.
        this._zoomTarget = tw.toDist;
        this.controls.enabled = true;
        this.controls.update();
      }
    } else {
      if (this.autoRotate) {
        const dir = this.camera.position.clone();
        dir.applyAxisAngle(new THREE.Vector3(0, 1, 0), dt * 0.05);
        this.camera.position.copy(dir);
      }
      // Drag speed must shrink as you zoom in, or the ground tears past the
      // cursor: scale by height above the surface (globe radius = 1).
      const camDist = this.camera.position.length();
      this.controls.rotateSpeed =
        0.45 * THREE.MathUtils.clamp((camDist - 1) / 1.8, 0.07, 1);
      this.controls.update();

      // Glide toward the wheel-driven zoom target (framerate-independent).
      const dist = this.camera.position.length();
      if (this._zoomTarget !== null && Math.abs(dist - this._zoomTarget) > 1e-4) {
        const k = 1 - Math.exp(-dt * 7);
        const next = THREE.MathUtils.lerp(dist, this._zoomTarget, k);
        this.camera.position.multiplyScalar(next / dist);
      }
    }

    for (const p of this.pulses) {
      p.t = (p.t + dt) % 1.6;
      const k = p.t / 1.6;
      p.mesh.scale.setScalar(1 + k * 1.8);
      p.mesh.material.opacity = 0.9 * (1 - k);
    }

    this.renderer.render(this.scene, this.camera);
  }
}

function geojsonRings(geojson) {
  const rings = [];
  for (const f of geojson.features) {
    const g = f.geometry;
    if (g.type === 'Polygon') rings.push(...g.coordinates);
    else if (g.type === 'MultiPolygon') {
      for (const poly of g.coordinates) rings.push(...poly);
    }
  }
  return rings;
}

export async function createGlobe(canvas) {
  const loader = new THREE.TextureLoader();
  const [topology, statesGeo, map, bump] = await Promise.all([
    fetch('./data/countries-110m.json').then((r) => r.json()),
    fetch('./data/us-states-110m.geojson').then((r) => r.json()),
    loader.loadAsync('./assets/earth-blue-marble.jpg'),
    loader.loadAsync('./assets/earth-topology.png'),
  ]);
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = 8;
  const rings = extractRings(topology, 'countries');
  return new Globe(canvas, rings, { map, bump }, geojsonRings(statesGeo));
}
