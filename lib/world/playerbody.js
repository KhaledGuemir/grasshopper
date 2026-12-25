/* placeholder while the view model is tuned */
export function createPlayerBody(ctx) {
  const { THREE } = ctx;
  return { build() { return new THREE.Group(); }, pose() {} };
}
