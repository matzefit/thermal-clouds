// The point cloud on the page: one 260 m block of the survey, coloured by a layer at a time of day, with the MRT of a
// standing person at 1.1 m as a sheet of 1 m cells. Data: assets/cloud/ (written by make_project_page.py, part excerpt).
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';

const BASE = 'assets/cloud/';
const GREY = [204, 204, 200];                      // no value at this time
const root = document.getElementById('cloud-viewer');
const $ = (role) => root.querySelector(`[data-role="${role}"]`);
const stage = root.querySelector('.cloud-stage');
const canvas = stage.querySelector('canvas');

THREE.ColorManagement.enabled = false;             // colours are display values, passed through unchanged

const state = { layer: 'mrt', time: '1300' };
let meta, n, planes, rgb, colours, colourAttr, points, sheets = {}, cellOf = {}, mrtCodes = {};
let renderer, scene, camera, controls, marker, dirty = true, visible = false, home;

// ------------------------------------------------------------------------------------------------ loading
const loader = new IntersectionObserver((entries) => {
  if (entries.some((e) => e.isIntersecting)) {
    loader.disconnect();
    init().catch(fail);
  }
}, { rootMargin: '500px' });
loader.observe(root);

function progress(f) {
  $('loading').querySelector('.bar span').style.width = `${Math.round(100 * Math.min(1, f))}%`;
}

function fail(err) {
  console.error(err);
  $('loading').hidden = false;
  $('loading').querySelector('.bar').remove();
  $('loading').querySelector('p').textContent = `The point cloud could not be shown here (${err.message || err}).`;
}

async function fetchBytes(url, expected, onProgress) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  const total = +res.headers.get('Content-Length') || expected || 0;
  const reader = res.body.getReader();
  const chunks = [];
  let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    got += value.length;
    if (total) onProgress(got / total);
  }
  const blob = new Blob(chunks);
  const head = new Uint8Array(await blob.slice(0, 2).arrayBuffer());
  if (head[0] === 0x1f && head[1] === 0x8b) {            // still gzipped (the server sent the file as it is)
    return new Response(blob.stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
  }
  return blob.arrayBuffer();
}

async function init() {
  meta = await (await fetch(BASE + 'cloud.json')).json();
  const gzTotal = meta.cloud.gz_bytes + meta.mrt.gz_bytes;
  const cloudBuf = await fetchBytes(BASE + meta.cloud.file, meta.cloud.gz_bytes, (f) => progress(f * meta.cloud.gz_bytes / gzTotal));
  const mrtBuf = await fetchBytes(BASE + meta.mrt.file, meta.mrt.gz_bytes, (f) => progress((meta.cloud.gz_bytes + f * meta.mrt.gz_bytes) / gzTotal));
  n = meta.points;
  planes = {};
  meta.cloud.planes.forEach((name, i) => { planes[name] = new Uint8Array(cloudBuf, i * n, n); });
  setupScene();
  buildCloud();
  buildSheets(mrtBuf);
  buildControls();
  $('loading').hidden = true;
  apply();
}

// ------------------------------------------------------------------------------------------------ scene
function setupScene() {
  renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance' });
  renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  scene = new THREE.Scene();
  scene.background = new THREE.Color(0xf3f3f1);
  camera = new THREE.PerspectiveCamera(35, 16 / 9, 0.5, 4000);
  camera.up.set(0, 0, 1);
  marker = new THREE.Mesh(new THREE.SphereGeometry(1, 16, 12), new THREE.MeshBasicMaterial({ color: 0x111111 }));
  marker.visible = false;
  scene.add(marker);
  new ResizeObserver(resize).observe(stage);
  new IntersectionObserver((e) => { visible = e[0].isIntersecting; dirty = true; }).observe(root);
  document.addEventListener('fullscreenchange', resize);
}

const pointMaterial = new THREE.ShaderMaterial({
  uniforms: { worldSize: { value: 0.34 }, pxScale: { value: 500 }, minPx: { value: 1.5 } },
  vertexShader: `
    attribute vec3 rgb;
    uniform float worldSize, pxScale, minPx;
    varying vec3 vColour;
    void main() {
      vec4 mv = modelViewMatrix * vec4(position, 1.0);
      gl_Position = projectionMatrix * mv;
      gl_PointSize = max(minPx, worldSize * pxScale / -mv.z);
      vColour = rgb;
    }`,
  fragmentShader: `
    varying vec3 vColour;
    void main() { gl_FragColor = vec4(vColour, 1.0); }`,
});

function buildCloud() {
  const half = meta.side_m / 2, step = meta.pos_step;
  const pos = new Float32Array(3 * n);
  const xh = planes.x_hi, xl = planes.x_lo, yh = planes.y_hi, yl = planes.y_lo, zh = planes.z_hi, zl = planes.z_lo;
  rgb = new Uint8Array(3 * n);
  for (let i = 0; i < n; i++) {
    pos[3 * i] = ((xh[i] << 8) | xl[i]) * step - half;
    pos[3 * i + 1] = ((yh[i] << 8) | yl[i]) * step - half;
    pos[3 * i + 2] = ((zh[i] << 8) | zl[i]) * step;
    rgb[3 * i] = planes.r[i];
    rgb[3 * i + 1] = planes.g[i];
    rgb[3 * i + 2] = planes.b[i];
  }
  colours = new Uint8Array(3 * n);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  colourAttr = new THREE.BufferAttribute(colours, 3, true);
  geo.setAttribute('rgb', colourAttr);
  geo.computeBoundingSphere();
  points = new THREE.Points(geo, pointMaterial);
  scene.add(points);
}

function buildSheets(buf) {
  const m = meta.standpoints, half = meta.side_m / 2, g = meta.grid_step, s = meta.pos_step;
  const ix = new Uint16Array(buf, 0, m), iy = new Uint16Array(buf, 2 * m, m), iz = new Uint16Array(buf, 4 * m, m);
  const lut = meta.luts.inferno;
  let zs = [];
  meta.times.forEach((t, k) => {
    const code = new Uint8Array(buf, 6 * m + k * m, m);
    mrtCodes[t.key] = code;
    const cells = [];
    for (let i = 0; i < m; i++) if (code[i] !== meta.none) cells.push(i);
    const pos = new Float32Array(cells.length * 12), col = new Uint8Array(cells.length * 12);
    const idx = new Uint32Array(cells.length * 6);
    cells.forEach((c, j) => {
      const x = meta.grid_x0 + ix[c] * g - half, y = meta.grid_y0 + iy[c] * g - half, z = iz[c] * s;
      const corners = [[-0.5, -0.5], [0.5, -0.5], [0.5, 0.5], [-0.5, 0.5]];
      const rgbc = lut[code[c]];
      corners.forEach(([dx, dy], v) => {
        pos.set([x + dx * g, y + dy * g, z], 12 * j + 3 * v);
        col.set(rgbc, 12 * j + 3 * v);
      });
      idx.set([4 * j, 4 * j + 1, 4 * j + 2, 4 * j, 4 * j + 2, 4 * j + 3], 6 * j);
      if (t.key === '1300') zs.push(z);
    });
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(col, 3, true));
    geo.setIndex(new THREE.BufferAttribute(idx, 1));
    const mesh = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide }));
    mesh.visible = false;
    scene.add(mesh);
    sheets[t.key] = mesh;
    cellOf[t.key] = cells;
  });
  zs.sort((a, b) => a - b);
  meta.ground_z = zs[Math.floor(zs.length / 2)] - meta.standpoint_height_m;     // the block's median ground
}

function buildControls() {
  controls = new OrbitControls(camera, canvas);
  controls.enableDamping = true;
  controls.dampingFactor = 0.08;
  controls.minDistance = 15;
  controls.maxDistance = 1200;
  controls.maxPolarAngle = Math.PI * 0.495;
  controls.enableZoom = false;                         // the wheel scrolls the page until the viewer is used
  controls.addEventListener('change', () => { dirty = true; });
  stage.addEventListener('pointerdown', () => { controls.enableZoom = true; });
  stage.addEventListener('pointerleave', () => { controls.enableZoom = false; });
  const v = meta.initial_view, az = THREE.MathUtils.degToRad(v.azimuth_deg), el = THREE.MathUtils.degToRad(v.elevation_deg);
  const target = new THREE.Vector3(0, 0, meta.ground_z + 12);
  resize();
  home = { target, position: target.clone().add(new THREE.Vector3(Math.cos(el) * Math.sin(az), Math.cos(el) * Math.cos(az), Math.sin(el)).multiplyScalar(v.distance_m)) };
  resetView();
  let down = null;
  canvas.addEventListener('pointerdown', (e) => { down = [e.clientX, e.clientY]; });
  canvas.addEventListener('pointerup', (e) => {
    if (down && Math.hypot(e.clientX - down[0], e.clientY - down[1]) < 5) pick(e);
    down = null;
  });
  $('reset').addEventListener('click', resetView);
  $('full').addEventListener('click', () => {
    if (document.fullscreenElement) document.exitFullscreen();
    else if (root.requestFullscreen) root.requestFullscreen();
  });
  root.querySelectorAll('[data-layer]').forEach((b) => b.addEventListener('click', () => { state.layer = b.dataset.layer; apply(); }));
  const times = $('times');
  meta.times.forEach((t) => {
    const b = document.createElement('button');
    b.textContent = t.label;
    b.dataset.time = t.key;
    b.addEventListener('click', () => { state.time = t.key; apply(); });
    times.appendChild(b);
  });
  requestAnimationFrame(loop);
}

function resetView() {
  const k = Math.max(1, 1.45 / camera.aspect);                // narrow screens: step back until the block fits
  camera.position.copy(home.target).add(home.position.clone().sub(home.target).multiplyScalar(k));
  controls.target.copy(home.target);
  controls.update();
  dirty = true;
}

function resize() {
  const w = stage.clientWidth, h = stage.clientHeight;
  if (!renderer || !w || !h) return;
  renderer.setSize(w, h, false);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  const dpr = renderer.getPixelRatio();
  pointMaterial.uniforms.pxScale.value = camera.projectionMatrix.elements[5] * h * dpr / 2;
  pointMaterial.uniforms.minPx.value = 1.35 * dpr;
  dirty = true;
}

function loop() {
  requestAnimationFrame(loop);
  if (!visible) return;
  controls.update();
  if (dirty) {
    renderer.render(scene, camera);
    dirty = false;
  }
}

// ------------------------------------------------------------------------------------------------ layers
const hex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
const timeOf = (key) => meta.times.find((t) => t.key === key);
const value = (code, range) => range[0] + (code / 254) * (range[1] - range[0]);

function effectiveTime() {
  if (state.layer === 'sw') return meta.times.find((t) => t.shortwave).key;
  return state.time;
}

function paint() {
  const L = state.layer, t = effectiveTime();
  if (L === 'colour' || L === 'mrt') {
    colours.set(rgb);
  } else if (L === 'material') {
    const table = meta.groups.map((g) => hex(g.colour));
    const g = planes.group;
    for (let i = 0; i < n; i++) colours.set(table[g[i]], 3 * i);
  } else {
    const code = L === 'bt' ? planes[`bt_${t}`] : planes.sw_1300;
    const lut = (L === 'bt' ? meta.luts.inferno : meta.luts.cividis).concat([GREY]);
    for (let i = 0; i < n; i++) {
      const c = lut[code[i]];
      colours[3 * i] = c[0]; colours[3 * i + 1] = c[1]; colours[3 * i + 2] = c[2];
    }
  }
  colourAttr.needsUpdate = true;
  Object.entries(sheets).forEach(([k, mesh]) => { mesh.visible = L === 'mrt' && k === t; });
}

function ramp(lut) {
  const stops = [];
  for (let i = 0; i < lut.length; i += 16) stops.push(`rgb(${lut[i].join(',')}) ${(100 * i / (lut.length - 1)).toFixed(1)}%`);
  stops.push(`rgb(${lut[lut.length - 1].join(',')}) 100%`);
  return `linear-gradient(90deg, ${stops.join(', ')})`;
}

function bar(title, lut, range, ticks, note) {
  return `<div class="title">${title}</div><div class="ramp" style="background:${ramp(lut)}"></div>
    <div class="ticks">${ticks.map((v) => `<span>${v}</span>`).join('')}</div>${note ? `<div class="note">${note}</div>` : ''}`;
}

function legend() {
  const L = state.layer, t = timeOf(effectiveTime()), r = meta.ranges, grey = `<i style="background:rgb(${GREY.join(',')})"></i>`;
  const air = `air ${t.air_c.toFixed(1)}&nbsp;&deg;C`;
  let html = '';
  if (L === 'colour') html = '<div class="title">Colour from the drone photographs</div>';
  if (L === 'material') {
    html = '<div class="title">Material, from the photographs</div><div class="swatches">'
      + meta.groups.filter((g) => g.share > 0.001)
        .map((g) => `<span class="sw"><i style="background:${g.colour}"></i>${g.name}</span>`).join('') + '</div>';
  }
  if (L === 'bt') html = bar(`Surface brightness temperature, ${t.label} (&deg;C)`, meta.luts.inferno, r.bt, [20, 35, 50, 65], `${grey}not measured at this time`);
  if (L === 'sw') html = bar(`Reflected sunlight, ${t.label} (W/m&sup2;)`, meta.luts.cividis, r.sw, [0, 100, 200, 300, 400], `${grey}no value`);
  if (L === 'mrt') html = bar(`MRT of a standing person at 1.1&nbsp;m, ${t.label} (&deg;C)`, meta.luts.inferno, r.mrt, [30, 40, 50, 60, 70, 80], `${air}; sun ${Math.round(t.sun_elevation_deg)}&deg; above the horizon`);
  $('legend').innerHTML = html;
}

function apply() {
  root.querySelectorAll('[data-layer]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.layer === state.layer)));
  const timed = state.layer === 'bt' || state.layer === 'sw' || state.layer === 'mrt';
  $('times').style.visibility = timed ? 'visible' : 'hidden';
  const t = effectiveTime();
  $('times').querySelectorAll('button').forEach((b) => {
    b.setAttribute('aria-pressed', String(b.dataset.time === t));
    b.disabled = state.layer === 'sw' && !timeOf(b.dataset.time).shortwave;
  });
  paint();
  legend();
  $('readout').hidden = true;
  marker.visible = false;
  dirty = true;
}

// ------------------------------------------------------------------------------------------------ picking
const ray = new THREE.Raycaster();

function pick(e) {
  const r = canvas.getBoundingClientRect();
  const ndc = new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
  ray.setFromCamera(ndc, camera);
  const L = state.layer, t = effectiveTime(), label = timeOf(t).label;
  let text = null, at = null;
  const sheetHit = L === 'mrt' ? ray.intersectObject(sheets[t])[0] : null;
  if (sheetHit) {
    const cell = cellOf[t][Math.floor(sheetHit.faceIndex / 2)];
    text = `MRT ${value(mrtCodes[t][cell], meta.ranges.mrt).toFixed(1)}&nbsp;&deg;C &middot; standing person at 1.1&nbsp;m, ${label}`;
    at = sheetHit.point;
  } else {
    ray.params.Points.threshold = Math.max(0.25, camera.position.distanceTo(controls.target) / 900);
    const hit = ray.intersectObject(points)[0];
    if (hit) {
      const i = hit.index, group = meta.groups[planes.group[i]].name;
      if (L === 'bt') {
        const c = planes[`bt_${t}`][i];
        text = c === meta.none ? `not measured at ${label} &middot; ${group}` : `${value(c, meta.ranges.bt).toFixed(1)}&nbsp;&deg;C surface brightness temperature &middot; ${group}`;
      } else if (L === 'sw') {
        const c = planes.sw_1300[i];
        text = c === meta.none ? `no value &middot; ${group}` : `${Math.round(value(c, meta.ranges.sw))}&nbsp;W/m&sup2; reflected sunlight &middot; ${group}`;
      } else {
        text = group;
      }
      at = hit.point;
    }
  }
  $('readout').hidden = !text;
  if (text) $('readout').innerHTML = text;
  marker.visible = !!at;
  if (at) {
    marker.position.copy(at);
    marker.scale.setScalar(Math.max(0.3, camera.position.distanceTo(at) / 160));
  }
  dirty = true;
}
