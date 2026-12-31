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
