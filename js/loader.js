import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { OBJLoader } from 'three/addons/loaders/OBJLoader.js';
import { MTLLoader } from 'three/addons/loaders/MTLLoader.js';
import { PLYLoader } from 'three/addons/loaders/PLYLoader.js';
import { USDLoader } from 'three/addons/loaders/USDLoader.js';

const ext = (f) => f.name.split('.').pop().toLowerCase();
const PRIORITY = ['glb', 'gltf', 'usdz', 'usd', 'usda', 'usdc', 'obj', 'ply'];

/**
 * Load a scan chosen by the user. Accepts one or several files (an .obj together with its
 * .mtl and texture images, or a .gltf with its .bin). Everything stays in the browser.
 */
export async function loadScanFiles(fileList) {
  const files = [...fileList];
  const main = PRIORITY.map((e) => files.find((f) => ext(f) === e)).find(Boolean);
  if (!main) throw new Error('No supported 3D file found. Export your scan as .glb, .obj, .ply or .usdz.');

  const blobs = new Map(files.map((f) => [f.name.toLowerCase(), URL.createObjectURL(f)]));
  const manager = new THREE.LoadingManager();
  manager.setURLModifier((url) => {
    if (url.startsWith('blob:') || url.startsWith('data:')) return url;
    const name = decodeURIComponent(url.split('?')[0].split('/').pop()).toLowerCase();
    return blobs.get(name) ?? url;
  });
  const url = blobs.get(main.name.toLowerCase());

  try {
    let object;
    switch (ext(main)) {
      case 'glb':
      case 'gltf':
        object = (await new GLTFLoader(manager).loadAsync(url)).scene;
        break;
      case 'usdz':
      case 'usd':
      case 'usda':
      case 'usdc':
        try {
          object = await new USDLoader(manager).loadAsync(url);
        } catch (e) {
          throw new Error(
            "Couldn't read this USD/USDZ file (" + e.message + '). Re-export the scan as .glb or .obj and try again.',
          );
        }
        break;
      case 'obj': {
        const loader = new OBJLoader(manager);
        const mtl = files.find((f) => ext(f) === 'mtl');
        if (mtl) {
          const mats = await new MTLLoader(manager).loadAsync(blobs.get(mtl.name.toLowerCase()));
          mats.preload();
          loader.setMaterials(mats);
        }
        object = await loader.loadAsync(url);
        break;
      }
      case 'ply': {
        const header = await main.slice(0, 8192).text();
        const faces = /element\s+face\s+(\d+)/.exec(header);
        const geo = await new PLYLoader(manager).loadAsync(url);
        if (faces && +faces[1] > 0) {
          if (!geo.attributes.normal) geo.computeVertexNormals();
          object = new THREE.Mesh(geo, new THREE.MeshStandardMaterial());
        } else {
          object = new THREE.Points(geo, new THREE.PointsMaterial({ size: 0.03, vertexColors: !!geo.attributes.color }));
          object.userData.pointCloud = true;
        }
        break;
      }
    }
    prepareMaterials(object);
    return { object, name: main.name };
  } finally {
    // The textures are decoded by now; free the blob URLs a bit later to be safe.
    setTimeout(() => blobs.forEach((u) => URL.revokeObjectURL(u)), 30000);
  }
}

/**
 * Scans have baked-in lighting in their textures/vertex colours, so draw those "as is"
 * (unlit). Untextured meshes (plain OBJ/PLY) keep normal lighting.
 */
export function prepareMaterials(root) {
  root.traverse((o) => {
    if (!o.isMesh) return;
    const hasColors = !!o.geometry.attributes.color;
    const convert = (m) => {
      if (m && (m.map || hasColors)) {
        return new THREE.MeshBasicMaterial({
          map: m.map || null,
          color: m.map ? 0xffffff : (m.color ?? 0xffffff),
          vertexColors: hasColors,
          side: THREE.DoubleSide,
          transparent: false,
        });
      }
      const mat = m && m.isMaterial ? m : new THREE.MeshStandardMaterial({ color: 0xcccccc });
      mat.side = THREE.DoubleSide;
      return mat;
    };
    o.material = Array.isArray(o.material) ? o.material.map(convert) : convert(o.material);
    o.frustumCulled = false;
  });
}

/** Flatten every mesh in `root` into world-space triangles: Float32Array, 9 floats per triangle. */
export function extractTriangles(root) {
  root.updateMatrixWorld(true);
  const meshes = [];
  let count = 0;
  root.traverse((o) => {
    if (o.isMesh && o.geometry.attributes.position) {
      meshes.push(o);
      const g = o.geometry;
      count += Math.floor((g.index ? g.index.count : g.attributes.position.count) / 3);
    }
  });
  const out = new Float32Array(count * 9);
  const v = new THREE.Vector3();
  let w = 0;
  for (const m of meshes) {
    const pos = m.geometry.attributes.position;
    const idx = m.geometry.index;
    const n = Math.floor((idx ? idx.count : pos.count) / 3);
    const e = m.matrixWorld.elements;
    for (let t = 0; t < n; t++) {
      for (let k = 0; k < 3; k++) {
        const vi = idx ? idx.getX(t * 3 + k) : t * 3 + k;
        v.fromBufferAttribute(pos, vi);
        // matrixWorld * v (inlined)
        const x = v.x, y = v.y, z = v.z;
        out[w++] = e[0] * x + e[4] * y + e[8] * z + e[12];
        out[w++] = e[1] * x + e[5] * y + e[9] * z + e[13];
        out[w++] = e[2] * x + e[6] * y + e[10] * z + e[14];
      }
    }
  }
  return out;
}
