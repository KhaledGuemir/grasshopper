/* Bake: collapse the static meshes of a model into a few draw calls.
 *
 * Every creature and building in this game is assembled from dozens of tiny
 * box/sphere meshes, each with its own geometry and material: one draw call,
 * one matrix update and one shadow-pass draw apiece. bake() merges every mesh
 * that never moves relative to its parent joint into a single vertex-coloured
 * geometry per joint, drawn with a material shared by every baked model.
 *
 *   const baker = createBaker({ THREE });
 *   baker.bake(root);                     // creature: joints come from root.userData
 *   baker.bake(root, { keep: [entity] }); // ...and from part references on the entity
 *   baker.bake(root, { freeze: true });   // static scenery: also stop matrix updates
 *   baker.dispose(root);                  // free the GPU buffers of a removed model
 *   baker.sweep(nowSeconds);              // free baked models that left the scene
 *
 * What stays untouched ("dynamic"):
 *   - any Object3D referenced, directly or nested in arrays/plain objects,
 *     from root.userData or from an object passed in opts.keep. These are the
 *     joints the animation code turns; each keeps its place in the hierarchy
 *     and gets its own merged mesh for the static parts hanging off it;
 *   - any mesh whose material is referenced the same way (a bull's glowing
 *     eyes), that has userData of its own, children, a custom depth material
 *     or render hooks, is hidden, textured, transparent or multi-material.
 * Everything else under the root is static: its transform is baked into the
 * merged geometry and the mesh (and any group left empty) is removed.
 *
 * The result renders the same: colours become vertex colours multiplied with a
 * white material that copies every other property of the original, so two
 * source materials share a draw call only when they differ in colour alone.
 * The same model always bakes to the same result, and bake() cannot reach the
 * world's seeded generator (three.js itself uses Math.random for object ids).
 */
export function createBaker({ THREE }) {
  const matCache = new Map();
  const fnIds = new WeakMap();
  let fnSeq = 1;
  const tracked = new Set();
  const uses = new Map(); /* geometry -> how many baked models hold it (some builders share one between individuals) */
  const stats = { roots: 0, meshesIn: 0, meshesOut: 0, disposed: 0, ms: 0 };
  const _m = new THREE.Matrix4();
  const _n = new THREE.Matrix3();
  const objProto = THREE.Object3D.prototype;
  const TEX_KEYS = ['map', 'alphaMap', 'aoMap', 'bumpMap', 'displacementMap', 'emissiveMap', 'envMap', 'lightMap',
    'metalnessMap', 'normalMap', 'roughnessMap', 'specularMap', 'gradientMap', 'clearcoatMap', 'matcap'];
  const NUM_KEYS = ['side', 'opacity', 'alphaTest', 'blending', 'depthFunc', 'roughness', 'metalness', 'emissiveIntensity',
    'shininess', 'reflectivity', 'refractionRatio', 'envMapIntensity', 'polygonOffsetFactor', 'polygonOffsetUnits',
    'shadowSide', 'wireframeLinewidth', 'aoMapIntensity', 'lightMapIntensity', 'combine'];
  const BOOL_KEYS = ['transparent', 'depthTest', 'depthWrite', 'colorWrite', 'flatShading', 'fog', 'toneMapped', 'visible',
    'polygonOffset', 'dithering', 'premultipliedAlpha', 'wireframe', 'stencilWrite', 'clipShadows', 'alphaToCoverage'];

  function fnId(f) {
    let id = fnIds.get(f);
    if (!id) { id = fnSeq++; fnIds.set(f, id); }
    return id;
  }

  /* a string that is equal for two materials exactly when they may share a
     draw call once colour has moved into the vertices; null = do not merge */
  function matKey(m) {
    if (!m || Array.isArray(m) || !m.isMaterial) return null;
    if (!(m.isMeshStandardMaterial || m.isMeshLambertMaterial || m.isMeshPhongMaterial || m.isMeshBasicMaterial)) return null;
    if (m.isMeshPhysicalMaterial || m.vertexColors || m.transparent || !m.color) return null;
    if (m.clippingPlanes && m.clippingPlanes.length) return null;
    if (m.skinning || m.morphTargets || m.morphNormals) return null;
    for (let i = 0; i < TEX_KEYS.length; i++) if (m[TEX_KEYS[i]]) return null;
    let k = m.type;
    for (let i = 0; i < NUM_KEYS.length; i++) { const v = m[NUM_KEYS[i]]; k += '|' + (v === undefined ? '' : v); }
    k += '|';
    for (let i = 0; i < BOOL_KEYS.length; i++) k += m[BOOL_KEYS[i]] ? '1' : '0';
    k += '|' + (m.emissive ? m.emissive.getHex() : '') + '|' + (m.specular ? m.specular.getHex() : '');
    if (m.onBeforeCompile !== THREE.Material.prototype.onBeforeCompile) k += '|obc' + fnId(m.onBeforeCompile);
    if (m.customProgramCacheKey !== THREE.Material.prototype.customProgramCacheKey) k += '|cpk' + fnId(m.customProgramCacheKey);
    if (m.defines) { try { k += '|d' + JSON.stringify(m.defines); } catch (_) { return null; } }
    if (m.userData) { let has = false; for (const _k in m.userData) { has = true; break; } if (has) { try { k += '|u' + JSON.stringify(m.userData); } catch (_) { return null; } } }
    return k;
  }

  function sharedMaterial(key, src) {
    let sm = matCache.get(key);
    if (sm) return sm;
    sm = src.clone();
    sm.vertexColors = true;
    sm.color.setRGB(1, 1, 1);
    sm.name = 'baked';
    if (src.onBeforeCompile !== THREE.Material.prototype.onBeforeCompile) sm.onBeforeCompile = src.onBeforeCompile;
    if (src.customProgramCacheKey !== THREE.Material.prototype.customProgramCacheKey) sm.customProgramCacheKey = src.customProgramCacheKey;
    matCache.set(key, sm);
    return sm;
  }

  function isUnder(o, root) {
    for (let p = o.parent; p; p = p.parent) if (p === root) return true;
    return false;
  }

  /* find Object3D / Material references in plain data hanging off v */
  function collectRefs(v, root, nodes, mats, depth, seen) {
    if (!v || typeof v !== 'object') return;
    if (v.isObject3D) { if (v !== root && isUnder(v, root)) nodes.add(v); return; }
    if (v.isMaterial) { mats.add(v); return; }
    if (depth <= 0 || seen.has(v)) return;
    if (v.isBufferGeometry || v.isTexture || v.isColor || v.isVector3 || ArrayBuffer.isView(v)) return;
    seen.add(v);
    if (Array.isArray(v)) {
      const n = Math.min(v.length, 256);
      for (let i = 0; i < n; i++) collectRefs(v[i], root, nodes, mats, depth - 1, seen);
      return;
    }
    const proto = Object.getPrototypeOf(v);
    if (proto !== Object.prototype && proto !== null) return; /* class instances: not ours to walk */
    for (const k in v) collectRefs(v[k], root, nodes, mats, depth - 1, seen);
  }

  function mergeable(o, dynMats) {
    if (!o.isMesh || o.isInstancedMesh || o.isSkinnedMesh || o._baked) return false;
    if (!o.visible || o.children.length) return false;
    const g = o.geometry;
    if (!g || !g.isBufferGeometry || !g.attributes.position || g.attributes.position.isInterleavedBufferAttribute) return false;
    if (g.attributes.position.itemSize !== 3) return false;
    if (g.attributes.normal && (g.attributes.normal.isInterleavedBufferAttribute || g.attributes.normal.itemSize !== 3)) return false;
    if (g.morphAttributes && (g.morphAttributes.position || g.morphAttributes.normal)) return false;
    if (g.drawRange.start !== 0 || g.drawRange.count !== Infinity) return false;
    if (Array.isArray(o.material) || dynMats.has(o.material)) return false;
    if (o.customDepthMaterial || o.customDistanceMaterial) return false;
    if (o.onBeforeRender !== objProto.onBeforeRender || o.onAfterRender !== objProto.onAfterRender) return false;
    for (const _k in o.userData) return false;
    return true;
  }

  function buildMerged(items, key, src, seeded) {
    let nv = 0, ni = 0;
    for (let i = 0; i < items.length; i++) {
      const g = items[i].mesh.geometry;
      nv += g.attributes.position.count;
      ni += g.index ? g.index.count : g.attributes.position.count;
    }
    const pos = new Float32Array(nv * 3), nor = new Float32Array(nv * 3), col = new Float32Array(nv * 3);
    /* Static scenery only: each part's own place, folded into 0..1 the way the
       night shader does it from modelMatrix (lib/fx/sky.js), so the windows of
       a merged street still light up one by one. */
    const org = seeded ? new Float32Array(nv) : null;
    const idx = nv > 65535 ? new Uint32Array(ni) : new Uint16Array(ni);
    let vo = 0, io = 0;
    for (let i = 0; i < items.length; i++) {
      const it = items[i], g = it.mesh.geometry, e = it.matrix.elements;
      const p = g.attributes.position.array, na = g.attributes.normal ? g.attributes.normal.array : null;
      const n = g.attributes.position.count, c = it.mesh.material.color;
      _n.getNormalMatrix(it.matrix);
      const ne = _n.elements;
      for (let v = 0, s = 0, d = vo * 3; v < n; v++, s += 3, d += 3) {
        const x = p[s], y = p[s + 1], z = p[s + 2];
        pos[d] = e[0] * x + e[4] * y + e[8] * z + e[12];
        pos[d + 1] = e[1] * x + e[5] * y + e[9] * z + e[13];
        pos[d + 2] = e[2] * x + e[6] * y + e[10] * z + e[14];
        if (na) {
          const a = na[s], b = na[s + 1], q = na[s + 2];
          const nx = ne[0] * a + ne[3] * b + ne[6] * q, ny = ne[1] * a + ne[4] * b + ne[7] * q, nz = ne[2] * a + ne[5] * b + ne[8] * q;
          const l = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1;
          nor[d] = nx / l; nor[d + 1] = ny / l; nor[d + 2] = nz / l;
        }
        col[d] = c.r; col[d + 1] = c.g; col[d + 2] = c.b;
      }
      /* a mirrored transform turns triangles inside out: restore the winding */
      if (org) { const s0 = e[12] * 0.731 + e[13] * 0.397 + e[14] * 0.519; org.fill(s0 - Math.floor(s0), vo, vo + n); }
      const flip = it.matrix.determinant() < 0;
      if (g.index) {
        const ia = g.index.array, m = g.index.count;
        if (flip) for (let k = 0; k + 2 < m; k += 3) { idx[io++] = ia[k] + vo; idx[io++] = ia[k + 2] + vo; idx[io++] = ia[k + 1] + vo; }
        else for (let k = 0; k < m; k++) idx[io++] = ia[k] + vo;
      } else if (flip) for (let k = 0; k + 2 < n; k += 3) { idx[io++] = k + vo; idx[io++] = k + 2 + vo; idx[io++] = k + 1 + vo; }
      else for (let k = 0; k < n; k++) idx[io++] = k + vo;
      vo += n;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
    if (org) geo.setAttribute('wcOrigin', new THREE.BufferAttribute(org, 1));
    geo.setIndex(new THREE.BufferAttribute(io === ni ? idx : idx.subarray(0, io), 1));
    geo.computeBoundingSphere();
    const first = items[0].mesh;
    const mesh = new THREE.Mesh(geo, sharedMaterial(key, src));
    mesh.name = 'baked';
    mesh._baked = true;
    mesh.castShadow = first.castShadow;
    mesh.receiveShadow = first.receiveShadow;
    mesh.renderOrder = first.renderOrder;
    mesh.frustumCulled = first.frustumCulled;
    mesh.layers.mask = first.layers.mask;
    /* sits at its joint's origin for good */
    mesh.matrixAutoUpdate = false;
    mesh.matrixWorldNeedsUpdate = true;
    return mesh;
  }

  /* gather the static meshes that hang off joint D, through static groups */
  function gather(node, chain, dyn, dynMats, buckets, joints, groups) {
    const kids = node.children;
    for (let i = 0; i < kids.length; i++) {
      const c = kids[i];
      if (dyn.has(c)) { joints.push(c); continue; }
      if (c._baked) continue;
      if (c.matrixAutoUpdate) c.updateMatrix();
      if (mergeable(c, dynMats)) {
        const mk = matKey(c.material);
        if (mk !== null) {
          const key = mk + '#' + (c.castShadow ? 1 : 0) + (c.receiveShadow ? 1 : 0) + (c.frustumCulled ? 1 : 0) + '.' + c.renderOrder + '.' + c.layers.mask;
          let b = buckets.get(key);
          if (!b) { b = { mk, src: c.material, items: [] }; buckets.set(key, b); }
          b.items.push({ mesh: c, matrix: chain ? new THREE.Matrix4().multiplyMatrices(chain, c.matrix) : c.matrix.clone() });
          continue;
        }
      }
      /* a static group (or an unmergeable mesh with children): look inside,
         unless it is hidden - somebody toggles that, so leave it whole */
      if (c.children.length && c.visible) {
        const m = chain ? new THREE.Matrix4().multiplyMatrices(chain, c.matrix) : c.matrix.clone();
        if (!c.isMesh) groups.push(c);
        gather(c, m, dyn, dynMats, buckets, joints, groups);
      }
    }
  }

  /* An InstancedMesh is culled by the bounding sphere of one instance, which
     is why the game turns culling off for them. For one that will never move
     again, wrap all its instances in a sphere so it can leave the frustum
     (and the shadow pass) like anything else. The geometry's buffers are
     shared with the original; only the bounds are its own. */
  const _box = new THREE.Box3(), _ibox = new THREE.Box3(), _sphere = new THREE.Sphere();
  function boundInstanced(im) {
    const g = im.geometry;
    if (!g || !g.attributes.position || !im.count) return;
    if (g.boundingBox === null) g.computeBoundingBox();
    _box.makeEmpty();
    for (let i = 0; i < im.count; i++) {
      im.getMatrixAt(i, _m);
      _ibox.copy(g.boundingBox).applyMatrix4(_m);
      _box.union(_ibox);
    }
    if (_box.isEmpty()) return;
    const g2 = new THREE.BufferGeometry();
    g2.index = g.index;
    for (const k in g.attributes) g2.attributes[k] = g.attributes[k];
    g2.groups = g.groups;
    g2.boundingBox = _box.clone();
    g2.boundingSphere = _box.getBoundingSphere(new THREE.Sphere());
    im.geometry = g2;
    im.frustumCulled = true;
    /* three.js ray-tests an instance with geometry.boundingSphere, which now
       spans them all: test the ray against that sphere once, then hand the
       original geometry to the per-instance test */
    const own = im.raycast;
    im.raycast = function (raycaster, hits) {
      const whole = this.geometry;
      if (whole.boundingSphere && !raycaster.ray.intersectsSphere(_sphere.copy(whole.boundingSphere).applyMatrix4(this.matrixWorld))) return;
      if (g.boundingSphere === null) g.computeBoundingSphere();
      this.geometry = g;
      try { own.call(this, raycaster, hits); } finally { this.geometry = whole; }
    };
  }

  function freezeStatic(o, dyn) {
    if (o.matrixAutoUpdate) { o.updateMatrix(); o.matrixAutoUpdate = false; o.matrixWorldNeedsUpdate = true; }
    if (o.isInstancedMesh && !o.frustumCulled && !o._bounded) { o._bounded = true; boundInstanced(o); }
    for (let i = 0; i < o.children.length; i++) { const c = o.children[i]; if (!dyn.has(c)) freezeStatic(c, dyn); }
  }

  function bake(root, opts) {
    if (!root || !root.isObject3D || root._bakedRoot) return root;
    const t0 = typeof performance !== 'undefined' ? performance.now() : 0;
    root._bakedRoot = true;
    const dyn = new Set(), dynMats = new Set(), seen = new Set();
    collectRefs(root.userData, root, dyn, dynMats, 6, seen);
    if (opts && opts.keep) for (let i = 0; i < opts.keep.length; i++) collectRefs(opts.keep[i], root, dyn, dynMats, 3, seen);
    const joints = [root];
    let made = 0, eaten = 0;
    for (let j = 0; j < joints.length; j++) {
      const D = joints[j];
      /* a dynamic mesh is drawn as it is; only groups collect merged parts */
      const buckets = new Map(), groups = [];
      gather(D, null, dyn, dynMats, buckets, joints, groups);
      buckets.forEach(b => {
        /* 16-bit indices everywhere: split a bucket that outgrows them */
        let from = 0, verts = 0;
        for (let i = 0; i <= b.items.length; i++) {
          const n = i < b.items.length ? b.items[i].mesh.geometry.attributes.position.count : 0;
          if (i === b.items.length || (verts + n > 65535 && i > from)) {
            D.add(buildMerged(from === 0 && i === b.items.length ? b.items : b.items.slice(from, i), b.mk, b.src, !!(opts && opts.freeze)));
            made++; from = i; verts = 0;
          }
          verts += n;
        }
        for (let i = 0; i < b.items.length; i++) {
          const m = b.items[i].mesh;
          if (m.parent) m.parent.remove(m);
          if (!uses.has(m.geometry)) m.geometry.dispose();
        }
        eaten += b.items.length;
      });
      /* groups that held nothing but merged meshes are now empty: drop them */
      for (let i = groups.length - 1; i >= 0; i--) {
        const g = groups[i];
        if (!g.children.length && g.parent && (g.type === 'Group' || g.type === 'Object3D')) g.parent.remove(g);
      }
    }
    if (opts && opts.freeze) freezeStatic(root, dyn);
    /* scenery is never removed, so only models that can die are swept */
    if (!opts || (opts.track !== false && !opts.freeze)) {
      tracked.add(root);
      const own = root._bakeGeos = [];
      root.traverse(o => { if (o.geometry && !o.isInstancedMesh && own.indexOf(o.geometry) < 0) { own.push(o.geometry); uses.set(o.geometry, (uses.get(o.geometry) || 0) + 1); } });
    }
    stats.roots++; stats.meshesIn += eaten; stats.meshesOut += made;
    if (t0) stats.ms += performance.now() - t0;
    return root;
  }

  /* Free the geometries of a baked model that is gone for good, except those
     another living model still draws with. Does nothing for a model that was
     never baked. Safe to call on something that comes back: three.js
     re-uploads a disposed geometry. */
  function dispose(root) {
    if (!root || !root._bakeGeos) return;
    tracked.delete(root);
    const own = root._bakeGeos;
    root._bakeGeos = null;
    for (let i = 0; i < own.length; i++) {
      const left = uses.get(own[i]) - 1;
      if (left > 0) { uses.set(own[i], left); continue; }
      uses.delete(own[i]);
      own[i].dispose(); stats.disposed++;
    }
  }

  /* Baked models that left the scene graph (died, despawned, eaten) are found
     here instead of at every scene.remove() call site. A model must stay
     detached for `grace` seconds first: lifting re-parents it for a moment. */
  let sweepIt = null;
  function sweep(now, grace, budget) {
    grace = grace == null ? 6 : grace;
    let n = budget || 80;
    if (!sweepIt) sweepIt = tracked.values();
    while (n-- > 0) {
      const r = sweepIt.next();
      if (r.done) { sweepIt = null; break; }
      const root = r.value;
      let top = root;
      while (top.parent) top = top.parent;
      if (top.isScene) { root._bakeGone = 0; continue; }
      if (!root._bakeGone) root._bakeGone = now;
      else if (now - root._bakeGone > grace) dispose(root);
    }
  }

  return { bake, dispose, sweep, matKey, boundInstanced, stats, get tracked() { return tracked.size; }, get materials() { return matCache.size; } };
}
