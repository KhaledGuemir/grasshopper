/* World-matrix pass that skips what cannot be seen.
 *
 * three.js recomputes the local and world matrix of every object in the scene
 * on every render, hidden or not. In this game four objects out of five are
 * hidden by the distance culler at any moment, so that walk was the single
 * biggest CPU cost of a frame. This pass replaces it (scene.autoUpdate=false):
 * it descends only into visible objects, and frozen objects
 * (matrixAutoUpdate=false) cost two property reads.
 *
 *   const matrixPass = createMatrixPass({ THREE, scene });
 *   matrixPass.update();            // once per frame, before renderer.render
 *   matrixPass.freeze(object);      // object and its children never move again
 *
 * An object that was hidden gets correct matrices on the first pass after it
 * becomes visible again, before it is drawn. Code that needs the world matrix
 * of a hidden object must call object.updateWorldMatrix(true,true) itself
 * (getWorldPosition already does).
 */
export function createMatrixPass({ THREE, scene }) {
  const baseUpdate = THREE.Object3D.prototype.updateMatrixWorld;
  const cameraUpdate = THREE.Camera.prototype.updateMatrixWorld;
  let visited = 0;

  function walk(o, force) {
    visited++;
    const own = o.updateMatrixWorld;
    /* bones, audio listeners, custom objects... keep their own behaviour */
    if (own !== baseUpdate && own !== cameraUpdate) { o.updateMatrixWorld(force); return; }
    if (o.matrixAutoUpdate) o.updateMatrix();
    if (o.matrixWorldNeedsUpdate || force) {
      if (o.parent === null) o.matrixWorld.copy(o.matrix);
      else o.matrixWorld.multiplyMatrices(o.parent.matrixWorld, o.matrix);
      o.matrixWorldNeedsUpdate = false;
      force = true;
    }
    /* same as Camera.updateMatrixWorld, minus the walk over hidden view models */
    if (own === cameraUpdate) o.matrixWorldInverse.copy(o.matrixWorld).invert();
    const kids = o.children;
    for (let i = 0, n = kids.length; i < n; i++) {
      const k = kids[i];
      /* a hidden child that was skipped must be refreshed when it comes back */
      if (k.visible) { if (k._mpSkip) { k._mpSkip = false; walk(k, true); } else walk(k, force); }
      else k._mpSkip = true;
    }
  }

  function update() {
    visited = 0;
    scene.autoUpdate = false;
    if (scene.matrixAutoUpdate) scene.updateMatrix();
    let force = false;
    if (scene.matrixWorldNeedsUpdate) { scene.matrixWorld.copy(scene.matrix); scene.matrixWorldNeedsUpdate = false; force = true; }
    const kids = scene.children;
    for (let i = 0, n = kids.length; i < n; i++) {
      const k = kids[i];
      if (k.visible) { if (k._mpSkip) { k._mpSkip = false; walk(k, true); } else walk(k, force); }
      else k._mpSkip = true;
    }
    return visited;
  }

  /* Stop recomputing the matrices of an object that will not move again.
     Call after it has its final position/rotation/scale. deep=false freezes
     only the object itself and leaves its children live. */
  function freeze(o, deep) {
    o.updateMatrix();
    o.matrixAutoUpdate = false;
    o.matrixWorldNeedsUpdate = true;
    if (deep !== false) for (let i = 0; i < o.children.length; i++) freeze(o.children[i], true);
    return o;
  }
  /* undo freeze for an object that has to move after all */
  function thaw(o, deep) {
    o.matrixAutoUpdate = true;
    if (deep) for (let i = 0; i < o.children.length; i++) thaw(o.children[i], true);
    return o;
  }

  return { update, freeze, thaw, get visited() { return visited; } };
}
