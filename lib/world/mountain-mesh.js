/* Turns the arrays of lib/world/mountains.js into three.js meshes: one per
 * massif, one per cave.
 *
 *   const { massifs, caves } = createMountainMeshes({ THREE, land });
 *
 * Massifs carry userData.noCull (they are the skyline). Caves do not: the
 * distance culler hides them, and nothing of them shows from outside but the
 * mouth. Nothing in here moves, so matrices are frozen.
 *
 * A cave is lit twice: `color` answers to the sun and sky like everything else
 * but is black a few metres in, and `glow` (what crystals and mushrooms throw
 * on the walls, baked by the generator) is added as emission. No real lights.
 */
export function createMountainMeshes({ THREE, land }) {
  const mesh = (m, mat, name) => {
    const g = new THREE.BufferGeometry();
    for (const k of ['position', 'normal', 'color']) g.setAttribute(k, new THREE.BufferAttribute(m[k], 3));
    if (m.glow) g.setAttribute('glow', new THREE.BufferAttribute(m.glow, 3));
    g.computeBoundingSphere();
    const o = new THREE.Mesh(g, mat); o.name = name; o.position.set(m.x, 0, m.z); o.updateMatrix(); o.matrixAutoUpdate = false;
    return o;
  };
  const rock = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95, metalness: 0 });
  const cave = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1, metalness: 0 });
  cave.defines.WC_CAVE_SELF_LIT = '';   /* lib/fx/cave-fx.js: its darkness is baked already */
  cave.onBeforeCompile = (s) => {
    s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nattribute vec3 glow;\nvarying vec3 vGlow;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvGlow = glow;');
    s.fragmentShader = s.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec3 vGlow;').replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance += vGlow;');
  };
  cave.customProgramCacheKey = () => 'wc-cave-glow';
  return {
    massifs: land.massifs.map((m, i) => { const o = mesh(m, rock, 'massif' + i); o.receiveShadow = true; o.userData.noCull = true; return o; }),
    caves: land.caves.map((c, i) => mesh(c, cave, 'cave' + i)),
  };
}
