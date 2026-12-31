import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { createPatterns } from './patterns.js';

// --- Scene Setup ---
const scene = new THREE.Scene();
scene.background = new THREE.Color(0x0f172a);

const camera = new THREE.PerspectiveCamera(45, window.innerWidth / window.innerHeight, 0.1, 100);
camera.position.set(0, 3.8, 4.4);

const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
document.body.appendChild(renderer.domElement);

const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.dampingFactor = 0.06;

// --- Lighting ---
scene.add(new THREE.AmbientLight(0xffffff, 0.55));
const keyLight = new THREE.DirectionalLight(0xffffff, 1.15);
keyLight.position.set(4, 7, 5);
keyLight.castShadow = true;
keyLight.shadow.mapSize.set(1024, 1024);
scene.add(keyLight);

const fillLight = new THREE.DirectionalLight(0x93c5fd, 0.4);
fillLight.position.set(-4, 2, -3);
scene.add(fillLight);

const grid = new THREE.GridHelper(10, 20, 0x334155, 0x1e293b);
grid.position.y = -1.2;
scene.add(grid);

// --- Simulation State ---
const allPatterns = createPatterns();
let currentPatternKey = 'waterbomb';
let foldAmount = 0.4;
let activeEditMode = 'M';

let nodes = [];
let faces = [];
let springs = [];
let creases = [];
let clickableEdges = [];

const paperGroup = new THREE.Group();
scene.add(paperGroup);

const paperFrontMat = new THREE.MeshStandardMaterial({
  color: 0xf8fafc,
  roughness: 0.65,
  metalness: 0.05,
  side: THREE.FrontSide
});
const paperBackMat = new THREE.MeshStandardMaterial({
  color: 0x38bdf8,
  roughness: 0.7,
  metalness: 0.05,
  side: THREE.BackSide
});

let frontMesh = null;
let backMesh = null;
const edgeVisualGroup = new THREE.Group();
paperGroup.add(edgeVisualGroup);

function edgeKey(a, b) {
  return a < b ? `${a}_${b}` : `${b}_${a}`;
}

function buildModel(patternKey) {
  currentPatternKey = patternKey;
  const base = allPatterns[patternKey];

  const verts = base.vertices.map(v => new THREE.Vector3(v[0], v[1], v[2]));
  const faceList = base.faces.map(f => [...f]);
  const edgeTypeMap = new Map();
  base.edges.forEach(e => edgeTypeMap.set(edgeKey(e.a, e.b), e.type));

  nodes = verts.map(v => ({
    pos: v.clone(),
    rest: v.clone(),
    disp: new THREE.Vector3()
  }));
  faces = faceList;

  const edgeFaces = new Map();
  faces.forEach((f, fi) => {
    const pairs = [[f[0], f[1], f[2]], [f[1], f[2], f[0]], [f[2], f[0], f[1]]];
    pairs.forEach(([a, b, opp]) => {
      const k = edgeKey(a, b);
      if (!edgeFaces.has(k)) edgeFaces.set(k, { a: Math.min(a, b), b: Math.max(a, b), adj: [] });
      edgeFaces.get(k).adj.push({ fi, opp });
    });
  });

  springs = [];
  creases = [];
  edgeFaces.forEach((info, k) => {
    const t = edgeTypeMap.get(k) || 'B';
    if (t !== 'C') {
      springs.push({
        a: info.a,
        b: info.b,
        restLen: nodes[info.a].rest.distanceTo(nodes[info.b].rest)
      });
    }
    if (info.adj.length === 2) {
      creases.push({
        a: info.a,
        b: info.b,
        type: t,
        opp1: info.adj[0].opp,
        opp2: info.adj[1].opp
      });
    }
  });

  rebuildMeshes();
  rebuildEdgeVisuals();
  solveConstraints(80);
}

function rebuildMeshes() {
  if (frontMesh) { paperGroup.remove(frontMesh); frontMesh.geometry.dispose(); }
  if (backMesh) { paperGroup.remove(backMesh); backMesh.geometry.dispose(); }

  const geom = new THREE.BufferGeometry();
  const positions = new Float32Array(faces.length * 9);
  geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));

  frontMesh = new THREE.Mesh(geom, paperFrontMat);
  frontMesh.castShadow = true;
  frontMesh.receiveShadow = true;

  backMesh = new THREE.Mesh(geom, paperBackMat);
  backMesh.castShadow = true;
  backMesh.receiveShadow = true;

  paperGroup.add(frontMesh);
  paperGroup.add(backMesh);
  syncGeometry();
}

function syncGeometry() {
  if (!frontMesh) return;
  const posAttr = frontMesh.geometry.attributes.position;
  let idx = 0;
  for (let i = 0; i < faces.length; i++) {
    const [a, b, c] = faces[i];
    posAttr.setXYZ(idx++, nodes[a].pos.x, nodes[a].pos.y, nodes[a].pos.z);
    posAttr.setXYZ(idx++, nodes[b].pos.x, nodes[b].pos.y, nodes[b].pos.z);
    posAttr.setXYZ(idx++, nodes[c].pos.x, nodes[c].pos.y, nodes[c].pos.z);
  }
  posAttr.needsUpdate = true;
  frontMesh.geometry.computeVertexNormals();
}

function colorForType(t) {
  if (t === 'M') return 0xf43f5e;
  if (t === 'V') return 0x38bdf8;
  if (t === 'C') return 0xfbbf24;
  return 0x64748b;
}

function rebuildEdgeVisuals() {
  while (edgeVisualGroup.children.length) {
    const child = edgeVisualGroup.children.pop();
    child.geometry.dispose();
    child.material.dispose();
  }
  clickableEdges = [];

  creases.forEach((c, idx) => {
    const cylGeo = new THREE.CylinderGeometry(0.025, 0.025, 1, 6);
    const mat = new THREE.MeshBasicMaterial({ color: colorForType(c.type) });
    const mesh = new THREE.Mesh(cylGeo, mat);
    mesh.userData = { creaseIndex: idx };
    edgeVisualGroup.add(mesh);
    clickableEdges.push(mesh);
  });
  syncEdgeVisuals();
}

const upVec = new THREE.Vector3(0, 1, 0);
const tmpDir = new THREE.Vector3();
const tmpMid = new THREE.Vector3();

function syncEdgeVisuals() {
  clickableEdges.forEach((mesh) => {
    const c = creases[mesh.userData.creaseIndex];
    const pA = nodes[c.a].pos;
    const pB = nodes[c.b].pos;
    tmpMid.addVectors(pA, pB).multiplyScalar(0.5);
    tmpDir.subVectors(pB, pA);
    const len = Math.max(tmpDir.length(), 0.001);
    mesh.position.copy(tmpMid);
    mesh.scale.set(1, len, 1);
    mesh.quaternion.setFromUnitVectors(upVec, tmpDir.normalize());
    mesh.material.color.setHex(colorForType(c.type));
  });
}

// --- Lightweight Constraint Solver ---
const dVec = new THREE.Vector3();
const axis = new THREE.Vector3();
const v1 = new THREE.Vector3();
const v2 = new THREE.Vector3();
const n1 = new THREE.Vector3();
const n2 = new THREE.Vector3();
const cross = new THREE.Vector3();

function solveConstraints(iterations = 12) {
  const targetMaxAngle = Math.PI * 0.88;

  for (let iter = 0; iter < iterations; iter++) {
    for (let i = 0; i < springs.length; i++) {
      const s = springs[i];
      const pA = nodes[s.a].pos;
      const pB = nodes[s.b].pos;
      dVec.subVectors(pB, pA);
      const dist = dVec.length();
      if (dist < 1e-6) continue;
      const diff = (dist - s.restLen) / dist * 0.45;
      pA.addScaledVector(dVec, diff);
      pB.addScaledVector(dVec, -diff);
    }

    if (foldAmount > 0.001) {
      for (let i = 0; i < creases.length; i++) {
        const c = creases[i];
        if (c.type !== 'M' && c.type !== 'V') continue;

        const pA = nodes[c.a].pos;
        const pB = nodes[c.b].pos;
        const p1 = nodes[c.opp1].pos;
        const p2 = nodes[c.opp2].pos;

        axis.subVectors(pB, pA).normalize();
        v1.subVectors(p1, pA);
        v2.subVectors(p2, pA);

        n1.crossVectors(axis, v1);
        n2.crossVectors(v2, axis);
        if (n1.lengthSq() < 1e-6 || n2.lengthSq() < 1e-6) continue;
        n1.normalize();
        n2.normalize();

        const dot = THREE.MathUtils.clamp(n1.dot(n2), -1, 1);
        cross.crossVectors(n1, n2);
        const currentAngle = Math.atan2(cross.dot(axis), dot);
        const sign = c.type === 'M' ? 1 : -1;
        const targetAngle = sign * foldAmount * targetMaxAngle;
        const err = (targetAngle - currentAngle) * 0.08;

        p1.addScaledVector(n1, err);
        p2.addScaledVector(n2, err);
        pA.addScaledVector(n1, -err * 0.5).addScaledVector(n2, -err * 0.5);
        pB.addScaledVector(n1, -err * 0.5).addScaledVector(n2, -err * 0.5);
      }
    }
  }

  let avgY = 0;
  for (let i = 0; i < nodes.length; i++) avgY += nodes[i].pos.y;
  avgY /= nodes.length;
  for (let i = 0; i < nodes.length; i++) nodes[i].pos.y -= avgY;

  syncGeometry();
  syncEdgeVisuals();
}

// --- Raycasting to Click & Edit Edges ---
const raycaster = new THREE.Raycaster();
const pointer = new THREE.Vector2();

window.addEventListener('pointerdown', (e) => {
  if (e.target !== renderer.domElement) return;
  pointer.x = (e.clientX / window.innerWidth) * 2 - 1;
  pointer.y = -(e.clientY / window.innerHeight) * 2 + 1;
  raycaster.setFromCamera(pointer, camera);
  const hits = raycaster.intersectObjects(clickableEdges);
  if (hits.length > 0) {
    const idx = hits[0].object.userData.creaseIndex;
    creases[idx].type = activeEditMode;
    syncEdgeVisuals();

    const baseKeySet = new Set();
    springs = springs.filter(s => {
      const k = edgeKey(s.a, s.b);
      const isCut = creases.some(c => c.type === 'C' && edgeKey(c.a, c.b) === k);
      if (!isCut) baseKeySet.add(k);
      return !isCut;
    });
    creases.forEach(c => {
      const k = edgeKey(c.a, c.b);
      if (c.type !== 'C' && !baseKeySet.has(k)) {
        springs.push({
          a: c.a,
          b: c.b,
          restLen: nodes[c.a].rest.distanceTo(nodes[c.b].rest)
        });
      }
    });
  }
});

// --- UI Wiring ---
const patternSelect = document.getElementById('patternSelect');
const foldSlider = document.getElementById('foldSlider');
const foldValue = document.getElementById('foldValue');
const resetBtn = document.getElementById('resetBtn');
const flatBtn = document.getElementById('flatBtn');
const modeBtns = document.querySelectorAll('.mode-btn');

patternSelect.value = currentPatternKey;
patternSelect.addEventListener('change', (e) => buildModel(e.target.value));

foldSlider.addEventListener('input', (e) => {
  foldAmount = Number(e.target.value) / 100;
  foldValue.textContent = `${e.target.value}%`;
});

resetBtn.addEventListener('click', () => buildModel(currentPatternKey));
flatBtn.addEventListener('click', () => {
  foldSlider.value = '0';
  foldAmount = 0;
  foldValue.textContent = '0%';
  nodes.forEach(n => n.pos.copy(n.rest));
  syncGeometry();
  syncEdgeVisuals();
});

modeBtns.forEach(btn => {
  btn.addEventListener('click', () => {
    activeEditMode = btn.dataset.mode;
    modeBtns.forEach(b => {
      b.className = 'mode-btn rounded-lg py-1.5 font-medium border border-slate-700 bg-slate-800 text-slate-300';
    });
    if (activeEditMode === 'M') btn.className = 'mode-btn rounded-lg py-1.5 font-medium border border-rose-500/60 bg-rose-500/20 text-rose-200';
    if (activeEditMode === 'V') btn.className = 'mode-btn rounded-lg py-1.5 font-medium border border-sky-500/60 bg-sky-500/20 text-sky-200';
    if (activeEditMode === 'C') btn.className = 'mode-btn rounded-lg py-1.5 font-medium border border-amber-500/60 bg-amber-500/20 text-amber-200';
  });
});

window.addEventListener('resize', () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
});

// --- Boot & Loop ---
buildModel(currentPatternKey);

function animate() {
  requestAnimationFrame(animate);
  solveConstraints(8);
  controls.update();
  renderer.render(scene, camera);
}
animate();
