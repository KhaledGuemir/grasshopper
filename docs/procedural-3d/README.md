# Mathematical 3D in Wildcloud: feasibility report

Date 2026-12-25. Source read at integration commit `cf61140`. No production file was changed.

**How claims are marked.** VERIFIED: I ran it or read it in source. DOCUMENTED: from a published page, listed in Appendix D (all accessed 2026-12-25). ESTIMATED: my judgement, not measured.

## Summary

**The game already has no imported 3D assets** (VERIFIED). There are no model files, no texture files and no loaders: every object is code. So "replace imported assets with mathematics" is already done. The useful question is which mathematical techniques beat the way the game builds things today, which is assembling boxes, cylinders, cones and spheres.

**Answer: use mathematics to generate meshes, and let the GPU draw ordinary triangles.** Keep raymarching for a few special effects.

1. **Terrain with height is the largest visual gain available, and it is cheap to draw.** Hills and mountains around the player added 0.2 to 0.3 ms per frame in the test (45 draw calls, about 5 MB). The cost is in gameplay code, because the game assumes the ground is at height 0 in many places.
2. **Bake SDF shapes into meshes; do not raymarch them as props.** 1,000 boulders took 1.9 to 2.1 ms as baked meshes and 21 to 24 ms as raymarched objects (medians). They look nearly the same.
3. **Raymarched objects can live among normal meshes.** Depth, light, shadow and fog were all correct in the game's exact renderer. It is safe for one to three hero effects, such as a portal or a magic blob.
4. **Do not raymarch the world.** A demoscene-style landscape took 39 to 55 ms per frame at 1080p on an M4 Pro. 60 fps allows 16.7 ms for everything.
5. **Stay on three r128 and WebGL2 for this work.** Nothing recommended here needs a new version, WebGPU or a new dependency.

Start with mountains (stage 1 of the roadmap). They already block the player, so they can become real terrain shapes with no change to gameplay, collision or multiplayer.

![Terrain, grown trees and baked boulders seen through the game's camera](shots/world-hill.png)

## 1. Existing project architecture assessment

| Area | What is there | Status |
|---|---|---|
| Shell | Next.js 16.4.6, React 19, plain JavaScript. The game is one closure in `lib/game.js` (about 10,200 lines) plus modules in `lib/fx`, `lib/world`, `lib/net` | VERIFIED |
| three.js | 0.128.0, pinned because multiplayer peers must generate the same world | VERIFIED |
| Renderer | `WebGLRenderer` on WebGL2, logarithmic depth buffer, `PCFShadowMap`, one sun with a 1024 shadow map, one hemisphere light, fog 60 to 380 m, field of view 70, far plane 2,800 m | VERIFIED |
| Shaders | Since the rendering merge: sky dome, GPU water, foliage wind, rain, and a bloom and grading chain with three quality tiers (`lib/fx/post.js`) | VERIFIED |
| Models | `box()`, `cyl()`, `sph()`, `cone()` with flat-shaded `std()` materials. Repeated props already use `InstancedMesh` through `instanced()` | VERIFIED |
| Textures | Painted on canvases in code | VERIFIED |
| Ground | Flat `CircleGeometry` discs: the home island and three biome islands. `buildMountains()` places 8-sided cones | VERIFIED |
| Collision | 2D only. `pushOut()` tests every entry of `solids` (circles and turned boxes). The performance branch adds a grid for this (`lib/world/solidgrid.js`) | VERIFIED |
| Height | `P.baseY` (tower floor), `P.jy` (jump) and `P.seaY` (swimming). No ground height | VERIFIED |
| Randomness | `rand = mulberry32(worldSeed)`; peers compare `worldChecksum(solids, chests, HOMES)` | VERIFIED |

**Bottlenecks.** The limit is draw calls and CPU work, not triangles. The baseline at spawn was 951 draw calls, 812,000 triangles and 7,275 geometries. The start menu reaches about 9,400 draw calls at about 42 fps (both figures come from the project notes; I did not repeat them). My own test agrees with the pattern: 1,000 trees as separate parts cost 2,460 draw calls and about 3 ms of CPU, and the same trees as one instanced mesh cost 2 calls and 0.01 to 0.02 ms (VERIFIED). The performance branch is already fixing this for creatures.

**Already done or in progress, so not recommended here:** sky, water, wind, bloom, quality tiers, insects, animal motion, particles, spring camera, creature baking, ground surface shader, grass, better trees and field stones, player body, snapshot interpolation.

**What could still gain from mathematics:** land shape, mountains, caves, boulders and cliffs, tree skeletons, dungeon layouts, and a few magical effects.

## 2. Feasibility of each technique

| Technique | Works in r128 | Custom GLSL | Works with WebGPU later | Verdict |
|---|---|---|---|---|
| Signed distance fields (SDF) | Yes | Only if raymarched | Baked meshes: yes. Shaders: must be rewritten | **Use, to generate meshes and as colliders** |
| Raymarching | Yes | Yes | Must be rewritten | **Few small effects only** |
| Procedural geometry | Yes | No | Yes, unchanged | **Use, main tool** |
| Fractals | Yes | No, if they build meshes | Yes, unchanged | **Use for trees and ridges** |
| Procedural terrain | Yes | No | Yes, unchanged | **Use, biggest gain** |
| GLSL shaders | Yes, already in use | Yes | Must be rewritten | **Continue as now** |
| Demoscene size-coding | Yes | Yes | Not relevant | **Borrow ideas, not the goal** |

### 2.1 Signed distance fields
- **How it works.** A function returns the distance from any point to the nearest surface. Shapes blend and carve with simple arithmetic, which primitives cannot do.
- **In three.js.** Two routes. *Bake*: sample the function on a grid, extract triangles once (surface nets), draw a normal mesh. *Raymarch*: evaluate it per pixel in a box-shaped "impostor".
- **CPU and memory when baked.** In Chrome, a 668-triangle boulder takes 1.3 to 1.9 ms and 13 KB. A 6,148-triangle one takes 11 to 15 ms and 113 KB. A 70 m cave takes 16 to 18 ms at 1 m detail and 114 to 118 ms at 0.5 m (VERIFIED, ranges of minimum to median). The larger ones belong in a Worker, where they ran at the same speed.
- **Collision.** Very good. The function that makes the shape also says how deep a player is inside it.
- **Limits.** Fine detail needs a fine grid, and sharp edges get rounded.
- **Do not use** `examples/jsm/objects/MarchingCubes.js` from r128. It is an `ImmediateRenderObject` meant for animated metaballs, and its own comments call a size of 32 "pushing it" (VERIFIED in source). The 7 KB surface-nets file in the harness replaces it.

### 2.2 Raymarching
- **How it works.** Each pixel steps along its view ray by the distance the SDF returns, until it hits something.
- **Can it coexist with normal meshes? Yes** (VERIFIED). The shader must do four things:
  1. Write the same logarithmic depth as three: `gl_FragDepthEXT = log2(1.0 + clip.w) * logDepthBufFC * 0.5`.
  2. Use three's own light and shadow uniforms (`lights: true`).
  3. Compute fog from the hit point, not from the box.
  4. Supply a `customDepthMaterial` so the shadow has the right shape.
- **Evidence.**
  - Depth: with a raymarched slab against a plane, there were no wrong pixels at 2 mm separation or more, out to 280 m. A normal mesh gave the same result. Two deliberately wrong depth formulas were caught.
  - Colour: a raymarched sphere and a mesh sphere differed by at most 1 step in 255 at 25 points between 30 and 340 m.
  - It rendered correctly through `EffectComposer` and through the game's own `lib/fx/post.js` at tier 2.
  - Without the depth line the object is cut off by the ground: `shots/mixed-nodepth.png`.
- **Flaws found.**
  - Edges are jagged. MSAA only smooths triangle edges, so tier 2 does not help.
  - A shape does not always shadow itself: in the SDF tree the foliage leaves the trunk lit (compare `compare-tree-sdf-100.png` with `compare-tree-assembly-100.png`).
  - Small pinholes appear at the silhouettes of noisy shapes.
  - Overlapping impostors are expensive, because hidden ones are still fully computed. three's documentation says writing depth in the shader disables the early test (DOCUMENTED). The game already pays this on every material, because of the logarithmic depth buffer.
- **Collision.** None on the GPU. The function must be repeated in JavaScript.

### 2.3 Procedural geometry
- **How it works.** Code writes vertex positions, normals and colours into a `BufferGeometry`.
- **Cost.** A 2,544-triangle branching tree takes 0.16 to 0.19 ms and 155 KB. A 3,072-triangle parametric surface takes 0.2 ms and 76 KB (VERIFIED, Chrome).
- **Collision.** The same 2D circles and boxes as now.
- **Limits.** Each kind of object needs its own generator, and someone has to tune it by eye.

### 2.4 Fractal geometry
- **How it works.** A rule applied to its own output. Two forms help here: branching (trees, roots, coral, lightning) and layered noise (ridges, coastlines).
- **Cost.** As in 2.3 for trees and 2.5 for ridges. It runs once, so depth is limited by triangles: depth 4 gives 844, depth 6 gives 5,232.
- **Limits.** Mandelbulb-type fractals need raymarching with many steps, have no useful collision, and do not fit the art style.

### 2.5 Procedural terrain
- **How it works.** `heightAt(x, z)` adds several layers of noise. The mesh samples it, and gameplay asks the same function, so what you see is what you stand on.
- **In three.js.** 64 m chunks with fewer triangles further away, vertex colours, and a "skirt" that hides cracks between detail levels.
- **Cost** (VERIFIED). The view needed 134 chunks and about 5 MB. Building all of them took 9 to 12 ms in total. While moving 244 m at car speed (27 m/s), 124 chunks were built with no late frame after start-up; the slowest chunk took 1.4 ms and typical ones under 0.1 ms.
- **Gameplay cost.** `heightAt` takes 0.11 to 0.14 µs in Chrome and 0.34 to 0.38 µs in Firefox. Reading a stored 2 m grid takes about 0.01 µs, and one grid per island is 2.6 MB.
- **Limits.** One height per point, so no caves or overhangs. Faint dotted lines are still visible along some distant chunk edges (`shots/world-far.png`); this must be fixed before release.

### 2.6 GLSL shaders
- **How it works.** `onBeforeCompile` patches a standard material and keeps its lighting; `ShaderMaterial` replaces it entirely. The game already uses both.
- **Best next uses.** Rock strata, moss on upward faces and snow by slope, all from world position. These need no textures and almost no memory.
- **Limits.** `ShaderMaterial` and `onBeforeCompile` are not supported by `WebGPURenderer` (DOCUMENTED), so each shader adds to a future port.

### 2.7 Demoscene size-coding
- **How it works.** Tiny programs store rules instead of data, usually raymarched full-screen.
- **Relevance.** Download size is not the problem. The game source is 146 KB compressed before minification, and three.js is 149 KB (VERIFIED). All the generators in the harness together are under 9 KB compressed. The useful lesson, "store the rule and the seed", is what the game already does. Code golf would make `lib/game.js` harder to maintain for no visible gain.

## 3. Recommended techniques for this game

Ranked by value for this game. The scores are judgement (ESTIMATED), informed by the measurements.

| Rank | Application | Technique | Visual gain | Run-time cost | Difficulty |
|---|---|---|---|---|---|
| 1 | Mountains with real ridges | Heightfield mesh, still blocked by today's circles | High | Very low | Low |
| 2 | Boulders, cliffs, arches | SDF baked to instanced meshes | High | Very low | Low |
| 3 | Rolling hills you can walk on | Heightfield plus `groundY()` | Very high | Low | **High** (gameplay) |
| 4 | Caves | SDF baked to a mesh, same SDF as collider | High | Low | Medium to high |
| 5 | Dungeons and ruins | Seeded room graph built from existing boxes and `solids` | Medium | Low | Medium |
| 6 | Tree skeletons | Recursive branching, instanced | Medium | Low | Low |
| 7 | Rock, moss and snow surfaces | `onBeforeCompile` by world position | Medium | Very low | Low |
| 8 | Portal, spirit or slime | One bounded SDF impostor | Medium, memorable | Medium | Medium |
| 9 | Destructible rocks | Re-bake a small SDF block after a hit | Medium | Medium | High |
| 10 | Buildings | Rule-based facades from boxes | Medium | Low if instanced | Medium |
| 11 | Volumetric clouds or fire | Small, low-resolution raymarch | Medium | High | High |

Water, sky, wind and particles are not listed because they are built or in progress. Ranks 2 and 6 overlap with the ground dressing branch, which owns `buildMountains`, trees and stones today. Offer it the generators instead of starting a competing change.

### The same object drawn three ways

1280×800, 4× MSAA, shadows on. Times are ms per whole frame including ground and shadow pass, shown as **lowest to highest (range of the two run medians)** over two runs of 15 samples. An almost empty frame costs about 0.3 to 0.5 ms.

| Tree | Draw calls at 1,000 | 1 copy | 100 copies | 1,000 copies |
|---|---|---|---|---|
| Separate primitive meshes | 2,460 | 0.45–1.31 (0.67–0.81) | 0.81–1.35 (0.95–1.09) | 3.41–4.76 (3.87–4.04) |
| One merged mesh each | 834 | 0.50–0.76 (0.63–0.67) | 0.64–1.20 (0.83–0.96) | 1.10–1.74 (1.47–1.49) |
| Instanced, 3 parts (as the game does) | 4 | 0.44–0.83 (0.56–0.64) | 0.64–1.57 (0.95–1.00) | 0.99–1.45 (1.23–1.25) |
| Instanced, merged | 2 | 0.46–1.19 (0.56–0.60) | 0.69–1.61 (0.95–1.03) | 0.84–1.70 (1.20–1.25) |
| **Raymarched SDF** | 2 | 0.46–0.92 (0.62–0.77) | 2.89–4.01 (3.27–3.39) | **4.68–7.65 (6.18–6.30)** |

| Boulder (all instanced) | Triangles each | 1 copy | 100 copies | 1,000 copies |
|---|---|---|---|---|
| Icosahedron, close to today's look | 20 | 0.45–2.08 (0.68–1.35) | 0.52–0.98 (0.69–0.81) | 0.58–1.27 (0.80–0.86) |
| **SDF baked, coarse** | 668 | 0.44–0.85 (0.62–0.77) | 0.64–1.48 (1.14–1.21) | **1.22–2.32 (1.91–2.08)** |
| SDF baked, fine | 6,148 | 0.52–0.84 (0.63–0.71) | 1.58–2.32 (1.83–1.95) | 3.32–16.20 (5.41–6.57) |
| **Raymarched SDF** | 12 (a box) | 0.73–1.05 (0.85–0.99) | 6.18–9.22 (7.64–7.98) | **16.09–29.22 (20.67–23.75)** |

What this shows:
- For one object, all methods are too close to tell apart.
- The game's existing instancing is already right. Merging the three tree parts gives no measurable gain.
- Raymarched copies use slightly less memory (2 KB against 15 KB of geometry), which does not matter.

## 4. Techniques to avoid and why

| Avoid | Why |
|---|---|
| Full-screen raymarched worlds | 39 to 55 ms at 1080p, 65 to 80 ms with soft shadows (VERIFIED). The game would also need a second JavaScript copy of the world for collision |
| Raymarched trees, rocks or animals | 5 to 11 times slower than instanced meshes at 1,000 copies (VERIFIED), with jagged edges |
| WebGPU now | See below |
| The `renderers/webgpu` folder in r128 | An early experiment that depends on a `glslang` compiler (VERIFIED in source). Not the renderer that three ships today |
| Upgrading three as part of this work | 60 releases of changes. Default colour handling, light units and default segment counts all changed (DOCUMENTED), so every colour and light would need re-tuning. It is a separate project |
| Heights or collision computed on the GPU | GLSL leaves the precision of `sin`, `cos` and similar undefined (DOCUMENTED), so players could disagree. Reading results back also stalls the frame |
| `Math.sin`, `cos`, `exp`, `atan2` or `hypot` inside noise | These gave different bits in Chrome, Firefox and WebKit (VERIFIED, section 7) |
| A voxel world like Minecraft | It replaces ground, collision, AI and saving. That is a rewrite |
| A physics engine for terrain | One height function plus slope rules is enough for the current movement |

**WebGL2 or WebGPU?** WebGL2 reaches 97.3% of users and WebGPU 88.5%. three's own manual still calls `WebGPURenderer` experimental and recommends `WebGLRenderer` for pure WebGL2 applications. The new renderer does not support `ShaderMaterial`, `onBeforeCompile` or `EffectComposer` (all DOCUMENTED), so sky, water, wind, rain, ground and post-processing would all need rewriting. Its real benefit, GPU compute, is not needed at 0.1 ms per chunk. Reconsider it if the game ever needs very large simulated crowds or fluids. Meshes generated on the CPU carry over unchanged, which is another reason to prefer them.

## 5. Recommended hybrid rendering architecture

```
world seed
  └─ generators, plain JavaScript, no three.js ── main thread or Worker
       heightAt(x,z)      cave.field(x,y,z)      rock and tree generators
          │                     │                        │
          ├── typed arrays ─────┴────────────────────────┤
          ▼                                              ▼
   GAMEPLAY                                       RENDERING (WebGL2, r128)
   groundY(), slope, cave.push(),                 1. chunks, instanced props, creatures
   spawn height, camera, gun ray                  2. zero to three SDF impostors, same pass
                                                  3. existing gfx.render(): bloom and grade
```

Rules:
1. **One source of truth.** The function that shapes the mesh also answers gameplay questions.
2. **Generators know nothing about three.js.** They then run in Workers and in tests.
3. **Draw triangles by default.** An SDF is raymarched only if it must change shape every frame.
4. **Impostors go in the normal scene pass.** No extra full-screen pass is needed, so quality tiers and bloom keep working.
5. **Limit impostors:** at most three visible, 48 to 64 steps, hidden beyond about 60 m, and replaced by a baked mesh at tier 0. These limits are ESTIMATED.

### Three pieces of code that matter

**Ground height.** It starts as zero, so adding it changes nothing until relief is switched on.

```js
/* lib/world/ground-height.js */
export function createGroundHeight({ terrain, mask }) {
  // mask(x,z) is 0 on cities, farms, roads, lakes, rivers, bridges and shores; 1 in open country
  return (x, z) => { const m = mask(x, z); return m > 0 ? terrain.heightAt(x, z) * m : 0; };
}
```

**A chunk as an ordinary mesh.** `buildChunk` returns typed arrays and is in the harness.

```js
const r = buildChunk(terrain, cx, cz, 64, res, { skirt: 4 });
const g = new THREE.BufferGeometry();
g.setAttribute('position', new THREE.BufferAttribute(r.position, 3));
g.setAttribute('normal',   new THREE.BufferAttribute(r.normal, 3));
g.setAttribute('color',    new THREE.BufferAttribute(r.color, 3));
const m = new THREE.Mesh(g, landMaterial);   // MeshStandardMaterial({ vertexColors: true })
m.receiveShadow = true;
m.matrixAutoUpdate = false;
m.userData.noCull = true;                    // the streamer decides visibility, not cullPass()
```

**The depth line** that lets a raymarched object mix with meshes:

```glsl
vec4 clip = projectionMatrix * viewMatrix * vec4(hitWorld, 1.0);
gl_FragDepthEXT = isOrthographic ? clip.z / clip.w * 0.5 + 0.5          // shadow camera
                                 : log2(1.0 + clip.w) * logDepthBufFC * 0.5;  // game camera
```

### What changes in gameplay

Function names are from `lib/game.js` at `cf61140`.

**Terrain with height**

| System | Real functions | Change |
|---|---|---|
| Player | movement block in `update()`, `updateCamera()`, `updateThirdPersonCamera()` | Eye and feet become `groundY + P.baseY + P.jy + P.seaY`. Store ground height in a **new** field such as `P.gy` |
| **Tower check** | `towerClamp()` and 14 lines that test `P.baseY > 0.2` (for example in `gunRay`, `targetFruit`, `targetMeat`, `targetChest`, `targetHopper`) | These mean "is upstairs in a tower". If ground height were put in `P.baseY`, shooting, eating and opening chests would stop on any hill, and `towerClamp()` would reset the player to 0. Keep them separate, or test `P.tower >= 0` |
| Slopes | `pushOut()` and its callers | After a move, compare heights. If the slope is steeper than about 45°, undo the uphill part |
| Cars | driving block in `update()`, `driveableAt()`, `updateCarCamera()` | Set height from the ground, tilt from the slope, refuse steep ground |
| Animals and people | `updateCow`, `updateBull`, `updateHopper`, `petBrain`, `personBrain` | They steer in 2D, so steering stays. Add ground height once per entity, just before `animateEntity()` |
| Flying and thrown things | `updateBird`, `perchHeight`, `burst`, thrown bodies, `updateTornado` | Heights become relative to the ground; "landed" becomes `y <= groundY` |
| Shooting | `gunRay()` | Hills must block shots. Step along the ray every 2 m and stop when below ground. That is about 50 grid reads per shot, or roughly 1 µs (ESTIMATED) |
| Spawning | `freeSpot`, `biomeSpot`, `nearSpot`, `nearBiomeSpot` | Reject steep ground |
| Flat features | `buildWater`, `buildBridges`, `buildBuildings`, `buildBiomeGround` | Do not move them. The mask keeps the land flat there |
| Hiding far things | `cullPass()` | Chunks need `userData.noCull`, or their own positions |

**Caves**
- *Collision.* `cave.push(p, r)` moves the player along the SDF gradient. It takes about 2 µs in Chrome. In the test, a walker deliberately steered into the walls for 596 steps never entered the rock (VERIFIED). `pushOut()` should call it only when the player is inside a cave's bounding box.
- *Placement.* A heightfield cannot have a hole. Use an entrance that moves the player to a separate cave area, as the tower lift already changes floors. This avoids cutting terrain.
- *AI.* 2D steering plus `cave.push` works in tunnels one level deep. Animals need a list of tunnel points to follow, because they have no pathfinding.
- *Light.* The sun and sky must be turned off inside, and `updateSky()` owns them. This needs an explicit "indoors" amount.

**SDF objects**
- Baked boulders need no new collision. Push `{x, z, r}` into `solids`, as `buildWorldGeometry()` does for trees.
- An animated impostor should be decoration, or use one simple circle.

**Multiplayer**
- Send no terrain. Every peer builds it from `worldSeed`.
- Heights already travel in snapshots: `playerSnapshot()` and `snapshotEntitiesFor()` include `y`. Better still, send height above ground so rounding never buries feet.
- `stepRemoteActors()` sets `a.y = a.baseY + a.jy`; add ground height there.
- The network branch has two assumptions that would break. It limits a guest's car height to between −1 and 3, and it treats an animal's `y` as "in the air" (VERIFIED in its current code). Tell that branch before hills arrive.
- Its speed check is horizontal only, so slopes do not affect it.

**Seed and determinism**
- Give terrain its own stream, for example `makeTerrain(worldSeed ^ constant)`. Never call the main `rand()`, or every later tree and chest moves.
- `buildMountains()` draws two random numbers per mountain. Keep those calls even if the values are unused.
- `worldChecksum()` covers only `solids`, chests and homes, so it **cannot detect different terrain**. Add a hash of the height grid, rounded to centimetres, plus a generator version number.
- The harness noise uses only exactly defined operations. It gave identical bits in Chrome, Firefox, WebKit and Node (VERIFIED, on one computer).

## 6. Estimated implementation complexity

All ESTIMATED. Sizes describe how much code and how many systems are touched. I give no hours because I have no basis for them.

| Work | Size | Files | Main risk |
|---|---|---|---|
| Generators plus tests | Small | new files in `lib/world/` | Low |
| Mountains as terrain shapes | Small | `buildMountains` | Must keep random draws |
| Baked boulders and arches | Small | prop builders | Overlap with the ground dressing branch |
| `/lab` route | Small | new route only | Low |
| `groundY()` returning 0 everywhere | Medium | about 70 lines using `position.y`, 14 tower checks | Missed cases |
| Hills switched on | Large | player, cars, AI, camera, guns, network | Regressions in play |
| First cave | Medium | new area, lighting, collision | Lighting and AI |
| Seeded dungeon | Medium | reuses boxes and `solids` | Level design |
| One raymarched effect | Medium | one new material | Slow GPUs |
| three.js upgrade | Large | every material and light | Whole look changes |

## 7. Performance risks

### Full-screen raymarching cost

64 steps, M4 Pro, ms shown as lowest / median / highest of 15 samples:

| Scene | 1280×800 | 1920×1080 | 3840×2160 |
|---|---|---|---|
| Sphere on a plane | 0.19 / 0.21 / 0.27 | 0.36 / 0.38 / 0.51 | 1.3 / 1.4 / 1.8 |
| 14 blended shapes | 2.2 / 2.4 / 3.1 | 4.0 / 4.6 / 5.2 | 14 / 16 / 19 |
| Repeated forest | 0.6 / 0.7 / 0.9 | 1.1 / 1.2 / 1.6 | 4.0 / 4.1 / 5.1 |
| Fractal terrain | 6.7 / 7.4 / 8.5 | 11 / 13 / 16 | 45 / 47 / 58 |
| **Full landscape** | 23 / 25 / 27 | **39 / 49 / 55** | 178 / 186 / 195 |
| Full landscape, soft shadow and AO | 34 / 38 / 41 | 67 / 76 / 80 | not run |

- **Resolution.** Cost follows pixel count almost exactly, so half width and height costs about a quarter.
- **Step count.** For the full landscape at 1280×800, going from 16 to 128 steps raised the median from 13 to 29 ms. 256 steps cost the same as 128, because rays had already stopped.
- **Shader complexity** matters most: from the simplest scene to the richest is a factor of more than 100 at the same resolution.
- **Reduced resolution.** Shrinking a combined image also blurs all the normal meshes (`shots/world-hybridscale025.png`). Only the effect should be shrunk, then blended back with care at edges. For one small object, reducing the size saved nothing measurable.

### Cost of the mesh world

Three runs, ms shown as the lowest and highest sample, with the range of medians in brackets:

| Scene | Draw calls | Triangles, with shadow pass | Frame |
|---|---|---|---|
| Flat disc | 2 | 42 | 0.32–0.48 (0.36–0.39) |
| Terrain | 45 | 20,930 | 0.49–0.72 (0.58–0.65) |
| Plus 647 branching trees | 51 | 1.10 million | 0.83–1.26 (0.95–1.05) |
| Plus 557 baked boulders | 55 | 1.85 million | 0.91–1.45 (1.07–1.23) |

CPU time to submit the last row was about 0.06 ms.

### From an M4 Pro to an ordinary gaming PC

**I tested on one computer only, and it is a fast one. Scaling is uncertain.** As a rough guide (ESTIMATED), a mid-range desktop card may be anywhere from similar to about 3 times slower, and integrated laptop graphics perhaps 5 to 15 times slower. Apple GPUs also work differently from desktop ones, so raymarching and overlapping objects may not scale like triangles do.

The main conclusions survive that uncertainty:
- Raymarched worlds already fail on the fast machine.
- Terrain added 0.2 to 0.3 ms. Even 15 times slower that is 3 to 4.5 ms.
- Trees with 1.85 million triangles are fine here but **not proven** on integrated graphics. Distant trees need a simpler version.

Test on a real mid-range PC before stage 3.

### Other risks

| Risk | What to do |
|---|---|
| Browsers disagree on `Math.sin` and similar. `sin`, `cos`, `exp`, `atan2` and `hypot` each gave three different results in Chrome, Firefox and WebKit (VERIFIED) | Use only `+ - * /`, `Math.sqrt`, `Math.floor` and integer hashes in generators. Existing placement uses `sin` and `cos`; the checksum rounds to centimetres, so a mismatch is very unlikely (ESTIMATED) |
| Shader compilation on first use. The first frame took 33 to 219 ms of JavaScript time (VERIFIED) | Warm up during loading, as the performance branch does |
| Generating a full 2 m grid for an island takes about 75 to 95 ms in Chrome and about 230 to 250 ms in Firefox (ESTIMATED from the cost per height) | Use a Worker, or spread it over the loading steps in `initWorldAsync()` |
| Memory growth while streaming | Dispose geometry when a chunk leaves. Held at 5.6 MB in the walk test |
| Relief under existing buildings | The mask. Test it against `SITES`, `LAKES`, `RIVERS` and bridges |

## 8. Required dependencies

**None.** Everything measured here runs on three 0.128.0 and plain JavaScript. The five generator files are 25 KB of source and under 9 KB compressed.

Do not add a noise library, a physics engine, a CSG library or a newer three.js for this. three's `ImprovedNoise` and `SimplexNoise` exist in r128, but the harness noise is seeded and uses an integer hash that a shader can reproduce.

## 9. Step-by-step implementation roadmap

Wait until the branches now in progress are merged. Each stage can ship by itself.

| Stage | Do | Finished when |
|---|---|---|
| **0. Lab** | Add the isolated `/lab` route (section 10) | It runs on one ordinary PC and one integrated-graphics laptop, with numbers written down |
| **1. Mountains** | Replace the cones in `buildMountains()` with heightfield shapes. Keep the same `solids` and random draws | Checksum for seed 4242 is unchanged; draw calls do not rise |
| **2. Rocks** | Baked SDF boulders, cliffs and one arch, instanced | 1,000 boulders cost under 2.5 ms here |
| **3. Prepare for height** | Add `groundY()` returning 0 and route every height through it. Replace the `P.baseY > 0.2` tests. Add a terrain hash to the checksum | The game plays exactly as before and all tests pass |
| **4. Gentle hills** | Turn on relief of 3 to 6 m in empty country on the home island only | Walking, driving, riding, shooting, animals and a two-browser session all work |
| **5. More relief** | Larger hills, then biome islands: dunes, snow ridges | Same checks, plus a test on a slow PC |
| **6. One cave** | Separate cave area with entrance, lights and SDF collision | Player and animals cannot leave through walls |
| **7. One special effect** | One raymarched portal or creature, off at tier 0 | Under 1 ms here when it fills a quarter of the screen |
| Later | Seeded dungeon; review the three.js upgrade as its own project | |

**Decision point after stage 4.** If the hills do not make the game feel clearly better, stop there. Stages 1 and 2 keep their value.

## 10. Proof-of-concept proposal

A working version already exists in `docs/procedural-3d/poc/`; the game never loads it. The proposal is to port it to an isolated route.

| Requested | In the harness now |
|---|---|
| 1. An SDF object | `mixed.html`: impostors among meshes, with light, shadow and fog |
| 2. A raymarched scene | `raymarch.html`: five full-screen scenes. `world.html?view=hybrid`: one inside the mesh world |
| 3. A generated mesh | Branching trees and baked boulders in `world.html` |
| 4. Terrain | `world.html`: streamed hills and mountains. `?view=cave`: a cave |
| 5. The game's camera | Same field of view, eye height, rotation order, near and far planes. `?mode=play` lets you walk with WASD and mouse drag |
| 6. Measurements | `bench` and `walk` modes: frame time, CPU time, draw calls, triangles, memory |

**Proposed files**

```
app/lab/page.js            route; returns notFound() unless an environment flag is set
components/Lab.js          client component, loads lib/lab on demand
lib/lab/*.js               scene, overlay with fps, frame ms, draw calls, memory
lib/world/gen/*.js         noise, terrain, isosurface, parametric, cave (shared later)
tests/gen.test.mjs         fixed fingerprints for seed 4242
```

**Isolation rules.** It imports nothing from `lib/game.js` and is not imported by it. It has its own renderer and canvas, and disposes both on exit. It does no networking. Before writing the route, read the guide in `node_modules/next/dist/docs/`, as `AGENTS.md` requires, and confirm in the build output that the main page's bundle did not grow.

**Success criteria**
- 60 fps at 1080p on an ordinary gaming PC with terrain, trees and boulders.
- No frame over 20 ms while walking, after loading.
- The same fingerprint in Chrome, Firefox and Safari.
- The owner prefers the look to the current mountains.

---

## Appendix

### A. Method
- Apple M4 Pro, headless Chrome on Metal, using the game's own three.js file and the same renderer, light, shadow and fog settings.
- **Frame time** means drawing many frames, then reading one pixel, which forces the GPU to finish. Each round is divided by its number of frames.
- **A trap in this method.** If a pass overwrites its own target, the driver skips the work: 80 passes cost the same as 1. All results use passes that depend on the previous one, and time then grows in proportion (`data/linearity.json`; also inside `world-bench-*.json`).
- **GPU timer queries** agreed with this method for single full-screen passes: within 8% on the heavier scenes and within 22% on the two lightest. For frames with several passes they disagreed by up to about 4 times in both directions, so they are recorded but not used.
- **Shared machine.** Other programs kept the GPU 35 to 84% busy. This inflates times, so ranges are given and lowest values are the most reliable.
- The trees are not perfectly equal: the SDF version is round and the mesh is six-sided.

### B. CPU generation

Chrome, two main-thread runs of 15 repetitions. ms as range of lowest values / range of medians.

| Item | Triangles | Memory | Chrome | Firefox median | WebKit median |
|---|---|---|---|---|---|
| Terrain chunk, 8 cells, faceted | 192 | 20 KB | 0.05–0.06 / 0.09–0.10 | 0.06 | 0.08 |
| Terrain chunk, 32 cells, faceted | 2,304 | 243 KB | 0.18–0.21 / 0.30–0.39 | 0.46 | 0.14 |
| Terrain chunk, 32 cells, indexed | 2,048 | 50 KB | 0.15 / 0.16–0.19 | 0.44 | 0.12 |
| Terrain chunk, 64 cells, faceted | 8,704 | 918 KB | 0.62–0.67 / 0.81–0.83 | 1.66 | 0.38 |
| Whole island, 12.7 m cells | 32,768 | 777 KB | 2.4–2.7 / 3.2–3.8 | 6.3 | 1.2 |
| Whole island, 3.2 m cells | 524,288 | 15.0 MB | 30–37 / 33–41 | 90 | 17 |
| Boulder isosurface, coarse | 668 | 13 KB | 1.3 / 1.4–1.9 | 1.2 | 0.5 |
| Boulder isosurface, fine | 6,148 | 113 KB | 11–12 / 13–15 | 14 | 3.1 |
| Cave isosurface, 1 m | 4,016 | 71 KB | 16–17 / 18 | 18 | 5.3 |
| Cave isosurface, 0.5 m | 16,452 | 289 KB | 114–116 / 116–118 | 119 | 35 |
| Branching tree, depth 5 | 2,544 | 155 KB | 0.16–0.17 / 0.18–0.19 | 0.28 | 0.18 |
| Parametric shell, 96×16 | 3,072 | 76 KB | 0.20–0.21 / 0.23 | 0.26 | 0.16 |

First-call times are higher, before the browser optimises the code: up to about 19 ms for the fine boulder and 24 ms for the 1 m cave. A Worker gave similar times.

### C. Files
Folder: `docs/procedural-3d/`.

Run it:
```
cd docs/procedural-3d/poc
node serve.mjs                       # then open http://localhost:3107/world.html?mode=play
node run.mjs --page "world.html?mode=bench" --json ../data/out.json
node run.mjs --page "compare.html?mode=bench&kind=rock"     # or kind=tree
node run.mjs --page "raymarch.html?mode=bench"
node run.mjs --page "mixed.html?mode=depthcheck"
node run.mjs --page "gen.html"       # node gen.mjs, node engines.mjs for other engines
```

Data (`data/`): `compare-{tree,rock}-field-{1,2}.json`, `gen-*.json`, `world-bench-{1,2,3}.json`, `world-walk-{1,2,3}.json`, `raymarch-bench.json`, `raymarch-quick-rerun.json`, `depthcheck.json` and `depthcheck-rerun.json`, `fogrow*.json`, `linearity.json`. Text summaries: `summarise-compare.mjs`, `summarise-gen.mjs`.

Screenshots (`shots/`):
- `world-hill`, `world-far`, `world-cave`, `world-hybrid`, `world-hybridscale025`
- `compare-tree-{assembly,instanced1,sdf}-100`, `compare-rock-{ico,baked-lo,baked-hi,sdf}-100`
- `mixed-correct`, `mixed-nodepth`, `mixed-composer`, `mixed-gfx`, `mixed-steps`, `mixed-fog`, `mixed-msaadepth`
- `mixed-fogrow` shows the version with fog and sky light off, not the fog test itself
- `raymarch-scene2`, `raymarch-scene3`, `raymarch-scene5`, `raymarch-scene5-steps`. The green and cream rings in scenes 2 and 3 are a colouring shortcut in the harness, not a fault of the technique
- `world-play`: after walking forward with W in `?mode=play`

### D. Published sources, accessed 2026-12-25
- WebGPURenderer status, unsupported materials and EffectComposer: https://threejs.org/manual/pages/webgpurenderer.html
- Logarithmic depth and the early test: https://threejs.org/docs/pages/WebGLRenderer.html
- Changes from r128 to r188: https://github.com/mrdoob/three.js/wiki/Migration-Guide
- Colour management: https://threejs.org/manual/pages/color-management.html
- Browser support: https://caniuse.com/webgl2 and https://caniuse.com/webgpu
- GLSL precision, section 4.5.1: https://registry.khronos.org/OpenGL/specs/es/3.0/GLSL_ES_Specification_3.00.pdf
- JavaScript number rules: https://tc39.es/ecma262/multipage/numbers-and-dates.html
- Distance functions and smooth blending: https://iquilezles.org/articles/distfunctions/ and https://iquilezles.org/articles/smin/
- Sphere tracing, Hart 1996: https://doi.org/10.1007/s003710050084
- Surface nets, Gibson: https://www.merl.com/publications/TR99-24

### E. Not verified
- Any speed on a Windows PC, an NVIDIA, AMD or Intel GPU, a phone, or a non-Apple processor.
- Identical terrain on Intel or AMD processors. The language rules imply it, but only one computer was tested.
- Terrain, caves or rocks inside the real game. Everything ran in the separate harness, without creatures, water or buildings.
- The flat-area mask, slope rules, car tilt, gun-ray blocking and cave entrance. These are designs, not tested code.
- Baseline figures for the live game (951 draw calls, 9,400 in the menu, 42 fps), which come from the project notes.
- How the impostor behaves at quality tiers 0 and 1. Only tier 2 was tested.
- That adding `/lab` leaves the main page's bundle unchanged.
- All sizes, rankings and slower-GPU factors marked ESTIMATED.
