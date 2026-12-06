import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { MeshBVH, acceleratedRaycast, computeBoundsTree } from 'three-mesh-bvh';
import { loadScanFiles, extractTriangles } from './loader.js';
import { detectUp, detectLevels, measureLevel, polygonStats, M2_TO_FT2 } from './floor.js';
import { buildDemoHouse } from './demo.js';
import { Walker } from './walk.js';

THREE.BufferGeometry.prototype.computeBoundsTree = computeBoundsTree;
THREE.Mesh.prototype.raycast = acceleratedRaycast;

const $ = (id) => document.getElementById(id);
const isTouch = matchMedia('(pointer: coarse)').matches;

// ---------- three.js setup ----------
const canvas = $('view');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
const cutPlane = new THREE.Plane(new THREE.Vector3(0, -1, 0), 1e6); // keeps everything below y = constant
renderer.clippingPlanes = [cutPlane];

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x1a2130);
scene.add(new THREE.HemisphereLight(0xffffff, 0x556070, 1.6));
const sun = new THREE.DirectionalLight(0xffffff, 1.2);
sun.position.set(5, 10, 3);
scene.add(sun);

const camera = new THREE.PerspectiveCamera(65, 1, 0.05, 2000);
camera.position.set(8, 8, 12);
const controls = new OrbitControls(camera, canvas);
controls.enableDamping = true;
controls.maxPolarAngle = Math.PI * 0.499;

const scan = new THREE.Group(); // holds the loaded model; rotated/scaled so Y is up and units are metres
scene.add(scan);
const overlay = new THREE.Group(); // floor highlight + measurement markers (world space)
scene.add(overlay);

function resize() {
  const w = innerWidth, h = innerHeight;
  renderer.setSize(w, h, false);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
}
addEventListener('resize', resize);
resize();

// ---------- app state ----------
const S = {
  model: null,
  tris: null,
  upAuto: { axis: 1, sign: 1 },
  levels: [],
  levelIdx: 0,
  result: null,
  bounds: new THREE.Box3(),
  collider: null,
  colliderDirty: true,
  mode: 'orbit',
  measure: { on: false, pts: [] },
  cutY: 1e6,
};

// ---------- UI helpers ----------
let toastTimer;
function toast(msg, ok = false) {
  const t = $('toast');
  t.textContent = msg;
  t.className = ok ? 'ok' : '';
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.hidden = true), ok ? 3500 : 8000);
}
const nextFrame = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
async function busy(msg, fn) {
  $('loadMsg').textContent = msg;
  $('loading').hidden = false;
  await nextFrame();
  try {
    return await fn();
  } finally {
    $('loading').hidden = true;
  }
}
const fmt = (n, d = 1) => n.toLocaleString(undefined, { minimumFractionDigits: d, maximumFractionDigits: d });

// ---------- loading a model ----------
async function setModel(object, name) {
  scan.clear();
  scan.add(object);
  S.model = object;
  clearMeasure();

  // Work out which way is up from the raw model.
  scan.position.set(0, 0, 0);
  scan.quaternion.identity();
  scan.scale.setScalar(1);
  const raw = extractTriangles(object);
  if (!raw.length) {
    $('areaNote').textContent = object.userData.pointCloud
      ? 'This file is a point cloud (no surfaces). Export a mesh (.glb/.obj) from your scanning app to measure floor area.'
      : 'No surfaces found in this file.';
    S.tris = null;
    fitCamera(new THREE.Box3().setFromObject(scan));
    return;
  }
  S.upAuto = detectUp(raw);
  $('upSel').value = 'auto';
  $('flipChk').checked = false;
  $('unitSel').value = '1';
  applyOrientation();
  analyse(true);
  fitCamera(S.bounds);
  toast('Loaded ' + name, true);
}

function applyOrientation() {
  const upSel = $('upSel').value;
  let axis = upSel === 'auto' ? S.upAuto.axis : { x: 0, y: 1, z: 2 }[upSel];
  let sign = upSel === 'auto' ? S.upAuto.sign : 1;
  if ($('flipChk').checked) sign = -sign;

  const q = new THREE.Quaternion();
  const e = new THREE.Euler();
  if (axis === 2) e.set(-Math.PI / 2, 0, 0); // Z-up -> Y-up
  else if (axis === 0) e.set(0, 0, Math.PI / 2); // X-up -> Y-up
  q.setFromEuler(e);
  if (sign < 0) q.premultiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), Math.PI));

  scan.position.set(0, 0, 0);
  scan.quaternion.copy(q);
  scan.scale.setScalar(parseFloat($('unitSel').value));
  scan.updateMatrixWorld(true);
  // Centre on the origin with the lowest point at y = 0.
  const box = new THREE.Box3().setFromObject(scan);
  const c = box.getCenter(new THREE.Vector3());
  scan.position.set(-c.x, -box.min.y, -c.z);
  scan.updateMatrixWorld(true);
  S.bounds.setFromObject(scan);

  const note = $('orientNote');
  note.textContent =
    upSel === 'auto' ? `Detected ${'XYZ'[S.upAuto.axis]}-up${S.upAuto.sign < 0 ? ' (flipped)' : ''}.` : '';
}

function analyse(resetLevel) {
  S.tris = extractTriangles(scan);
  S.colliderDirty = true;
  S.levels = detectLevels(S.tris);
  const sel = $('levelSel');
  sel.innerHTML = '';
  if (!S.levels.length) {
    $('levelRow').hidden = true;
    showResult(null);
    return;
  }
  let floorNo = 0;
  S.levels.forEach((l, i) => {
    const o = document.createElement('option');
    o.value = i;
    o.textContent = `${l.isFloor ? `Floor ${++floorNo}` : 'Surface'} · ${fmt(l.y, 2)} m high · ~${fmt(l.area, 0)} m²`;
    sel.appendChild(o);
  });
  if (resetLevel) S.levelIdx = Math.max(0, S.levels.findIndex((l) => l.isFloor));
  sel.value = S.levelIdx;
  $('levelRow').hidden = S.levels.length < 2;
  selectLevel();
}

function selectLevel() {
  const lvl = S.levels[S.levelIdx];
  const r = measureLevel(S.tris, lvl.y);
  S.result = r;
  showResult(r);
  drawHighlight();
  buildMinimapImage();
}

function showResult(r) {
  if (!r || !r.grid) {
    $('areaM2').textContent = '—';
    $('areaFt2').textContent = '—';
    $('kv').hidden = true;
    $('areaNote').textContent = 'No floor found. Try "Scan looks wrong?" below to set which way is up.';
    return;
  }
  $('areaM2').textContent = fmt(r.filled);
  $('areaFt2').textContent = fmt(r.filled * M2_TO_FT2, 0);
  $('kv').hidden = false;
  $('scannedVal').textContent = `${fmt(r.scanned)} m²`;
  $('filledVal').textContent = `${fmt(r.filled)} m²`;
  $('areaNote').textContent =
    'Walkable floor seen by the scanner, plus gaps hidden under furniture. Wall thickness is not included.';
}

function drawHighlight() {
  for (const c of [...overlay.children]) if (c.userData.kind === 'floor') { overlay.remove(c); c.geometry.dispose(); }
  if (!$('hlChk').checked || !S.result?.highlight.length) return;
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(S.result.highlight, 3));
  const m = new THREE.Mesh(
    geo,
    new THREE.MeshBasicMaterial({
      color: 0x2ee59d, transparent: true, opacity: 0.55, side: THREE.DoubleSide,
      polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
    }),
  );
  m.position.y = 0.015;
  m.userData.kind = 'floor';
  m.raycast = () => {};
  overlay.add(m);
}

function fitCamera(box) {
  const size = box.getSize(new THREE.Vector3());
  const c = box.getCenter(new THREE.Vector3());
  const r = Math.max(size.x, size.z, 3);
  controls.target.copy(c);
  camera.position.set(c.x + r * 0.7, c.y + r * 0.9, c.z + r * 0.9);
  camera.far = Math.max(2000, r * 20);
  camera.updateProjectionMatrix();
  controls.update();
  $('cutRange').value = 100;
  updateCut();
}

// ---------- cut-away ----------
function updateCut() {
  const v = +$('cutRange').value / 100;
  const lvl = S.levels[S.levelIdx];
  const lo = (lvl ? lvl.y : 0) + 0.6;
  const hi = S.bounds.max.y + 0.01;
  S.cutY = v >= 0.999 ? 1e6 : lo + (hi - lo) * v;
  if (S.mode === 'orbit') cutPlane.constant = S.cutY;
}

// ---------- measure tool ----------
const raycaster = new THREE.Raycaster();
function pick(ev) {
  const r = canvas.getBoundingClientRect();
  const ndc = new THREE.Vector2(((ev.clientX - r.left) / r.width) * 2 - 1, -((ev.clientY - r.top) / r.height) * 2 + 1);
  raycaster.setFromCamera(ndc, camera);
  raycaster.firstHitOnly = true;
  const hits = raycaster.intersectObject(scan, true).filter((h) => h.object.isMesh && h.point.y < S.cutY);
  return hits[0] || null;
}

function clearMeasure() {
  S.measure.pts = [];
  for (const c of [...overlay.children]) if (c.userData.kind === 'measure') { overlay.remove(c); c.geometry?.dispose(); }
  $('measureOut').hidden = true;
}
function addMeasurePoint(p) {
  S.measure.pts.push(p.clone());
  redrawMeasure();
}
function redrawMeasure() {
  for (const c of [...overlay.children]) if (c.userData.kind === 'measure') { overlay.remove(c); c.geometry?.dispose(); }
  const pts = S.measure.pts;
  const mat = new THREE.MeshBasicMaterial({ color: 0xffd23f, depthTest: false });
  for (const p of pts) {
    const s = new THREE.Mesh(new THREE.SphereGeometry(0.06, 12, 8), mat);
    s.position.copy(p);
    s.renderOrder = 10;
    s.userData.kind = 'measure';
    s.raycast = () => {};
    overlay.add(s);
  }
  if (pts.length > 1) {
    const line = new THREE.LineLoop(
      new THREE.BufferGeometry().setFromPoints(pts.map((p) => new THREE.Vector3(p.x, p.y + 0.03, p.z))),
      new THREE.LineBasicMaterial({ color: 0xffd23f, depthTest: false }),
    );
    line.renderOrder = 10;
    line.userData.kind = 'measure';
    overlay.add(line);
  }
  const out = $('measureOut');
  if (pts.length >= 3) {
    const { area, perimeter } = polygonStats(pts);
    out.hidden = false;
    out.innerHTML = `${fmt(area)} m² <small style="color:var(--dim)">· ${fmt(area * M2_TO_FT2, 0)} sq ft</small><br><small style="color:var(--dim)">perimeter ${fmt(perimeter)} m</small>`;
  } else {
    out.hidden = pts.length === 0;
    out.textContent = `${pts.length} point${pts.length === 1 ? '' : 's'} — add at least 3 corners`;
  }
}
function setMeasuring(on) {
  S.measure.on = on;
  $('measureBtn').textContent = on ? 'Stop' : 'Start';
  $('measureBtn').classList.toggle('on', on);
}

// ---------- walk mode ----------
const walker = new Walker(camera, canvas);
let mini = { img: null };

async function ensureCollider() {
  if (S.collider && !S.colliderDirty) return;
  await busy('Preparing walk mode…', () => {
    if (S.collider) S.collider.geometry.dispose();
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(S.tris, 3));
    geo.boundsTree = new MeshBVH(geo);
    S.collider = new THREE.Mesh(geo, new THREE.MeshBasicMaterial());
    S.colliderDirty = false;
  });
}

function spawnPoint() {
  const g = S.result?.grid;
  const lvl = S.levels[S.levelIdx];
  if (!g) return new THREE.Vector3(S.bounds.getCenter(new THREE.Vector3()).x, S.bounds.max.y + 1, 0);
  // Nearest scanned floor cell to the centroid of all scanned floor.
  let sx = 0, sz = 0, n = 0;
  for (let j = 0; j < g.h; j++) for (let i = 0; i < g.w; i++) if (g.data[j * g.w + i] === 1) { sx += i; sz += j; n++; }
  sx /= n; sz /= n;
  let best = 1e18, bi = 0, bj = 0;
  for (let j = 0; j < g.h; j++) for (let i = 0; i < g.w; i++) {
    if (g.data[j * g.w + i] !== 1) continue;
    const d = (i - sx) ** 2 + (j - sz) ** 2;
    if (d < best) { best = d; bi = i; bj = j; }
  }
  return new THREE.Vector3(g.ox + (bi + 0.5) * g.cell, lvl.y + 1.7, g.oz + (bj + 0.5) * g.cell);
}

async function setMode(mode, at) {
  if (mode === 'walk') {
    if (!S.tris) return toast('Load a scan with surfaces first.');
    await ensureCollider();
    const f = new THREE.Vector3();
    camera.getWorldDirection(f);
    const yaw = Math.atan2(-f.x, -f.z);
    walker.setCollider(S.collider, S.bounds.min.y);
    walker.enter(at || spawnPoint(), yaw);
    S.mode = 'walk';
    controls.enabled = false;
    cutPlane.constant = 1e6; // always see the ceiling when inside
    overlay.visible = false;
    $('panel').classList.add('closed');
    scene.background.set(0x1a2130);
    $('hint').hidden = isTouch;
    $('crosshair').hidden = false;
    $('minimap').hidden = !S.result?.grid;
    $('touchUI').hidden = !isTouch;
  } else {
    walker.exit();
    S.mode = 'orbit';
    controls.enabled = true;
    // Put the orbit camera back where the walker was, looking at the same spot.
    const f = new THREE.Vector3();
    camera.getWorldDirection(f);
    const p = camera.position.clone();
    controls.target.copy(p).addScaledVector(f, 4);
    camera.position.copy(p).addScaledVector(f, -6).add(new THREE.Vector3(0, 4, 0));
    controls.update();
    cutPlane.constant = S.cutY;
    overlay.visible = true;
    if (!isTouch) $('panel').classList.remove('closed');
    $('hint').hidden = true;
    $('crosshair').hidden = true;
    $('minimap').hidden = true;
    $('touchUI').hidden = true;
  }
  document.querySelectorAll('#modeSeg button').forEach((b) => b.classList.toggle('on', b.dataset.mode === S.mode));
}

walker.onLockChange = (locked) => {
  if (S.mode === 'walk' && !isTouch) $('hint').hidden = locked;
};
walker.onFlyChange = (f) => {
  $('flyBtn').classList.toggle('on', f);
  if (f) toast('Fly mode on (Space up, Shift down). Double-tap Space to land.', true);
};
$('hint').addEventListener('click', () => walker.lock());
canvas.addEventListener('click', () => {
  if (S.mode === 'walk' && !isTouch && document.pointerLockElement !== canvas) walker.lock();
});

// ---------- minimap ----------
function buildMinimapImage() {
  const g = S.result?.grid;
  if (!g) return (mini.img = null);
  const c = document.createElement('canvas');
  c.width = g.w;
  c.height = g.h;
  const ctx = c.getContext('2d');
  const img = ctx.createImageData(g.w, g.h);
  for (let k = 0; k < g.data.length; k++) {
    const v = g.data[k];
    if (!v) continue;
    img.data.set(v === 1 ? [70, 211, 154, 255] : [40, 130, 100, 255], k * 4);
  }
  ctx.putImageData(img, 0, 0);
  mini.img = c;
}
function drawMinimap() {
  const g = S.result?.grid;
  if (!g || !mini.img) return;
  const cv = $('minimap').firstElementChild;
  const ctx = cv.getContext('2d');
  const W = cv.width, H = cv.height;
  ctx.clearRect(0, 0, W, H);
  const sc = Math.min((W - 16) / g.w, (H - 16) / g.h);
  const offx = (W - g.w * sc) / 2, offy = (H - g.h * sc) / 2;
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(mini.img, offx, offy, g.w * sc, g.h * sc);
  const p = camera.position;
  const px = offx + ((p.x - g.ox) / g.cell) * sc;
  const py = offy + ((p.z - g.oz) / g.cell) * sc;
  const a = walker.yaw;
  const dx = -Math.sin(a), dy = -Math.cos(a);
  ctx.fillStyle = '#ffd23f';
  ctx.beginPath();
  ctx.moveTo(px + dx * 16, py + dy * 16);
  ctx.lineTo(px - dy * 8 - dx * 6, py + dx * 8 - dy * 6);
  ctx.lineTo(px + dy * 8 - dx * 6, py - dx * 8 - dy * 6);
  ctx.closePath();
  ctx.fill();
}

// ---------- events ----------
$('file').addEventListener('change', async (e) => {
  const files = e.target.files;
  if (!files.length) return;
  try {
    await busy('Reading scan…', async () => {
      const { object, name } = await loadScanFiles(files);
      await setModel(object, name);
    });
  } catch (err) {
    console.error(err);
    toast(err.message || String(err));
  }
  e.target.value = '';
});
$('demoBtn').addEventListener('click', () =>
  busy('Building demo…', async () => {
    await setModel(buildDemoHouse(), 'demo house');
  }),
);
document.querySelectorAll('#modeSeg button').forEach((b) => b.addEventListener('click', () => setMode(b.dataset.mode)));
$('panelToggle').addEventListener('click', () => $('panel').classList.toggle('closed'));
$('levelSel').addEventListener('change', (e) => {
  S.levelIdx = +e.target.value;
  selectLevel();
  updateCut();
});
$('hlChk').addEventListener('change', drawHighlight);
$('cutRange').addEventListener('input', updateCut);
for (const id of ['unitSel', 'upSel', 'flipChk']) {
  $(id).addEventListener('change', () => {
    if (!S.model) return;
    applyOrientation();
    analyse(true);
    fitCamera(S.bounds);
    clearMeasure();
  });
}
$('measureBtn').addEventListener('click', () => {
  if (S.mode !== 'orbit') return;
  setMeasuring(!S.measure.on);
});
$('undoBtn').addEventListener('click', () => { S.measure.pts.pop(); redrawMeasure(); });
$('clearBtn').addEventListener('click', clearMeasure);

// Click vs drag in orbit mode: measure points, double-click to walk from there.
let down = null;
canvas.addEventListener('pointerdown', (e) => { down = { x: e.clientX, y: e.clientY, t: performance.now() }; });
canvas.addEventListener('pointerup', (e) => {
  if (S.mode !== 'orbit' || !down) return;
  const moved = Math.hypot(e.clientX - down.x, e.clientY - down.y);
  down = null;
  if (moved > 5 || !S.measure.on) return;
  const hit = pick(e);
  if (hit) addMeasurePoint(hit.point);
});
canvas.addEventListener('dblclick', async (e) => {
  if (S.mode !== 'orbit' || S.measure.on || !S.tris) return;
  const hit = pick(e);
  if (hit) await setMode('walk', hit.point.clone().add(new THREE.Vector3(0, 1.7, 0)));
});
addEventListener('keydown', (e) => {
  if (e.code === 'Escape' && S.mode === 'walk' && isTouch) setMode('orbit');
});

// ---------- touch controls ----------
if (isTouch) {
  const stick = $('stick'), knob = $('knob');
  let stickId = null, lookId = null, last = null;
  const R = 45;
  const setStick = (e) => {
    const r = stick.getBoundingClientRect();
    let dx = e.clientX - (r.left + r.width / 2), dy = e.clientY - (r.top + r.height / 2);
    const l = Math.hypot(dx, dy);
    if (l > R) { dx = (dx / l) * R; dy = (dy / l) * R; }
    knob.style.transform = `translate(${dx}px, ${dy}px)`;
    walker.joy.set(dx / R, -dy / R);
  };
  stick.addEventListener('pointerdown', (e) => { stickId = e.pointerId; stick.setPointerCapture(e.pointerId); setStick(e); });
  stick.addEventListener('pointermove', (e) => { if (e.pointerId === stickId) setStick(e); });
  const endStick = (e) => { if (e.pointerId === stickId) { stickId = null; knob.style.transform = ''; walker.joy.set(0, 0); } };
  stick.addEventListener('pointerup', endStick);
  stick.addEventListener('pointercancel', endStick);

  canvas.addEventListener('pointerdown', (e) => {
    if (S.mode !== 'walk' || lookId !== null) return;
    lookId = e.pointerId;
    last = { x: e.clientX, y: e.clientY };
  });
  canvas.addEventListener('pointermove', (e) => {
    if (e.pointerId !== lookId || !last) return;
    walker.look((e.clientX - last.x) * 0.005, (e.clientY - last.y) * 0.005);
    last = { x: e.clientX, y: e.clientY };
  });
  const endLook = (e) => { if (e.pointerId === lookId) { lookId = null; last = null; } };
  canvas.addEventListener('pointerup', endLook);
  canvas.addEventListener('pointercancel', endLook);
  $('jumpBtn').addEventListener('pointerdown', () => walker.jump());
  $('flyBtn').addEventListener('pointerdown', () => walker.toggleFly());
  $('panel').classList.add('closed');
}

// ---------- main loop ----------
let lastT = performance.now();
renderer.setAnimationLoop(() => {
  const now = performance.now();
  const dt = (now - lastT) / 1000;
  lastT = now;
  if (S.mode === 'walk') {
    walker.update(dt);
    drawMinimap();
  } else {
    controls.update();
  }
  renderer.render(scene, camera);
});

// Handy for debugging / tests from the browser console.
window.homescan = { S, scan, camera, walker, setMode, THREE };
