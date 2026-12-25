/* Offline stage for the player body: hands, tools and the avatar, without the game.
 *
 *   node tools/player-stage.mjs --out /tmp/hands.png --eval "stage.fp(); stage.hands({mode:'idle'})"
 *   node tools/player-stage.mjs --out /tmp/av.png --eval "stage.avatar('male',null,{walkT:1,mv:1}); stage.orbit(.6,4.6,1.4)"
 *
 * Loads lib/world/{meshkit,viewmodel,playerbody}.js straight from disk in
 * headless Chrome (no dev server, nothing listens on a port) and renders one
 * frame. The first-person camera and the view-model roots use the same numbers
 * as lib/game.js, so a pose that frames well here frames the same in the game;
 * the light is only an approximation of the game's graded sun, so judge colour
 * in the real game with tools/shot.mjs.
 *
 * Options: --eval <js> (repeatable, runs in the page; `stage` is the API),
 *          --out <png>, --w/--h <px> (default 1280x800), --gpu.
 */
import { chromium } from 'playwright-core';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const opt = { evals: [] };
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === '--gpu') opt.gpu = true;
  else if (a === '--eval') opt.evals.push(args[++i]);
  else if (a.startsWith('--')) opt[a.slice(2)] = args[++i];
}
const width = Number(opt.w) || 1280, height = Number(opt.h) || 800;
const CHROME = process.env.CHROME_PATH ||
  (process.platform === 'darwin' ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : '/usr/bin/google-chrome');

const FILES = {
  '/three.module.js': path.join(root, 'node_modules/three/build/three.module.js'),
  '/meshkit.js': path.join(root, 'lib/world/meshkit.js'),
  '/viewmodel.js': path.join(root, 'lib/world/viewmodel.js'),
  '/playerbody.js': path.join(root, 'lib/world/playerbody.js'),
};

const PAGE = `<!doctype html><html><body style="margin:0;background:#000"><canvas id="c"></canvas>
<script type="module">
import * as THREE from '/three.module.js';
import { createMeshKit } from '/meshkit.js';
import { createViewModel } from '/viewmodel.js';
import { createPlayerBody } from '/playerbody.js';
const W=${width},H=${height};
const renderer=new THREE.WebGLRenderer({canvas:document.getElementById('c'),antialias:true,preserveDrawingBuffer:true});
renderer.setSize(W,H,false);renderer.setPixelRatio(1);
renderer.shadowMap.enabled=true;renderer.shadowMap.type=THREE.PCFSoftShadowMap;
const scene=new THREE.Scene();scene.background=new THREE.Color(0x8fbbe8);
const camera=new THREE.PerspectiveCamera(70,W/H,.1,2800);scene.add(camera);
const hemi=new THREE.HemisphereLight(0xdfeaff,0x6f7a5c,.66);scene.add(hemi);
const sun=new THREE.DirectionalLight(0xfff5d6,.62);sun.position.set(30,60,25);sun.castShadow=true;
sun.shadow.mapSize.set(2048,2048);const sc=sun.shadow.camera;sc.left=-8;sc.right=8;sc.top=8;sc.bottom=-8;sc.far=200;
scene.add(sun);
const std=(c,o)=>new THREE.MeshStandardMaterial(Object.assign({color:c,roughness:.92,metalness:0,flatShading:true},o||{}));
const ground=new THREE.Mesh(new THREE.PlaneGeometry(400,400),std(0x4f9a3c));ground.rotation.x=-Math.PI/2;ground.receiveShadow=true;scene.add(ground);
/* a few posts so depth and scale read */
for(let i=0;i<14;i++){const m=new THREE.Mesh(new THREE.BoxGeometry(.3,2+((i*7)%5)*.5,.3),std(0x6b5a3a));m.position.set(-14+i*2.2,1,-12-((i*5)%7));m.castShadow=true;scene.add(m);}
const pivot=(parent,x,y,z)=>{const g=new THREE.Group();g.position.set(x,y,z);parent.add(g);return g;};
const shade=(g,on)=>{g.traverse(o=>{if(o.isMesh){o.castShadow=on!==false;o.receiveShadow=true;}});return g;};
const qc=document.createElement('canvas');qc.width=qc.height=256;const qg=qc.getContext('2d');
qg.fillStyle='#a8a8a8';qg.fillRect(0,0,256,256);qg.fillStyle='#ffffff';qg.textAlign='center';qg.textBaseline='middle';qg.font='900 84px Arial Black,Arial,sans-serif';
[[64,64],[192,192]].forEach(p=>qg.fillText('?',p[0],p[1]));
const qPatternTex=new THREE.CanvasTexture(qc);qPatternTex.wrapS=qPatternTex.wrapT=THREE.RepeatWrapping;
const qBadgeMat=new THREE.MeshBasicMaterial({color:0x2c2340,side:THREE.DoubleSide});
const kit=createMeshKit(THREE);
const vm=createViewModel({THREE,kit,std});
const body=createPlayerBody({THREE,kit,std,qPatternTex,qBadgeMat});
const LOOKS={unknown:{key:'unknown',scale:.94,skin:0xb9b6c4,hair:0x35251a,eye:0x16120e,shirt:0x5a4b7a,pants:0x463a61,hairStyle:'short',hat:'none'},
  female:{key:'female',scale:.82,skin:0xf2c7a5,hair:0x5a2f18,eye:0x16120e,shirt:0xd85c8a,pants:0xb64b74,hairStyle:'long',hat:'none'},
  male:{key:'male',scale:.94,skin:0xe9b98e,hair:0x35251a,eye:0x16120e,shirt:0x3f6d4a,pants:0x2f5639,hairStyle:'short',hat:'straw'}};
/* the same view-model roots as lib/game.js */
const mk=(x,y,z,rx,ry,rz)=>{const g=new THREE.Group();g.position.set(x,y,z);g.rotation.set(rx||0,ry||0,rz||0);camera.add(g);return g;};
const roots={fist:mk(.30,-.34,-.62),fistLeft:mk(-.30,-.34,-.62),hand:mk(.32,-.34,-.62),carry:mk(0,0,0),
  sword:mk(.30,-.36,-.55),gun:mk(.25,-.29,-.55),rod:mk(.34,-.44,-.52,.55,.30,-.10)};
roots.gun.scale.setScalar(.72);
vm.attach(roots);
const avatars=[];
const stage={THREE,scene,camera,renderer,vm,body,roots,kit,sun,hemi,avatars,
  /* first-person camera exactly as the game holds it */
  fp(pitch){camera.position.set(0,1.7,6);camera.rotation.set(pitch==null?-.08:pitch,0,0);},
  /* the per-frame root motion of updateCamera, for a punch amount pk 0..1 */
  rootPose(pk){pk=pk||0;
    roots.fist.position.set(.30-pk*.06,-.34+pk*.13,-.62-pk*.36);roots.fist.rotation.set(-.12+pk*.42,.24-pk*.22,.06-pk*.12);
    roots.fistLeft.position.set(-.30+pk*.06,-.34+pk*.13,-.62-pk*.36);roots.fistLeft.rotation.set(-.12+pk*.42,-(.24-pk*.22),-(.06-pk*.12));
    roots.sword.position.set(.30-pk*.05,-.36+pk*.16,-.55-pk*.3);roots.sword.rotation.set(-.18+pk*.55,.22-pk*.75,.1-pk*.25);
    roots.gun.position.set(.25,-.29,-.55);roots.gun.rotation.set(0,.28,.03);},
  hands(s){s=s||{};stage.rootPose(s.punch||0);
    const m=s.mode||'idle';
    roots.fist.visible=m==='idle';roots.fistLeft.visible=m==='idle'||m==='sword'||m==='palm'||m==='hug'||m==='over';
    roots.hand.visible=m==='palm'||m==='hug'||m==='over';roots.sword.visible=m==='sword';roots.gun.visible=m==='gun';roots.rod.visible=m==='rod';
    for(let i=0;i<40;i++)vm.update(.05,s);},
  avatar(key,look,pose,x,z,ry){const g=body.build();body.setLook(g,Object.assign({},LOOKS[key||'male'],look));g.position.set(x||0,0,z||0);g.rotation.y=ry||0;scene.add(g);
    avatars.push(g);if(pose)stage.pose(g,pose);return g;},
  pose(g,o,n){/* walkT leads up to the asked value at the asked rate, so runs read as runs */
    const k=n||60,rate=(o.run?12:9)*(o.mv||0);for(let i=1;i<=k;i++)body.pose(g.userData,Object.assign({dt:1/60},o,{walkT:(o.walkT||0)+100-(k-i)*rate/60}));},
  /* one arm on its own, from four sides in one picture */
  views:null,
  closeup(which,pose,d,wrist){const rig=vm.hands[which||'R'];scene.add(rig.root);rig.root.position.set(0,1.5,0);rig.root.quaternion.set(0,0,0,1);rig.wrist.quaternion.set(0,0,0,1);
    if(wrist)rig.wrist.rotation.set(wrist[0],wrist[1],wrist[2]);
    if(pose){rig.cur.set(typeof pose==='string'?vm.POSE[pose]:pose);vm.applyFingers(rig);}
    Object.values(roots).forEach(r=>{r.visible=false;});
    d=d||.36;const c=[0,1.5,-.07];
    stage.views=[[0,1.25],[1.57,.12],[3.6,.35],[-.9,-.75]].map(v=>({pos:[c[0]+Math.sin(v[0])*Math.cos(v[1])*d,c[1]+Math.sin(v[1])*d,c[2]+Math.cos(v[0])*Math.cos(v[1])*d],at:c}));},
  /* several cameras in a grid: [{pos:[x,y,z],at:[x,y,z]}] */
  sheet(views){stage.views=views;Object.values(roots).forEach(r=>{r.visible=false;});},
  /* a grid of poses: [[key, look, pose], ...] each seen from angle a */
  poses(list,a,d,h){stage.sheet(list.map((q,i)=>{const x=i*40;stage.avatar(q[0],q[1],q[2],x,0,0);const v=q[3]==null?(a||0):q[3];d=d||3.6;return {pos:[x+Math.sin(v)*d,h||1.5,Math.cos(v)*d],at:[x,.95,0],fov:42};}));sun.position.set(30,60,25);const c=sun.shadow.camera;c.left=-600;c.right=600;sun.castShadow=false;return list.length;},
  /* express a camera-space placement in a root's own frame: returns {pos,rot} to paste into vm.T */
  inRoot(name,pos,rot){stage.rootPose(0);const r=roots[name];r.updateMatrix();
    const m=new THREE.Matrix4().compose(new THREE.Vector3().fromArray(pos),new THREE.Quaternion().setFromEuler(new THREE.Euler(rot[0],rot[1],rot[2])),new THREE.Vector3(1,1,1));
    const slot=vm.slots[name];slot.updateMatrix();
    const inv=new THREE.Matrix4().multiplyMatrices(r.matrix,slot.matrix).invert();m.premultiply(inv);
    const p=new THREE.Vector3(),q=new THREE.Quaternion(),sc=new THREE.Vector3();m.decompose(p,q,sc);const e=new THREE.Euler().setFromQuaternion(q);
    const f=v=>+v.toFixed(3);return {pos:[f(p.x),f(p.y),f(p.z)],rot:[f(e.x),f(e.y),f(e.z)]};},
  orbit(a,d,h,ty){camera.position.set(Math.sin(a)*d,h==null?1.4:h,Math.cos(a)*d);camera.lookAt(0,ty==null?1.15:ty,0);},
  render(){
    const V=stage.views;
    if(!V||!V.length){renderer.render(scene,camera);return renderer.info.render.calls;}
    const cols=Math.ceil(Math.sqrt(V.length)),rows=Math.ceil(V.length/cols),w=W/cols,h=H/rows;
    renderer.setScissorTest(true);renderer.autoClear=true;camera.aspect=w/h;camera.updateProjectionMatrix();
    V.forEach((v,i)=>{const cx=i%cols,cy=Math.floor(i/cols);
      renderer.setViewport(cx*w,H-(cy+1)*h,w,h);renderer.setScissor(cx*w,H-(cy+1)*h,w,h);
      camera.position.fromArray(v.pos);camera.up.set(0,1,0);camera.lookAt(v.at[0],v.at[1],v.at[2]);if(v.fov){camera.fov=v.fov;camera.updateProjectionMatrix();}
      renderer.render(scene,camera);});
    return renderer.info.render.calls;},
};
window.stage=stage;window.THREE=THREE;stage.fp();window.__ready=true;
</script></body></html>`;

const gpuArgs = opt.gpu
  ? ['--headless=new', '--enable-gpu', '--ignore-gpu-blocklist', '--use-angle=' + (process.platform === 'darwin' ? 'metal' : 'default')]
  : ['--enable-unsafe-swiftshader', '--use-angle=swiftshader'];
const browser = await chromium.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox', ...gpuArgs] });
const errors = [];
let code = 0;
try {
  const page = await browser.newPage({ viewport: { width, height } });
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message + '\n' + (e.stack || '')));
  page.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text()); });
  await page.route('http://stage.local/**', (route) => {
    const p = new URL(route.request().url()).pathname;
    if (p === '/') return route.fulfill({ contentType: 'text/html', body: PAGE });
    const f = FILES[p];
    if (f && fs.existsSync(f)) return route.fulfill({ contentType: 'text/javascript', body: fs.readFileSync(f) });
    return route.fulfill({ status: 404, body: 'not found' });
  });
  await page.goto('http://stage.local/');
  await page.waitForFunction(() => window.__ready === true, null, { timeout: 30000 }).catch(() => {});
  const results = [];
  for (const src of opt.evals) {
    try { results.push(await page.evaluate((s) => (0, eval)(s), src)); }
    catch (e) { errors.push('eval: ' + e.message); results.push(null); }
  }
  const calls = await page.evaluate(() => (window.stage ? window.stage.render() : -1)).catch((e) => { errors.push('render: ' + e.message); return -1; });
  if (opt.out) await page.screenshot({ path: opt.out });
  console.log(JSON.stringify({ calls, results, out: opt.out || null, errors }, null, 1));
  if (errors.length) code = 1;
} finally {
  await browser.close();
}
process.exit(code);
