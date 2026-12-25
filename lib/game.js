import * as THREE from 'three';
import QRCode from 'qrcode';
import { mulberry32, randomSeed, worldChecksum } from './world/rng.js';
import { createMountains } from './world/mountains.js';
import { createMountainMeshes } from './world/mountain-mesh.js';
import { createClimb, fallDamage } from './world/climb.js';
import { createCaveData, createCaveSound, installCaveLight, setCave } from './fx/cave-fx.js';
import { CAR_KINDS, carHitsCircle, carMobPush, cityContaining, planCityCars } from './world/cars.js';
import { clearSession, markSessionRejoin, readBootConfig, readSeedFromUrl, saveSession } from './net/session.js';
import { getIceServers, leaveRoom, rejoinRoom } from './net/signaling.js';
import { NetSession } from './net/webrtc.js';
import { CHANNEL, INPUT, MSG } from './net/protocol.js';
import { MODE as NET_MODE, PUSH as NET_PUSH, createPlayout, createSample, createTrack, interpOptions, isForgotten } from './net/interp.js';
import { BAG_MAX, bagAdd, bagCount, bagHasRoom, bagTake, bestFood, readBag } from './hud/bag.js';
import { ICONS } from './hud/icons.js';
import { hudLayout, viewFov } from './hud/layout.js';
import { createMap } from './hud/map.js';
import { SPAWN as NET_SPAWN, SPAWN_ACCEPT, pickSpawn, readSpawn } from './net/spawn.js';
import { MOVE, clampFall, clampJump, createMoveCheck, speedLimit } from './net/movecheck.js';
import { REACH, chestPrize, createGate, createGear, createVitals, gearToWire, grantPrize, gunFor, inReach, knockReach, nearestFoe, punchDamage, refuse, refuseLift, shotHits } from './net/actions.js';
import { createSfx } from './fx/sfx.js';
import { pauseAudioWhenHidden } from './fx/audio-visibility.js';
import { createGfx, isSoftwareGL } from './fx/post.js';
import { createSky } from './fx/sky.js';
import { createWater } from './fx/water.js';
import { createWind } from './fx/wind.js';
import { createRain } from './fx/rain.js';
import { createCreatureMotion } from './world/creature-motion.js';
import { createCreatureVoices } from './world/creature-voices.js';
import { FLIGHT, asleepAt, facing, flushDistance, herdHeading, reactDistance, steerStep, turnAway } from './world/creature-behavior.js';
import { createInsects, NEW_FIND_COUNT } from './world/insects.js';
import { createFeel } from './fx/feel.js';
import { createGround } from './world/ground.js';
import { createPlantKit } from './world/plantkit.js';
import { createFlora, hash2 as floraHash } from './world/flora.js';
import { createGroundCover } from './world/groundcover.js';
import { createMeshKit } from './world/meshkit.js';
import { createViewModel } from './world/viewmodel.js';
import { createPlayerBody } from './world/playerbody.js';
import { createCarCabin } from './world/carcabin.js';
import { createMatrixPass } from './fx/matrixpass.js';
import { createBaker } from './fx/bake.js';
import { createSolidGrid } from './world/solidgrid.js';
import { createQuality, guessStartRung } from './fx/quality.js';
import { createPerfHud } from './fx/perfhud.js';

export function start(){
'use strict';
const $=id=>document.getElementById(id);
const boot = readBootConfig();
const worldSeed = (boot && boot.seed) || readSeedFromUrl() || randomSeed();
const rand = mulberry32(worldSeed);
const TAU=Math.PI*2, rnd=(a,b)=>a+rand()*(b-a), clamp=(v,a,b)=>Math.max(a,Math.min(b,v));
const pick=a=>a[Math.floor(rand()*a.length)];
const angDiff=(a,b)=>{let d=(b-a)%TAU;if(d>Math.PI)d-=TAU;if(d<-Math.PI)d+=TAU;return d;};

/* ---------- renderer / scene ---------- */
let canvas=$('c');
function showWebglFailure(detail){
  const loading=$('loadingMenu');if(loading)loading.hidden=true;
  const menu=$('menu');if(menu)menu.hidden=true;
  const el=$('webglError');if(el)el.hidden=false;
  const msg=$('webglErrorMsg');
  if(msg&&detail)msg.textContent=detail;
  const retry=$('webglRetry');
  if(retry&&!retry.dataset.bound){
    retry.dataset.bound='1';
    retry.addEventListener('click',()=>window.location.reload());
  }
}
let gfxLowPower=false;
function makeRenderer(){
  /* A logarithmic depth buffer keeps the thin water/shore layers apart all the
     way out to the fog line. A normal 24-bit buffer cannot tell them apart at
     a few hundred metres, which is what made the lakes and rivers flicker. */
  /* No canvas MSAA: on the graded tiers the scene is multisampled in gfx's own
     target and the canvas only ever receives one full-screen triangle, so a
     multisampled canvas was pure overhead there (measured: ~5 ms a frame at
     4K). Tier 0 is the bare floor and goes without antialiasing. */
  const attempts=[
    {antialias:false,powerPreference:'high-performance',logarithmicDepthBuffer:true},
    {antialias:false,powerPreference:'low-power',failIfMajorPerformanceCaveat:false,logarithmicDepthBuffer:true},
  ];
  let lastErr=null;
  for(let i=0;i<attempts.length;i++){
    try{
      const r=new THREE.WebGLRenderer({canvas,...attempts[i]});
      gfxLowPower=i>0||isSoftwareGL(r.getContext());
      return r;
    }catch(err){
      lastErr=err;
      console.warn('[webgl] context attempt '+(i+1)+' failed',err);
      if(i<attempts.length-1){
        /* A failed getContext can leave the canvas unusable; try a fresh one. */
        const fresh=canvas.cloneNode(false);
        canvas.replaceWith(fresh);
        canvas=fresh;
      }
    }
  }
  console.error('[webgl] could not create a rendering context',lastErr);
  return null;
}
const renderer=makeRenderer();
if(!renderer){
  showWebglFailure();
  return;
}
let menuWasOpen=false;
canvas.addEventListener('webglcontextlost',e=>{
  e.preventDefault();
  const m=$('menu');menuWasOpen=!!m&&!m.hidden;
  console.error('[webgl] context lost');
  showWebglFailure('The 3D graphics context was lost. Close other 3D tabs or games, then reload.');
},{passive:false});
canvas.addEventListener('webglcontextrestored',()=>{
  const el=$('webglError');if(el)el.hidden=true;
  /* the menu's shadow map is drawn once and cached: the new context has an empty one */
  menuShadowKey=-1;
  if(menuWasOpen&&state==='menu'){menuWasOpen=false;const m=$('menu');if(m)m.hidden=false;}
});
renderer.setPixelRatio(Math.min(window.devicePixelRatio||1,1.5));
renderer.shadowMap.enabled=true;
renderer.shadowMap.type=THREE.PCFShadowMap; 
const SKY=0x9bd6f2;
const scene=new THREE.Scene();
scene.background=new THREE.Color(SKY);
/* a soft fog: you can only see a little way into the distance */
scene.fog=new THREE.Fog(SKY,60,380);
const camera=new THREE.PerspectiveCamera(70,1,0.1,2800);
camera.rotation.order='YXZ';
scene.add(camera);
/* ---------- look: sky, water, wind, rain and the final image ----------
   Each lives in its own module under lib/fx/. gfx owns the quality tier:
   0 = straight to the canvas, 1 = graded + antialiased, 2 = bloom as well.
   ?gfx=0|1|2 forces a tier; otherwise desktop gets 2, touch 1, and the
   low-power fallback context and software rendering 0. A governor may call gfx.setQuality later. */
const sky=createSky({THREE,scene,camera,renderer});
/* caves: how deep every fragment is in one (light), and the rules of walking on
   the mountains (lib/world/climb.js); both know nothing until buildMountains() */
const caveData=createCaveData();installCaveLight(THREE,caveData);
const climbing=createClimb();let caveK=0,viewK=0;
const water=createWater({THREE});
const wind=createWind({THREE});
const rainFx=createRain({THREE,scene,camera,renderer,caveData});
const gfxTouch=!!(window.matchMedia&&matchMedia('(pointer:coarse)').matches);
const gfxAsk=/[?&]gfx=([012])\b/.exec(window.location.search||'');
const gfx=createGfx({THREE,renderer,scene,camera,beforeRender:frameFx,
  quality:gfxAsk?Number(gfxAsk[1]):gfxLowPower?0:gfxTouch?1:2});
const GFX_MAX=gfx.quality; /* the governor may lower the tier a device starts at, never raise it */
let setBaseFov=null,hudScale=1,sizedW=0,sizedH=0,sizedTouch=null; /* setBaseFov: once the camera has its feel */
function resize(){
  /* the canvas covers the screen, whatever a phone's address bar does to innerHeight */
  const w=canvas.clientWidth||window.innerWidth,h=canvas.clientHeight||window.innerHeight,touch=document.body.classList.contains('touch');
  if(!w||!h||w===sizedW&&h===sizedH&&touch===sizedTouch)return;
  const same=w===sizedW&&h===sizedH;sizedW=w;sizedH=h;sizedTouch=touch;
  const L=hudLayout(w,h,touch),root=document.documentElement;
  hudScale=L.ui;
  root.style.setProperty('--ui',L.ui.toFixed(3));root.style.setProperty('--card',L.card.toFixed(3));
  root.classList.toggle('compact',L.compact);root.classList.toggle('portrait',L.portrait);
  if(same)return;
  renderer.setSize(w,h,false);camera.aspect=w/h;
  camera.fov=viewFov(w/h);if(setBaseFov)setBaseFov(camera.fov);
  camera.updateProjectionMatrix();gfx.resize(w,h);
}
window.addEventListener('resize',resize);window.addEventListener('orientationchange',()=>setTimeout(resize,250));
if(typeof ResizeObserver!=='undefined')new ResizeObserver(resize).observe(canvas);
resize();

const hemiLight = new THREE.HemisphereLight(0xffffff, 0x444444, 0.7);
scene.add(hemiLight);
const sun=new THREE.DirectionalLight(0xfff5d6, 1.2);
sun.castShadow=true;
sun.shadow.mapSize.set(1024,1024);
const sc=sun.shadow.camera;sc.left=-45;sc.right=45;sc.top=45;sc.bottom=-45;sc.near=1;sc.far=260;
sun.shadow.bias=-0.00018;
sun.shadow.normalBias=0.05;
sun.shadow.radius = 3.5;
scene.add(sun);scene.add(sun.target);
const SUNDIR=new THREE.Vector3(32,52,22).normalize();
/* The tier decides how much each system spends. The shadow frustum keeps its
   45 m half-width on every tier (a wider one put ~180 more casters in the
   shadow pass); the top tier spends on a 2048 map instead: twice as sharp. */
const shadowSpan=45;
gfx.onQuality(level=>{
  water.setQuality(level);sky.setQuality(level);rainFx.setQuality(level);
  const size=level>=2?2048:1024;
  if(sun.shadow.mapSize.x!==size){
    sun.shadow.mapSize.set(size,size);
    if(sun.shadow.map){sun.shadow.map.dispose();sun.shadow.map=null;}
  }
  /* PCF radius is in texels: a wider kernel on the finer map keeps the penumbra soft */
  sun.shadow.radius=level>=2?4.5:3.5;
});
/* runs at the top of every gfx.render(): the menu never calls update(), so
   the sky is kept alive from here, and all shader clocks tick here */
let fxDebugHooked=false;
function frameFx(){
  if(state==='menu')updateSky(0);
  water.update(clock,sky,SUNDIR,stormIntensity);
  wind.update(clock,stormIntensity);
  flora.update(P.x,P.z,state==='menu',scene.fog.far);if(cover)cover.update(P.x,P.z,state!=='menu');
  if(!fxDebugHooked&&window.__GH_DEBUG__){fxDebugHooked=true;window.__GH_DEBUG__.gfx=gfx;window.__GH_DEBUG__.cover=cover;window.__GH_DEBUG__.flora=flora;window.__GH_DEBUG__.terra=terra;window.__GH_DEBUG__.view={sky,water,wind,rain:rainFx,sun,hemiLight,scene,camera,renderer,lightning:triggerLightning};}
}

/* ---------- day / night cycle ---------- */
const DAY_LEN=300;
let dayT=.30;
let nightFlag=false;
/* Weather is host-authoritative: storms only exist on storm days and are the
 * only time natural tornadoes can form. The sky's own colours for every hour
 * and for storms live in lib/fx/sky.js. */
const STORM_CLOUD=new THREE.Color(0x4e555b),STORM_WHITE=new THREE.Color(0xffffff);
const stormRand=mulberry32((worldSeed^0x51ed270b)>>>0),srnd=(a,b)=>a+stormRand()*(b-a);
/* storms are rare: none in the first ten minutes, then one every 20 to 35 (a day lasts 5) */
const STORM_FIRST=600,STORM_GAP=[1200,2100];
let stormActive=false,stormLeft=0,stormLen=0,stormGap=STORM_FIRST,stormIntensity=0,stormSpawned=0,stormHasTornado=false,
    stormFlash=0,lightningT=6,lightningBolt=null,lightningBoltLife=0;
/* The sun, moon and stars are drawn by the sky dome now. The star field used
   to take 840 numbers from the world's random stream; they are still drawn,
   unused, so everything generated after this point stays where it was. */
for(let i=0;i<840;i++)rand();
/* names the distance culler's KEEP list still refers to */
const sunVis=sky.dome,moonVis=sky.dome,starVis=sky.clouds;
const MOON_LIGHT=new THREE.Color(0.56,0.69,1.0),HEMI_GROUND=new THREE.Color(0.84,0.8,0.7),
      SEABED_COL=new THREE.Color(0x1d6a8c),_lightDir=new THREE.Vector3(),_shX=new THREE.Vector3(),_shY=new THREE.Vector3(),
      _shC=new THREE.Vector3(),_UP=new THREE.Vector3(0,1,0);
let menuShadowKey=-1;
const smooth01=(a,b,x)=>{const t=clamp((x-a)/(b-a),0,1);return t*t*(3-2*t);};
function updateSky(dt){
  dayT=(dayT+dt/DAY_LEN)%1;
  const ang=dayT*TAU,el=Math.sin(ang),az=Math.cos(ang);
  SUNDIR.set(az,el,.38).normalize();
  const day=clamp(el*3.2,0,1);
  const edge=clamp(1-Math.abs(el)*5,0,1);
  const storm=stormIntensity;

  /* the dome works out every colour of the hour; fog takes the horizon's,
     so far land and sea melt into the sky instead of into a flat backdrop */
  sky.update(SUNDIR,storm,stormFlash,clock);
  scene.background.copy(sky.fog);
  scene.fog.color.copy(sky.fog);
  /* the start menu orbits ~250 m out and never culls: push the fog back there,
     or the whole island sits behind the haze meant for a player on the ground */
  const menuView=state==='menu';
  /* up a mountain the air opens up: from a summit you see the island */
  viewK+=((menuView?0:smooth01(6,95,P.gy))-viewK)*Math.min(1,dt*1.5);if(viewK<.0005)viewK=0;
  const far=viewK*(1-storm*.75);
  scene.fog.near=menuView?240:60-storm*18+far*150;
  scene.fog.far=menuView?1400:380-storm*165+far*920;
  setCave(caveData,menuView?null:climbing.caveNear(camera.position.x,camera.position.z,160));

  /* One directional light: the sun by day, the moon by night. It fades to
     nothing as either touches the horizon (the sky's own glow carries
     twilight), which is also when it swaps sides, so the swap is never seen. */
  const sy=SUNDIR.y,sunUp=sy>=0;
  const rise=sunUp?smooth01(0,.13,sy):smooth01(0,.16,-sy);
  if(sunUp){
    sun.color.copy(sky.sunLight);
    sun.intensity=rise*(.4+.2*sky.day)*(1-storm*.8)+stormFlash*.8;
    _lightDir.copy(SUNDIR);
  }else{
    sun.color.copy(MOON_LIGHT);
    sun.intensity=rise*.4*(1-storm*.7)+stormFlash*.8;
    _lightDir.copy(SUNDIR).multiplyScalar(-1);
  }
  /* never rake flatter than ~10 degrees: shadows stay a sane length */
  if(_lightDir.y<.17){_lightDir.y=.17;_lightDir.normalize();}
  /* Hemisphere: the sky's own hue from above (so shade is cool by day and
     blue by night), a warm bounce from the ground below. Sun + sky add up to
     about one on a sunlit floor: white reads as white, not as a blown-out
     patch, and the grade's shoulder has highlights left to work with. */
  const hc=hemiLight.color.copy(sky.zenith).lerp(sky.horizon,.62),hm=Math.max(hc.r,hc.g,hc.b,1e-4);
  hc.setRGB(.42+.58*hc.r/hm,.42+.58*hc.g/hm,.42+.58*hc.b/hm).lerp(sky.stormCol,storm*.5);
  hemiLight.groundColor.copy(hc).multiply(HEMI_GROUND);
  hemiLight.intensity=(.62*sky.day+.46*sky.dusk+.2*sky.night)*(1-storm*.34)+stormFlash*1.3;
  cloudMat.color.copy(STORM_WHITE).lerp(STORM_CLOUD,storm);
  seabed.material.color.copy(SEABED_COL).multiplyScalar(.14+.86*sky.day).lerp(sky.fog,.25);

  /* Shadow frustum: pushed ahead of the camera (half of it used to sit behind
     your back) and snapped to whole shadow texels along the light's own axes,
     so shadow edges hold still while you walk instead of crawling. The menu's
     orbit looks at the island centre from 250 m, so it gets one wide frustum. */
  const menu=state==='menu',span=menu?170:shadowSpan,dist=menu?220:120;
  if(sc.right!==span){sc.left=-span;sc.right=span;sc.top=span;sc.bottom=-span;sc.far=menu?520:260;sc.updateProjectionMatrix();}
  if(menu)_shC.set(0,0,-4);
  else{
    camera.getWorldDirection(_shC);
    const fl=Math.hypot(_shC.x,_shC.z)||1,push=span*.5;
    _shC.set(camera.position.x+_shC.x/fl*push,camera.position.y,camera.position.z+_shC.z/fl*push);
  }
  _shX.crossVectors(_UP,_lightDir).normalize();_shY.crossVectors(_lightDir,_shX);
  const texel=span*2/sun.shadow.mapSize.x,cx=_shC.dot(_shX),cy=_shC.dot(_shY);
  _shC.addScaledVector(_shX,Math.round(cx/texel)*texel-cx).addScaledVector(_shY,Math.round(cy/texel)*texel-cy);
  sun.target.position.copy(_shC);
  sun.position.copy(_shC).addScaledVector(_lightDir,dist);
  /* in the menu this runs after the matrix pass, and its one shadow draw reads these */
  sun.updateMatrixWorld();sun.target.updateMatrixWorld();
  /* nothing moves behind the menu (update() is not running), so its wide
     shadow map is drawn once and reused: the 1,500 extra draw calls a frame
     would otherwise be the most expensive thing on the title screen */
  if(menu){
    const key=dayT*4096+sun.shadow.mapSize.x;
    if(sun.shadow.autoUpdate||key!==menuShadowKey||!sun.shadow.map){sun.shadow.autoUpdate=false;sun.shadow.needsUpdate=true;menuShadowKey=key;}
  }else if(!sun.shadow.autoUpdate)sun.shadow.autoUpdate=true;

  /* the grade follows the hour: warm and soft at dusk, cool and deep at night */
  const L=gfx.look,dusk=sky.dusk*(1-storm),night=sky.night;
  L.exposure=1+.08*dusk+.22*night-.04*storm+.12*caveK;
  L.saturation=1.07+.08*dusk-.16*night-.2*storm;
  L.contrast=.13+.07*dusk+.05*storm;
  L.tint.setRGB(1+.05*dusk-.05*night,1+.005*dusk-.01*night,1-.07*dusk+.07*night);
  L.shadowTint.setRGB(1-.04*dusk-.1*night,1-.02*dusk-.03*night,1+.07*dusk+.14*night);
  L.vignette=.26+.12*night+.1*storm;
  L.bloom=.5+.25*dusk+.35*night+.25*stormFlash;
  L.threshold=1.02-.42*night-.1*dusk;
  L.knee=.4;

  const hr=(dayT*24+6)%24,hh=Math.floor(hr),mm=Math.floor((hr-hh)*60);
  /* the low sun is a sunrise in the eastern half of its arc, a sunset in the western */
  const phase=storm>.45?'Storm':day>.55?(hh<12?'Morning':'Afternoon'):(edge>.35?(az>0?'Sunrise':'Sunset'):'Night');
  const tN=$('timeN');
  if(tN){const s=(hh<10?'0':'')+hh+':'+(mm<10?'0':'')+mm;
    if(tN.textContent!==s+' '+phase)tN.textContent=s+' '+phase;}
  const night2=dayT>=.5;
  if(night2!==nightFlag){nightFlag=night2;if(state==='play')toast(night2?'Night falls — wolves are on the prowl!':'Dawn breaks — the wolves slip away.');}
}

/* ---------- storm weather: rain, lightning and tornado season ---------- */
/* the rumble and its camera shake now come from the shared synth (lib/fx/foley.js) */
function thunderSfx(power){if(feel)feel.thunder(power);}
/* one material for every strike: disposing it with the bolt would throw its
   shader program away, to be compiled again on the next flash */
const boltMat=new THREE.MeshBasicMaterial({transparent:true,opacity:1,fog:false,depthWrite:false,side:THREE.DoubleSide});
boltMat.color.setRGB(5.2,5.9,7.5);
function clearLightningBolt(){
  if(!lightningBolt)return;
  scene.remove(lightningBolt);
  lightningBolt.geometry.dispose();
  lightningBolt=null;
}
/* A bolt is one ribbon, turned to face the player when it strikes: a jagged
   trunk from the cloud base to the ground with a few thinner forks. Its colour
   is far above white, so the bloom pass turns it into a glowing arc; on the
   tiers without bloom it simply clips to white. */
const _boltP=[],_boltV=new THREE.Vector3(),_boltS=new THREE.Vector3(),_boltD=new THREE.Vector3();
function boltRibbon(pts,w0,w1,pos,idx){
  const n=pts.length/3,base=pos.length/3;
  for(let i=0;i<n;i++){
    const j=Math.min(n-2,i)*3;
    _boltD.set(pts[j+3]-pts[j],pts[j+4]-pts[j+1],pts[j+5]-pts[j+2]);
    _boltV.set(P.x-pts[i*3],1.6-pts[i*3+1],P.z-pts[i*3+2]);
    _boltS.crossVectors(_boltD,_boltV).normalize().multiplyScalar((w0+(w1-w0)*i/(n-1))*.5);
    pos.push(pts[i*3]+_boltS.x,pts[i*3+1]+_boltS.y,pts[i*3+2]+_boltS.z,pts[i*3]-_boltS.x,pts[i*3+1]-_boltS.y,pts[i*3+2]-_boltS.z);
  }
  for(let i=0;i<n-1;i++){const k=base+i*2;idx.push(k,k+1,k+2,k+1,k+3,k+2);}
}
function triggerLightning(){
  stormFlash=1;
  lightningT=srnd(3.5,9);
  clearLightningBolt();
  const a=srnd(0,TAU),dist=srnd(70,210);
  let x=P.x+Math.cos(a)*dist,z=P.z+Math.sin(a)*dist;
  const TOP=150,trunk=_boltP;trunk.length=0;
  let px=x,pz=z;
  for(let i=0;i<=8;i++){
    if(i)x+=srnd(-5,5),z+=srnd(-5,5);
    /* three kinks between every pair of the original nine points */
    if(i)for(let k=1;k<3;k++){const t=k/3;trunk.push(px+(x-px)*t+(Math.random()-.5)*3,TOP*(1-(i-1+t)/8),pz+(z-pz)*t+(Math.random()-.5)*3);}
    trunk.push(x,TOP*(1-i/8),z);px=x;pz=z;
  }
  const pos=[],idx=[];
  boltRibbon(trunk,1.5,.7,pos,idx);
  const forks=2+((Math.random()*3)|0),fork=[];
  for(let f=0;f<forks;f++){
    const at=(2+((Math.random()*(trunk.length/3-8))|0))*3;
    let fx=trunk[at],fy=trunk[at+1],fz=trunk[at+2];
    const fa=Math.random()*TAU,steps=4+((Math.random()*3)|0);
    fork.length=0;fork.push(fx,fy,fz);
    for(let k=0;k<steps;k++){
      fx+=Math.cos(fa)*(3+Math.random()*5)+(Math.random()-.5)*3;fz+=Math.sin(fa)*(3+Math.random()*5)+(Math.random()-.5)*3;fy-=4+Math.random()*7;
      if(fy<1)break;
      fork.push(fx,fy,fz);
    }
    if(fork.length>=6)boltRibbon(fork,.7,.12,pos,idx);
  }
  const geo=new THREE.BufferGeometry();
  geo.setAttribute('position',new THREE.Float32BufferAttribute(pos,3));
  geo.setIndex(idx);
  boltMat.opacity=1;
  lightningBolt=new THREE.Mesh(geo,boltMat);
  lightningBolt.frustumCulled=false;lightningBolt.userData.noCull=true;lightningBolt.renderOrder=7;
  scene.add(lightningBolt);lightningBoltLife=.34;
  setTimeout(()=>{if(AC&&!muted)thunderSfx(clamp(1-dist/300,.3,1));},srnd(180,1400));
}
function startStorm(quiet){
  if(stormActive)return;
  stormActive=true;stormLen=srnd(80,120);stormLeft=stormLen;stormSpawned=0;
  /* most storms are just wind and rain; only a quarter spin up a tornado */
  stormHasTornado=srnd(0,1)<.25;
  P.tornadoT=stormHasTornado?srnd(25,45):null;
  lightningT=srnd(2,5);
  if(!quiet&&state==='play')toast('A storm rolls in — gray sky, rain and lightning');
}
function endStorm(quiet){
  if(!stormActive)return;
  stormActive=false;stormLeft=0;stormSpawned=0;stormHasTornado=false;P.tornadoT=null;
  if(tornadoes.length)stopTornado();
  stormGap=srnd(STORM_GAP[0],STORM_GAP[1]);
  if(!quiet&&state==='play')toast('The storm passes');
}
function updateWeather(dt){
  if(netRole==='client'){
    if(stormActive)stormLeft=Math.max(0,stormLeft-dt);
  }else if(state!=='menu'){
    if(stormActive){
      stormLeft-=dt;
      if(stormLeft<=0)endStorm();
      else if(stormHasTornado&&P.tornadoT!=null&&stormLeft>8){
        P.tornadoT-=dt;
        if(P.tornadoT<=0&&!tornadoes.length&&stormSpawned<1){
          stormSpawned=1;
          startTornadoEvent(true);
        }
      }
    }else{
      stormGap-=dt;
      if(stormGap<=0)startStorm();
    }
  }
  const target=stormActive?1:0;
  stormIntensity+=((target?1:-1)*dt)/4.5;
  stormIntensity=clamp(stormIntensity,0,1);
  stormFlash=Math.max(0,stormFlash-dt*3.4);
  if(stormIntensity>.2&&stormActive){
    lightningT-=dt;
    if(lightningT<=0)triggerLightning();
  }
  if(lightningBoltLife>0){
    lightningBoltLife-=dt;
    if(lightningBolt)lightningBolt.material.opacity=clamp(lightningBoltLife/.34,0,1);
    if(lightningBoltLife<=0)clearLightningBolt();
  }
  const le=$('lightning');
  if(le)le.style.opacity=stormFlash>0?String(clamp(stormFlash*.95,0,1)):'0';
  updateRain(dt);
}

/* ---------- helpers ---------- */
const std=(c,o)=>new THREE.MeshStandardMaterial(Object.assign({color:c,roughness:.92,metalness:0,flatShading:true},o||{}));
function place(o,x,y,z){o.position.set(x||0,y||0,z||0);return o;}
function box(w,h,d,m,x,y,z){return place(new THREE.Mesh(new THREE.BoxGeometry(w,h,d),m),x,y,z);}
function cyl(rt,rb,h,m,x,y,z,seg){return place(new THREE.Mesh(new THREE.CylinderGeometry(rt,rb,h,seg||10),m),x,y,z);}
function sph(r,m,x,y,z,seg){return place(new THREE.Mesh(new THREE.SphereGeometry(r,seg||10,Math.max(6,(seg||10)-3)),m),x,y,z);}
function cone(r,h,m,x,y,z,seg){return place(new THREE.Mesh(new THREE.ConeGeometry(r,h,seg||6),m),x,y,z);}
function shade(g,on){g.traverse(o=>{if(o.isMesh){o.castShadow=on!==false; o.receiveShadow=true;}});return g;}
function pivot(parent,x,y,z){const g=new THREE.Group();g.position.set(x,y,z);parent.add(g);return g;}
/* collision solids are looked up through a grid once it exists (lib/world/solidgrid.js) */
let solidGrid=null;
/* ?perfoff=bake,static,matrix,grid,... switches single optimisations off, for A/B measurements */
const PERF_OFF={};
try{(new URLSearchParams(window.location.search).get('perfoff')||'').split(',').forEach(k=>{if(k)PERF_OFF[k.trim()]=true;});}catch(_){}
/* batch repeated props into a few draw calls, each part sharing the instance matrix.
   The props are cut into square cells first, one set of InstancedMeshes per
   cell with a bounding sphere around its instances, so a cell can be frustum-
   and distance-culled like any other object. One mesh per prop type across a
   whole island had to be drawn in full every frame, twice with its shadow:
   flowers and trees two islands away were most of the game's triangles. */
const INST_PX=300,INST_MIN=60,INST_FAR=640;
const _instBox=new THREE.Box3(),_instV=new THREE.Vector3();
function instancedCell(parts,items,lodR){
  const root=new THREE.Object3D(),tmp=new THREE.Matrix4();
  const meshes=parts.map(p=>{
    const im=new THREE.InstancedMesh(p.geo,p.mat,items.length);
    im.castShadow=!p.noShadow;im.receiveShadow=true;
    im.frustumCulled=false; /* until it has bounds of its own (below) */
    scene.add(im);return im;
  });
  items.forEach((it,i)=>{
    root.position.set(it.x,it.y||0,it.z);
    root.rotation.set(it.rx||0,it.ry||0,it.rz||0);
    const s=it.s==null?1:it.s;
    root.scale.set(it.sx==null?s:it.sx,it.sy==null?s:it.sy,it.sz==null?s:it.sz);
    root.updateMatrix();
    parts.forEach((p,k)=>{
      if(p.local)tmp.multiplyMatrices(root.matrix,p.local);
      else tmp.copy(root.matrix);
      meshes[k].setMatrixAt(i,tmp);
    });
  });
  meshes.forEach(m=>{
    m.instanceMatrix.needsUpdate=true;
    if(lodR){baker.boundInstanced(m);m._bounded=true;m._cullR=lodR;m.matrixAutoUpdate=false;}
  });
}
function instanced(parts,items){
  if(!items.length)return;
  if(PERF_OFF.inst){instancedCell(parts,items,0);return;}
  /* how big one prop is decides how far away its cells are still worth drawing */
  let size=0;
  parts.forEach(p=>{
    if(p.geo.boundingBox===null)p.geo.computeBoundingBox();
    _instBox.copy(p.geo.boundingBox);if(p.local)_instBox.applyMatrix4(p.local);
    _instBox.getSize(_instV);size=Math.max(size,_instV.x,_instV.y,_instV.z,_instBox.max.y);
  });
  let sc=0;
  for(let i=0;i<items.length;i++){const it=items[i],s=it.s==null?1:it.s;sc=Math.max(sc,it.sx==null?s:it.sx,it.sy==null?s:it.sy,it.sz==null?s:it.sz);}
  const lodR=clamp(size*sc*INST_PX,INST_MIN,INST_FAR),cell=clamp(lodR,128,384);
  const cells=new Map();
  for(let i=0;i<items.length;i++){
    const it=items[i],k=Math.floor(it.x/cell)+':'+Math.floor(it.z/cell);
    let a=cells.get(k);if(!a){a=[];cells.set(k,a);}
    a.push(it);
  }
  cells.forEach(a=>instancedCell(parts,a,lodR));
}

/* ---------- world: grass, beach, ocean, sky ---------- */
const S=14;
const K=1.5;
/* The ground is painted by lib/world/ground.js: a mosaic of flat triangles
   worked out in the shader from where each fragment is in the world, with the
   land's own drift, shores, paths and forest floor in it. The two canvas
   textures it replaces took their colours from the world's random stream; the
   same numbers are still drawn so everything generated afterwards is unchanged. */
const terra=createGround({THREE,seed:worldSeed,quality:gfx.quality});
/* standing plants and rocks (two levels of detail) and the streamed ground cover */
const plantKit=createPlantKit({THREE,wind,seed:worldSeed});
const flora=createFlora({THREE,scene,kit:plantKit,seed:worldSeed,quality:gfx.quality});
let cover=null; /* made in buildFlowers(), once terra is baked */
gfx.onQuality(level=>{terra.setQuality(level);flora.setQuality(level);if(cover)cover.setQuality(level);});
function facetTex(colors,rep,cells){const n=cells||4;for(let i=0;i<2*n*n;i++)rand();}
function grassTex(){for(let i=0;i<6000;i++)rand();}
const grass=new THREE.Mesh(new THREE.CircleGeometry(58*S,40),(grassTex(),terra.material('home',{},{x:0,z:0,r:67*S,grassR:58*S})));
grass.rotation.x=-Math.PI/2;grass.receiveShadow=true;scene.add(grass);
const SAND_FACETS=['#e9d9a0','#e3d093','#efdfa9','#ddca8b','#e6d59a'];
const sand=new THREE.Mesh(new THREE.RingGeometry(57.5*S,67*S-2.3,96),(facetTex(SAND_FACETS,60,4),terra.material('home',{polygonOffset:true,polygonOffsetFactor:-2,polygonOffsetUnits:-4})));
sand.rotation.x=-Math.PI/2;sand.position.y=.02;sand.receiveShadow=true;scene.add(sand);
/* The beach used to end in a floating edge with a white ring hiding it. Now
   the sand dips under the sea: a short wet slope to the waterline (which sits
   where the game already starts you swimming) and a long shallow shelf beyond.
   `foam` is still the name the distance culler keeps; the surf itself is
   drawn by the water shader along this shore. */
const foam=(function(){
  const R=67*S,prof=[[-2.7,.02,0xe6d59a],[-1.1,-.28,0xcdb984],[.3,-.62,0xb5a070],[6.7,-1.15,0x9c8c62],[27.7,-2.9,0x6f7a66]];
  const segs=96,pos=[],col=[],idx=[],c=new THREE.Color();
  for(let k=0;k<prof.length;k++){
    c.setHex(prof[k][2]);
    for(let i=0;i<=segs;i++){
      const a=i/segs*TAU,r=R+prof[k][0];
      pos.push(Math.cos(a)*r,prof[k][1],Math.sin(a)*r);col.push(c.r,c.g,c.b);
    }
  }
  for(let k=0;k<prof.length-1;k++)for(let i=0;i<segs;i++){
    const a=k*(segs+1)+i,b=a+1,d=a+segs+1,e=d+1;
    idx.push(a,b,d,b,e,d);
  }
  const g=new THREE.BufferGeometry();
  g.setAttribute('position',new THREE.Float32BufferAttribute(pos,3));
  g.setAttribute('color',new THREE.Float32BufferAttribute(col,3));
  g.setIndex(idx);g.computeVertexNormals();
  const m=new THREE.Mesh(g,new THREE.MeshStandardMaterial({vertexColors:true,roughness:1}));
  m.receiveShadow=true;m.userData.noCull=true;scene.add(m);
  return m;
})();

/* ---------- biomes: desert and snowfield, out on the ocean ----------
   Both sit on the water just past the beach, so their inner edge meets the
   sand ring exactly (67*S) and they can be reached on foot. Nothing overlaps
   the grass/sand and no decal is left hovering a hair above the ground, which
   is what used to make the biome surfaces flicker. */
const ISLAND_R=67*S;
/* the desert and snowfield are island-sized too: same radius as the home grass,
   parked on the sea and still tucked just under the beach rim */
const BIOME_R=58*S;
const BIOME_C=ISLAND_R-62+BIOME_R;
const DESERT={x:-BIOME_C,z:0,r:BIOME_R}, SNOWZ={x:0,z:-BIOME_C,r:BIOME_R};
/* the savanna is the third ocean island, the same size as the other two.
   It sits 60 degrees around from the desert, so both islands tuck under the
   home beach and the savanna is a short stretch of water from the desert. */
const SAVAN={x:Math.round(BIOME_C*Math.cos(Math.PI*2/3)),z:Math.round(BIOME_C*Math.sin(Math.PI*2/3)),r:BIOME_R};
const BIOME_BY_NAME={desert:DESERT,snow:SNOWZ,savanna:SAVAN};
/* Every biome island is ringed by five cities: two large ones and three
   smaller towns. The per-biome base angle keeps the layouts from repeating. */
const CITY_RING=BIOME_R*.42;
const CITY_BASE={desert:.2,snow:.7,savanna:1.2};
const CITY_PLAN=[
  {kind:'v1',houses:16,radius:50,homeR:58,count:10,clear:145,turbines:4,towers:true},
  {kind:'v4',houses:14,radius:46,homeR:54,count:10,clear:135,turbines:3,towers:true},
  {kind:'v5',houses:9,radius:36,homeR:44,count:8,clear:110,turbines:2,towers:false},
  {kind:'v6',houses:9,radius:36,homeR:44,count:8,clear:110,turbines:2,towers:false},
  {kind:'v3',houses:9,radius:36,homeR:44,count:8,clear:110,turbines:2,towers:false},
];
const BIOME_CITIES=[];
['desert','snow','savanna'].forEach(biome=>{
  const B=BIOME_BY_NAME[biome],base=CITY_BASE[biome];
  CITY_PLAN.forEach((p,k)=>{
    const a=base+k*TAU/CITY_PLAN.length;
    BIOME_CITIES.push({
      biome,kind:p.kind,houses:p.houses,radius:p.radius,homeR:p.homeR,count:p.count,
      clear:p.clear,turbines:p.turbines,towers:p.towers,
      x:Math.round(B.x+Math.cos(a)*CITY_RING),z:Math.round(B.z+Math.sin(a)*CITY_RING),
    });
  });
});
const CITY_THEMES={
  desert:{walls:[0xd9b36a,0xc9a05a,0xb98f4a,0xe0c078],roofs:[0x8a5a2c,0x9a6a3a,0x7a4a24]},
  snow:{walls:[0xd8e2ea,0xb8c8d8,0xc9d8e0,0xe6eef4],roofs:[0x3f5f7a,0x4a5f7a,0x5b6a7a]},
  savanna:{walls:[0xd8b878,0xc9a05a,0xbfa060,0xe0c080],roofs:[0x7a4a2c,0x8a5a2c,0x5b4636]},
};
const SAV_KINDS=['lion','tiger','elephant','zebra','meerkat','locust'];
function biomeAt(x,z){
  if(Math.hypot(x-DESERT.x,z-DESERT.z)<DESERT.r)return 'desert';
  if(Math.hypot(x-SAVAN.x,z-SAVAN.z)<SAVAN.r)return 'savanna';
  if(Math.hypot(x-SNOWZ.x,z-SNOWZ.z)<SNOWZ.r)return 'snow';
  return null;
}
function buildBiomeGround(B,facets,rimHex,tint,repDiv){
  const g=new THREE.Group();
  /* keep the triangle size in step with the home island */
  const rep=Math.max(8,Math.round(B.r/(repDiv||20)));
  facetTex(facets,rep,4);
  const ground=new THREE.Mesh(new THREE.CircleGeometry(B.r,40),
    terra.material(B===DESERT?'desert':B===SNOWZ?'snow':'savanna',{},{x:B.x,z:B.z,r:B.r}));
  ground.rotation.x=-Math.PI/2;ground.position.y=.06;ground.receiveShadow=true;g.add(ground);
  /* island cliff: hides the drop to the sea and gives the shore a lip */
  const rim=new THREE.Mesh(new THREE.CylinderGeometry(B.r*1.004,B.r*1.05,1.5,40,1,true),std(rimHex,{roughness:1,side:THREE.DoubleSide}));
  rim.position.y=-.69;g.add(rim);
  g.position.set(B.x,0,B.z);scene.add(g);return ground;
}
const desertGround=buildBiomeGround(DESERT,
  ['#92702f','#a1803a','#7e612a','#b08c46','#8a692c','#9b7835'],0x6e5323);
const snowGround=buildBiomeGround(SNOWZ,
  ['#eaf3fb','#d5e4f2','#ffffff','#c8dcee','#e0eef8','#d0e0f0'],0x9db4c6,0x69819a);
const savanGround=buildBiomeGround(SAVAN,
  ['#645c2b','#6f6532','#596028','#786c36','#67612d','#80743b'],0x3e3818,0xffffff,8);
const seabed=new THREE.Mesh(new THREE.PlaneGeometry(8200,8200),new THREE.MeshBasicMaterial({color:0x1d6a8c}));
seabed.rotation.x=-Math.PI/2;seabed.position.y=-3;scene.add(seabed);
/* The sea is one flat sheet; its waves, facets, glints and surf are all in the
   water shader (lib/fx/water.js), anchored to the world, not to this mesh. */
const seaGeo=new THREE.PlaneGeometry(7200,7200,64,64);seaGeo.rotateX(-Math.PI/2);
const sea=new THREE.Mesh(seaGeo,water.material('sea'));
sea.position.y=-0.55;sea.userData.noCull=true;scene.add(sea);
/* where the sea meets land: the home beach's waterline, and the cliff foot of
   the three biome islands (their rim widens as it drops to sea level) */
water.setIslands([{x:0,z:0,r:67*S-.1},{x:DESERT.x,z:DESERT.z,r:BIOME_R*1.0225},{x:SNOWZ.x,z:SNOWZ.z,r:BIOME_R*1.0225},{x:SAVAN.x,z:SAVAN.z,r:BIOME_R*1.0225}]);
let seaAnimAt=-9;
/* still called by the update loop; the motion itself is on the GPU now */
function animateSea(t){}
/* Clouds are one instanced batch owned by the sky (they wrap around the
   camera, so there is always weather overhead). The old cloud layout drew
   from the world's random stream; the same numbers are still drawn so the
   world that follows is unchanged. */
const clouds=[];
let cloudMat=sky.cloudMat;
(function(){
  for(let i=0;i<13;i++){const n=3+Math.floor(rand()*3);
    for(let k=0;k<n;k++){rnd(4,7);rnd(-1,1);rnd(-2,2);}
    rnd(-2600,2600);rnd(46,68);rnd(-2600,2600);rnd(1,2.5);}
})();

/* ---------- storm rain ---------- */
/* The streaks are drawn and animated by lib/fx/rain.js. The old line-segment
   rain took 3250 numbers from the storm's random stream at start-up; they are
   still drawn so storm timing is what it always was. */
for(let i=0;i<650*5;i++)stormRand();
const rain=rainFx.mesh;
const _rainTint=new THREE.Color();
function updateRain(dt){
  if(stormIntensity<=.02){rainFx.update(clock,0);return;}
  rainFx.setVisible(!(P.baseY>0.2||towerAt(P.x,P.z,0)));
  _rainTint.copy(hemiLight.color).multiplyScalar(Math.min(1,hemiLight.intensity));
  rainFx.update(clock,stormIntensity,wind.dir,wind.power,_rainTint,stormFlash);
}

/* ---------- static props: trees ---------- */
const solids=[];
const LAKES=[
  {x:34,z:-26,r:22}, {x:-260,z:60,r:21}, {x:140,z:-60,r:24},
  {x:-70,z:330,r:20}, {x:330,z:-260,r:22}, {x:-330,z:-60,r:21},
  {x:370,z:230,r:20}, {x:-120,z:-330,r:21}, {x:-430,z:-230,r:20},
  {x:120,z:480,r:20}, {x:520,z:-260,r:21},
  /* one oasis in the desert and one meltwater lake in the snowfield, plus
     the big savanna watering hole. They sit off the city ring so the towns
     and their roads keep their clear ground. */
  {x:DESERT.x-40,z:DESERT.z-190,r:62,biome:'desert',waterY:.095,shoreY:.078,shoreHex:0xb08a4a},
  {x:SNOWZ.x+30,z:SNOWZ.z-190,r:58,biome:'snow',waterY:.095,shoreY:.078,shoreHex:0xa8bccb},
  {x:SAVAN.x+60,z:SAVAN.z+60,r:58,biome:'savanna',waterY:.095,shoreY:.078,shoreHex:0xa89a5a},
];
LAKES.forEach(L=>solids.push({x:L.x,z:L.z,r:L.r,water:true}));
function lakeAt(x,z){for(let i=0;i<LAKES.length;i++){const L=LAKES[i];if(Math.hypot(x-L.x,z-L.z)<L.r)return L;}return null;}
function nearestLake(x,z){let best=null,bd=1e9;LAKES.forEach(L=>{const d=Math.hypot(x-L.x,z-L.z);if(d<bd){bd=d;best=L;}});return best;}
const RIVERS=[
  {w:10,pts:[[330,180],[480,120],[620,60],[806,10]]},
  {w:9,pts:[[-120,-330],[-80,-480],[-40,-630],[0,-806]]},
  {w:8,pts:[[-430,-230],[-540,-300],[-650,-370],[-701,-397]]},
  {w:9,pts:[[-70,330],[-160,470],[-215,610],[-267,757]]}
];
/* Seven streams flow out of the biome islands, one through each gap between
   the five cities. Their surface sits just above the raised biome ground. */
const BIOME_RIVER_PLAN={desert:[0,2],snow:[1,3],savanna:[0,2,3]};
const BIOME_RIVER_W={desert:[9,8],snow:[8,9],savanna:[8,9,7]};
['desert','snow','savanna'].forEach(biome=>{
  const B=BIOME_BY_NAME[biome],base=CITY_BASE[biome];
  BIOME_RIVER_PLAN[biome].forEach((slot,ri)=>{
    const a=base+(slot+.5)*TAU/5,w=BIOME_RIVER_W[biome][ri],pts=[];
    [[.138,0],[.37,.035],[.665,-.04],[.993,.015]].forEach(([f,off])=>{
      const rr=BIOME_R*f,aa=a+off;
      pts.push([Math.round(B.x+Math.cos(aa)*rr),Math.round(B.z+Math.sin(aa)*rr)]);
    });
    RIVERS.push({w,pts,biome,waterY:.11,bankY:.085});
  });
});
function segDist(pts,x,z){
  let bd=1e9;
  for(let i=0;i<pts.length-1;i++){
    const ax=pts[i][0],az=pts[i][1],bx=pts[i+1][0],bz=pts[i+1][1];
    const dx=bx-ax,dz=bz-az,L2=dx*dx+dz*dz||1;
    let t=((x-ax)*dx+(z-az)*dz)/L2;t=t<0?0:t>1?1:t;
    const d=Math.hypot(x-(ax+dx*t),z-(az+dz*t));
    if(d<bd)bd=d;
  }
  return bd;
}
function riverAt(x,z){for(let i=0;i<RIVERS.length;i++){const R=RIVERS[i];if(segDist(R.pts,x,z)<R.w/2)return true;}return false;}
function nearRiver(x,z,pad){for(let i=0;i<RIVERS.length;i++){const R=RIVERS[i];if(segDist(R.pts,x,z)<R.w/2+(pad||0))return true;}return false;}
const SITES=[{x:-165,z:180,r:85},{x:225,z:172,r:85},{x:-150,z:-165,r:90},{x:262,z:-135,r:90},
  {x:-40,z:430,r:85},{x:0,z:-400,r:85},{x:450,z:-40,r:85},{x:-450,z:60,r:85}];
/* keep cacti, pines, acacias and cities out of each other and the water */
BIOME_CITIES.forEach(c=>SITES.push({x:c.x,z:c.z,r:c.clear}));
/* the six cities on the home island, also used to place the home river bridges */
const HOME_CITIES=[
  {x:-130*K,z:140*K,kind:'v1'},
  {x:170*K,z:135*K,kind:'v2'},
  {x:-50,z:480,kind:'v3'},
  {x:0,z:-450,kind:'v4'},
  {x:500,z:-60,kind:'v5'},
  {x:-500,z:80,kind:'v6'},
];
/* every town records its plaza and drivable radius here; city cars are only
   planned from this list, which is what keeps them out of the wild */
const CITY_SPOTS=[];
function nearSite(x,z,pad){for(let i=0;i<SITES.length;i++){const s=SITES[i];if(Math.hypot(x-s.x,z-s.z)<s.r+(pad||0))return true;}return false;}

/* ---------- bridges: one deck where each river runs closest to a city ---------- */
const BRIDGES=[];
function nearestRiverPoint(R,x,z){
  let best={d:1e9};
  for(let i=0;i<R.pts.length-1;i++){
    const [ax,az]=R.pts[i],[bx,bz]=R.pts[i+1];
    const dx=bx-ax,dz=bz-az,L2=dx*dx+dz*dz||1;
    let t=((x-ax)*dx+(z-az)*dz)/L2;t=clamp(t,0,1);
    const px=ax+dx*t,pz=az+dz*t,d=Math.hypot(x-px,z-pz);
    if(d<best.d)best={d,x:px,z:pz,tx:dx/Math.sqrt(L2),tz:dz/Math.sqrt(L2)};
  }
  return best;
}
/* nearest river channel, used to return fish and eels to the water */
function nearestRiverWater(x,z){
  let best=null;
  RIVERS.forEach(R=>{
    const n=nearestRiverPoint(R,x,z);
    if(!best||n.d<best.d)best={d:n.d,x:n.x,z:n.z,w:R.w,waterY:R.waterY==null?.05:R.waterY,R};
  });
  return best;
}
/* a random spot well inside a river, for fish, eels and frogs */
function riverSpot(R){
  const i=Math.min(R.pts.length-2,Math.floor(rand()*(R.pts.length-1)));
  const [ax,az]=R.pts[i],[bx,bz]=R.pts[i+1];
  const t=rnd(.1,.9),x=ax+(bx-ax)*t,z=az+(bz-az)*t;
  const len=Math.hypot(bx-ax,bz-az)||1,nx=-(bz-az)/len,nz=(bx-ax)/len;
  const off=rnd(-1,1)*Math.max(.4,R.w*.22);
  return {x:x+nx*off,z:z+nz*off,waterY:R.waterY==null?.05:R.waterY,R};
}
/* true while the player stands on a deck, so a bridge counts as dry land */
function bridgeAt(x,z){
  for(let i=0;i<BRIDGES.length;i++){
    const b=BRIDGES[i],dx=x-b.x,dz=z-b.z;
    const lx=dx*Math.cos(b.yaw)-dz*Math.sin(b.yaw);
    const lz=dx*Math.sin(b.yaw)+dz*Math.cos(b.yaw);
    if(Math.abs(lx)<=b.wid/2&&Math.abs(lz)<=b.len/2)return b;
  }
  return null;
}
function buildBridges(){
  staticBegin();
  /* Bridge timber sits only a few millimetres above the stream. Pull it
     towards the camera so the water plane can never cover the deck. */
  const deckOff={polygonOffset:true,polygonOffsetFactor:-8,polygonOffsetUnits:-16};
  const wood=std(0x8a5a2b,deckOff),woodD=std(0x5b3a1d,deckOff),stone=std(0x8f8f8a,deckOff);
  RIVERS.forEach(R=>{
    let best=null;
    const cities=R.biome?BIOME_CITIES.filter(c=>c.biome===R.biome):HOME_CITIES;
    cities.forEach(c=>{
      const n=nearestRiverPoint(R,c.x,c.z);
      if(!best||n.d<best.d)best={...n,city:c};
    });
    if(!best)return;
    /* a biome stream only gets a deck when it actually passes a town */
    if(R.biome&&best.d>320)return;
    /* cross the flow, with the near rail on the city side */
    let nx=-best.tz,nz=best.tx;
    if((best.city.x-best.x)*nx+(best.city.z-best.z)*nz<0){nx=-nx;nz=-nz;}
    const yaw=Math.atan2(nx,nz),len=R.w+14,wid=6.2;
    BRIDGES.push({x:best.x,z:best.z,yaw,len,wid});
    /* biome streams sit higher than the home brooks, so lift the whole deck
       with its river: the planks must stay above the water, not under it */
    const waterY=R.waterY==null?.05:R.waterY;
    const deckY=Math.max(0,waterY-.055);
    const g=new THREE.Group();g.position.set(best.x,deckY,best.z);g.rotation.y=yaw;
    g.add(box(wid,.07,len,wood,0,.055,0));
    for(let z=-len/2+.45;z<len/2;z+=1.15)g.add(box(wid+.04,.015,.1,woodD,0,.098,z));
    [-1,1].forEach(s=>{
      g.add(box(.14,.12,len,woodD,s*(wid/2-.12),.01,0));
      g.add(box(.12,.1,len,woodD,s*(wid/2-.1),.82,0));
      for(let z=-len/2+.6;z<=len/2-.6;z+=2.4)g.add(box(.12,.78,.12,wood,s*(wid/2-.1),.44,z));
      g.add(box(wid+1.8,.2,2.3,stone,0,.03,s*(len/2-1.05)));
    });
    /* the railings are real collision, so you cannot slide off the deck */
    [-1,1].forEach(s=>{
      const p=wpos(best.x,best.z,yaw,s*(wid/2-.1),0);
      solids.push({x:p.x,z:p.z,w:.16,d:len,yaw});
    });
    shade(g);scene.add(g);
  });
  staticEnd();
}
const MOUNTS=[];
[[-230,-330,6],[340,250,5],[-380,260,4],[100,-430,4]].forEach(c=>{for(let i=0;i<c[2];i++){const a=rnd(0,TAU),d=rnd(0,70),r=rnd(55,105);MOUNTS.push({x:c[0]*K+Math.cos(a)*d,z:c[1]*K+Math.sin(a)*d,r,h:r*rnd(1.7,2.3)});}});
MOUNTS.forEach(m=>solids.push({x:m.x,z:m.z,r:m.r*.78,mount:true})); /* mount: whoever climbs passes (climbing.skip) */

/* ---------- the highland river: mountain -> city -> sea ----------
   The northern town (v4) sits between the snow-capped ridge and the east coast.
   Its river springs from the foot of the nearest peak, slips past the east side
   of the town square, and runs out to the eastern beach. It is defined here -
   after the mountains, before the world is built - so trees, houses, farms and
   props all keep their distance. */
const HIGHLAND_RIVER=(function(){
  const city=HOME_CITIES.find(c=>c.kind==='v4')||HOME_CITIES[3];
  let src=null,sd=1e9;
  MOUNTS.forEach(m=>{const d=Math.hypot(m.x-city.x,m.z-city.z);if(d<sd){sd=d;src=m;}});
  if(!src)return null;
  const dx=city.x-src.x,dz=city.z-src.z,dl=Math.hypot(dx,dz)||1,ux=dx/dl,uz=dz/dl;
  /* the spring sits just outside the stone foot */
  const sx=src.x+ux*src.r*.96,sz=src.z+uz*src.r*.96;
  /* the town crossing: in through the north-east ring, out through the
     south-east one, so the plaza, the well and the tower stay dry */
  const enter={x:city.x+52,z:city.z-30};
  const ex=enter.x-sx,ez=enter.z-sz,el=Math.hypot(ex,ez)||1;
  const p1={x:sx+ex/el*el*.45,z:sz+ez/el*el*.45};
  const p2={x:sx+ex/el*el*.8,z:sz+ez/el*el*.8};
  const pts=[
    [sx,sz],[p1.x,p1.z],[p2.x,p2.z],
    [enter.x,enter.z],
    [city.x+56,city.z-6],
    [city.x+50,city.z+18],
    [city.x+98,city.z+38],
    [city.x+175,city.z+48],
    [city.x+265,city.z+56],
    [city.x+385,city.z+62],
    [city.x+525,city.z+66],
    [city.x+665,city.z+70],
    [city.x+800,city.z+72],
    [city.x+830,city.z+74],
  ].map(p=>[Math.round(p[0]),Math.round(p[1])]);
  RIVERS.push({w:11,pts,homeRiver:true,town:city.kind});
  return {city,src,pts};
})();


function buildWorldGeometry() {
  const spots=[];let tries=0;
  while(spots.length<480&&tries<7000){tries++;
    const a=rnd(0,TAU),d=Math.sqrt(rand())*55*S,x=Math.cos(a)*d,z=Math.sin(a)*d;
    if(Math.hypot(x,z-6)<8)continue;
    if(LAKES.some(L=>Math.hypot(x-L.x,z-L.z)<L.r+4))continue;
    if(RIVERS.some(R=>segDist(R.pts,x,z)<R.w/2+5))continue;
    if(MOUNTS.some(m=>Math.hypot(x-m.x,z-m.z)<m.r+6))continue;
    if(SITES.some(s=>Math.hypot(s.x-x,s.z-z)<s.r))continue;
    if(biomeAt(x,z))continue;
    if(spots.some(t=>Math.hypot(t.x-x,t.z-z)<5))continue;
    spots.push({x,z,s:rnd(.85,1.5),r:rnd(0,TAU)});
  }
  insects.note('trees',spots);
  /* size and colour still come from the world's stream, in the old order; what
     species a tree is and how it is drawn is lib/world/flora.js's business */
  const cols=[];
  spots.forEach(t=>{
    t.sy=t.s*rnd(.9,1.2);
    cols.push(new THREE.Color().setHSL(rnd(.28,.36),rnd(.45,.6),rnd(.26,.38)));
    solids.push({x:t.x,z:t.z,r:.75*t.s});
  });
  flora.trees(spots,cols,terra);
}

const lakeWaters=[];
/* Lake and river water is layered from the outside in: a ground-coloured
   blend ring, a muted shore, a pale shallow shelf and the deep blue centre.
   The layers are only millimetres apart, so a logarithmic depth buffer and
   polygon offsets keep the edges from flickering at a distance. */
const WATER_DEEP=0x1d6f9e, WATER_SHALLOW=0x4fb8d8;
const WATER_STYLE={
  home:{blend:0x5fae3d,shore:0xb8a06a},
  desert:{blend:0x92702f,shore:0xb08a4a},
  snow:{blend:0xd5e4f2,shore:0xc8dcee},
  savanna:{blend:0x6f6532,shore:0xa89a5a},
};
function waterStyle(biome){return WATER_STYLE[biome]||WATER_STYLE.home;}
function lakeLoop(r,segs,seed){
  const pts=[];
  for(let i=0;i<segs;i++){
    const a=i/segs*TAU;
    const wob=1+Math.sin(a*3+seed)*.055+Math.sin(a*5+seed*1.7)*.035+Math.sin(a*7+seed*.7)*.018;
    pts.push([Math.cos(a)*r*wob,Math.sin(a)*r*wob]);
  }
  return pts;
}
function lakeRing(inner,outer,segs,seed){
  const a=lakeLoop(inner,segs,seed),b=lakeLoop(outer,segs,seed);
  const pos=[],idx=[];
  for(let i=0;i<segs;i++)pos.push(a[i][0],a[i][1],0,b[i][0],b[i][1],0);
  for(let i=0;i<segs;i++){
    const j=(i+1)%segs;
    idx.push(i*2,i*2+1,j*2+1,i*2,j*2+1,j*2);
  }
  const g=new THREE.BufferGeometry();
  g.setAttribute('position',new THREE.Float32BufferAttribute(pos,3));
  g.setIndex(idx);g.computeVertexNormals();
  return g;
}
function riverRibbon(pts,width,y){
  const n=pts.length,pos=[],idx=[];
  for(let i=0;i<n;i++){
    const p=pts[i],prev=pts[Math.max(0,i-1)],next=pts[Math.min(n-1,i+1)];
    let dx=next[0]-prev[0],dz=next[1]-prev[1];
    const len=Math.hypot(dx,dz)||1;dx/=len;dz/=len;
    const nx=-dz,nz=dx,half=width/2;
    pos.push(p[0]+nx*half,y,p[1]+nz*half,p[0]-nx*half,y,p[1]-nz*half);
  }
  for(let i=0;i<n-1;i++){
    const a=i*2,b=a+1,c=a+2,d=a+3;
    idx.push(a,c,b,b,c,d);
  }
  const g=new THREE.BufferGeometry();
  g.setAttribute('position',new THREE.Float32BufferAttribute(pos,3));
  g.setIndex(idx);g.computeVertexNormals();
  return g;
}
function waterMat(hex,rough,metal,off){
  /* shore rings and river banks: not drawn any more, the ground shader paints the shore itself (lib/world/ground.js) */
  return new THREE.MeshStandardMaterial({color:hex,roughness:rough,metalness:metal,polygonOffset:true,polygonOffsetFactor:off,polygonOffsetUnits:off*2,visible:false});
}
function addWaterCap(x,z,radius,y,mat){
  const cap=new THREE.Mesh(new THREE.CircleGeometry(radius,18),mat);
  cap.rotation.x=-Math.PI/2;cap.position.set(x,y,z);cap.userData.noCull=true;scene.add(cap);
  return cap;
}
function buildWater() {
  const lakeM=water.material('lake',{color:WATER_DEEP,shallow:WATER_SHALLOW,polygonOffset:true,polygonOffsetFactor:-4,polygonOffsetUnits:-8});
  LAKES.forEach((L,li)=>{
    const st=waterStyle(L.biome),seed=li*1.7;
    const groundY=L.biome?.06:0;
    const waterY=L.waterY==null?groundY+.035:L.waterY;
    const shoreY=L.shoreY==null?waterY-.017:L.shoreY;
    const shoreM=waterMat(st.shore,1,0,-2);
    const blendM=waterMat(st.blend,1,0,-1);
    /* one sheet from the deep centre out to the waterline: the shader grades
       deep to shallow and foams the edge from the distance-to-shore it carries */
    const deep=new THREE.Mesh(water.lakeGeometry(lakeLoop(Math.max(1,L.r-2.5),32,seed),lakeLoop(L.r,32,seed),L.r,2.5),lakeM);
    deep.rotation.x=-Math.PI/2;deep.position.set(L.x,waterY+.003,L.z);deep.userData.noCull=true;scene.add(deep);lakeWaters.push(deep);
    const shore=new THREE.Mesh(lakeRing(Math.max(1,L.r-1),L.r+2.4,32,seed),shoreM);
    shore.rotation.x=-Math.PI/2;shore.position.set(L.x,shoreY,L.z);shore.receiveShadow=true;shore.userData.noCull=true;scene.add(shore);
    const blend=new THREE.Mesh(lakeRing(L.r+2.2,L.r+4.8,32,seed),blendM);
    blend.rotation.x=-Math.PI/2;blend.position.set(L.x,shoreY-.002,L.z);blend.receiveShadow=true;blend.userData.noCull=true;scene.add(blend);
    const pad=std(L.biome==='savanna'?0x8a7a3a:L.biome==='snow'?0xbfd8e8:0x3f9a3a);
    for(let i=0;i<9;i++){
      const a=rnd(0,TAU),d=rnd(2,Math.max(3,L.r-2));
      const p=cyl(.55,.55,.04,pad,L.x+Math.cos(a)*d,waterY+.006,L.z+Math.sin(a)*d,10);
      p.userData.noCull=true;scene.add(p);
    }
  });

  RIVERS.forEach(R=>{
    const st=waterStyle(R.biome);
    const groundY=R.biome?.06:0;
    const waterY=R.waterY==null?groundY+.035:R.waterY;
    const bankY=R.bankY==null?waterY-.017:R.bankY;
    /* the bank, then one flowing sheet of water: shallow at the edges, deep
       mid-stream, with the pattern running downstream */
    const bankM=waterMat(st.shore,1,0,-2),bank=new THREE.Mesh(riverRibbon(R.pts,R.w+5,bankY),bankM);
    bank.userData.noCull=true;scene.add(bank);
    const ww=R.w+2.2,riverM=water.material('river',{color:WATER_DEEP,shallow:WATER_SHALLOW,width:ww,length:water.riverLength(R.pts),polygonOffset:true,polygonOffsetFactor:-4,polygonOffsetUnits:-8});
    const ribbon=new THREE.Mesh(water.riverGeometry(R.pts,ww,waterY),riverM);
    ribbon.userData.noCull=true;scene.add(ribbon);lakeWaters.push(ribbon);
    [R.pts[0],R.pts[R.pts.length-1]].forEach(([px,pz],end)=>{
      addWaterCap(px,pz,(R.w+5)/2,bankY,bankM);
      const cap=new THREE.Mesh(water.capGeometry(R.pts,ww,waterY,!!end),riverM);
      cap.userData.noCull=true;scene.add(cap);lakeWaters.push(cap);
    });
    for(let i=0;i<R.pts.length-1;i++){
      const [ax,az]=R.pts[i],[bx,bz]=R.pts[i+1];
      const len=Math.hypot(bx-ax,bz-az),n=Math.max(1,Math.round(len/6));
      for(let k=0;k<=n;k++){
        const t=k/n,x=ax+(bx-ax)*t,z=az+(bz-az)*t;
        if(!solids.some(s=>s.water&&Math.hypot(s.x-x,s.z-z)<s.r*.5))solids.push({x,z,r:R.w/2+1.2,water:true});
      }
    }
  });
  buildBridges();
}

/* ---------- Animals & Props ---------- */
const fishes=[];
function buildFish(){
  const cols=[0xf08a2c,0xc9d6dc,0xe85a3c,0xf2c744,0x8fb6c9];
  const g=new THREE.Group(),c=std(cols[Math.floor(rand()*cols.length)]),dk=std(0x2a3b44);
  const body=sph(.4,c,0,0,0,8);body.scale.set(.55,.55,1.25);g.add(body);
  const tail=pivot(g,0,0,-.45);const tf=cone(.3,.5,c,0,0,-.22,4);tf.rotation.x=-Math.PI/2;tf.scale.set(.25,1,1);tail.add(tf);
  g.add(box(.04,.22,.3,dk,0,.2,0));
  [-1,1].forEach(s=>g.add(sph(.045,dk,s*.18,.07,.32,5)));
  g.userData={tail};
  return shade(g);
}
/* a sleeker, spotted river fish: trout and pike live in the streams */
function buildRiverFish(){
  const cols=[0x7d8a4a,0x9a8a52,0x5f7a52,0x8a6f3a,0x6f8a5a];
  const g=new THREE.Group(),c=std(cols[Math.floor(rand()*cols.length)]),belly=std(0xd9cfa8),dk=std(0x2a3020);
  const body=sph(.36,c,0,0,0,8);body.scale.set(.42,.62,1.35);g.add(body);
  g.add(box(.28,.08,.74,belly,0,-.14,.02));
  const tail=pivot(g,0,0,-.48);const tf=cone(.26,.5,c,0,0,-.2,4);tf.rotation.x=-Math.PI/2;tf.scale.set(.3,1,1);tail.add(tf);
  const dor=cone(.1,.22,c,0,.26,.05,5);dor.rotation.x=-.2;g.add(dor);
  [-1,1].forEach(s=>g.add(sph(.04,dk,s*.12,.08,.3,5)));
  for(let i=0;i<7;i++)g.add(sph(.03,dk,rnd(-.12,.12),rnd(-.04,.2),rnd(-.3,.35),4));
  g.userData={tail};
  return shade(g);
}
/* A long snake-like swimmer for the lakes and rivers. Each body segment hangs
   off the one in front, so a small wave down the chain makes it undulate. */
function buildEel(){
  const g=new THREE.Group();g.rotation.order='YXZ';
  const cols=[0x4f6f3a,0x5d7a40,0x3f5a34,0x6a7f4a,0x756a3a];
  const c=std(cols[Math.floor(rand()*cols.length)]),fin=std(0x35452a),dk=std(0x161d12),white=std(0xf4f4ec);
  const segs=[],N=10,segL=.2;
  let parent=g;
  for(let i=0;i<N;i++){
    const p=pivot(parent,0,i?0:.02,i?-segL:0);
    const k=i/(N-1),r=.13*(1-k*.55)+.025;
    const s=sph(r,c,0,0,-segL*.5,7);
    s.scale.set(1.15,.72,1.9);
    p.add(s);
    if(i<4)p.add(box(.02,.12,segL*.65,fin,0,r*.85,-segL*.5));
    if(i===N-1){const t=cone(.09,.24,c,0,0,-segL*.9,5);t.rotation.x=-Math.PI/2;t.scale.set(.45,1,1);p.add(t);}
    segs.push(p);parent=p;
  }
  const head=pivot(g,0,.02,.14);
  head.add(sph(.16,c,0,0,.02,8));
  head.add(box(.13,.07,.16,c,0,-.04,.11));
  [-1,1].forEach(s=>{
    head.add(sph(.045,white,s*.09,.07,.08,6));
    head.add(sph(.022,dk,s*.09,.075,.115,5));
  });
  g.userData={segs,tail:segs[N-1]};
  g.scale.setScalar(1.1);
  return shade(g);
}
function spawnFishes() {
  const cols=[0xf08a2c,0xc9d6dc,0xe85a3c,0xf2c744,0x8fb6c9];
  /* only stock the lakes nearest to the player — the rest fill when you visit */
  const near=LAKES.slice().sort((a,b)=>Math.hypot(a.x-P.x,a.z-P.z)-Math.hypot(b.x-P.x,b.z-P.z)).slice(0,4);
  for(let i=0;i<8;i++){
    const L=near[i%near.length];
    const g=new THREE.Group(),c=std(cols[i%cols.length]),dk=std(0x2a3b44);
    const body=sph(.4,c,0,0,0,8);body.scale.set(.55,.55,1.25);g.add(body);
    const tail=pivot(g,0,0,-.45);const tf=cone(.3,.5,c,0,0,-.22,4);tf.rotation.x=-Math.PI/2;tf.scale.set(.25,1,1);tail.add(tf);
    g.add(box(.04,.22,.3,dk,0,.2,0));
    [-1,1].forEach(s=>g.add(sph(.045,dk,s*.18,.07,.32,5)));
    const wy=L.waterY==null?.05:L.waterY;
    g.position.set(L.x,wy+.05,L.z);shade(g);scene.add(g);
    fishes.push({g,L,tail,a:rnd(0,TAU),fish:true,land:false,held:false,rr:rnd(9,L.r-1.5),sp:rnd(.15,.45)*(rand()<.5?-1:1),ph:rnd(0,TAU),jt:rnd(3,12),jump:-1});
  }
  /* eels patrol every lake, and fish and eels live in the rivers too */
  LAKES.forEach(L=>{
    const wy=L.waterY==null?.05:L.waterY;
    const g=buildEel();
    g.position.set(L.x,wy+.03,L.z);scene.add(g);
    fishes.push({g,L,tail:g.userData.tail,segs:g.userData.segs,eel:true,a:rnd(0,TAU),fish:true,land:false,held:false,
      rr:rnd(4,Math.max(5,L.r-2)),sp:rnd(.12,.3)*(rand()<.5?-1:1),ph:rnd(0,TAU),jt:1e9,jump:-1,yOff:.03});
  });
  RIVERS.forEach(R=>{
    const wy=R.waterY==null?.05:R.waterY;
    for(let i=0;i<4;i++){
      const s=riverSpot(R);
      const g=i%2?buildRiverFish():buildFish();
      g.position.set(s.x,wy+.04,s.z);scene.add(g);
      fishes.push({g,tail:g.userData.tail,river:true,cx:s.x,cz:s.z,wy,a:rnd(0,TAU),fish:true,land:false,held:false,
        rr:Math.min(rnd(.55,1.2),R.w*.16),sp:rnd(.15,.4)*(rand()<.5?-1:1),ph:rnd(0,TAU),jt:rnd(5,14),jump:-1,yOff:.04});
    }
    const s=riverSpot(R);
    const g=buildEel();
    g.position.set(s.x,wy+.03,s.z);scene.add(g);
    fishes.push({g,tail:g.userData.tail,segs:g.userData.segs,eel:true,river:true,cx:s.x,cz:s.z,wy,a:rnd(0,TAU),
      fish:true,land:false,held:false,rr:Math.min(rnd(.55,1.1),R.w*.14),sp:rnd(.1,.26)*(rand()<.5?-1:1),ph:rnd(0,TAU),
      jt:1e9,jump:-1,yOff:.03});
  });
  /* crocodiles already patrol the highland river when the world starts */
  spawnHighlandCrocodiles();
}
function releaseFish(f,P=ME){
  const g=f.g;g.scale.setScalar(1);g.rotation.set(0,0,0);shade(g,true);scene.add(g);f.held=false;
  const fw0=fwdVec(P),fl0=Math.hypot(fw0.x,fw0.z)||1,qx=P.x+fw0.x/fl0*1.2,qz=P.z+fw0.z/fl0*1.2;
  const R=nearestRiverWater(qx,qz);
  const L=lakeAt(qx,qz)||(()=>{const n=nearestLake(P.x,P.z);return n&&Math.hypot(P.x-n.x,P.z-n.z)<n.r+4?n:null;})();
  if(R&&R.d<R.w/2+2&&(!L||R.d<Math.hypot(qx-L.x,qz-L.z))){
    f.L=null;f.river=true;f.cx=R.x;f.cz=R.z;f.wy=R.waterY;
    f.a=Math.atan2(qz-R.z,qx-R.x);f.rr=Math.max(.35,Math.min(rnd(.5,1.1),R.w*.16));
    f.land=false;f.jump=-1;f.jt=f.eel?1e9:rnd(2,5);
    burst(R.x,R.waterY+.03,R.z,0xbfe6ff,10);toast('Splash!');
  }
  else if(L){
    f.L=L;f.river=false;
    const qd=Math.hypot(qx-L.x,qz-L.z);
    if(qd<L.r-.8){f.a=Math.atan2(qz-L.z,qx-L.x);f.rr=clamp(qd,3,L.r-2);}
    else{f.a=Math.atan2(P.z-L.z,P.x-L.x);f.rr=L.r-2;}
    f.land=false;f.jump=-1;f.jt=f.eel?1e9:rnd(2,5);
    burst(L.x+Math.cos(f.a)*f.rr,.2,L.z+Math.sin(f.a)*f.rr,0xbfe6ff,10);toast('Splash!');
  }
  else{const fw=fwdVec(P),fl=Math.hypot(fw.x,fw.z)||1;f.land=true;g.position.set(P.x+fw.x/fl,.15,P.z+fw.z/fl);layDown(f,0,false,P);toast('The '+(f.eel?'eel':'fish')+' flops on the grass');}
}
/* Lake and river fish. Each still circles its own patch of water, but now it
   swims in bursts and glides, beats its tail as fast as it is going, keeps
   company with another fish of the same water, and darts off (turning tail if
   it has to) when the player wades close. */
function updateFish(dt,t){
  for(let i=0;i<fishes.length;i++){
    const f=fishes[i];
    if(!awake(f))continue;
    if(f.held){
      f.g.rotation.y=HELD_YAW+Math.sin(t*5)*.15;
      if(f.segs)for(let k=0;k<f.segs.length;k++)f.segs[k].rotation.y=Math.sin(t*9+f.ph-k*.55)*.25;
      else f.tail.rotation.y=Math.sin(t*14+f.ph)*.6;
      continue;
    }
    if(f.land){
      f.g.position.y=(f.gh||0)+.15+Math.abs(Math.sin(t*8+f.ph))*.1;
      f.g.rotation.set(0,f.ph,Math.PI/2+Math.sin(t*12+f.ph)*.3);
      if(f.segs)for(let k=0;k<f.segs.length;k++)f.segs[k].rotation.y=Math.sin(t*13+f.ph-k*.5)*.3;
      else f.tail.rotation.y=Math.sin(t*16+f.ph)*.6;
      continue;
    }
    /* pair up with an earlier fish in the same lake: a small school */
    if(f.mate&&!f.mate.held&&!f.mate.g.parent)f.mate=undefined; /* its leader was eaten: find another */
    if(f.mate===undefined){
      f.mate=null;f.dart=0;f.tb=f.ph;
      if(f.L&&!f.eel)for(let k=0;k<i;k++){const o=fishes[k];if(o.L===f.L&&!o.eel&&!o.mate&&!o.held&&!o.land){f.mate=o;f.lag=.7+Math.random()*.5;f.side=(Math.random()-.5)*1.1;break;}}
    }
    const cx=f.L?f.L.x:f.cx,cz=f.L?f.L.z:f.cz;
    const g=f.g,gp=g.position;
    /* the player close by in the water sends it shooting away */
    const pdx=gp.x-P.x,pdz=gp.z-P.z;
    if(state==='play'&&f.dart<=0&&pdx*pdx+pdz*pdz<(f.eel?9:20)&&(P.inW||plSpd>3)){
      f.dart=1.3;
      /* flee along the circle in whichever direction opens the gap */
      const tx=-Math.sin(f.a),tz=Math.cos(f.a);
      if(!f.mate&&(tx*pdx+tz*pdz)*Math.sign(f.sp)<0)f.sp=-f.sp;
    }
    if(f.dart>0)f.dart-=dt;
    const m=f.mate&&!f.mate.held&&!f.mate.land&&f.mate.L===f.L?f.mate:null;
    /* burst and glide: a few strong beats, then coast */
    const burstK=.55+.9*Math.pow(Math.max(0,Math.sin(t*.9+f.ph)),2)+Math.max(0,f.dart)*3.2;
    if(m){f.sp=Math.abs(f.sp)*Math.sign(m.sp);f.rr+=(clamp(m.rr+f.side,2,(f.L?f.L.r-1.2:m.rr+1))-f.rr)*Math.min(1,dt*.8);
      f.a+=angDiff(f.a,m.a-Math.sign(m.sp)*f.lag/Math.max(2,f.rr))*Math.min(1,dt*1.6);}
    const w=f.sp*(f.river?2.6:10/f.rr)*burstK;
    f.a+=w*dt;f.jt-=dt;
    const wy=f.L?(f.L.waterY==null?.05:f.L.waterY):(f.wy==null?.05:f.wy);
    const fishY=wy+(f.yOff==null?.05:f.yOff);
    const x=cx+Math.cos(f.a)*f.rr,z=cz+Math.sin(f.a)*f.rr,sg=Math.sign(f.sp);
    const hx=-Math.sin(f.a)*sg,hz=Math.cos(f.a)*sg;
    let y=fishY+Math.sin(t*2+f.ph)*.015-(f.dart>0?.05:0),pitch=0;
    if(f.jump>=0){f.jump+=dt/.8;const k=Math.min(f.jump,1);y=fishY+Math.sin(Math.PI*k)*(f.river?.5:1.2);pitch=-Math.cos(Math.PI*k)*.9;
      if(k>=1){f.jump=-1;f.jt=rnd(4,12);burst(x,wy+.03,z,0xbfe6ff,8);voices.say('plop',x,z);}}
    else if(f.jt<=0){f.jump=0;burst(x,wy+.03,z,0xbfe6ff,8);voices.say('splash',x,z,{vol:.5});}
    /* the tail beats in step with how fast the fish is really going, and the body yaws against it */
    f.tb+=dt*(5+Math.abs(w)*f.rr*(f.river?4:3.2));
    const beat=Math.sin(f.tb);
    gp.set(x,y,z);
    const yawT=Math.atan2(hx,hz)-beat*.1;
    g.rotation.set(pitch,g.rotation.y+angDiff(g.rotation.y,yawT)*Math.min(1,dt*10),f.segs?Math.sin(t*6+f.ph)*.06:beat*.05);
    if(f.segs)for(let k=0;k<f.segs.length;k++)f.segs[k].rotation.y=Math.sin(f.tb*.8-k*.6)*.24;
    else f.tail.rotation.y=beat*(.35+Math.min(.35,Math.abs(w)*f.rr*.12));
  }
}

function spawnFishAt(x,z){
  const g=buildFish();
  g.position.set(x,.15,z);scene.add(g);
  const f={g,tail:g.userData.tail,L:null,a:rnd(0,TAU),fish:true,land:true,held:false,rr:1,sp:rnd(.15,.45),ph:rnd(0,TAU),jt:5,jump:-1};
  fishes.push(f);return f;
}
function spawnEelAt(x,z){
  const g=buildEel();
  g.position.set(x,.15,z);scene.add(g);
  const f={g,tail:g.userData.tail,segs:g.userData.segs,eel:true,L:null,river:false,a:rnd(0,TAU),fish:true,land:true,held:false,rr:1,sp:rnd(.1,.26),ph:rnd(0,TAU),jt:1e9,jump:-1};
  fishes.push(f);return f;
}

/* ---------- ocean life: fish, sharks and whales ----------
   The sea is open water now: these swim in circles well out from the beach,
   and the player can wade or swim out to meet them. */
const seaFishes=[],sharks=[],whales=[];
function buildSeaFish(){
  const g=new THREE.Group();g.rotation.order='YXZ';
  const cols=[0x7fb6cc,0xe8c14a,0xd86a4a,0x9fc6b0,0xb0c8d8];
  const c=std(cols[Math.floor(rand()*cols.length)]),belly=std(0xeef4f6),dk=std(0x223444);
  const body=sph(.34,c,0,0,0,8);body.scale.set(.55,.7,1.35);g.add(body);
  g.add(box(.3,.1,.75,belly,0,-.14,.05));
  const tail=pivot(g,0,0,-.5);
  const tf=cone(.26,.42,c,0,0,-.2,4);tf.rotation.x=-Math.PI/2;tf.scale.set(.35,1,1);tail.add(tf);
  const dor=cone(.14,.28,c,0,.32,0,5);dor.rotation.x=-.3;g.add(dor);
  [-1,1].forEach(s=>g.add(sph(.05,dk,s*.14,.08,.38,5)));
  g.userData={tail};g.scale.setScalar(1.25);
  return shade(g);
}
function buildShark(){
  const g=new THREE.Group();g.rotation.order='YXZ';
  const c=std(0x647a88),top=std(0x4a5f6c),belly=std(0xd8e2e8),dk=std(0x1a2830),white=std(0xf4f8fa);
  const body=sph(.55,c,0,0,0,9);body.scale.set(.75,.72,2.2);g.add(body);
  const snout=cone(.32,1.1,c,0,0,1.35,7);snout.rotation.x=Math.PI/2;snout.scale.set(1,.7,1);g.add(snout);
  g.add(box(.68,.24,1.8,belly,0,-.3,.15));
  const dor=cone(.34,.8,top,0,.72,0,5);dor.rotation.x=-.18;g.add(dor);
  [-1,1].forEach(s=>{
    const fin=box(.7,.08,.5,top,s*.62,-.2,.25);fin.rotation.z=s*.3;fin.rotation.y=s*.25;g.add(fin);
    g.add(sph(.05,dk,s*.3,.22,.85,5));g.add(sph(.02,white,s*.3,.22,.89,5));
  });
  const tail=pivot(g,0,0,-1.2);
  tail.add(box(.16,.16,.6,c,0,0,-.25));
  const up=box(.1,.8,.35,top,0,.35,-.55);up.rotation.x=.35;tail.add(up);
  const dn=box(.1,.55,.3,top,0,-.24,-.5);dn.rotation.x=-.3;tail.add(dn);
  g.userData={tail};g.scale.setScalar(.88);
  return shade(g);
}
function buildWhale(){
  const g=new THREE.Group();g.rotation.order='YXZ';
  const c=std(0x3e5f78),belly=std(0x9fb4c4),dk=std(0x1a2830),white=std(0xf4f8fa);
  const body=sph(1,c,0,0,0,10);body.scale.set(1.4,1.05,3.3);g.add(body);
  const head=sph(.8,c,0,.02,2.5,9);head.scale.set(1.15,.9,1.2);g.add(head);
  g.add(box(1.25,.6,1.7,belly,0,-.55,2.2));
  g.add(box(1.4,.09,1.5,dk,0,-.35,3.0));
  [-1,1].forEach(s=>{
    const flip=box(.9,.14,1.3,c,s*1.25,-.45,.9);flip.rotation.z=s*.35;flip.rotation.y=s*.2;g.add(flip);
    g.add(sph(.07,white,s*.85,.3,2.9,6));g.add(sph(.035,dk,s*.86,.3,2.95,5));
  });
  const tail=pivot(g,0,.05,-3.1);
  tail.add(box(.7,.3,1.3,c,0,0,-.6));
  const fluke=pivot(tail,0,0,-1.25);
  [-1,1].forEach(s=>{const f=box(1.3,.16,.75,c,s*.6,0,-.15);f.rotation.y=s*.55;fluke.add(f);});
  g.userData={tail,fluke,noCull:true};g.scale.setScalar(12.0);
  return shade(g);
}
/* an orbit fully in open water, so sea life never beaches itself */
function openSeaSpot(minR,maxR,orbit){
  for(let i=0;i<80;i++){
    const a=rnd(0,TAU),r=rnd(minR,maxR),x=Math.cos(a)*r,z=Math.sin(a)*r;
    let ok=true;
    for(let k=0;k<8&&ok;k++){const aa=k/8*TAU;if(onIslandLand(x+Math.cos(aa)*orbit,z+Math.sin(aa)*orbit))ok=false;}
    if(ok)return {x,z};
  }
  return null;
}
const seaEels=[];
function spawnSeaEelAt(sp){
  const g=buildEel();g.scale.setScalar(1.35);
  g.position.set(sp.x,-.85,sp.z);g.rotation.y=rnd(0,TAU);scene.add(g);
  seaEels.push({g,cx:sp.x,cz:sp.z,ang:rnd(0,TAU),rad:rnd(8,24),sp:rnd(.16,.36)*(rand()<.5?-1:1),ph:rnd(0,TAU),segs:g.userData.segs,tail:g.userData.tail});
}
function spawnSeaLife(){
  for(let i=0;i<18;i++){
    const sp=openSeaSpot(ISLAND_R+30,ISLAND_R+220,18);if(!sp)continue;
    const g=buildSeaFish();
    g.position.set(sp.x,-.72,sp.z);g.rotation.y=rnd(0,TAU);scene.add(g);
    seaFishes.push({g,cx:sp.x,cz:sp.z,ang:rnd(0,TAU),rad:rnd(6,20),sp:rnd(.25,.6)*(rand()<.5?-1:1),ph:rnd(0,TAU)});
  }
  for(let i=0;i<6;i++){
    const sp=openSeaSpot(ISLAND_R+40,ISLAND_R+260,24);if(!sp)continue;
    spawnSeaEelAt(sp);
  }
  for(let i=0;i<6;i++){
    const sp=openSeaSpot(ISLAND_R+70,ISLAND_R+280,24);if(!sp)continue;
    const g=buildShark();
    g.position.set(sp.x,-.95,sp.z);g.rotation.y=rnd(0,TAU);scene.add(g);
    sharks.push({g,cx:sp.x,cz:sp.z,ang:rnd(0,TAU),rad:rnd(14,30),sp:rnd(.12,.24)*(rand()<.5?-1:1),ph:rnd(0,TAU),tail:g.userData.tail});
  }
  for(let i=0;i<3;i++){
    const sp=openSeaSpot(ISLAND_R+160,ISLAND_R+380,80);if(!sp)continue;
    const g=buildWhale();
    g.position.set(sp.x,-6.5,sp.z);g.rotation.y=rnd(0,TAU);scene.add(g);
    whales.push({g,cx:sp.x,cz:sp.z,ang:rnd(0,TAU),rad:rnd(60,110),sp:rnd(.03,.06)*(rand()<.5?-1:1),ph:rnd(0,TAU),tail:g.userData.tail,spoutT:rnd(5,10)});
  }
}
let seaSpawnT=0;
function spawnRandomOceanLife(){
  const px=P.x,pz=P.z;
  const kind=pick(['fish','fish','eel','eel','crab','starfish','shark','whale']);
  if(kind==='whale'){
    if(whales.length>=6)return;
    const sp=openSeaSpot(ISLAND_R+150,ISLAND_R+420,80);if(!sp)return;
    const g=buildWhale();
    g.position.set(sp.x,-6.5,sp.z);g.rotation.y=rnd(0,TAU);scene.add(g);
    whales.push({g,cx:sp.x,cz:sp.z,ang:rnd(0,TAU),rad:rnd(60,110),sp:rnd(.03,.06)*(rand()<.5?-1:1),ph:rnd(0,TAU),tail:g.userData.tail,spoutT:rnd(5,10)});
  }else if(kind==='shark'){
    if(sharks.length>=10)return;
    const sp=openSeaSpot(ISLAND_R+60,ISLAND_R+300,24);if(!sp)return;
    const g=buildShark();
    g.position.set(sp.x,-.95,sp.z);g.rotation.y=rnd(0,TAU);scene.add(g);
    sharks.push({g,cx:sp.x,cz:sp.z,ang:rnd(0,TAU),rad:rnd(14,30),sp:rnd(.12,.24)*(rand()<.5?-1:1),ph:rnd(0,TAU),tail:g.userData.tail});
  }else if(kind==='eel'){
    if(seaEels.length>=14)return;
    const sp=openSeaSpot(ISLAND_R+35,ISLAND_R+260,24);if(!sp)return;
    spawnSeaEelAt(sp);
  }else if(kind==='fish'){
    if(seaFishes.length>=30)return;
    const sp=openSeaSpot(ISLAND_R+25,ISLAND_R+240,18);if(!sp)return;
    const g=buildSeaFish();
    g.position.set(sp.x,-.72,sp.z);g.rotation.y=rnd(0,TAU);scene.add(g);
    seaFishes.push({g,cx:sp.x,cz:sp.z,ang:rnd(0,TAU),rad:rnd(6,20),sp:rnd(.25,.6)*(rand()<.5?-1:1),ph:rnd(0,TAU)});
  }else if(kind==='crab'){
    if(crabs.length>=24)return;
    const a=rnd(0,TAU),r=rnd(59.5*S,66.2*S),x=Math.cos(a)*r,z=Math.sin(a)*r;
    const g=buildCrab();
    g.position.set(x,biomeAt(x,z)?0.06:0,z);g.rotation.y=rnd(0,TAU);scene.add(g);
    crabs.push({g,dir:rnd(0,TAU),sp:rnd(.15,.45),ph:rnd(0,TAU),timer:rnd(1,4),moving:true,t:rnd(0,9)});
  }else if(kind==='starfish'){
    if(starfish.length>=36)return;
    const a=rnd(0,TAU),r=rnd(59.2*S,66.3*S),x=Math.cos(a)*r,z=Math.sin(a)*r;
    const g=buildStarfish();
    g.position.set(x,biomeAt(x,z)?.075:-.015,z);
    g.rotation.y=rnd(0,TAU);g.scale.setScalar(rnd(.8,1.4));
    scene.add(g);starfish.push(g);
  }
}
function updateSeaLife(dt,t){
  seaSpawnT-=dt;
  if(seaSpawnT<=0){
    seaSpawnT=rnd(4,8);
    spawnRandomOceanLife();
  }
  /* sea fish travel in schools: the first of each few leads, the rest hold
     station behind and beside it, and the whole school surges and coasts together */
  for(let i=0;i<seaFishes.length;i++){
    const f=seaFishes[i];
    if(f.school===undefined){
      f.school=null;f.tb=f.ph;
      for(let k=i-1;k>=0&&k>=i-3;k--){const o=seaFishes[k];if(!o.school){if((o.crew||0)<3){o.crew=(o.crew||0)+1;f.school=o;f.lag=o.crew*1.5+Math.random()*.6;f.side=(Math.random()-.5)*2.6;f.deep=Math.random()*.25;}break;}}
    }
    const L=f.school;
    const surge=.6+.8*Math.pow(Math.max(0,Math.sin(t*.7+(L?L.ph:f.ph))),2);
    let ang,rad,cx,cz,dir;
    if(L){dir=Math.sign(L.sp);cx=L.cx;cz=L.cz;rad=L.rad+f.side;ang=L.ang-dir*f.lag/rad;f.ang=ang;f.cx=cx;f.cz=cz;f.rad=rad;f.sp=Math.abs(f.sp)*dir;}
    else{f.ang+=f.sp*dt*surge;ang=f.ang;rad=f.rad;cx=f.cx;cz=f.cz;dir=Math.sign(f.sp);}
    f.tb+=dt*(6+surge*7);
    const beat=Math.sin(f.tb+(L?f.lag:0));
    const x=cx+Math.cos(ang)*rad,z=cz+Math.sin(ang)*rad;
    f.g.position.set(x,-.72-(L?f.deep:0)+Math.sin(t*1.8+f.ph)*.06,z);
    f.g.rotation.y=Math.atan2(-Math.sin(ang)*dir,Math.cos(ang)*dir)-beat*.09;
    f.g.rotation.z=beat*.05;
    if(f.g.userData&&f.g.userData.tail)f.g.userData.tail.rotation.y=beat*.5;
  }
  seaEels.forEach(e=>{
    e.ang+=e.sp*dt;
    const x=e.cx+Math.cos(e.ang)*e.rad,z=e.cz+Math.sin(e.ang)*e.rad,s=Math.sign(e.sp);
    e.g.position.set(x,-.85+Math.sin(t*1.5+e.ph)*.05,z);
    e.g.rotation.y=Math.atan2(-Math.sin(e.ang)*s,Math.cos(e.ang)*s);
    e.g.rotation.z=Math.sin(t*2+e.ph)*.05;
    if(e.segs)e.segs.forEach((seg,i)=>{seg.rotation.y=Math.sin(t*6.5+e.ph-i*.55)*.28;});
  });
  /* sharks patrol with a slow, stiff sweep of the tail, lean into their circle,
     and every so often rise until the dorsal fin cuts the surface */
  sharks.forEach(s=>{
    s.ang+=s.sp*dt;
    const x=s.cx+Math.cos(s.ang)*s.rad,z=s.cz+Math.sin(s.ang)*s.rad,dir=Math.sign(s.sp);
    const rise=Math.pow(Math.max(0,Math.sin(t*.13+s.ph)),3);
    const sweep=Math.sin(t*2.2+s.ph);
    s.g.position.set(x,-.95+rise*.42+Math.sin(t*1.1+s.ph)*.04,z);
    s.g.rotation.y=Math.atan2(-Math.sin(s.ang)*dir,Math.cos(s.ang)*dir)-sweep*.05;
    s.g.rotation.z=-dir*.1+Math.sin(t*1.7+s.ph)*.03;
    if(s.tail)s.tail.rotation.y=sweep*.34;
  });
  /* whales swim with an up-and-down fluke, arch their backs as they come up
     to blow, and sink away again */
  whales.forEach(w=>{
    w.ang+=w.sp*dt;
    const x=w.cx+Math.cos(w.ang)*w.rad,z=w.cz+Math.sin(w.ang)*w.rad,dir=Math.sign(w.sp);
    const up=Math.max(0,1-Math.abs(w.spoutT-.6)/3.2);
    const stroke=Math.sin(t*.7+w.ph);
    w.g.position.set(x,-6.5+Math.sin(t*.35+w.ph)*.9+up*1.4,z);
    w.g.rotation.y=Math.atan2(-Math.sin(w.ang)*dir,Math.cos(w.ang)*dir);
    w.g.rotation.z=Math.sin(t*.4+w.ph)*.05;
    w.g.rotation.x=stroke*.025-up*.05;
    if(w.tail){w.tail.rotation.y=0;w.tail.rotation.x=stroke*.2;}
    const fl=w.g.userData.fluke;
    if(fl)fl.rotation.x=Math.sin(t*.7+w.ph-.9)*.32;
    w.spoutT-=dt;
    if(w.spoutT<=0){
      w.spoutT=rnd(8,16);
      const hx=w.g.position.x+Math.sin(w.g.rotation.y)*34;
      const hz=w.g.position.z+Math.cos(w.g.rotation.y)*34;
      for(let k=0;k<3;k++){
        burst(hx+rnd(-2,2),4+k*2,hz+rnd(-2,2),0xbfe6ff,18);
      }
      voices.say('splash',hx,hz,{vol:1.4});
    }
  });
}

/* ---------- beach crabs and starfish ---------- */
const crabs=[],starfish=[];
function buildCrab(){
  const g=new THREE.Group();g.rotation.order='YXZ';
  const cols=[0xd8543a,0xe07a3a,0xc94a3a,0xe8a050];
  const c=std(cols[Math.floor(rand()*cols.length)]),dk=std(0x8a2a1a),blk=std(0x111111),white=std(0xf4f4ee);
  const shell=sph(.26,c,0,.18,0,8);shell.scale.set(1.2,.6,1);g.add(shell);
  const claws=[],stalks=[];
  [-1,1].forEach(s=>{
    const eye=pivot(g,s*.13,.3,.16);stalks.push(eye);
    eye.add(cyl(.02,.02,.14,dk,0,.05,0,5));
    eye.add(sph(.055,white,0,.13,0,6));eye.add(sph(.022,blk,0,.14,.045,5));
    const claw=pivot(g,s*.3,.16,.18);
    claw.add(box(.16,.09,.22,c,s*.06,0,.07));
    claw.add(box(.12,.07,.14,c,s*.1,0,.25));
    claw.rotation.y=s*.4;g.add(claw);claws.push(claw);
  });
  const legs=[];
  [-1,1].forEach(s=>[-.12,0,.12].forEach(z=>{
    const l=pivot(g,s*.2,.15,z);
    l.add(box(.3,.04,.04,dk,s*.15,0,0));
    l.rotation.y=s*.2;legs.push(l);
  }));
  g.userData={legs,claws,stalks};g.scale.setScalar(1.5);
  return shade(g);
}
function buildStarfish(){
  const g=new THREE.Group();
  const cols=[0xe07a3a,0xd85a6a,0xe8a040,0xc95a4a,0xef8f5a];
  const c=std(cols[Math.floor(rand()*cols.length)]);
  for(let i=0;i<5;i++){
    const arm=pivot(g,0,0,0);
    arm.rotation.y=i/5*TAU;
    const a=cyl(.1,.13,.55,c,.3,.035,0,5);
    a.rotation.z=Math.PI/2;a.scale.set(.45,1,1);
    arm.add(a);
    arm.add(sph(.06,c,.56,.04,0,6));
  }
  g.add(sph(.11,c,0,.035,0,6));
  return shade(g);
}
function spawnCrabs(){
  for(let i=0;i<12;i++){
    const a=rnd(0,TAU),r=rnd(59.5*S,66.2*S),x=Math.cos(a)*r,z=Math.sin(a)*r;
    const g=buildCrab();
    g.position.set(x,biomeAt(x,z)?0.06:0,z);g.rotation.y=rnd(0,TAU);
    scene.add(g);
    crabs.push({g,dir:rnd(0,TAU),sp:rnd(.15,.45),ph:rnd(0,TAU),timer:rnd(1,4),moving:true,t:rnd(0,9)});
  }
}
/* Crabs walk sideways. They potter along the tide line, stop to wave their
   eyestalks about, and when the player comes close they rear up with both
   claws raised and scuttle off fast. */
function updateCrabs(dt,t){
  for(let i=0;i<crabs.length;i++){
    const c=crabs[i],g=c.g,p=g.position,u=g.userData;
    const dx=p.x-P.x,dz=p.z-P.z,d2=dx*dx+dz*dz;
    if(d2>170*170)continue;
    c.timer-=dt;
    const threat=state==='play'&&d2<12?1:0;
    c.up=(c.up||0)+(threat-(c.up||0))*Math.min(1,dt*7);
    let sp=0;
    if(threat){c.dir=Math.atan2(dx,dz)+Math.sin(t*2+c.ph)*.4;sp=1.7;c.moving=true;c.timer=.6;}
    else{
      if(c.timer<=0){c.timer=rnd(1.2,3.6);c.moving=!c.moving;if(c.moving)c.dir+=rnd(-1.2,1.2);}
      if(c.moving)sp=c.sp;
    }
    if(sp){
      p.x+=Math.sin(c.dir)*sp*dt;p.z+=Math.cos(c.dir)*sp*dt;
      const r=Math.hypot(p.x,p.z);
      if(r<59*S)c.dir=Math.atan2(p.x,p.z);
      else if(r>66.4*S){const k=66.4*S/r;p.x*=k;p.z*=k;c.dir=Math.atan2(-p.x,-p.z);} /* the tide line: never out over the water */
    }
    /* the body sits across the direction of travel: crabs go sideways */
    if(c.side==null)c.side=Math.random()<.5?1:-1;
    g.rotation.y+=angDiff(g.rotation.y,c.dir+c.side*Math.PI/2)*Math.min(1,dt*(threat?9:4));
    /* the biome islands' raised ground covers part of the beach ring */
    p.y=(biomeAt(p.x,p.z)?0.06:0)+c.up*.05;
    if(d2>70*70)continue;
    const w=t*(sp?10+sp*9:2.5)+c.ph,am=sp?.55:.05,legs=u.legs;
    /* legs on each side ripple one after the other, reaching out and pulling in */
    for(let k=0;k<legs.length;k++){
      const ph=w+(k%3)*2.1+(k<3?0:Math.PI);
      legs[k].rotation.y=(k<3?-.2:.2)+Math.sin(ph)*am*.6;
      legs[k].rotation.z=Math.max(0,Math.cos(ph))*am*.7*(k<3?-1:1);
    }
    if(u.claws)for(let k=0;k<u.claws.length;k++){
      const sd=k?1:-1;
      u.claws[k].rotation.x=-c.up*1.0+Math.sin(t*1.3+c.ph+k)*.06-(threat?Math.abs(Math.sin(t*9+k*2))*.25:0);
      u.claws[k].rotation.y=sd*(.4+c.up*.5);
    }
    if(u.stalks)for(let k=0;k<u.stalks.length;k++){u.stalks[k].rotation.z=Math.sin(t*1.7+c.ph+k*2)*.18;u.stalks[k].rotation.x=Math.sin(t*1.1+c.ph+k)*.12-c.up*.2;}
    g.rotation.x=-c.up*.22;
  }
}
function scatterStarfish(){
  for(let i=0;i<18;i++){
    const a=rnd(0,TAU),r=rnd(59.2*S,66.3*S),x=Math.cos(a)*r,z=Math.sin(a)*r;
    const g=buildStarfish();
    g.position.set(x,biomeAt(x,z)?.075:-.015,z);
    g.rotation.y=rnd(0,TAU);g.scale.setScalar(rnd(.8,1.4));
    scene.add(g);starfish.push(g);
  }
}

/* ---------- frogs on the lakes ---------- */
const frogs=[],lilyPads=[];
function buildFrog(){
  const g=new THREE.Group();g.rotation.order='YXZ';
  const c=std(0x5f9a3a),belly=std(0xc9d86a),white=std(0xf4f4ec),blk=std(0x111111);
  const body=sph(.2,c,0,.16,0,8);body.scale.set(1,.8,1.15);g.add(body);
  g.add(sph(.13,belly,0,.13,.08,7));
  const head=pivot(g,0,.27,.08);
  head.add(sph(.15,c,0,0,.02,8));
  [-1,1].forEach(s=>{
    head.add(sph(.055,white,s*.08,.08,.08,6));
    head.add(sph(.025,blk,s*.08,.085,.12,5));
  });
  const legs=[];
  [-1,1].forEach(s=>{
    const b=pivot(g,s*.19,.1,-.08);
    b.add(box(.08,.05,.22,c,0,0,-.1));legs.push(b);
    const f=pivot(g,s*.16,.06,.12);
    f.add(box(.07,.04,.18,c,0,0,.08));legs.push(f);
  });
  g.userData={legs};g.scale.setScalar(1.4);
  return shade(g);
}
function buildLilyPad(){
  const g=new THREE.Group();
  g.add(cyl(.62,.62,.025,std(0x3f7a34),0,0,0,10));
  return g;
}
function spawnFrogs(){
  LAKES.forEach(L=>{
    const wy=L.waterY==null?.05:L.waterY;
    for(let i=0;i<2;i++){
      const a=rnd(0,TAU),rr=L.r*rnd(.55,.85);
      const x=L.x+Math.cos(a)*rr,z=L.z+Math.sin(a)*rr;
      const pad=buildLilyPad();
      pad.position.set(x,wy+.012,z);pad.rotation.y=rnd(0,TAU);pad.scale.setScalar(rnd(.8,1.3));
      scene.add(pad);lilyPads.push(pad);
      const g=buildFrog();
      g.position.set(x,wy+.045,z);
      scene.add(g);
      frogs.push({g,cx:x,cz:z,ang:rnd(0,TAU),rad:rnd(.25,.55),sp:rnd(.2,.5)*(rand()<.5?-1:1),ph:rnd(0,TAU),wy});
    }
  });
  /* frogs sit on lily pads in the rivers too */
  RIVERS.forEach(R=>{
    const wy=R.waterY==null?.05:R.waterY;
    for(let i=0;i<2;i++){
      const s=riverSpot(R);
      const pad=buildLilyPad();
      pad.position.set(s.x,wy+.012,s.z);pad.rotation.y=rnd(0,TAU);pad.scale.setScalar(rnd(.75,1.1));
      scene.add(pad);lilyPads.push(pad);
      const g=buildFrog();
      g.position.set(s.x,wy+.045,s.z);
      scene.add(g);
      frogs.push({g,cx:s.x,cz:s.z,ang:rnd(0,TAU),rad:rnd(.2,.4),sp:rnd(.2,.45)*(rand()<.5?-1:1),ph:rnd(0,TAU),wy});
    }
  });
}
/* a frog snaps at whatever insect comes within a tongue's length of its pad */
function frogSnap(f,dt,sitY){
  f.eatT=(f.eatT==null?Math.random()*4:f.eatT)-dt;
  if(f.eatT>0)return;
  f.eatT=.6;
  const q=insects.preyNear('frog',f.cx,f.cz,1.6);
  if(!q||Math.abs(q.g.position.y-sitY)>1.8)return;
  f.face=Math.atan2(q.g.position.x-f.cx,q.g.position.z-f.cz);f.turnT=3+Math.random()*4;f.k=.0001;
  insects.kill(q,true);f.eatT=15+Math.random()*20;
}
/* Frogs sit on their lily pads, throats pulsing, shuffling round now and then
   and croaking toward dusk. Come too close and they leap off, plop into the
   water and stay under until you have gone; then they haul themselves back. */
function updateFrogs(dt,t){
  for(let i=0;i<frogs.length;i++){
    const f=frogs[i],g=f.g,p=g.position,legs=g.userData.legs;
    const dx=f.cx-P.x,dz=f.cz-P.z,d2=dx*dx+dz*dz;
    if(d2>200*200)continue;
    if(f.mode===undefined){f.mode='sit';f.face=f.ang;f.turnT=1+Math.random()*5;f.vt=2+Math.random()*8;f.k=0;p.set(f.cx,f.wy+.045,f.cz);g.rotation.set(0,f.face,0);}
    const sitY=f.wy+.045;
    if(f.mode==='sit'){
      const near=state==='play'&&d2<(plSpd>4?44:17);
      const sc=heardScare(f.cx,f.cz);
      if(near||(sc&&sc.t!==f.scT)){
        if(sc)f.scT=sc.t;
        /* jump away from whatever came, off the pad and into the water */
        f.mode='leap';f.k=0;f.face=near?Math.atan2(dx,dz)+(Math.random()-.5)*.8:Math.random()*TAU;
        f.lx=f.cx+Math.sin(f.face)*1.5;f.lz=f.cz+Math.cos(f.face)*1.5;
        g.rotation.y=f.face;
      }else{
        frogSnap(f,dt,sitY);
        f.turnT-=dt;
        if(f.turnT<=0){f.turnT=3+Math.random()*7;f.face+=(Math.random()-.5)*2.2;f.k=.0001;}
        /* a shuffle on the spot to face somewhere new */
        if(f.k>0){f.k+=dt/.28;if(f.k>=1)f.k=0;}
        const hop=f.k>0?Math.sin(Math.PI*f.k):0;
        g.rotation.y+=angDiff(g.rotation.y,f.face)*Math.min(1,dt*9);
        p.set(f.cx,sitY+hop*.07,f.cz);
        /* throat and flanks pump as it breathes */
        const br=Math.sin(t*5.5+f.ph);
        g.scale.set(1.4*(1+br*.035),1.4*(1-br*.02),1.4);
        g.rotation.x=0;g.rotation.z=0;
        for(let k=0;k<legs.length;k++)legs[k].rotation.x=k%2?hop*.3:-hop*.5;
        f.vt-=dt;
        if(f.vt<=0){
          const dusk=nightFlag||dayT>.42||dayT<.04;
          f.vt=dusk?1.5+Math.random()*4:9+Math.random()*16;
          if(state==='play'&&d2<34*34&&stormIntensity<.5)voices.say('croak',f.cx,f.cz,{pitch:.8+(f.ph%1)*.5});
        }
      }
    }else if(f.mode==='leap'){
      f.k+=dt/.5;
      const k=Math.min(1,f.k);
      p.set(f.cx+(f.lx-f.cx)*k,sitY+Math.sin(Math.PI*k)*.55-k*.12,f.cz+(f.lz-f.cz)*k);
      g.rotation.x=-.7+k*1.5;
      /* hind legs kick straight out behind, fronts reach for the water */
      for(let n=0;n<legs.length;n++)legs[n].rotation.x=n%2?-.5*(1-k):1.25*Math.sin(Math.PI*Math.min(1,k*1.4));
      if(k>=1){
        f.mode='under';f.k=4+Math.random()*4;g.visible=false;
        burst(f.lx,f.wy+.05,f.lz,0xbfe6ff,7);voices.say('plop',f.lx,f.lz);
      }
    }else if(f.mode==='under'){
      f.k-=dt;
      if(f.k<=0){if(state==='play'&&d2<64)f.k=1.5;else{f.mode='climb';f.k=0;g.visible=true;f.face=Math.atan2(f.cx-f.lx,f.cz-f.lz);g.rotation.set(0,f.face,0);}}
    }else{
      /* back out of the water and onto the pad in one wet hop */
      f.k+=dt/.45;
      const k=Math.min(1,f.k);
      p.set(f.lx+(f.cx-f.lx)*k,sitY-.1*(1-k)+Math.sin(Math.PI*k)*.3,f.lz+(f.cz-f.lz)*k);
      g.rotation.x=-.4*(1-k);
      for(let n=0;n<legs.length;n++)legs[n].rotation.x=n%2?0:.9*Math.sin(Math.PI*k);
      if(k>=1){f.mode='sit';f.k=0;f.turnT=1+Math.random()*3;g.rotation.x=0;}
    }
  }
}

const pets=[];
function buildCat(){
  const g=new THREE.Group(),cols=[0xe08a3a,0x8a8a90,0x2b2b2e,0xf2efe6,0xb07a4a];
  const c=std(cols[Math.floor(rand()*cols.length)]),pink=std(0xf2a6b5),eye=std(0x6fd04a),blk=std(0x111111);
  g.add(box(.3,.28,.7,c,0,.38,0));
  const head=pivot(g,0,.52,.38);head.add(box(.28,.26,.26,c,0,0,.06));
  [-1,1].forEach(s=>{earOn(head,cone(.06,.13,c,s*.09,.18,.04,4));eyeOn(head,sph(.03,eye,s*.07,.03,.2,6));eyeOn(head,sph(.014,blk,s*.07,.03,.225,5));});
  head.add(box(.05,.04,.03,pink,0,-.03,.2));
  const tail=pivot(g,0,.46,-.35);tail.rotation.x=-.8;tail.add(box(.06,.06,.45,c,0,0,-.22));
  const legs=[];[[-.1,.25],[.1,.25],[-.1,-.25],[.1,-.25]].forEach(p=>{const l=pivot(g,p[0],.26,p[1]);l.add(box(.08,.26,.08,c,0,-.13,0));legs.push(l);});
  g.userData={head,tail,legs};return shade(g);
}
function buildDog(){
  const g=new THREE.Group(),cols=[0x9a6a3a,0xd8b070,0x2a2420,0xe8e2d0];
  const c=std(cols[Math.floor(rand()*cols.length)]),ear=std(0x3a2a1c),snout=std(0xe6d3b3),blk=std(0x111111);
  g.add(box(.4,.4,.95,c,0,.62,0));
  const head=pivot(g,0,.88,.55);head.add(box(.34,.32,.36,c,0,0,.08));
  head.add(box(.2,.16,.22,snout,0,-.06,.34));head.add(box(.08,.06,.06,blk,0,.0,.46));
  [-1,1].forEach(s=>{const e=box(.1,.22,.07,ear,s*.19,.06,.02);e.rotation.z=s*.3;earOn(head,e);eyeOn(head,sph(.03,blk,s*.09,.08,.27,6));});
  const tail=pivot(g,0,.78,-.5);tail.rotation.x=-.6;tail.add(box(.07,.07,.42,c,0,0,-.2));
  const legs=[];[[-.14,.35],[.14,.35],[-.14,-.35],[.14,-.35]].forEach(p=>{const l=pivot(g,p[0],.45,p[1]);l.add(box(.12,.45,.12,c,0,-.22,0));legs.push(l);});
  g.userData={head,tail,legs};return shade(g);
}
function buildBunny(){
  const g=new THREE.Group();
  const c=std(0xe9e3db),pink=std(0xf2c4cc),blk=std(0x111111),wh=std(0xffffff);
  const body=sph(.3,c,0,.4,0,9);body.scale.set(1,.9,1.3);g.add(body);
  const head=pivot(g,0,.58,.42);
  head.add(sph(.22,c,0,0,0,9));
  [-1,1].forEach(s=>{
    const e=box(.11,.44,.06,pink,s*.12,.32,-.05);e.rotation.z=s*.15;e.rotation.x=-.12;earOn(head,e);
    eyeOn(head,sph(.04,blk,s*.11,.05,.18,6));
  });
  head.add(sph(.045,pink,0,-.03,.22,6));
  const tail=pivot(g,0,.42,-.44);tail.add(sph(.13,wh,0,0,0,7));
  const legs=[];[[-.15,.24],[.15,.24],[-.15,-.22],[.15,-.22]].forEach(p=>{const l=pivot(g,p[0],.26,p[1]);l.add(box(.13,.28,.17,c,0,-.14,0));legs.push(l);});
  g.userData={head,tail,legs};return shade(g);
}
function buildSheep() {
  const g=new THREE.Group();
  const wool=std(0xf0eee4), face=std(0x2a2a2c), blk=std(0x111111);
  const body=sph(.8,wool,0,.96,0,10);body.scale.set(1,.9,1.4);g.add(body);
  const head=pivot(g,0,1.36,.96);
  head.add(box(.48,.56,.64,face,0,0,.24));
  head.add(sph(.48,wool,0,.24,0,8));
  [-1,1].forEach(s=>{
    const ear=box(.24,.1,.1,face,s*.32,.08,.16);ear.rotation.z=-s*.4;earOn(head,ear);
    eyeOn(head,sph(.048,blk,s*.24,.08,.51,5));
  });
  const tail=pivot(g,0,.96,-1.04); tail.add(sph(.24,wool,0,0,0,6)); tail.rotation.x=-.4;
  const legs=[];[[-.32,.56],[.32,.56],[-.32,-.64],[.32,-.64]].forEach(p=>{
    const l=pivot(g,p[0],.64,p[1]);
    l.add(box(.19,.64,.19,face,0,-.32,0));
    legs.push(l);
  });
  g.userData={head,tail,legs}; return shade(g);
}
function buildChicken() {
  const g=new THREE.Group();
  const bodyC=std(rand()<.5?0xffffff:0x8a5a2b), red=std(0xd83a2a), beak=std(0xf0c030), blk=std(0x111111);
  const body=sph(.25,bodyC,0,.3,0,8); body.scale.set(1,.95,1.2); g.add(body);
  const head=pivot(g,0,.5,.25);
  head.add(sph(.15,bodyC,0,0,0,7));
  head.add(cone(.05,.12,beak,0,-.02,.16,4)); head.children[1].rotation.x=Math.PI/2;
  head.add(box(.04,.1,.08,red,0,.15,0));
  head.add(box(.04,.08,.06,red,0,-.1,.08));
  [-1,1].forEach(s=>eyeOn(head,sph(.02,blk,s*.09,.03,.1,5)));
  const tail=pivot(g,0,.35,-.25);
  const tf=box(.08,.2,.15,bodyC,0,.08,-.08); tf.rotation.x=-.4; tail.add(tf);
  const legs=[];[[-.1,.15],[.1,.15]].forEach(p=>{
    const l=pivot(g,p[0],.15,0);
    l.add(box(.04,.15,.04,beak,0,-.07,0));
    l.add(box(.08,.02,.1,beak,0,-.14,.03));
    legs.push(l);
  });
  g.userData={head,tail,legs}; return shade(g);
}
function buildWolf(){
  const g=new THREE.Group();
  const c=std(0x8d9199),dk=std(0x565b62),lt=std(0xc9cdd3),blk=std(0x111111);
  const body=box(.52,.56,1.25,c,0,.92,0);g.add(body);
  g.add(box(.46,.14,1.1,dk,0,1.24,-.05));
  const head=pivot(g,0,1.22,.72);
  head.add(box(.42,.4,.46,c,0,0,0));
  head.add(box(.28,.24,.34,lt,0,-.07,.38));
  head.add(box(.13,.1,.11,blk,0,-.03,.57));
  [-1,1].forEach(s=>{
    const e=cone(.09,.26,dk,s*.15,.28,-.05,4);e.rotation.z=s*.14;earOn(head,e);
    eyeOn(head,sph(.045,blk,s*.12,.07,.22,6));
  });
  const tail=pivot(g,0,1.02,-.68);tail.rotation.x=-.55;
  tail.add(box(.16,.16,.62,dk,0,0,-.31));tail.add(sph(.09,lt,0,0,-.62,6));
  const legs=[];[[-.19,.48],[.19,.48],[-.19,-.48],[.19,-.48]].forEach(p=>{const l=pivot(g,p[0],.68,p[1]);l.add(box(.16,.68,.16,c,0,-.34,0));l.add(box(.18,.11,.22,dk,0,-.67,.03));legs.push(l);});
  g.userData={head,tail,legs};return shade(g);
}
function buildBear(){
  const g=new THREE.Group(),cols=[0x5a3a24,0x24201e,0x7a5a3a];
  const c=std(cols[Math.floor(rand()*cols.length)]),tan=std(0xc9a27e),blk=std(0x111111);
  g.add(box(1.1,1.0,1.7,c,0,1.0,0));g.add(box(1.0,.5,.7,c,0,1.55,.4));
  const head=pivot(g,0,1.4,1.1);head.add(box(.6,.55,.6,c,0,0,.15));
  head.add(box(.32,.25,.3,tan,0,-.1,.55));head.add(box(.1,.08,.06,blk,0,-.02,.72));
  [-1,1].forEach(s=>{earOn(head,sph(.12,c,s*.25,.32,0,6));eyeOn(head,sph(.04,blk,s*.18,.1,.42,5));});
  const tail=pivot(g,0,1.2,-.9);tail.add(sph(.12,c,0,0,-.05,6));
  const legs=[];[[-.4,.6],[.4,.6],[-.4,-.6],[.4,-.6]].forEach(p=>{const l=pivot(g,p[0],.6,p[1]);l.add(box(.35,.6,.35,c,0,-.3,0));legs.push(l);});
  g.userData={head,tail,legs};return shade(g);
}
function buildDeer(){
  const g=new THREE.Group();
  const c=std(0xb98a52),belly=std(0xf0e6d0),dk=std(0x2a2118),anl=std(0xe8dcc0),blk=std(0x111111);
  g.add(box(.5,.55,1.3,c,0,1.25,0));g.add(box(.42,.12,1.1,belly,0,1.0,0));
  /* the neck hangs off a joint at the shoulder so the head can reach the grass */
  const np=pivot(g,0,1.43,.56);
  const neck=box(.22,.7,.26,c,0,.32,.14);neck.rotation.x=.4;np.add(neck);
  const head=pivot(np,0,.62,.39);head.rotation.x=.4;head.add(box(.2,.22,.45,c,0,-.05,.2));
  [-1,1].forEach(s=>{
    const a=box(.04,.5,.04,anl,s*.09,.3,0);a.rotation.z=-s*.3;head.add(a);
    const t=box(.03,.25,.03,anl,s*.17,.5,.04);t.rotation.z=-s*.6;head.add(t);
    const e=cone(.05,.16,c,s*.14,.1,-.04,4);e.rotation.z=-s*1.1;earOn(head,e);
    eyeOn(head,sph(.025,blk,s*.1,.02,.3,5));
  });
  head.add(box(.06,.05,.04,blk,0,-.03,.43));
  const tail=pivot(g,0,1.45,-.66);tail.add(box(.12,.16,.08,belly,0,0,-.04));
  const legs=[];[[-.17,.5],[.17,.5],[-.17,-.5],[.17,-.5]].forEach(p=>{const l=pivot(g,p[0],.95,p[1]);l.add(box(.11,.95,.11,c,0,-.475,0));l.add(box(.13,.1,.15,dk,0,-.9,0));legs.push(l);});
  g.userData={head,tail,legs,neck:np};return shade(g);
}
function buildHorse(){
  const g=new THREE.Group(),cols=[0x7a4a2a,0x3a2a22,0xe8e2d4,0xa8642e,0x9a9a9e];
  const c=std(cols[Math.floor(rand()*cols.length)]),mane=std(0x241812),hoof=std(0x1a1410),blk=std(0x111111);
  g.add(box(.75,.85,1.8,c,0,1.35,0));
  const np=pivot(g,0,1.55,.78);
  const neck=box(.4,1.0,.45,c,0,.45,.22);neck.rotation.x=.45;np.add(neck);
  const head=pivot(np,0,.9,.52);head.rotation.x=.55;head.add(box(.3,.32,.8,c,0,-.12,.3));
  [-1,1].forEach(s=>{earOn(head,cone(.06,.2,c,s*.1,.18,-.05,4));eyeOn(head,sph(.035,blk,s*.16,0,.2,6));});
  const mn=box(.08,.9,.16,mane,0,.6,0);mn.rotation.x=.45;np.add(mn);
  const tail=pivot(g,0,1.7,-.95);tail.add(box(.12,.9,.14,mane,0,-.45,-.05));
  const legs=[];[[-.28,.7],[.28,.7],[-.28,-.7],[.28,-.7]].forEach(p=>{const l=pivot(g,p[0],.95,p[1]);l.add(box(.2,.95,.2,c,0,-.475,0));l.add(box(.22,.12,.24,hoof,0,-.9,0));legs.push(l);});
  g.userData={head,tail,legs,neck:np};return shade(g);
}
function buildCamel(){
  const g=new THREE.Group(),cols=[0xc9a165,0xb98e52,0xd7b57c],c=std(cols[Math.floor(rand()*cols.length)]),dk=std(0x8e6c3e),blk=std(0x14100c),hoof=std(0x5a4630);
  g.add(box(.8,.9,2.1,c,0,1.6,0));
  const hump1=sph(.62,c,0,2.12,-.42,8);hump1.scale.set(1,.68,1.15);g.add(hump1);
  const hump2=sph(.55,c,0,2.0,.5,8);hump2.scale.set(1,.6,1.1);g.add(hump2);
  const np=pivot(g,0,1.95,.76);
  const neck=box(.34,1.3,.4,c,0,.6,.24);neck.rotation.x=.38;np.add(neck);
  const head=pivot(np,0,1.23,.62);head.rotation.x=.32;
  head.add(box(.34,.36,.85,c,0,0,.3));
  head.add(box(.28,.2,.3,dk,0,.12,.72));
  eyeOn(head,sph(.04,blk,-.12,.13,.5,5));eyeOn(head,sph(.04,blk,.12,.13,.5,5));
  const earL=cone(.05,.18,dk,-.14,.26,-.08,4);earL.rotation.z=.3;earOn(head,earL);
  const earR=cone(.05,.18,dk,.14,.26,-.08,4);earR.rotation.z=-.3;earOn(head,earR);
  const tail=pivot(g,0,1.9,-1.05);tail.add(box(.1,.7,.1,dk,0,-.3,0));
  const legs=[];[[-.3,.75],[.3,.75],[-.3,-.75],[.3,-.75]].forEach(p=>{const l=pivot(g,p[0],1.15,p[1]);l.add(box(.22,1.15,.22,c,0,-.575,0));l.add(box(.3,.14,.3,hoof,0,-1.08,0));legs.push(l);});
  g.userData={head,tail,legs,neck:np};return shade(g);
}
function buildCobra(){
  const g=new THREE.Group();
  const body=std(0x9c7a36),dark=std(0x5a4418),belly=std(0xdcc98e),
        hoodM=std(0x6a4c1a),hoodIn=std(0xd9b45a),red=std(0xc9342a),
        eye=std(0x111111),amber=std(0xe0a33a),fangM=std(0xf2e9cc);
  /* same segmented body rig as the grass snake, so the cobra slithers identically */
  const segs=[],N=12,segL=.2;
  let parent=g;
  for(let i=0;i<N;i++){
    const p=pivot(parent,0,i?0:.10,i?-segL:0);
    const k=i/(N-1),r=.17*(1-k*.73)+.022;
    const s=sph(r,body,0,0,-segL*.5,9);
    s.scale.set(1.02,.62,1.85);
    p.add(s);
    if(i%2===0&&i<N-2){
      const dm=box(r*.92,.018,segL*.82,dark,0,r*.5,-segL*.5);
      dm.rotation.y=Math.PI/4;p.add(dm);
    }
    segs.push(p);parent=p;
  }
  /* pale belly line */
  const bl=sph(.15,belly,0,.04,.02,8);bl.scale.set(.9,.45,2.3);g.add(bl);
  /* raised S-neck carrying the hood */
  const neck=pivot(g,0,.16,.30);
  const n1=cyl(.12,.20,.50,body,0,.24,0,8);n1.rotation.x=.20;neck.add(n1);
  const n2=pivot(neck,0,.48,0);
  const n3=cyl(.08,.13,.36,body,0,.17,0,8);n3.rotation.x=-.28;n2.add(n3);
  /* hooded head: head proud at the top, the fan spreading down and out behind it */
  const head=pivot(n2,0,.38,.06);
  const hs=new THREE.Shape();
  hs.moveTo(0,.14);
  hs.bezierCurveTo(.12,.14,.24,.06,.32,-.10);
  hs.bezierCurveTo(.37,-.34,.30,-.60,0,-.80);
  hs.bezierCurveTo(-.30,-.60,-.37,-.34,-.32,-.10);
  hs.bezierCurveTo(-.24,.06,-.12,.14,0,.14);
  const hg=new THREE.ExtrudeGeometry(hs,{depth:.09,bevelEnabled:true,bevelThickness:.03,bevelSize:.03,bevelSegments:2,curveSegments:14});
  hg.translate(0,0,-.045);
  const hood=new THREE.Mesh(hg,hoodM);hood.castShadow=true;head.add(hood);
  /* the twin "spectacle" mark on the back of the hood */
  [-1,1].forEach(s=>{const sp=sph(.075,hoodIn,s*.135,-.28,.075,8);sp.scale.set(1,.98,.16);head.add(sp);});
  head.add(box(.13,.04,.022,hoodIn,0,-.28,.082));
  /* rounded skull with a blunt snout, so the head reads as a reptile, not a box */
  const skull=sph(.26,body,0,.04,.20,10);skull.scale.set(1.05,.62,1.15);head.add(skull);
  head.add(box(.28,.13,.22,body,0,-.005,.52));
  const nose=sph(.11,body,0,-.005,.61,8);nose.scale.set(1.1,.85,.75);head.add(nose);
  head.add(box(.24,.05,.34,belly,0,-.05,.30));
  head.add(box(.05,.014,.30,dark,0,.192,.16));
  [-1,1].forEach(s=>{
    head.add(sph(.075,amber,s*.205,.115,.29,7));
    head.add(sph(.032,eye,s*.205,.115,.352,6));
    head.add(sph(.016,eye,s*.052,.018,.70,4));
    const fang=cone(.019,.12,fangM,s*.08,-.075,.60,4);fang.rotation.x=Math.PI;head.add(fang);
  });
  head.add(box(.21,.016,.022,dark,0,-.055,.665));
  /* a hinged lower jaw so the mouth can gape when it strikes */
  const jaw=pivot(head,0,-.045,.16);
  jaw.add(box(.22,.055,.34,body,0,-.01,.15));
  jaw.add(box(.18,.03,.17,belly,0,-.043,.34));
  const tongue=new THREE.Group();tongue.position.set(0,-.035,.34);tongue.visible=false;jaw.add(tongue);
  [-1,1].forEach(s=>{const f=box(.026,.018,.24,red,s*.032,-.005,.11);f.rotation.y=s*.22;tongue.add(f);});
  g.userData={head,jaw,tongue,neck,neck2:n2,hood,segs,spine:segs[0],rings:[],legs:[],tail:null};
  return shade(g);
}
/* a slender green grass snake: long segmented body, no hood, quick tongue */
function buildSnake(){
  const g=new THREE.Group();
  const body=std(0x5f7d3f),dark=std(0x435c2c),belly=std(0xd9d3a0),
        pattern=std(0x2f4420),eye=std(0x14180c),amber=std(0xe0a33a),red=std(0xb83232);
  const segs=[],N=12,segL=.19;
  let parent=g;
  for(let i=0;i<N;i++){
    const p=pivot(parent,0,i?0:.11,i?-segL:0);
    const t=i/(N-1),r=.16*(1-t*.76)+.02;
    const s=sph(r,body,0,0,-segL*.5,9);
    s.scale.set(1.02,.58,1.85);
    p.add(s);
    if(i%2===0&&i<N-2){
      const dm=box(r*.92,.018,segL*.8,pattern,0,r*.5,-segL*.5);
      dm.rotation.y=Math.PI/4;p.add(dm);
    }
    segs.push(p);parent=p;
  }
  /* pale belly line */
  const bl=sph(.135,belly,0,.035,.02,8);bl.scale.set(.9,.45,2.3);g.add(bl);
  /* neck and a small, unhooded head */
  const head=pivot(g,0,.20,.36);
  const skull=sph(.145,body,0,0,.02,9);skull.scale.set(1,.78,1.5);head.add(skull);
  const snout=box(.115,.075,.18,body,0,-.01,.17);head.add(snout);
  head.add(box(.09,.032,.13,belly,0,-.055,.19));
  [-1,1].forEach(s=>{
    head.add(sph(.038,amber,s*.082,.045,.05,6));
    head.add(box(.016,.032,.032,eye,s*.082,.05,.075));
  });
  const jaw=pivot(head,0,-.05,.12);
  jaw.add(box(.10,.03,.16,body,0,-.012,.05));
  const tongue=new THREE.Group();tongue.position.set(0,-.045,.13);tongue.visible=false;jaw.add(tongue);
  [-1,1].forEach(s=>{const f=box(.014,.012,.18,red,s*.02,-.01,.09);f.rotation.y=s*.26;tongue.add(f);});
  g.userData={head,jaw,tongue,segs,spine:segs[0],rings:[],legs:[],tail:null};
  return shade(g);
}
function buildPenguin(){
  const g=new THREE.Group(),blk=std(0x202a36),white=std(0xf7fafc),org=std(0xf0a12a),eye=std(0x101418);
  const body=sph(.42,blk,0,.52,0,10);body.scale.set(.92,1.3,.86);g.add(body);
  const belly=sph(.34,white,0,.5,.12,10);belly.scale.set(.82,1.15,.55);g.add(belly);
  const head=pivot(g,0,.98,.02);head.add(sph(.26,blk,0,0,0,9));
  head.add(sph(.19,white,0,-.02,.12,8));
  const beak=cone(.08,.24,org,0,-.03,.3,6);beak.rotation.x=Math.PI/2;head.add(beak);
  eyeOn(head,sph(.035,eye,-.1,.05,.2,5));eyeOn(head,sph(.035,eye,.1,.05,.2,5));
  const flips=[];[-1,1].forEach(s=>{const f=pivot(g,s*.36,.66,0);f.rotation.z=s*.18;f.add(box(.1,.52,.26,blk,0,-.22,0));flips.push(f);});
  const feet=[];[[-.15,.1],[.15,.1]].forEach(p=>{const l=pivot(g,p[0],.1,p[1]);l.add(box(.17,.06,.3,org,0,-.03,.04));feet.push(l);});
  g.userData={head,tail:null,legs:feet,flips};return shade(g);
}
function buildPolarBear(){
  const g=new THREE.Group(),c=std(0xeef3f8),pale=std(0xd7e2ec),blk=std(0x141414);
  g.add(box(1.15,1.05,1.8,c,0,1.05,0));g.add(box(1.05,.5,.75,pale,0,1.62,.42));
  const head=pivot(g,0,1.45,1.18);head.add(box(.66,.6,.66,c,0,0,.16));
  head.add(box(.34,.26,.32,pale,0,-.1,.6));head.add(box(.11,.09,.07,blk,0,-.02,.78));
  [-1,1].forEach(s=>{earOn(head,sph(.13,c,s*.28,.34,0,6));eyeOn(head,sph(.045,blk,s*.19,.1,.48,5));});
  const tail=pivot(g,0,1.25,-.95);tail.add(sph(.14,c,0,0,-.04,6));
  const legs=[];[[-.42,.62],[.42,.62],[-.42,-.62],[.42,-.62]].forEach(p=>{const l=pivot(g,p[0],.62,p[1]);l.add(box(.38,.62,.38,c,0,-.31,0));legs.push(l);});
  g.userData={head,tail,legs};return shade(g);
}

/* ---------- savanna animals ---------- */
function buildLion(){
  const g=new THREE.Group();
  const fur=std(0xc99a54),mane=std(0x8a5a2a),belly=std(0xe8d4a8),dk=std(0x2a1a10),blk=std(0x111111),amber=std(0xe0b040);
  g.add(box(.62,.64,1.5,fur,0,1.02,0));g.add(box(.5,.18,1.24,belly,0,.74,0));
  const head=pivot(g,0,1.35,.86);
  head.add(sph(.34,mane,0,.02,-.1,10));head.add(sph(.26,fur,0,.05,.12,9));
  head.add(box(.22,.16,.18,belly,0,-.03,.3));head.add(box(.14,.06,.05,dk,0,.03,.4));
  [-1,1].forEach(s=>{
    earOn(head,cone(.07,.14,mane,s*.2,.23,-.02,5));
    eyeOn(head,sph(.045,amber,s*.11,.09,.25,6));eyeOn(head,sph(.02,blk,s*.11,.09,.288,5));
  });
  head.add(box(.18,.018,.02,dk,0,-.1,.37));
  const tail=pivot(g,0,1.06,-.78);tail.rotation.x=-.55;
  tail.add(box(.07,.07,.66,fur,0,0,-.33));tail.add(sph(.1,mane,0,0,-.7,6));
  const legs=[];[[-.2,.5],[.2,.5],[-.2,-.5],[.2,-.5]].forEach(p=>{
    const l=pivot(g,p[0],.64,p[1]);l.add(box(.17,.64,.2,fur,0,-.32,0));l.add(box(.2,.1,.23,belly,0,-.6,.02));legs.push(l);
  });
  g.userData={head,tail,legs};return shade(g);
}
function buildTiger(){
  const g=new THREE.Group();
  const fur=std(0xd9822e),dark=std(0x2a1a10),white=std(0xf4ead6),blk=std(0x111111),amber=std(0xe8c040);
  g.add(box(.6,.62,1.55,fur,0,1.02,0));g.add(box(.5,.2,1.3,white,0,.74,0));
  for(let i=0;i<6;i++)g.add(box(.62,.05,.07,dark,0,1.35,-.62+i*.25));
  const head=pivot(g,0,1.32,.93);
  head.add(sph(.29,fur,0,.02,.08,9));head.add(box(.12,.1,.14,white,0,-.06,.32));
  head.add(box(.05,.04,.04,blk,0,.02,.39));
  [-1,1].forEach(s=>{
    earOn(head,cone(.07,.12,fur,s*.2,.21,-.02,5));
    eyeOn(head,sph(.045,amber,s*.11,.08,.23,6));eyeOn(head,sph(.02,blk,s*.11,.08,.266,5));
    head.add(box(.03,.12,.03,dark,s*.27,.02,.08));
  });
  const tail=pivot(g,0,1.05,-.8);tail.rotation.x=-.45;
  tail.add(box(.08,.08,.8,fur,0,0,-.4));
  for(let i=0;i<4;i++)tail.add(box(.085,.085,.04,dark,0,0,-.18-i*.16));
  const legs=[];[[-.19,.5],[.19,.5],[-.19,-.5],[.19,-.5]].forEach(p=>{
    const l=pivot(g,p[0],.64,p[1]);l.add(box(.17,.64,.19,fur,0,-.32,0));
    l.add(box(.19,.09,.22,white,0,-.6,.02));l.add(box(.18,.04,.04,dark,0,-.3,0));legs.push(l);
  });
  g.userData={head,tail,legs};return shade(g);
}
function buildElephant(){
  const g=new THREE.Group();
  const c=std(0x8b8d92),dk=std(0x6e7076),pale=std(0xb9bcc0),blk=std(0x141414),ivory=std(0xf2ead2);
  const body=sph(1,c,0,1.95,-.1,10);body.scale.set(1.1,.9,1.6);g.add(body);
  g.add(sph(.62,pale,0,1.55,.05,9));
  const head=pivot(g,0,2.12,1.28);
  head.add(sph(.52,c,0,.05,.12,10));
  head.add(sph(.34,c,0,.42,.02,8));
  const flaps=[];
  [-1,1].forEach(s=>{
    const e=new THREE.Mesh(new THREE.SphereGeometry(.6,8,7),dk);
    e.scale.set(.16,.95,.72);e.position.set(s*.5,.14,-.02);e.rotation.y=s*.34;e.rotation.z=s*.1;head.add(e);flaps.push(e);
    eyeOn(head,sph(.05,blk,s*.2,.28,.52,5));
    const t=cone(.075,.8,ivory,s*.19,-.28,.46,5);t.rotation.x=1.5;t.rotation.z=s*.14;head.add(t);
  });
  const trunk=pivot(head,0,-.18,.4);
  const trunkSegs=[];
  let par=trunk;
  for(let i=0;i<6;i++){
    const seg=pivot(par,0,-.18,0);
    const r=.17-i*.02;
    seg.add(cyl(r*.88,r,.36,c,0,-.18,0,7));
    seg.rotation.x=i===0?.35:(i<3?.1:-.12);trunkSegs.push(seg);par=seg;
  }
  const tail=pivot(g,0,2.0,-1.45);tail.add(box(.07,.8,.07,dk,0,-.4,0));tail.add(sph(.09,blk,0,-.84,0,5));
  const legs=[];[[-.42,.7],[.42,.7],[-.42,-.7],[.42,-.7]].forEach(p=>{
    const l=pivot(g,p[0],1.22,p[1]);l.add(box(.4,1.22,.4,dk,0,-.61,0));l.add(box(.46,.16,.5,c,0,-1.14,0));legs.push(l);
  });
  g.userData={head,tail,legs,trunk,trunkSegs,flaps};return shade(g);
}
function buildZebra(){
  const g=new THREE.Group();
  const wh=std(0xf2efe6),blk=std(0x22201c),dk=std(0x2a2118),blk2=std(0x111111);
  g.add(box(.62,.7,1.5,wh,0,1.3,0));
  for(let i=0;i<7;i++)g.add(box(.64,.5,.08,blk,0,1.32,-.62+i*.21));
  g.add(box(.5,.2,1.4,wh,0,1.03,0));
  const np=pivot(g,0,1.44,.57);
  const neck=box(.28,.9,.32,wh,0,.41,.18);neck.rotation.x=.42;np.add(neck);
  for(let i=0;i<3;i++){const s=box(.3,.1,.34,blk,0,.28+i*.17,.05+i*.06);s.rotation.x=.42;np.add(s);}
  const head=pivot(np,0,1.06,.45);head.rotation.x=.5;
  head.add(box(.3,.3,.62,wh,0,-.05,.24));
  [-1,1].forEach(s=>{
    earOn(head,cone(.06,.22,wh,s*.1,.2,-.02,4));
    head.add(cone(.028,.11,blk2,s*.1,.34,-.06,4));
    eyeOn(head,sph(.035,blk2,s*.14,.02,.2,5));
    head.add(box(.03,.16,.03,blk,s*.11,.14,.26));
  });
  head.add(box(.26,.06,.1,dk,0,-.1,.55));
  np.add(box(.09,.18,.9,blk,0,.74,.15));
  const tail=pivot(g,0,1.55,-.8);tail.add(box(.09,.9,.12,blk,0,-.45,-.04));
  const legs=[];[[-.24,.58],[.24,.58],[-.24,-.58],[.24,-.58]].forEach(p=>{
    const l=pivot(g,p[0],.9,p[1]);l.add(box(.17,.9,.17,wh,0,-.45,0));
    l.add(box(.18,.07,.19,blk,0,-.4,0));l.add(box(.2,.12,.22,dk,0,-.86,0));legs.push(l);
  });
  g.userData={head,tail,legs,neck:np};return shade(g);
}
function buildMeerkat(){
  const g=new THREE.Group();
  const c=std(0xc9a26a),dk=std(0x6a4a2a),pale=std(0xe8d8b8),blk=std(0x111111);
  const body=sph(.22,c,0,.42,0,9);body.scale.set(.95,1.5,.95);g.add(body);
  g.add(sph(.16,pale,0,.4,.13,8));
  const head=pivot(g,0,.78,.02);
  head.add(sph(.17,c,0,0,.02,8));
  head.add(box(.2,.08,.16,pale,0,-.05,.12));head.add(box(.06,.03,.03,blk,0,-.01,.19));
  [-1,1].forEach(s=>{
    head.add(box(.06,.08,.02,dk,s*.09,.02,.14));eyeOn(head,sph(.015,blk,s*.09,.015,.155,5));
    head.add(sph(.035,c,s*.14,.12,-.01,5));
  });
  const tail=pivot(g,0,.25,-.18);tail.rotation.x=-.9;
  tail.add(box(.05,.05,.5,c,0,0,-.24));tail.add(sph(.06,dk,0,0,-.48,5));
  const legs=[];[[-.1,.08],[.1,.08]].forEach(p=>{
    const l=pivot(g,p[0],.18,0);l.add(box(.07,.18,.08,c,0,-.09,0));legs.push(l);
    const a=pivot(g,p[0],.42,.06);a.add(box(.06,.2,.06,dk,0,-.1,.02));
  });
  g.userData={head,tail,legs};return shade(g);
}
function buildLocust(){
  /* locusts share the blocky grasshopper body, with longer swept-back wings */
  return buildHopper({locust:true});
}
function buildLizard(){
  const g=new THREE.Group();g.rotation.order='YXZ';
  const cols=[0x6f8f3a,0x9a8a4a,0xb59a52,0x5f7f4a];
  const c=std(cols[Math.floor(rand()*cols.length)]),c2=std(0x3f5228),belly=std(0xd9c98a),dk=std(0x161b12),eye=std(0xf2c94c);
  /* low body with a pale belly and a row of little back scales */
  g.add(box(.24,.14,.58,c,0,.15,0));
  g.add(box(.2,.05,.52,belly,0,.075,0));
  for(let i=0;i<4;i++)g.add(box(.06,.05,.06,c2,0,.23,-.2+i*.16));
  /* long, whippy tail that hangs off a pivot */
  const tail=new THREE.Group();tail.position.set(0,.15,-.3);
  tail.add(box(.15,.1,.32,c,0,0,-.16));
  tail.add(box(.1,.07,.3,c2,0,0,-.44));
  tail.add(box(.05,.05,.26,c2,0,0,-.7));
  g.add(tail);
  /* head with a short snout and bright eyes */
  const head=new THREE.Group();head.position.set(0,.17,.32);
  head.add(box(.17,.12,.2,c,0,0,.05));
  head.add(box(.11,.07,.14,c,0,-.01,.2));
  [-1,1].forEach(s=>{
    eyeOn(head,sph(.032,eye,s*.07,.055,.1,5));
    eyeOn(head,sph(.016,dk,s*.07,.06,.116,4));
    head.add(box(.03,.03,.05,c2,s*.088,-.02,.1));
  });
  g.add(head);
  /* four splayed legs with little feet */
  const legs=[];
  [[-.14,.16],[.14,.16],[-.13,-.15],[.13,-.15]].forEach(([x,z])=>{
    const hip=pivot(g,x,.12,z);
    hip.add(box(.06,.13,.07,c2,0,-.065,0));
    hip.add(box(.1,.04,.12,c2,0,-.13,.04));
    legs.push(hip);
  });
  g.userData={tail,head,legs};
  g.scale.setScalar(.6);
  return shade(g);
}

const bees=[],butterflies=[];
/* Bees and butterflies are modelled and simulated in lib/world/insects.js.
   The spawners below still draw from the seeded stream exactly as they
   always have, because they run during world generation: one draw more or
   fewer would move every chest scattered after them. */
function buildBee(){return insects.build('bee');}
function spawnBee(){
  const sp=nearSpot(18,65,4,null,true),y=rnd(1,2.8);rand();rand();rand();rand();
  return insects.spawn('bee',sp.x,sp.z,{y});
}
function releaseBee(b){insects.release(b);}
function updateBee(b,dt,t){b.up(b,dt,t);}

function buildButterfly(){return insects.build('butterfly',Math.floor(rand()*5));}
function spawnButterfly(){
  const variant=Math.floor(rand()*5),sp=nearSpot(7,40,4,null,true),y=rnd(.7,2);rand();rand();rand();rand();rand();
  return insects.spawn('butterfly',sp.x,sp.z,{y,variant});
}
function updateButterfly(b,dt,t){b.up(b,dt,t);}

function releaseHeavy(c,P=ME){
  const g=c.g;g.scale.setScalar(c.base);g.rotation.set(0,0,0);shade(g,true);
  const f=fwdVec(P),fl=Math.hypot(f.x,f.z)||1;
  g.position.set(P.x+f.x/fl*2.4,0,P.z+f.z/fl*2.4);layDown(c,.9,false,P);g.rotation.y=Math.atan2(f.x,f.z);scene.add(g);
  c.held=false;
  if(c.bull){c.state='rest';c.st=3;c.cd=6;}else{c.state='graze';c.st=rnd(2,5);c.dir=g.rotation.y;}
  toast('Put it down');
}

const props=[];
function buildBale(){
  const g=new THREE.Group(),hay=std(0xe6bf48),band=std(0xb88a2a);
  const c=cyl(.85,.85,1.5,hay,0,.85,0,12);c.rotation.z=Math.PI/2;g.add(c);
  [-.35,.35].forEach(x=>{const s=cyl(.88,.88,.12,band,x,.85,0,12);s.rotation.z=Math.PI/2;g.add(s);});
  return shade(g);
}
function buildRock(){
  const g=new THREE.Group(),m=new THREE.Mesh(new THREE.IcosahedronGeometry(.85,0),std(0x8a8984));
  m.scale.set(1,.75,.9);m.position.y=.6;m.rotation.set(rnd(0,3),rnd(0,3),0);g.add(m);
  return shade(g);
}
function buildBarrel(){
  const g=new THREE.Group(),band=std(0x3a3a3a);
  g.add(cyl(.5,.5,1.1,std(0x8a5a2b),0,.55,0,12));
  [.22,.88].forEach(y=>g.add(cyl(.52,.52,.08,band,0,y,0,12)));
  return shade(g);
}
function spawnProp(kind,near){
  const g=kind==='bale'?buildBale():kind==='rock'?buildRock():buildBarrel();
  const sp=near?freeSpot(12,40,0):freeSpot(15,rand()<.5?130:50*S,0);
  g.position.set(sp.x,0,sp.z);g.rotation.y=rnd(0,TAU);scene.add(g);
  const D={bale:{h:.6,rad:.9,cy:.6,s:.28},rock:{h:.45,rad:.85,cy:.55,s:.3},barrel:{h:.65,rad:.7,cy:.55,s:.35}}[kind];
  const o={g,obj:true,kind,heavy:D.h,rad:D.rad,cy:D.cy,hs:D.s,held:false};
  props.push(o);return registerEntity(o,'prop');
}
function releaseProp(o,P=ME){
  const g=o.g;g.scale.setScalar(1);g.rotation.set(0,rnd(0,TAU),0);shade(g,true);
  const f=fwdVec(P),fl=Math.hypot(f.x,f.z)||1;
  g.position.set(P.x+f.x/fl*2,0,P.z+f.z/fl*2);layDown(o,0,false,P);scene.add(g);
  o.held=false;toast('Put it down');
}

/* ---------- city cars: drivable vehicles you only find in towns ---------- */
const CARS=[];
const carCabin=createCarCabin({THREE,kit:createMeshKit(THREE)});
const CAR_COLORS=[0xc84a3a,0x3a76c8,0xd9ab3c,0x2f9a86,0xe6e6e2,0x7a4ab8,0x3a8a4a,0xd97a2a];
function buildCar(color,kind){
  const g=new THREE.Group();
  const paint=std(color,{roughness:.5,metalness:.18});
  const paintDark=std(new THREE.Color(color).multiplyScalar(.66).getHex(),{roughness:.62,metalness:.12});
  const dark=std(0x23272c,{roughness:.72});
  const glass=std(0x294453,{roughness:.12,metalness:.35,transparent:true,opacity:.38});
  const chrome=std(0xc8d0d8,{metalness:.7,roughness:.25});
  const tyre=std(0x17191b,{roughness:.95});
  const hub=std(0xb6bfc7,{metalness:.55,roughness:.35});
  const lamp=std(0xfff2b0,{emissive:0xffe28a,emissiveIntensity:.9});
  const tail=std(0xd83226,{emissive:0xff2a1a,emissiveIntensity:.55});
  const plate=std(0xe9e6d8);
  const wheels=[],frontWheels=[];
  const addWheel=(x,z,steer)=>{
    const hg=new THREE.Group();hg.position.set(x,.38,z);
    if(steer)frontWheels.push(hg);
    const spin=new THREE.Group();hg.add(spin);
    const t=cyl(.38,.38,.3,tyre,0,0,0,12);t.rotation.z=Math.PI/2;spin.add(t);
    const r=cyl(.19,.19,.32,hub,0,0,0,10);r.rotation.z=Math.PI/2;spin.add(r);
    [-.09,.09].forEach(o=>{const spoke=box(.3,.035,.06,chrome,0,o,0);spin.add(spoke);});
    g.add(hg);wheels.push(spin);
  };
  g.add(box(1.86,.46,4.0,paint,0,.65,0));
  g.add(box(1.76,.2,3.7,paintDark,0,.43,0));
  g.add(box(1.86,.12,.18,dark,0,.5,2.02));
  g.add(box(1.86,.12,.18,dark,0,.5,-2.02));
  g.add(box(.9,.16,.06,dark,0,.66,2.03));
  g.add(box(.52,.13,.05,plate,0,.52,2.04));
  g.add(box(.52,.13,.05,plate,0,.52,-2.04));
  [-1,1].forEach(s=>{
    g.add(box(.34,.16,.06,lamp,s*.62,.72,2.03));
    g.add(box(.3,.14,.06,tail,s*.62,.72,-2.03));
  });
  if(kind==='pickup'){
    /* long nose, short cab and an open cargo bed at the back */
    g.add(box(1.72,.3,1.5,paint,0,.93,1.2));
    carCabin.addCabin(g,{w:1.62,h:.72,d:1.6,y:1.2,z:.35,belt:.25,paint,dark});
    g.add(box(1.5,.08,1.5,paint,0,1.58,.35));
    const wf=box(1.46,.48,.07,glass,0,1.26,1.17);wf.rotation.x=-.28;g.add(wf);
    const wr=box(1.44,.4,.07,glass,0,1.24,-.47);wr.rotation.x=.22;g.add(wr);
    [-1,1].forEach(s=>{
      g.add(box(.045,.4,1.25,glass,s*.82,1.28,.38));
      g.add(box(.18,.09,.28,paintDark,s*1.02,1.08,.98));
    });
    g.add(box(1.72,.1,1.85,paint,0,.8,-1.18));
    [-1,1].forEach(s=>g.add(box(.1,.4,1.85,paint,s*.81,1.02,-1.18)));
    g.add(box(1.72,.4,.1,paint,0,1.02,-2.08));
    g.add(box(1.5,.06,1.6,dark,0,.85,-1.18));
  }else if(kind==='van'){
    /* a tall boxy delivery van with a short nose and sliding side panels */
    carCabin.addCabin(g,{w:1.86,h:.6,d:4,y:1.15,z:0,paint,dark});
    g.add(box(1.78,.08,3.9,paint,0,1.47,0));
    g.add(box(1.52,.52,.07,glass,0,1.16,2.01));
    [-1,1].forEach(s=>{
      g.add(box(.045,.34,1.25,glass,s*.9,1.14,.58));
      g.add(box(.045,.34,1.25,glass,s*.9,1.14,-.95));
      g.add(box(.05,.55,2.1,paintDark,s*.91,.78,-.05));
      g.add(box(.18,.09,.26,paintDark,s*1.02,1.1,1.22));
    });
    g.add(box(1.5,.5,.07,paintDark,0,.98,-2.02));
    g.add(box(.07,.5,1.7,paintDark,0,.98,-2.01));
  }else{
    /* sedan: hood, cabin, trunk and a full greenhouse of windows */
    g.add(box(1.72,.3,1.35,paint,0,.93,1.35));
    g.add(box(1.72,.24,1.0,paint,0,.89,-1.55));
    carCabin.addCabin(g,{w:1.6,h:.64,d:1.95,y:1.19,z:-.15,paint,dark});
    g.add(box(1.48,.08,1.8,paint,0,1.54,-.15));
    const wf=box(1.46,.48,.07,glass,0,1.22,.85);wf.rotation.x=-.26;g.add(wf);
    const wr=box(1.44,.4,.07,glass,0,1.2,-1.12);wr.rotation.x=.24;g.add(wr);
    [-1,1].forEach(s=>{
      g.add(box(.045,.38,1.45,glass,s*.81,1.24,-.15));
      g.add(box(.18,.09,.28,paintDark,s*1.02,1.05,.6));
      g.add(box(.15,.035,.06,chrome,s*.92,.92,.16));
    });
  }
  addWheel(-.9,1.28,true);addWheel(.9,1.28,true);
  addWheel(-.9,-1.28,false);addWheel(.9,-1.28,false);
  g.userData={wheels,frontWheels};
  shade(g);
  return g;
}
function driveableAt(x,z){
  if(!onIslandLand(x,z))return false;
  if(bridgeAt(x,z))return true;
  if(towerAt(x,z,1.2))return false;
  for(let i=0;i<LAKES.length;i++){const L=LAKES[i];if(Math.hypot(x-L.x,z-L.z)<L.r+1)return false;}
  return !riverAt(x,z);
}
function spawnCarAt(x,z,yaw,opts){
  opts=opts||{};
  /* a car may be driven out of town, but a new one only ever appears in one */
  if(!opts.fromNet&&!cityContaining(CITY_SPOTS,x,z,2))return null;
  const kind=CAR_KINDS.indexOf(opts.kind)>=0?opts.kind:'sedan';
  const color=opts.color||CAR_COLORS[Math.floor(rand()*CAR_COLORS.length)];
  const gy=opts.gy!=null?opts.gy:(biomeAt(x,z)?0.075:0);
  const g=buildCar(color,kind);
  g.position.set(x,gy,z);g.rotation.y=yaw;scene.add(g);
  const car={g,car:true,kind,colorHex:color,gy,speed:0,steer:0,driver:false,warnT:-9,
    wheels:g.userData.wheels,frontWheels:g.userData.frontWheels,rad:1.35,cy:.7,id:opts.id};
  CARS.push(car);return registerEntity(car,'car');
}
function scatterCityCars(){
  const plan=planCityCars(CITY_SPOTS,rnd,{
    drivable:driveableAt,
    blocked:(x,z)=>solids.some(s=>Math.hypot(s.x-x,s.z-z)<s.r+2.1)||
      CARS.some(c=>Math.hypot(c.g.position.x-x,c.g.position.z-z)<5),
  });
  plan.forEach(p=>{
    const city=CITY_SPOTS[p.cityIndex];
    if(CARS.some(c=>Math.hypot(c.g.position.x-p.x,c.g.position.z-p.z)<5))return;
    const yaw=Math.atan2(Math.cos(p.a),Math.sin(p.a))+(rand()<.5?Math.PI:0);
    spawnCarAt(p.x,p.z,yaw,{kind:p.kind,gy:city&&city.gy,id:p.id});
  });
}
function targetCar(){
  if(P.baseY>0.2||P.car)return null;
  const f=fwdVec(),fl=Math.hypot(f.x,f.z)||1,ex=P.x,ez=P.z;
  let best=null,bd=.7;
  CARS.forEach(c=>{
    const p=c.g.position,dx=p.x-ex,dz=p.z-ez,d=Math.hypot(dx,dz);
    if(d>4.2||apart(p)||carTaken(c))return;
    const dot=(dx*f.x+dz*f.z)/(d*fl||1);
    if(dot>bd){bd=dot;best=c;}
  });
  return best;
}
function enterCar(car){
  if(!car||P.heldBy||P.car||P.ride||P.holding||carTaken(car))return;
  P.car=car;car.tookAt=clock;car.driver=true;car.speed=0;
  P.x=car.g.position.x;P.z=car.g.position.z;
  P.jy=0;P.jv=0;P.kx=0;P.kz=0;
  yaw=car.g.rotation.y+Math.PI;pitch=-.04;
  toast('You get into the '+car.kind+'. W/S drive, A/D steer, Shift for speed, Space to brake, F to get out');
  burst(car.g.position.x,.6,car.g.position.z,0xffe08a,6);
}
function exitCar(quiet){
  const car=P.car;if(!car)return;
  netLeaveCar(car);P.car=null;car.driver=false;car.speed=0;
  const side=car.g.rotation.y+Math.PI/2;
  P.x=car.g.position.x+Math.sin(side)*2.4;
  P.z=car.g.position.z+Math.cos(side)*2.4;
  pushOut(P,.5,true);boundPlayer(P);
  P.jy=0;P.jv=0;P.kx=0;P.kz=0;
  if(!quiet)toast('You get out of the '+car.kind);
}
function carHorn(){feel.foley.horn();}
function mobRadius(m){
  if(m.person)return .55;
  if(m.cow)return 1.4;
  if(m.bull)return 1.9;
  return m.rad||.35;
}
/* Cars are solid to every ground mob, not just to buildings. A parked car
 * blocks them; a moving car shoves them aside, launches the small ones and
 * loses speed on the bigger bodies. */
function resolveCarMobs(){
  if(netRole==='client')return; /* the host owns mob movement and damage */
  const lists=[cows,bulls,hoppers,pets,persons];
  for(let ci=0;ci<CARS.length;ci++){
    const car=CARS[ci],cp=car.g.position,h=car.g.rotation.y,speed=car.speed||0;
    for(let li=0;li<lists.length;li++){
      const list=lists[li];
      for(let i=0;i<list.length;i++){
        const m=list[i];
        if(!m||m.held||m.dead||m.ridden)continue;
        const mp=m.g.position,dx=mp.x-cp.x,dz=mp.z-cp.z;
        if(Math.abs(dx)>8||Math.abs(dz)>8)continue;
        const mr=mobRadius(m),hit=carHitsCircle(cp.x,cp.z,h,mp.x,mp.z,mr);
        if(!hit)continue;
        const push=carMobPush(hit,h);
        mp.x+=push.x;mp.z+=push.z;
        pushOut(mp,mr*.45);
        if(m.knock>0||m.dead)continue;
        const fast=Math.abs(speed);
        if(fast>2.5){
          const d=Math.hypot(dx,dz)||1,dirx=dx/d,dirz=dz/d;
          if(m.person){
            hitPerson(m,{cx:dirx,cz:dirz},Math.min(8,2+fast*.28),true,'car');
          }else if(m.cow||m.bull){
            flingFrom(m,dirx,dirz,5+fast*.3,m.cow?'cow':'bull',false);
          }else{
            flingFrom(m,dirx,dirz,7+fast*.38,m.pet?m.kind:'grasshopper',false);
          }
          car.speed*=m.bull?.18:m.cow?.28:m.person?.35:.5;
          if(clock-(car.bumpT||-9)>.45){
            car.bumpT=clock;
            burst(cp.x+dirx*1.8,.7,cp.z+dirz*1.8,0xffd08a,9);
          }
        }
      }
    }
  }
}

function nearBig(){
  if(P.baseY>0.2)return null;
  const f=fwdVec();
  return cows.concat(bulls,pets).find(h=>{
    if(h.held||h.dead||!(h.cow||h.bull||h.pet)||apart(h.g.position))return false;
    const dx=h.g.position.x-P.x,dz=h.g.position.z-P.z,d=Math.hypot(dx,dz);
    return d<5&&(dx*f.x+dz*f.z)/(d||1)>.6;
  })||null;
}
function buildCrocodile(){
  const g=new THREE.Group();g.rotation.order='YXZ';
  const hide=std(0x47603a),hideD=std(0x33472a),belly=std(0x9aa273),dark=std(0x172014);
  const tooth=std(0xf5f0dc),eyeM=std(0xe0c547),ridge=std(0x2c3d24);
  /* long, low body with a pale belly */
  g.add(box(.78,.44,2.0,hide,0,.4,0));
  g.add(box(.66,.16,1.9,belly,0,.2,0));
  /* jagged plates along the spine */
  for(let i=0;i<8;i++){
    const k=i/7,s=.17-Math.abs(k-.5)*.09;
    const pl=cone(s,.2,ridge,0,.66-.86+k*1.72,0,4);
    pl.rotation.y=Math.PI/4;g.add(pl);
  }
  /* tail: three tapering segments on a pivot so it can swish */
  const tail=new THREE.Group();tail.position.set(0,.4,-1.0);
  tail.add(box(.46,.3,.8,hide,0,0,-.35));
  tail.add(box(.3,.2,.72,hideD,0,0,-1.0));
  tail.add(box(.16,.12,.56,hideD,0,0,-1.58));
  g.add(tail);
  /* head with a long snout and a hinged jaw full of teeth */
  const head=new THREE.Group();head.position.set(0,.44,1.0);
  head.add(box(.6,.36,.64,hide,0,.04,0));
  head.add(box(.46,.22,.9,hide,0,-.02,.68));
  const jaw=new THREE.Group();jaw.position.set(0,-.12,.3);
  jaw.add(box(.42,.12,.98,hideD,0,-.02,.42));
  head.add(jaw);
  for(let i=0;i<5;i++){
    const z=.42+i*.16;
    head.add(cone(.035,.11,tooth,-.17+i%2*.06,-.14,z,4));
    head.add(cone(.035,.11,tooth,.17-i%2*.06,-.14,z,4));
  }
  /* eyes and nostrils on top, so the croc floats with them above the water */
  [-1,1].forEach(s=>{
    eyeOn(head,sph(.085,eyeM,s*.22,.24,.2,6));
    eyeOn(head,sph(.038,dark,s*.22,.26,.22,5));
    head.add(sph(.045,hideD,s*.11,.13,.98,5));
  });
  g.add(head);
  /* four short splayed legs */
  const legs=[];
  [[-.44,.62],[.44,.62],[-.44,-.6],[.44,-.6]].forEach(([x,z])=>{
    const hip=pivot(g,x,.38,z);
    hip.add(box(.2,.32,.22,hideD,0,-.16,0));
    hip.add(box(.3,.1,.34,hideD,0,-.32,.07));
    legs.push(hip);
  });
  g.userData={tail,head,jaw,legs};
  g.scale.setScalar(.85);
  return shade(g);
}
function buildPetMesh(kind){
  if (kind==='cat') return buildCat();
  if (kind==='horse') return buildHorse();
  if (kind==='bear') return buildBear();
  if (kind==='deer') return buildDeer();
  if (kind==='bunny') return buildBunny();
  if (kind==='wolf') return buildWolf();
  if (kind==='sheep') return buildSheep();
  if (kind==='chicken') return buildChicken();
  if (kind==='camel') return buildCamel();
  if (kind==='cobra') return buildCobra();
  if (kind==='snake') return buildSnake();
  if (kind==='crocodile') return buildCrocodile();
  if (kind==='lizard') return buildLizard();
  if (kind==='penguin') return buildPenguin();
  if (kind==='snowbear') return buildPolarBear();
  if (kind==='lion') return buildLion();
  if (kind==='tiger') return buildTiger();
  if (kind==='elephant') return buildElephant();
  if (kind==='zebra') return buildZebra();
  if (kind==='meerkat') return buildMeerkat();
  if (kind==='locust') return buildLocust();
  return buildDog();
}
function spawnPet(kind,forceBiome,pos){
  const g=rigUp(buildPetMesh(kind));if(kind==='horse'||kind==='camel')g.rotation.order='YXZ'; /* they lean into slopes */
  
  /* each animal belongs to its own island; forceBiome lets a deer or snake
     live out on the savanna too */
  const wantDesert=kind==='camel'||kind==='cobra'||forceBiome==='desert';
  const wantSnow=kind==='penguin'||kind==='snowbear'||forceBiome==='snow';
  const wantSavan=SAV_KINDS.indexOf(kind)>=0||forceBiome==='savanna';
  const B=wantDesert?DESERT:wantSnow?SNOWZ:wantSavan?SAVAN:null;
  const sp=pos||(B?nearBiomeSpot(B,30,Math.min(110,B.r-14),12):nearSpot(30,130,12));
  const gy=B?0.06:0;
  g.position.set(sp.x,gy,sp.z);g.rotation.y=rnd(0,TAU);scene.add(g);
  const pet={
      g,pet:true,ambient:true,kind,biome:wantDesert?'desert':wantSnow?'snow':wantSavan?'savanna':null,gy,
      heavy:({horse:.8,bear:.6,sheep:.6,camel:.9,lion:.7,tiger:.7,elephant:1,zebra:.5})[kind]||0,
      rad:({horse:1.2,bear:1.2,deer:.9,bunny:.45,wolf:.7,sheep:1.3,chicken:.3,camel:1.5,cobra:.55,snake:.45,crocodile:1.25,lizard:.3,penguin:.45,snowbear:1.3,lion:1.1,tiger:1.1,elephant:2.6,zebra:1.2,meerkat:.32,locust:.34})[kind]||0,
      cy:({horse:1.3,bear:1,deer:1.3,bunny:.4,wolf:.7,sheep:1.3,chicken:.2,camel:2.3,cobra:.8,snake:.25,crocodile:.5,lizard:.1,penguin:.6,snowbear:1.15,lion:1.0,tiger:1.0,elephant:2.0,zebra:1.4,meerkat:.5,locust:.3})[kind]||0,
      scale:({cat:.4,horse:.13,bear:.12,deer:.16,bunny:.55,sheep:.15,chicken:.8,camel:.09,cobra:.35,snake:.5,crocodile:.85,lizard:.6,penguin:.45,snowbear:.085,lion:.1,tiger:.1,elephant:.08,zebra:.12,meerkat:.5,locust:.84})[kind]||.3,
      baseScale:g.scale.x||1,
      held:false,state:'rest',st:rnd(1,4),dir:g.rotation.y,t:rnd(0,9),eat:0,bmode:null,bcd:rnd(0,3),bt:null,ridden:false,rideSpd:0,strike:0,scd:rnd(0,2)
  };
  pets.push(pet);return registerEntity(pet,'pet');
}
/* ---------- crocodiles: the river's own predator ---------- */
const CROC_CAP=6;
function crocodileCount(){let n=0;for(const c of pets)if(c.kind==='crocodile')n++;return n;}
function spawnCrocodile(pos){
  let sp=pos;
  if(!sp){
    const home=RIVERS.filter(R=>R.homeRiver);
    const pool=home.length?home:RIVERS;
    sp=riverSpot(pool[Math.floor(rand()*pool.length)]);
  }
  const c=spawnPet('crocodile',null,{x:sp.x,z:sp.z});
  const wy=sp.waterY==null?.035:sp.waterY;
  c.wy=wy;c.g.position.y=wy-.26;c.g.rotation.y=c.dir;
  /* crocodiles are culled by their own river spawner, not by the herds */
  c.ambient=false;
  c.state='swim';c.st=rnd(3,8);
  return c;
}
function spawnHighlandCrocodiles(){
  const home=RIVERS.filter(R=>R.homeRiver);
  const pool=home.length?home:RIVERS;
  for(let i=0;i<4;i++)spawnCrocodile(riverSpot(pool[i%pool.length]));
}
/* a croc surfaces somewhere along the channel near the player */
function spawnRandomCrocodile(){
  if(crocodileCount()>=CROC_CAP)return null;
  const near=nearestRiverWater(P.x,P.z);
  if(!near||near.d>120)return null;
  for(let i=0;i<14;i++){
    const a=rnd(0,TAU),d=rnd(26,72);
    const x=P.x+Math.cos(a)*d,z=P.z+Math.sin(a)*d;
    const w=nearestRiverWater(x,z);
    if(w&&w.d<w.w*.28)return spawnCrocodile({x,z,waterY:w.waterY});
  }
  return null;
}
function cullFarCrocodiles(){
  for(let i=pets.length-1;i>=0;i--){
    const c=pets[i];
    if(c.kind!=='crocodile'||c.held||c===P.holding)continue;
    const p=c.g.position;
    if(Math.hypot(p.x-P.x,p.z-P.z)>200&&!netNearRemote(p.x,p.z,200*200)){if(c.id)entitiesById.delete(c.id);scene.remove(c.g);freeModel(c.g);pets.splice(i,1);}
  }
}
/* ---------- lizards: small, skittish, and everywhere the sun reaches ---------- */
const LIZARD_CAP=6;
function lizardCount(){let n=0;for(const c of pets)if(c.kind==='lizard')n++;return n;}
function spawnLizardNear(px,pz,minD,maxD){
  for(let i=0;i<16;i++){
    const a=rnd(0,TAU),d=rnd(minD==null?10:minD,maxD==null?46:maxD);
    const x=px+Math.cos(a)*d,z=pz+Math.sin(a)*d;
    if(!onIslandLand(x,z))continue;
    if(biomeAt(x,z)==='snow')continue;
    if(lakeAt(x,z)||riverAt(x,z)||bridgeAt(x,z))continue;
    if(solids.some(s=>Math.hypot(s.x-x,s.z-z)<s.r+1.2))continue;
    const c=spawnPet('lizard',biomeAt(x,z),{x,z});
    c.ambient=false;                 /* the lizard spawner culls them, not the herds */
    c.state='dart';c.st=rnd(.3,.9);c.dir=rnd(0,TAU);c.g.rotation.y=c.dir;
    return c;
  }
  return null;
}
function cullFarLizards(){
  for(let i=pets.length-1;i>=0;i--){
    const c=pets[i];
    if(c.kind!=='lizard'||c.held||c===P.holding)continue;
    const p=c.g.position;
    if(Math.hypot(p.x-P.x,p.z-P.z)>130&&!netNearRemote(p.x,p.z,130*130)){if(c.id)entitiesById.delete(c.id);scene.remove(c.g);freeModel(c.g);pets.splice(i,1);}
  }
}
function topUpLizards(){
  cullFarLizards();
  if(P.ocean||biomeAt(P.x,P.z)==='snow')return;
  for(let n=lizardCount();n<LIZARD_CAP;n++){
    if(!spawnLizardNear(P.x,P.z,10,46))break;
  }
}
function releasePet(c,P=ME){
  const g=c.g;g.scale.setScalar(c.baseScale||1);g.rotation.set(0,0,0);shade(g,true);
  const f=fwdVec(P),fl=Math.hypot(f.x,f.z)||1;
  g.position.set(P.x+f.x/fl*1.2,0,P.z+f.z/fl*1.2);layDown(c,PET_RAD[c.kind]||.5,c.kind==='crocodile',P);g.rotation.y=Math.atan2(f.x,f.z);scene.add(g);
  c.held=false;c.dir=g.rotation.y;c.state='rest';c.st=1;c.bmode=null;c.bt=null;c.bcd=2;toast('Let go');
}
function updatePet(c,dt,t){
  if(!aiFrozen)petBrain(c,dt,t);
  /* legs, tails and heads are posed from the movement petBrain just made */
  if(c.kind!=='locust')animateEntity(c,dt,t);
}
/* a lizard in no hurry darts at an insect close by and eats it */
function lizardSnap(c,dt){
  const p=c.g.position;
  if(c.bug&&(c.bug.dead||c.bug.held||c.bug.hid||!c.bug.g.parent||(c.bugT-=dt)<=0)){c.bug=null;c.bugCd=4+Math.random()*4;}
  if(!c.bug){
    c.bugCd=(c.bugCd==null?Math.random()*6:c.bugCd)-dt;
    if(c.bugCd>0)return;
    c.bugCd=1.2;
    const q=insects.preyNear('lizard',p.x,p.z,5);
    if(!q||q.g.position.y-p.y>.6)return;
    c.bug=q;c.bugT=4;
  }
  const q=c.bug.g.position,dx=q.x-p.x,dz=q.z-p.z;
  if(dx*dx+dz*dz<.2){
    if(q.y-p.y<.7)insects.kill(c.bug,true);
    c.bug=null;c.bugCd=20+Math.random()*25;c.state='bask';c.st=1.5+Math.random()*1.5;
  }else{c.dir=Math.atan2(dx,dz);c.state='dart';c.st=.3;}
}
function petBrain(c,dt,t){
  const P=foeOf(c),{mode:state,noise:plNoise,toast}=P;
  const g=c.g,u=g.userData,pos=g.position;c.t+=dt;
  if(c.held){
    if(c.kind!=='locust'){g.rotation.y=HELD_YAW+Math.sin(t*3)*.12;g.rotation.z=0;return;}
    if(u.legs)u.legs.forEach((l,i)=>{l.rotation.x=Math.sin(t*12+i*1.7)*.5;});
    if(u.hl)u.hl.forEach((h,i)=>{h.t.rotation.x=Math.sin(t*12+i*1.7)*.5;h.sh.rotation.x=Math.sin(t*11+i*1.9)*.5;});
    if(u.wings)u.wings.forEach((w,i)=>{w.rotation.z=(i?-1:1)*Math.sin(t*40+i)*.35;});
    if(u.tail) u.tail.rotation.z=Math.sin(t*9)*.5;
    if(u.segs)u.segs.forEach((s,i)=>{s.rotation.y=Math.sin(t*9-i*.6)*.22;});
    if(u.tongue)u.tongue.visible=Math.sin(t*5)>.4;
    g.rotation.y=HELD_YAW+Math.sin(t*3)*.12;g.rotation.z=0;return;
  }
  if(stepKnock(c,dt,t))return;
  if(c.ridden){
    /* the rider steers (see update); the mount only rises and falls with its stride */
    const sp=Math.min(1,Math.abs(c.rideSpd||0)/6),w=t*(4+sp*10);
    pos.y=sp?Math.abs(Math.sin(w))*.09*sp:0;
    return;
  }
  
  if(c.kind==='lizard'){
    /* lizards dart a short way, freeze in the sun, and bolt when you get close */
    const dx=P.x-pos.x,dz=P.z-pos.z,d=Math.hypot(dx,dz)||1;
    c.st-=dt;
    if(c.tired>0)c.tired-=dt;
    const scared=state==='play'&&!c.adminRoam&&d<7.5&&c.tired<=0;
    let sp=0;
    if(scared){
      c.dir=Math.atan2(-dx,-dz)+Math.sin(c.t*3.4)*.75;
      sp=7.4;
      c.ft=(c.ft||0)+dt;
      if(c.ft>2.0){c.tired=2.4;c.ft=0;}
    }else if(c.tired>0){
      sp=0;
    }else{
      if(c.st<=0){
        c.state=c.state==='dart'?'bask':'dart';
        c.st=c.state==='dart'?rnd(.3,.85):rnd(1.0,3.2);
        if(c.state==='dart')c.dir=rnd(0,TAU);
      }
      lizardSnap(c,dt);
      if(c.state==='dart')sp=3.4;
    }
    /* quick, but it still has to swing its body round before it runs */
    stride(c,sp?c.dir:g.rotation.y,sp,dt,13,60);pos.y=c.gy||0;
    const ox=pos.x,oz=pos.z,hit=c.v>.02&&pushOut(pos,.18);
    if(boundPet(pos,'lizard',c)||hit)deflect(c,ox,oz);
    return;
  }
  if(c.kind==='crocodile'){
    /* crocodiles keep to the river: float along the channel, snap at anyone
       standing in the water, and slide back if they drift ashore */
    const near=nearestRiverWater(pos.x,pos.z);
    const wy=near?near.waterY:(c.wy==null?.035:c.wy);
    c.wy=wy;
    c.bcd=Math.max(0,(c.bcd||0)-dt);
    const pdx=P.x-pos.x,pdz=P.z-pos.z,pd=Math.hypot(pdx,pdz)||1;
    const inWater=state==='play'&&(P.inW||P.sw>.35);
    if(state==='play'&&inWater&&pd<15&&c.bcd<=0&&c.bmode!=='chase'){c.bmode='chase';voices.say('splash',pos.x,pos.z);}
    let swimY=wy-.26,sp=0;
    c.jawT=Math.max(0,(c.jawT||0)-dt);
    if(c.bmode==='chase'){
      if(pd>20||!inWater||state!=='play'){c.bmode=null;c.bcd=3;c.state='float';c.st=rnd(2,4);}
      else{
        c.dir=Math.atan2(pdx,pdz);sp=4.4;
        if(pd<3.3&&c.bcd<=0){c.bcd=2.8;c.jawT=.5;chomp(pos.x,pos.z,P);}
        c.state=c.jawT>0?'snap':'chase';
      }
    }
    if(c.bmode!=='chase'){
      c.st-=dt;
      if(c.st<=0){
        c.state=c.state==='swim'?'float':'swim';
        c.st=c.state==='swim'?rnd(4,9):rnd(2,5);
        if(c.state==='swim')c.dir=rnd(0,TAU);
      }
      if(c.state==='swim')sp=1.5;
      /* steer back into the channel when the current pushes the croc out */
      if(near&&near.d>near.w*.3){
        const k=Math.min(1,dt*2.2);
        pos.x+=(near.x-pos.x)*k;pos.z+=(near.z-pos.z)*k;
      }
      /* a croc that has drifted ashore sits up on the bank to bask */
      swimY=near&&near.d>near.w*.5?0:wy-.26;
    }
    /* a long heavy body: it surges forward but turns like a log */
    stride(c,sp?c.dir:g.rotation.y,sp,dt,c.bmode==='chase'?3:1.3,c.bmode==='chase'?9:1.6);
    pos.y+=(swimY-pos.y)*Math.min(1,dt*3);
    return;
  }
  if(c.kind==='cobra'){
    c.scd=Math.max(0,(c.scd||0)-dt);
    const dx=P.x-pos.x,dz=P.z-pos.z,d=Math.hypot(dx,dz)||1;
    const near=state==='play'&&d<9&&!P.ride;
    if(c.strike>0){
      /* the lunge itself is posed by animateEntity from how long the state has lasted */
      c.strike-=dt;c.state='strike';
      if(c.strike<=0){c.state=near?'hood':'rest';c.st=rnd(1,2);}
      return;
    }
    if(near){
      /* rear up, spread the hood and hiss before anything else */
      if(c.state!=='hood'){c.state='hood';voices.say('hiss',pos.x,pos.z);}
      c.dir=Math.atan2(dx,dz);
      g.rotation.y+=angDiff(g.rotation.y,c.dir)*Math.min(1,dt*6);
      if(d<3.6&&c.scd<=0){
        c.strike=.5;c.scd=2.8;c.state='strike';
        if(d<3.5)venom(pos.x,pos.z,'A cobra strikes!',2,P);
        return;
      }
    }else{
      if(c.state!=='walk'&&c.state!=='rest'){c.state='rest';c.st=rnd(1,2.5);}
      c.st-=dt;
      if(c.st<=0){c.state=c.state==='walk'?'rest':'walk';c.st=c.state==='walk'?rnd(1.5,3):rnd(1.5,3.5);if(c.state==='walk')c.dir=rnd(0,TAU);}
      const sp=c.state==='walk'?1.05:0;
      stride(c,sp?c.dir:g.rotation.y,sp,dt,3.2,4);
      const ox=pos.x,oz=pos.z,hit=c.v>.02&&pushOut(pos,.4);
      if((!c.adminRoam&&boundDisc(pos,DESERT,DESERT.r-6))||hit)deflect(c,ox,oz);
    }
    return;
  }
  if(c.kind==='snake'){
    c.scd=Math.max(0,(c.scd||0)-dt);
    const dx=P.x-pos.x,dz=P.z-pos.z,d=Math.hypot(dx,dz)||1;
    const near=state==='play'&&d<8&&!P.ride;
    if(c.strike>0){
      c.strike-=dt;c.state='strike';
      if(c.strike<=0){c.state='rest';c.st=rnd(1,2);}
      return;
    }
    if(near&&d>2.2){
      if(c.state!=='chase'){c.state='chase';voices.say('hiss',pos.x,pos.z,{vol:.7});}
      c.dir=Math.atan2(dx,dz);
      const sp=2.1;
      stride(c,c.dir,sp,dt,5,8);
      if(pushOut(pos,.35)){const sx=Math.cos(c.dir),sz=-Math.sin(c.dir);pos.x+=sx*sp*dt*.7;pos.z+=sz*sp*dt*.7;}
      boundPet(pos,'snake',c);
    }else if(near){
      c.dir=Math.atan2(dx,dz);c.v=0;
      g.rotation.y+=angDiff(g.rotation.y,c.dir)*Math.min(1,dt*6);
      if(c.scd<=0){c.strike=.42;c.scd=3.6;c.state='strike';venom(pos.x,pos.z,'A snake bites you!',1,P);return;}
    }else{
      if(c.state!=='walk'&&c.state!=='rest'){c.state='rest';c.st=rnd(1,2.5);}
      c.st-=dt;
      if(c.st<=0){c.state=c.state==='walk'?'rest':'walk';c.st=c.state==='walk'?rnd(1.4,3):rnd(1.5,3.5);if(c.state==='walk')c.dir=rnd(0,TAU);}
      const sp=c.state==='walk'?1.7:0;
      stride(c,sp?c.dir:g.rotation.y,sp,dt,3.6,5);
      const ox=pos.x,oz=pos.z,hit=c.v>.02&&pushOut(pos,.35);
      if(boundPet(pos,'snake',c)||hit)deflect(c,ox,oz);
    }
    return;
  }
  if(c.kind==='penguin'){
    /* a colony that waddles about together, and flops onto its belly to
       toboggan away when you run at it */
    const W=FLIGHT.penguin,dx=P.x-pos.x,dz=P.z-pos.z,d=Math.hypot(dx,dz)||1;
    c.st-=dt;if(c.tired>0)c.tired-=dt;
    if(c.own==null){c.own=(Math.random()-.5)*.06;c.vt=5+Math.random()*W.every;}
    if(startled(c,pos))c.fleeT=2.2;
    if(c.fleeT>0)c.fleeT-=dt;
    const asleep=c.state==='sleep';
    const seen=state==='play'&&d<reactDistance(W.flee,plNoise,asleep);
    let sp=0;
    if((seen||c.fleeT>0)&&!(c.tired>0)){
      if(seen||c.fx==null){c.fx=P.x;c.fz=P.z;}
      if(c.state!=='slide'){c.state='slide';voices.say('honk',pos.x,pos.z,{pitch:1.15});spookHerd(c,pets,7);c.awakeT=clock+30;}
      c.ft=(c.ft||0)+dt;if(c.ft>W.stam){c.tired=W.rest;c.ft=0;c.fleeT=0;}
      c.dir=Math.atan2(pos.x-c.fx,pos.z-c.fz)+Math.sin(c.t*1.5)*.4;sp=W.run;
    }else{
      c.ft=Math.max(0,(c.ft||0)-dt*.5);
      if(stormIntensity>.35)sp=huddle(c,pets,W);
      else if(asleepAt(W.hours,dayT,c.own)&&!(c.awakeT>clock))c.state='sleep';
      else{
        if(c.state!=='rest'&&c.state!=='walk'){c.state='rest';c.st=rnd(1.5,3);}
        if(c.st<=0){c.state=c.state==='rest'?'walk':'rest';c.st=c.state==='walk'?rnd(1.5,3.5):rnd(1.5,3);if(c.state==='walk')c.dir=herdDir(c,pets,W.herd,W.spread);}
        if(c.state==='walk')sp=W.walk;
        c.vt-=dt;
        if(c.vt<=0){c.vt=W.every*(.6+Math.random());if(state==='play'&&d<40)voices.say('honk',pos.x,pos.z,{vol:.7});}
      }
    }
    stride(c,sp?c.dir:g.rotation.y,sp,dt,W.turn,W.acc);pos.y=0;
    const ox=pos.x,oz=pos.z,hit=c.v>.02&&pushOut(pos,.4);
    if(boundPet(pos,'penguin',c)||hit)deflect(c,ox,oz);
    return;
  }

  if(c.kind==='chicken') {
     /* scratch, peck and cluck around the yard; scatter with a squawk when rushed; roost at night */
     if(c.eat>0){
         c.eat-=dt;c.state='eat';
         if(c.eat<=0){c.state='rest';c.st=1;}
         return;
     }
     const W=FLIGHT.chicken,dx=P.x-pos.x,dz=P.z-pos.z,d=Math.hypot(dx,dz)||1;
     c.st-=dt;if(c.tired>0)c.tired-=dt;
     if(c.own==null){c.own=(Math.random()-.5)*.06;c.vt=2+Math.random()*W.every;}
     if(startled(c,pos))c.fleeT=1.6;
     if(c.fleeT>0)c.fleeT-=dt;
     const seen=state==='play'&&d<reactDistance(W.flee,plNoise,c.state==='sleep');
     let sp=0;
     if((seen||c.fleeT>0)&&!(c.tired>0)){
         if(seen||c.fx==null){c.fx=P.x;c.fz=P.z;}
         if(c.state!=='flee'){c.state='flee';voices.say('squawk',pos.x,pos.z);spookHerd(c,pets,5);burst(pos.x,.3,pos.z,0xf6f2e6,2);c.awakeT=clock+30;}
         c.ft=(c.ft||0)+dt;if(c.ft>W.stam){c.tired=W.rest;c.ft=0;c.fleeT=0;}
         c.dir=Math.atan2(pos.x-c.fx,pos.z-c.fz)+Math.sin(c.t*4)*.7;sp=W.run;
     }else{
         c.ft=Math.max(0,(c.ft||0)-dt*.5);
         if(asleepAt(W.hours,dayT,c.own)&&stormIntensity<.35&&!(c.awakeT>clock))c.state='sleep';
         else if(stormIntensity>.35){if(c.state!=='sit'){c.state='sit';}}
         else{
             if(c.state==='flee'||c.state==='sleep'||c.state==='sit'||c.state==='eat'){c.state='rest';c.st=rnd(.5,1.5);}
             if(c.st<=0) {
                 c.state = rand() < 0.3 ? 'peck' : (rand() < 0.5 ? 'walk' : 'rest');
                 c.st = rnd(1,3);
                 if(c.state==='walk') c.dir = herdDir(c,pets,W.herd,W.spread);
             }
             if(c.state==='walk')sp=W.walk;
             c.vt-=dt;
             if(c.vt<=0){c.vt=W.every*(.5+Math.random());if(state==='play'&&d<24)voices.say('cluck',pos.x,pos.z);}
         }
     }
     stride(c,sp?c.dir:g.rotation.y,sp,dt,W.turn,W.acc);
     const ox=pos.x,oz=pos.z,hit=c.v>.02&&pushOut(pos,.3);
     if((!c.adminRoam&&bound(pos,52*S))||hit)deflect(c,ox,oz);
     return;
  }

  if(c.eat>0){
    /* fed by the player: head down, tail going, turned toward the hand that feeds it */
    c.eat-=dt;c.state='eat';c.v=0;
    pos.y=Math.abs(Math.sin(t*9))*.04;
    g.rotation.y+=angDiff(g.rotation.y,Math.atan2(P.x-pos.x,P.z-pos.z))*Math.min(1,dt*8);
    if(c.eat<=0){pos.y=0;c.state='rest';c.st=1.5;}
    return;
  }
  
  if(c.kind==='wolf'){
    if(state!=='play'||(dayT<.5&&!c.adminRoam)){g.visible=false;c.bmode=null;return;}
    if(!g.visible){
      g.visible=true;
      const wa=rnd(0,TAU),wd=rnd(45,80);
      pos.x=P.x+Math.cos(wa)*wd;pos.z=P.z+Math.sin(wa)*wd;pushOut(pos,.6);bound(pos,52*S);
      c.dir=rnd(0,TAU);g.rotation.y=c.dir;motion.reset(c);
    }
    const W=FLIGHT.wolf;
    if(c.vt==null)c.vt=4+Math.random()*20;
    c.bcd=Math.max(0,(c.bcd||0)-dt);
    const pdx=P.x-pos.x,pdz=P.z-pos.z,pd=Math.hypot(pdx,pdz)||1;
    if(!c.bmode&&c.bcd<=0&&pd<30){c.bmode='chase';toast('A wolf snarls out of the dark!');voices.say('growl',pos.x,pos.z,{pitch:1.3});}
    if(c.bmode==='chase'){
      if(pd>38){c.bmode=null;c.bcd=2;c.state='rest';c.st=rnd(1,2);}
      else{
        /* lope in from a distance, then sprint the last stretch */
        c.state='chase';
        c.dir=Math.atan2(pdx,pdz);
        const wsp=pd>17?5.4:6.8;
        stride(c,c.dir,wsp,dt,W.turn,W.acc);
        if(pushOut(pos,.7)){const sx=Math.cos(c.dir),sz=-Math.sin(c.dir);pos.x+=sx*wsp*dt*.8;pos.z+=sz*wsp*dt*.8;}
        if(!c.adminRoam)bound(pos,52*S);
        if(pd<2.7){c.bmode='wind';c.st=.35;}
        return;
      }
    }
    if(c.bmode==='wind'){
      c.st-=dt;c.state='wind';
      pos.x+=Math.sin(c.dir)*6*dt;pos.z+=Math.cos(c.dir)*6*dt;
      pushOut(pos,.7);if(!c.adminRoam)bound(pos,52*S);
      if(c.st<=0){
        const bx=P.x-pos.x,bz=P.z-pos.z,bd=Math.hypot(bx,bz)||1;
        if(bd<3.4)bite(pos.x,pos.z,P);
        c.bmode='cool';c.st=.7;c.bcd=2.4;c.v=2;
      }
      return;
    }
    if(c.bmode==='cool'){
      c.st-=dt;c.state='cool';
      stride(c,g.rotation.y,0,dt,W.turn,W.acc);
      if(c.st<=0){c.bmode=null;c.state='rest';c.st=rnd(1,2);}
      return;
    }
    c.st-=dt;
    if(c.state!=='rest'&&c.state!=='walk'&&c.state!=='howl'){c.state='rest';c.st=rnd(1,3);}
    /* a wolf with nothing to hunt lifts its muzzle and howls; the pack answers */
    c.vt-=dt;
    if(c.vt<=0&&c.state==='rest'){
      c.vt=18+Math.random()*30;c.state='howl';c.st=2.8;c.howlAt=clock;
      voices.say('howl',pos.x,pos.z,{pitch:.9+Math.random()*.25});
      for(let i=0;i<pets.length;i++){const a=pets[i];if(a!==c&&a.kind==='wolf'&&a.vt>4&&clock-(a.howlAt||-99)>20)a.vt=1.2+Math.random()*2.5;}
    }
    if(c.st<=0){c.state=c.state==='rest'?'walk':'rest';c.st=c.state==='walk'?rnd(2,5):rnd(2,6);if(c.state==='walk')c.dir=herdDir(c,pets,W.herd,W.spread);}
    const wsp2=c.state==='walk'?W.walk:0;
    stride(c,wsp2?c.dir:g.rotation.y,wsp2,dt,W.turn,W.acc);pos.y=0;
    const ox=pos.x,oz=pos.z,hit=c.v>.02&&pushOut(pos,.6);
    if((!c.adminRoam&&bound(pos,52*S))||hit)deflect(c,ox,oz);
    return;
  }

  if((c.kind==='lion'||c.kind==='tiger')&&state==='play'){
    const W=FLIGHT[c.kind];
    if(c.own==null){c.own=(Math.random()-.5)*.06;c.vt=10+Math.random()*40;}
    c.bcd=Math.max(0,(c.bcd||0)-dt);
    const pdx=P.x-pos.x,pdz=P.z-pos.z,pd=Math.hypot(pdx,pdz)||1;
    if(P.ride&&c.bmode){c.bmode=null;c.bcd=2;c.state='rest';c.st=rnd(1,2);}
    if(!c.bmode&&c.bcd<=0&&pd<15&&!P.ride){
      /* big cats do not simply run at you: they sink low and creep in first */
      c.bmode='stalk';c.stalkT=c.kind==='tiger'?rnd(.9,1.5):rnd(1.5,2.4);
      toast(c.kind==='lion'?'A lion stalks you — run!':'A tiger charges!');
      voices.say('growl',pos.x,pos.z);
    }
    if(c.bmode==='stalk'){
      c.stalkT-=dt;c.state='stalk';
      if(pd>24||P.ride){c.bmode=null;c.bcd=3;c.state='rest';c.st=rnd(1,2);}
      else{
        c.dir=Math.atan2(pdx,pdz);
        stride(c,c.dir,1.9,dt,W.turn,W.acc);
        pushOut(pos,1.0);boundPet(pos,c.kind,c);
        if(c.stalkT<=0||pd<6.5){c.bmode='chase';voices.say('roar',pos.x,pos.z,{vol:.8});scare(pos.x,pos.z,26);}
        return;
      }
    }
    if(c.bmode==='chase'){
      if(pd>24||P.ride){c.bmode=null;c.bcd=3;c.state='rest';c.st=rnd(1,2);}
      else{
        c.state='chase';
        c.dir=Math.atan2(pdx,pdz);
        const bsp=c.kind==='tiger'?7.2:6.4;
        stride(c,c.dir,bsp,dt,W.turn,W.acc);
        if(pushOut(pos,1.0)){const sx=Math.cos(c.dir),sz=-Math.sin(c.dir);pos.x+=sx*bsp*dt*.8;pos.z+=sz*bsp*dt*.8;}
        boundPet(pos,c.kind,c);
        if(pd<3.3){
          const dmg=c.kind==='tiger'?5:4;
          hurt(dmg,c.kind,P);
          toast(c.kind==='lion'?'The lion swipes you!':'The tiger bites you!');
          c.bmode=null;c.bcd=5;c.state='rest';c.st=rnd(1.5,3);
        }
        c.awakeT=clock+25;
        return;
      }
    }
    c.st-=dt;
    /* through the heat of the day they lie about; they hunt and roar from dusk on */
    const lazy=asleepAt(W.hours,dayT,c.own)&&stormIntensity<.35&&!(c.awakeT>clock);
    if(lazy){if(c.state!=='lie'&&c.state!=='sleep'){c.state=rand()<.5?'lie':'sleep';c.st=rnd(8,20);}}
    else{
      if(c.state!=='rest'&&c.state!=='walk'&&c.state!=='roar'){c.state='rest';c.st=rnd(1,3);}
      c.vt-=dt;
      if(c.vt<=0&&c.state==='rest'){c.vt=30+Math.random()*50;if(c.kind==='lion'&&(nightFlag||dayT>.42)){c.state='roar';c.st=1.6;voices.say('roar',pos.x,pos.z);}}
      if(c.st<=0){c.state=c.state==='rest'?'walk':'rest';c.st=c.state==='walk'?rnd(3,6):rnd(2,5);if(c.state==='walk')c.dir=W.herd?herdDir(c,pets,W.herd,W.spread):rnd(0,TAU);}
    }
    const wsp=c.state==='walk'?W.walk:0;
    stride(c,wsp?c.dir:g.rotation.y,wsp,dt,W.turn,W.acc);
    const ox=pos.x,oz=pos.z,hit=c.v>.02&&pushOut(pos,1.0);
    if(boundPet(pos,c.kind,c)||hit)deflect(c,ox,oz);
    return;
  }

  if(c.kind==='locust'){
    /* locusts do not walk: they hop, and now and then take off, buzz for two
       seconds, then drop back to the grass */
    if(c.lstate==null){c.lstate='wait';c.lt=rnd(.4,1.4);c.lvx=0;c.lvz=0;c.lvy=0;c.flyT=0;c.hk=0;c.hd=.5;c.hh=.8;c.hx0=pos.x;c.hz0=pos.z;c.hx1=pos.x;c.hz1=pos.z;c.dir=rnd(0,TAU);}
    const hop=()=>{
      c.lstate='hop';c.hk=0;c.hd=rnd(.45,.75);c.hh=rnd(.55,1.2);
      c.hx0=pos.x;c.hz0=pos.z;
      const a=rnd(0,TAU),d=rnd(1.2,3.4);
      c.hx1=pos.x+Math.sin(a)*d;c.hz1=pos.z+Math.cos(a)*d;
      if(!c.adminRoam){
        const dd=Math.hypot(c.hx1-SAVAN.x,c.hz1-SAVAN.z);
        if(dd>SAVAN.r-10){const k=(SAVAN.r-10)/dd;c.hx1=SAVAN.x+(c.hx1-SAVAN.x)*k;c.hz1=SAVAN.z+(c.hz1-SAVAN.z)*k;}
      }
      c.dir=Math.atan2(c.hx1-c.hx0,c.hz1-c.hz0);
    };
    if(c.lstate==='wait'){
      c.lt-=dt;pos.y=0;
      u.hl.forEach(h=>{h.t.rotation.x=0;h.sh.rotation.x=0;});
      u.wings.forEach((wp,i)=>{wp.rotation.set(-.02,(i?1:-1)*.04,0);});
      if(c.lt<=0)hop();
    }else if(c.lstate==='hop'){
      c.hk+=dt/c.hd;
      const k=Math.min(1,c.hk);
      pos.x=c.hx0+(c.hx1-c.hx0)*k;
      pos.z=c.hz0+(c.hz1-c.hz0)*k;
      pos.y=Math.sin(Math.PI*k)*c.hh;
      u.hl.forEach(h=>{h.t.rotation.x=-1.0;h.sh.rotation.x=1.4;});
      u.wings.forEach((wp,i)=>{wp.rotation.set(0,(i?1:-1)*.04,(i?-1:1)*.18);});
      if(c.hk>=1){
        pos.y=0;
        if(rand()<.35){
          c.lstate='fly';c.flyT=2.0;
          const a=rnd(0,TAU);
          c.lvx=Math.sin(a)*rnd(2.6,4.4);c.lvz=Math.cos(a)*rnd(2.6,4.4);
          c.lvy=0;
        }else{c.lstate='wait';c.lt=rnd(.35,1.2);}
      }
    }else if(c.lstate==='fly'){
      c.flyT-=dt;
      pos.x+=c.lvx*dt;pos.z+=c.lvz*dt;
      pos.y+=(2.0+Math.sin(t*6+c.t)*.25-pos.y)*Math.min(1,dt*4);
      if(!c.adminRoam&&boundPet(pos,'locust',c)){c.lvx*=-.7;c.lvz*=-.7;}
      c.dir=Math.atan2(c.lvx,c.lvz);
      u.wings.forEach((wp,i)=>{
        const beat=Math.abs(Math.sin(t*46))*.9;
        wp.rotation.set((i?-1:1)*.12,(i?1:-1)*.16,(i?-1:1)*(.32+beat));
      });
      u.hl.forEach(h=>{h.t.rotation.x=.15;h.sh.rotation.x=.4;});
      if(c.flyT<=0){c.lstate='fall';c.lvy=0;}
    }else{
      c.lvy-=16*dt;pos.y+=c.lvy*dt;
      u.wings.forEach((wp,i)=>{wp.rotation.set(0,(i?1:-1)*.08,(i?-1:1)*.5);});
      if(pos.y<=0){
        pos.y=0;c.lstate='wait';c.lt=rnd(.5,1.6);
        burst(pos.x,.15,pos.z,0xcdbb8a,3);
      }
    }
    g.rotation.y+=angDiff(g.rotation.y,c.dir)*Math.min(1,dt*7);
    g.rotation.x=c.lstate==='fly'?.22:c.lstate==='hop'?-.1:0;
    if(u.head)u.head.rotation.x=c.lstate==='fly'?-.15:0;
    return;
  }
  
  if((c.kind==='bear'||c.kind==='snowbear')&&state==='play'){
    const polar=c.kind==='snowbear';
    const homeD=Math.hypot(pos.x-SNOWZ.x,pos.z-SNOWZ.z);
    if(!polar&&dayT<.5){
      /* brown bears sleep the day away, curled on the ground */
      c.bmode=null;c.bt=null;pos.y=0;c.state='sleep';c.v=0;
      return;
    }
    c.bcd=Math.max(0,(c.bcd||0)-dt);
    const pdx=P.x-pos.x,pdz=P.z-pos.z,pd=Math.hypot(pdx,pdz)||1;
    if(!c.bmode&&c.bcd<=0){
      if(pd<(polar?17:14)&&pd>2.0&&(!polar||homeD<SNOWZ.r+16)){c.bmode='chase';c.bt=null;toast(polar?'A polar bear lumbers after you!':'A bear growls... run!');voices.say('growl',pos.x,pos.z,{pitch:.75,vol:1.2});}
      else if(!polar){const who=nearestPerson(pos,12);if(who){c.bmode='chase';c.bt=who;voices.say('growl',pos.x,pos.z,{pitch:.75});}}
    }
    if(c.bmode){
      let tx,tz;
      if(c.bt){
        tx=c.bt.g.position.x;tz=c.bt.g.position.z;
        if(c.bt.held||c.bt.dead){c.bmode=null;c.bt=null;c.bcd=1.5;tx=pos.x+Math.sin(g.rotation.y);tz=pos.z+Math.cos(g.rotation.y);} /* somebody carried its prey off */
        else if(c.bt.knock>0){c.bmode=null;c.bt=null;c.bcd=1.5;}
      }else{
        tx=P.x;tz=P.z;
        if(pd>(polar?30:23)||(polar&&homeD>SNOWZ.r+26)){c.bmode=null;c.bcd=2;}
      }
      if(c.bmode){
        const bx=tx-pos.x,bz=tz-pos.z,bd2=Math.hypot(bx,bz)||1;
        c.dir=Math.atan2(bx,bz);
        if(c.bmode==='chase'){
          c.state='chase';
          const bsp=7.0,W=FLIGHT.bear;
          stride(c,c.dir,bsp,dt,W.turn,W.acc);
          if(pushOut(pos,1.0)){const sx=Math.cos(c.dir),sz=-Math.sin(c.dir);pos.x+=sx*bsp*dt*.8;pos.z+=sz*bsp*dt*.8;}
          boundPet(pos,polar?'snowbear':'bear',c);
          if(bd2<3.1){c.bmode='wind';c.st=.45;}
        }else if(c.bmode==='wind'){
          /* up on its hind legs for the swipe */
          c.st-=dt;c.state='wind';
          g.rotation.y+=angDiff(g.rotation.y,c.dir)*Math.min(1,dt*9);
          pos.x+=Math.sin(c.dir)*5.5*dt;pos.z+=Math.cos(c.dir)*5.5*dt;
          pushOut(pos,1.0);boundPet(pos,polar?'snowbear':'bear',c);
          if(c.st<=0){
            const ax=tx-pos.x,az=tz-pos.z,ad=Math.hypot(ax,az)||1;
            if(c.bt){if(ad<3.7)hitPerson(c.bt,{cx:ax/ad,cz:az/ad},6,false);}
            else if(ad<4.4)maul(pos.x,pos.z,P);
            c.bmode='cool';c.st=.8;c.bcd=6;c.bt=null;c.v=1.5;
          }
        }else{
          c.st-=dt;c.state='cool';
          stride(c,g.rotation.y,0,dt,3,9);
          if(c.st<=0){c.bmode=null;c.bcd=5;c.state='rest';c.st=rnd(1,2);}
        }
        return;
      }
    }
    if(polar&&!c.adminRoam&&homeD>SNOWZ.r-8)c.dir=Math.atan2(SNOWZ.x-pos.x,SNOWZ.z-pos.z);
  }
  petLife(c,dt,t);
}
/* Everyday life for the animals that are not busy hunting you: wander (with
   the herd, if they have one), graze, rest, sleep at their own hours, bunch up
   in a storm, watch the player come, and run when it gets too close. */
const PET_RAD={horse:.9,bear:.9,deer:.6,sheep:.6,camel:1.2,snowbear:1.0,zebra:.8,elephant:1.6,meerkat:.25};
function petLife(c,dt,t){
  const P=foeOf(c),{mode:state,noise:plNoise,spd:plSpd}=P;
  const g=c.g,pos=g.position,k=c.kind,W=FLIGHT[k]||FLIGHT.dog,play=state==='play';
  c.st-=dt;
  const dx=P.x-pos.x,dz=P.z-pos.z,d=Math.hypot(dx,dz)||1;
  if(c.tired>0)c.tired-=dt;
  if(c.own==null){c.own=(Math.random()-.5)*.06;c.vt=5+Math.random()*(W.every||40);}
  const storm=stormIntensity>.35,asleep=c.state==='sleep'||c.state==='doze';
  const hunter=k==='bear'||k==='snowbear'||k==='lion'||k==='tiger'||k==='wolf';
  let sp=0,face=null,chase=false;
  /* frights: a hit, a shot, the herd bolting */
  if(c.tired>0)c.spook=0;
  else if(!hunter&&startled(c,pos)){
    c.fleeT=rnd(2.5,4.5);c.awakeT=clock+40;
    if(c.state!=='flee'){if(W.herd)spookHerd(c,pets,W.herd*.7);if(W.startle)voices.say(W.startle,pos.x,pos.z,{pitch:1.12});}
  }
  if(c.fleeT>0)c.fleeT-=dt;
  /* a cat after the fish in your hand is not afraid of you; a hit or a bang still scares it */
  const lured=k==='cat'&&play&&!!P.holding&&!!P.holding.fish;
  const seen=!lured&&play&&W.flee>0&&d<reactDistance(W.flee,plNoise,asleep);
  if((seen||c.fleeT>0)&&!(c.tired>0)){
    if(seen||c.fx==null){c.fx=P.x;c.fz=P.z;}
    if(c.state!=='flee'){
      c.state='flee';c.awakeT=clock+40;
      if(seen&&!(c.fleeT>0)){if(W.herd)spookHerd(c,pets,W.herd*.5);if(W.startle)voices.say(W.startle,pos.x,pos.z);}
    }
    c.ft=(c.ft||0)+dt;
    if(c.ft>W.stam){c.tired=W.rest;c.ft=0;c.fleeT=0;}
    c.dir=Math.atan2(pos.x-c.fx,pos.z-c.fz)+Math.sin(c.t*1.5)*.5;
    sp=W.run;
  }else if(c.tired>0){
    /* blown: it stands and watches whatever chased it */
    c.state='alert';
  }else{
    c.ft=Math.max(0,(c.ft||0)-dt*.5);
    if(k==='dog'&&play&&d<16&&!(asleep&&d>4)){
      /* a dog comes to meet you, then sits at your feet */
      chase=true;
      if(!c.met){c.met=1;voices.say('bark',pos.x,pos.z);}
      c.dir=Math.atan2(dx,dz);
      if(d>3){sp=d>7?3.8:2.2;c.state='walk';}
      else{c.state='sit';face=c.dir;}
    }else if(lured&&d<11){
      /* nothing brings a cat closer than a fish in your hand */
      chase=true;c.dir=Math.atan2(dx,dz);
      if(d>2.4){sp=1.8;c.state='walk';}
      else{c.state='sit';face=c.dir;if(!(c.mewT>clock)){c.mewT=clock+5;voices.say('meow',pos.x,pos.z);}}
    }else if(storm&&(W.herd||W.flee)){
      sp=huddle(c,pets,W);if(!sp)face=W.herd?c.dir:null;
    }else if(W.sleep&&!storm&&asleepAt(W.hours,dayT,c.own)&&!(c.awakeT>clock)&&!c.adminAwake){
      c.state=W.sleep==='doze'?'doze':'sleep';
      /* a clumsy approach wakes it */
      if(play&&d<reactDistance(Math.max(6,W.alert*.75),plNoise,true)){c.awakeT=clock+25;c.state='alert';c.st=rnd(1.5,2.5);}
    }else{
      if(k==='dog'&&d>24)c.met=0;
      if(c.state!=='rest'&&c.state!=='walk'&&c.state!=='graze'&&c.state!=='alert'&&c.state!=='lie'&&c.state!=='sit'){c.state='rest';c.st=rnd(1.5,3);}
      /* the player coming closer: head up, ears forward, everything else stops */
      if(play&&W.alert&&d<W.alert*plNoise&&plSpd>.8&&!(c.ign>clock)&&c.state!=='alert'&&c.state!=='lie'){
        c.state='alert';c.st=rnd(1.8,3.4);
        if(!W.flee)c.ign=clock+16;
        if(k==='elephant'&&d<9)voices.say('trumpet',pos.x,pos.z);
        else if(k==='cat'&&d<7&&!(c.mewT>clock)){c.mewT=clock+12;voices.say('meow',pos.x,pos.z);}
        else if(k==='meerkat'||k==='deer')voices.say(W.startle,pos.x,pos.z,{vol:.6});
      }
      if(c.st<=0){
        if(c.state==='walk'||c.state==='alert'){
          const r=rand();
          c.state=r<W.graze?'graze':(k==='cat'||k==='dog')&&r>.7?(r>.85?'lie':'sit'):'rest';
          c.st=c.state==='graze'?rnd(4,9):c.state==='rest'?rnd(2,5):rnd(6,14);
        }else{c.state='walk';c.st=rnd(2.5,6);c.dir=W.herd?herdDir(c,pets,W.herd,W.spread):rnd(0,TAU);}
      }
      if(c.state==='walk')sp=W.walk;
      c.vt-=dt;
      if(c.vt<=0){c.vt=(W.every||50)*(.6+Math.random()*.9);if(W.idle&&play&&d<60)voices.say(W.idle,pos.x,pos.z,{vol:.7});}
    }
  }
  if(c.tired>0)sp=0;
  stride(c,sp>0?c.dir:face!=null?face:g.rotation.y,sp,dt,W.turn,W.acc);pos.y=0;
  const ox=pos.x,oz=pos.z,hit=c.v>.02&&pushOut(pos,PET_RAD[k]||.5);if((boundPet(pos,k,c)||hit)&&!chase)deflect(c,ox,oz);
  if(k==='camel'&&!c.adminRoam&&biomeAt(pos.x,pos.z)!=='desert'){
    const hx=DESERT.x-pos.x,hz=DESERT.z-pos.z,hd=Math.hypot(hx,hz)||1;
    pos.x+=hx/hd*1.8*dt;pos.z+=hz/hd*1.8*dt;
    g.rotation.y+=angDiff(g.rotation.y,Math.atan2(hx,hz))*Math.min(1,dt*4);
  }
}

/* ---------- villages, farms, people ---------- */
const HOUSE_SPOTS=[]; /* for the map */
const persons=[],HOMES=[],FARMS=[],TOWERS=[];
const LINES={
  villager:['Welcome to our city!','Lovely day, isn\'t it?','Have you seen my cat?','The fish bite at the lake.','Mind the bulls out there!','Grasshoppers everywhere...'],
  farmer:['Fine weather for farming!','My cows wander off again.','Mind the bulls, friend.','The harvest looks good.'],
  traveler:['Which way to the plaza?','Those mountains are tall!','Just passing through.'],
  hunter:['These woods are full of game.','That bear is too big for my rifle.','I only shoot what I can eat.','Mind the bulls — they gore anyone.']
};
function nearFarm(x,z,r){
  for(let i=0;i<FARMS.length;i++){const f=FARMS[i];if(Math.hypot(x-f.px,z-f.pz)<r)return true;}
  return false;
}
function nearVillage(x,z,r){
  for(let i=0;i<HOMES.length;i++){const h=HOMES[i];if(Math.hypot(x-h.x,z-h.z)<r)return true;}
  return false;
}
function wpos(x,z,yaw,lx,lz){return {x:x+lx*Math.cos(yaw)+lz*Math.sin(yaw),z:z-lx*Math.sin(yaw)+lz*Math.cos(yaw)};}
const turbines=[];
function windTurbine(x,z,sc,yaw,faceX,faceZ,gy){
  sc=(sc||1) * 3.2;
  const g=new THREE.Group();g.position.set(x,gy||0,z);g.scale.setScalar(sc);
  const wh=std(0xfafcff,{emissive:0x4a5056,emissiveIntensity:.22,side:THREE.DoubleSide}),
        gr=std(0xa0a5a8),dk=std(0x3a4046),
        lampM=std(0xffe6a0,{emissive:0xffd27a,emissiveIntensity:1});
  /* the tower is hollow: a doorway is cut into the base and the walls are a
     ring of collision boxes, so you can walk in and stand under the nacelle */
  const H=22,baseR=1.4,topR=.6,doorH=1.1,doorA=TAU/12;
  const doorYaw=Math.atan2((faceX==null?0:faceX)-x,(faceZ==null?0:faceZ)-z);
  const rDoor=baseR+(topR-baseR)*doorH/H;
  const lower=new THREE.Mesh(new THREE.CylinderGeometry(rDoor,baseR,doorH,12,1,true,doorYaw+doorA/2,TAU-doorA),wh);
  lower.position.y=doorH/2;g.add(lower);
  const upper=new THREE.Mesh(new THREE.CylinderGeometry(topR,rDoor,H-doorH,12,1,true),wh);
  upper.position.y=(H+doorH)/2;g.add(upper);
  const cap=new THREE.Mesh(new THREE.CircleGeometry(topR*.98,12),std(0x8f979d));
  cap.rotation.x=Math.PI/2;cap.position.y=H-.02;g.add(cap);
  /* concrete apron and interior floor */
  const apron=new THREE.Mesh(new THREE.RingGeometry(baseR*1.01,baseR*1.22,12),gr);
  apron.rotation.x=-Math.PI/2;apron.position.y=.035;g.add(apron);
  const flr=new THREE.Mesh(new THREE.CircleGeometry(baseR*1.04,12),std(0x8d969c,{emissive:0x2a2e32,emissiveIntensity:.55}));
  flr.rotation.x=-Math.PI/2;flr.position.y=.02;g.add(flr);
  /* door frame: two posts and a header around the opening */
  [-1,1].forEach(s=>{
    const a=doorYaw+s*doorA/2;
    const post=box(.09,doorH,.22,dk,Math.sin(a)*baseR,doorH/2,Math.cos(a)*baseR);
    post.rotation.y=a;g.add(post);
  });
  const header=box(2*baseR*Math.sin(doorA/2)+.06,.13,.22,dk,
    Math.sin(doorYaw)*baseR*Math.cos(doorA/2),doorH+.06,Math.cos(doorYaw)*baseR*Math.cos(doorA/2));
  header.rotation.y=doorYaw;g.add(header);
  /* a little lit maintenance room: lamp, ladder, control cabinet */
  const aB=doorYaw+Math.PI;
  g.add(box(.05,.3,.05,dk,Math.sin(aB)*1.18,.9,Math.cos(aB)*1.18));
  g.add(sph(.09,lampM,Math.sin(aB)*1.16,.74,Math.cos(aB)*1.16,8));
  const aL=doorYaw+Math.PI*.72;
  [-1,1].forEach(s=>{
    const rail=box(.035,2.2,.035,gr,Math.sin(aL)*1.22+s*Math.cos(aL)*.13,1.15,Math.cos(aL)*1.22-s*Math.sin(aL)*.13);
    rail.rotation.y=aL;g.add(rail);
  });
  for(let h=.22;h<2.15;h+=.22){
    const rung=box(.3,.03,.03,gr,Math.sin(aL)*1.22,h,Math.cos(aL)*1.22);
    rung.rotation.y=aL;g.add(rung);
  }
  const aC=doorYaw+Math.PI*1.2;
  const cab=pivot(g,Math.sin(aC)*1.1,.26,Math.cos(aC)*1.1);cab.rotation.y=aC;
  cab.add(box(.55,.45,.32,gr,0,0,0));
  cab.add(box(.3,.14,.03,lampM,0,.05,.18));
  const yawg=new THREE.Group();yawg.position.y=22;yawg.rotation.y=yaw||0;g.add(yawg);
  yawg.add(box(1.5,1.5,4.2,wh,0,0,-.6));
  const rotor=new THREE.Group();rotor.position.set(0,0,1.6);yawg.add(rotor);
  const hub=sph(.7,wh,0,0,0,8);
  hub.scale.set(1,1,1.3);
  rotor.add(hub);
  for(let i=0;i<3;i++){
    const b=new THREE.Group();b.rotation.z=i/3*TAU;
    const blade=cyl(.1,.6,11,wh,0,5.8,0,8);
    blade.scale.set(1,1,.15);
    blade.rotation.y=0.2;
    b.add(blade);
    rotor.add(b);
  }
  shade(g);scene.add(g);
  /* wall ring, minus the door segment */
  const rr=baseR*sc,N=12,seg=TAU/N;
  for(let i=0;i<N;i++){
    const a=doorYaw+i*seg;
    const da=Math.atan2(Math.sin(a-doorYaw),Math.cos(a-doorYaw));
    if(Math.abs(da)<seg*.5)continue;
    solids.push({x:x+Math.sin(a)*rr,z:z+Math.cos(a)*rr,w:2*rr*Math.sin(seg/2)*1.03,d:.26*sc,yaw:a});
  }
  solids.push({x:x+Math.sin(aC)*1.06*sc,z:z+Math.cos(aC)*1.06*sc,w:.72*sc,d:.42*sc,yaw:aC});
  turbines.push({rotor,sp:rnd(.25,.45),x,z,r:baseR*sc,doorYaw});
  return g;
}

function buildBuildings() {
  staticBegin();
  CITY_SPOTS.length=0;
  const walls=[0xe8d9b5,0xd9a38a,0xb8d0d8,0xe6c88a,0xc9d8a8],roofs=[0x8a3a2c,0x5b4636,0x3f5f7a,0x9a5a2c];
  const trim=std(0xf6ecd2),doorM=std(0x3a2418),glass=std(0x9fd0e8),brick=std(0x9a4a3a),wood=std(0x8a5a2b),stone=std(0x9a9a98),dirt=std(0xc9b58a);
  let cityTheme=null;
  function house(x,z,yaw,sc){
    sc=sc||1;
    HOUSE_SPOTS.push({x,z,yaw});
    const g=new THREE.Group();g.position.set(x,0,z);g.rotation.y=yaw;g.scale.setScalar(sc);
    const wall=std(pick(cityTheme?cityTheme.walls:walls)),roof=std(pick(cityTheme?cityTheme.roofs:roofs)),flr=std(0xc9a06a);
    g.add(box(7,.1,6,flr,0,.05,0));
    g.add(box(2.6,4,.2,wall,-2.2,2,3));
    g.add(box(2.6,4,.2,wall,2.2,2,3));
    g.add(box(1.8,1.4,.2,wall,0,3.3,3));
    g.add(box(7,4,.2,wall,0,2,-3));
    g.add(box(.2,4,6,wall,-3.5,2,0));
    g.add(box(.2,4,6,wall,3.5,2,0));
    g.add(box(3.4,.05,2.4,std(0xa8483c),0,.13,-.6));
    const gs=new THREE.Shape();gs.moveTo(-3.5,0);gs.lineTo(3.5,0);gs.lineTo(0,2.6);gs.lineTo(-3.5,0);
    const gable=new THREE.Mesh(new THREE.ExtrudeGeometry(gs,{depth:6,bevelEnabled:false}),wall);gable.position.set(0,4,-3);g.add(gable);
    const ang=Math.atan2(2.6,3.5);
    const rl=box(5.0,.3,6.8,roof,-1.8,5.42,0);rl.rotation.z=ang;g.add(rl);
    const rr=box(5.0,.3,6.8,roof,1.8,5.42,0);rr.rotation.z=-ang;g.add(rr);
    const dg=new THREE.Group();dg.position.set(-.9,0,2.95);dg.rotation.y=1.45;
    dg.add(box(1.7,2.5,.1,doorM,.85,1.25,0));g.add(dg);
    g.add(box(2.1,.16,.24,trim,0,2.72,3.06));
    [-2.2,2.2].forEach(x2=>{g.add(box(1.4,1.3,.1,trim,x2,2.4,3.03));g.add(box(1.1,1.0,.14,glass,x2,2.4,3.05));});
    g.add(box(.6,1.6,.6,brick,2,5.9,-1));
    scene.add(g);
    [[-2.4,-3,1.5],[0,-3,1.5],[2.4,-3,1.5],[-2.6,3,1.3],[2.6,3,1.3],[-3.5,-1.5,1.35],[-3.5,1.5,1.35],[3.5,-1.5,1.35],[3.5,1.5,1.35]].forEach(p=>{
      const w=wpos(x,z,yaw,p[0]*sc,p[1]*sc);solids.push({x:w.x,z:w.z,r:p[2]*sc});
    });
    return g;
  }
  function ringGeo(w,d,t,h){
    const s=new THREE.Shape();
    s.moveTo(-w/2,-d/2);s.lineTo(w/2,-d/2);s.lineTo(w/2,d/2);s.lineTo(-w/2,d/2);s.lineTo(-w/2,-d/2);
    const hole=new THREE.Path();
    hole.moveTo(-w/2+t,-d/2+t);hole.lineTo(-w/2+t,d/2-t);hole.lineTo(w/2-t,d/2-t);hole.lineTo(w/2-t,-d/2+t);hole.lineTo(-w/2+t,-d/2+t);
    s.holes.push(hole);
    const g=new THREE.ExtrudeGeometry(s,{depth:h,bevelEnabled:false});
    g.rotateX(-Math.PI/2);
    return g;
  }
  function skyscraper(cx,cz,yaw,h){
    const bodyCol=pick([0xb9c6cf,0xd8d2c4,0xa9bac6,0xe0d1b6]);
    const body=std(bodyCol);
    const glass=std(pick([0x6fa8c8,0x86c2d8,0x7fb0cc]),{emissive:0x24495a,emissiveIntensity:.4,transparent:true,opacity:.55,side:THREE.DoubleSide});
    const glass2=std(0x9fd0e8,{emissive:0x2c4a54,emissiveIntensity:.35});
    const trim=std(0xeef4f6),dark=std(0x4b5a66),concrete=std(0xa8a8a4),floorM=std(0xcfc8ba);
    const metal=std(0xb8c0c6,{metalness:.4,roughness:.35});
    const lampM=std(0xfff2cc,{emissive:0xffe6a8,emissiveIntensity:.9});
    const g=new THREE.Group();g.position.set(cx,0,cz);g.rotation.y=yaw;
    const bw=rnd(6.2,7.4),bd=rnd(6.0,7.0),lh=3.5,fh=2.9,wallT=.3;
    const floors=clamp(Math.round(h/2.9),7,13);
    const roofY=lh+(floors-1)*fh;
    const backZ=-bd/2+1.35;
    const floorY=i=>i?lh+(i-1)*fh:0;
    /* street plaza + lobby floor */
    g.add(box(bw+1.8,.08,bd+1.8,concrete,0,.04,0));
    g.add(box(bw-.2,.1,bd-.2,floorM,0,.05,0));
    const wallH=lh,wy=wallH/2,gap=2.8,segW=(bw-gap)/2,zF=bd/2-wallT/2;
    g.add(box(bw,wallH,wallT,body,0,wy,-bd/2+wallT/2));
    g.add(box(wallT,wallH,bd,body,-bw/2+wallT/2,wy,0));
    g.add(box(wallT,wallH,bd,body,bw/2-wallT/2,wy,0));
    [-1,1].forEach(s=>{
      const sx=s*(gap/2+segW/2);
      g.add(box(segW,wallH,wallT,body,sx,wy,zF));
      g.add(box(segW-1.0,1.1,.06,glass,sx,1.55,zF+.17));
      g.add(box(.5,2.6,.5,dark,s*(gap/2+.12),1.3,zF+.1));
    });
    g.add(box(gap,.9,wallT,dark,0,lh-.45,zF));
    g.add(box(gap+.7,.18,.7,concrete,0,lh+.09,zF+.05));
    /* hollow window bands: 2 solid spandrels + 1 glass band per floor */
    const bandGeo=ringGeo(bw,bd,.22,1);
    const solidIM=new THREE.InstancedMesh(bandGeo,body,(floors-1)*2);
    const glassIM=new THREE.InstancedMesh(bandGeo,glass,floors-1);
    const m4=new THREE.Matrix4();
    let si=0,gi=0;
    for(let i=1;i<floors;i++){
      const y=floorY(i);
      m4.makeScale(1,1.02,1);m4.setPosition(0,y,0);solidIM.setMatrixAt(si++,m4);
      m4.makeScale(1,1.16,1);m4.setPosition(0,y+1.02,0);glassIM.setMatrixAt(gi++,m4);
      m4.makeScale(1,.72,1);m4.setPosition(0,y+2.18,0);solidIM.setMatrixAt(si++,m4);
    }
    solidIM.instanceMatrix.needsUpdate=true;glassIM.instanceMatrix.needsUpdate=true;
    solidIM.frustumCulled=false;glassIM.frustumCulled=false;
    solidIM.castShadow=solidIM.receiveShadow=true;glassIM.castShadow=glassIM.receiveShadow=true;
    g.add(solidIM);g.add(glassIM);
    /* corner columns tie the window bands together */
    [[-1,-1],[-1,1],[1,-1],[1,1]].forEach(k=>{
      g.add(box(.56,roofY,.56,body,k[0]*(bw/2-.22),roofY/2,k[1]*(bd/2-.22)));
    });
    /* floor slabs (one more than upper floors: the roof deck) */
    const slabIM=new THREE.InstancedMesh(new THREE.BoxGeometry(bw-.45,.22,bd-.45),floorM,floors);
    for(let i=1;i<=floors;i++){m4.makeTranslation(0,floorY(i)-.11,0);slabIM.setMatrixAt(i-1,m4);}
    slabIM.instanceMatrix.needsUpdate=true;slabIM.frustumCulled=false;slabIM.receiveShadow=true;slabIM.castShadow=true;
    g.add(slabIM);
    /* ceiling lights + lift pads, one set for every floor */
    const lampIM=new THREE.InstancedMesh(new THREE.BoxGeometry(2.0,.06,2.0),lampM,floors);
    const padIM=new THREE.InstancedMesh(new THREE.BoxGeometry(2.2,.05,2.2),metal,floors-1);
    for(let i=0;i<floors;i++){
      m4.makeTranslation(0,floorY(i)+fh-.32,0);lampIM.setMatrixAt(i,m4);
      if(i>0){m4.makeTranslation(0,floorY(i)+.12,backZ);padIM.setMatrixAt(i-1,m4);}
    }
    lampIM.instanceMatrix.needsUpdate=true;lampIM.frustumCulled=false;
    padIM.instanceMatrix.needsUpdate=true;padIM.frustumCulled=false;
    g.add(lampIM);g.add(padIM);
    /* elevator cab marker in the lobby, with a lit floor panel */
    g.add(box(2.2,.08,2.2,metal,0,.12,backZ));
    g.add(box(2.3,.06,2.3,std(0xffd76a,{emissive:0xffc94a,emissiveIntensity:.5}),0,.17,backZ));
    g.add(box(2.0,2.4,.1,std(0x2b3540),0,1.42,backZ-1.02));
    g.add(box(1.25,.62,.05,std(0x9fe0ff,{emissive:0x3f9fbf,emissiveIntensity:.9}),0,1.95,backZ-.96));
    [-1,1].forEach(s=>g.add(cyl(.05,.05,lh,metal,s*1.08,lh/2,backZ-1.0,6)));
    /* roof deck + parapet + crown */
    g.add(box(bw+.2,.16,bd+.2,trim,0,roofY+.08,0));
    const par=new THREE.Mesh(ringGeo(bw,bd,.3,.9),body);par.position.y=roofY+.16;par.castShadow=true;g.add(par);
    const th=Math.max(3,h*.13),tw=bw*.62,td=bd*.62;
    g.add(box(tw,th,td,body,0,roofY+.16+th/2,0));
    for(let y=roofY+1.5;y<roofY+.16+th-1.0;y+=2.6)g.add(box(tw+.12,.95,td+.12,glass2,0,y,0));
    g.add(box(tw*.6,.9,td*.6,dark,0,roofY+.16+th+.45,0));
    g.add(cyl(.09,.13,4.2,trim,0,roofY+.16+th+2.5,0,6));
    g.add(sph(.21,std(0xff5a4a,{emissive:0xff3a2a,emissiveIntensity:1}),0,roofY+.16+th+4.9,0,6));
    shade(g);scene.add(g);
    /* walls block movement but the doorway is a real gap */
    const addBoxSolid=(lx,lz,w,d)=>{
      const p=wpos(cx,cz,yaw,lx,lz);
      solids.push({x:p.x,z:p.z,w:w,d:d,yaw:yaw,r:Math.max(w,d)/2});
    };
    addBoxSolid(0,-bd/2+wallT/2,bw,wallT);
    addBoxSolid(-bw/2+wallT/2,0,wallT,bd);
    addBoxSolid(bw/2-wallT/2,0,wallT,bd);
    addBoxSolid(-(gap/2+segW/2),zF,segW,wallT);
    addBoxSolid(gap/2+segW/2,zF,segW,wallT);
    TOWERS.push({x:cx,z:cz,yaw:yaw,w:bw,d:bd,lh:lh,fh:fh,floors:floors,roofY:roofY,backZ:backZ,pad:wpos(cx,cz,yaw,0,backZ)});
  }
  function village(cx,cz,kind,opts){
    opts=opts||{};
    const gy=opts.gy||0;
    cityTheme=opts.theme||null;
    const plaza=new THREE.Mesh(new THREE.CircleGeometry(16,40),dirt);plaza.rotation.x=-Math.PI/2;plaza.position.set(cx,gy+.022,cz);plaza.receiveShadow=true;scene.add(plaza);
    const w=new THREE.Group();w.position.set(cx,gy,cz);
    w.add(cyl(1.4,1.4,.9,stone,0,.45,0,12));w.add(cyl(1.1,1.1,.05,std(0x1d4a6a),0,.88,0,12));
    [-1,1].forEach(s=>w.add(box(.12,2,.12,wood,s*1.2,1.5,0)));
    w.add(box(3.0,.12,1.8,std(0x8a3a2c),0,2.55,0));
    shade(w);scene.add(w);solids.push({x:cx,z:cz,r:1.6});
    const n=opts.houses||28,R=opts.radius||62; // Sprawling cities
    for(let i=0;i<n;i++){
      const a=i/n*TAU+rnd(-.12,.12),r=R+rnd(-3,5),hx=cx+Math.cos(a)*r,hz=cz+Math.sin(a)*r,yaw=Math.atan2(-Math.cos(a),-Math.sin(a));
      /* the town leaves its river bank clear: no house or path in the water */
      if(nearRiver(hx,hz,9))continue;
      const big=(kind==='v1'&&i===0),sc=big?1.45:1;
      const hg=house(hx,hz,yaw,sc);
      if(big){
        hg.add(box(2.6,8,2.6,std(0xd9d2c0),-4.6,4,1));
        const rf=cone(2.2,3,std(0x5b4636),-4.6,9.5,1,4);rf.rotation.y=Math.PI/4;hg.add(rf);
        const tw=wpos(hx,hz,yaw,-4.6*sc,1*sc);solids.push({x:tw.x,z:tw.z,r:2.2*sc});
      }
      shade(hg);
      const L=r-3*sc-16,mid=16+L/2;
      if(L>1){const pth=box(2.0,.03,L,dirt,cx+Math.cos(a)*mid,gy+.026,cz+Math.sin(a)*mid);pth.rotation.y=yaw;pth.receiveShadow=true;scene.add(pth);}
    }
    for(let k=0;k<4;k++){
      const sa=k/4*TAU+.5,sx=cx+Math.cos(sa)*6.8,sz=cz+Math.sin(sa)*6.8;
      const st=new THREE.Group();st.position.set(sx,gy,sz);st.rotation.y=Math.atan2(-Math.cos(sa),-Math.sin(sa));
      st.add(box(2.6,.9,1.3,wood,0,.45,0));
      [-1.2,1.2].forEach(px=>[-.5,.5].forEach(pz=>st.add(box(.1,2.2,.1,wood,px,1.1,pz))));
      st.add(box(3.0,.1,1.8,std(k%2?0xc84a3a:0x3a7ac8),0,2.25,0));
      const gc=[0xd8402a,0xf0b030,0x6fb040,0xe0762a];
      for(let j=0;j<6;j++)st.add(sph(.18,std(gc[j%4]),-1.1+j*.45,1.08,0,6));
      shade(st);scene.add(st);solids.push({x:sx,z:sz,r:1.5});
    }
    [0.2,0.8,2.1,3.7].slice(0,opts.turbines==null?4:opts.turbines).forEach(a3=>{
      const tx=cx+Math.cos(a3)*(R+65),tz=cz+Math.sin(a3)*(R+65);
      windTurbine(tx,tz,rnd(1.0,1.3),Math.PI/2-a3,cx,cz,gy);
    });
    const towerPlan = kind==='v1' ? [[.35,31,36],[2.2,37,29],[4.1,33,25],[5.5,38,20]]
                    : kind==='v2' ? [[.8,32,31],[3.4,35,25],[5.3,30,21]]
                    : kind==='v4' ? [[1.6,33,27]]
                    : [[1.6,33,27],[4.2,36,22]];
    if(opts.towers!==false)towerPlan.forEach(t=>{
      const tx=cx+Math.cos(t[0])*t[1],tz=cz+Math.sin(t[0])*t[1];
      if(nearRiver(tx,tz,3))return;
      /* doors face the plaza at the middle of the village */
      skyscraper(tx,tz,Math.atan2(-Math.cos(t[0]),-Math.sin(t[0])),t[2]);
    });
    HOMES.push({x:cx,z:cz,r:opts.homeR||75,role:'villager',count:opts.count||25,biome:opts.biome||null,gy:gy});
    CITY_SPOTS.push({x:cx,z:cz,radius:R,kind,gy:gy,biome:opts.biome||null});
    cityTheme=null;
  }
  function farm(cx,cz,crop){
    const g=new THREE.Group();g.position.set(cx,0,cz);
    const wall=std(0xb8392c),trm=std(0xf6ecd2),roof=std(0x5b4636),dm=std(0x3a2418);
    g.add(box(10,5,8,wall,0,2.5,0));
    const gs=new THREE.Shape();gs.moveTo(-5,0);gs.lineTo(5,0);gs.lineTo(0,3);gs.lineTo(-5,0);
    const gb=new THREE.Mesh(new THREE.ExtrudeGeometry(gs,{depth:8,bevelEnabled:false}),wall);gb.position.set(0,5,-4);g.add(gb);
    const ang=Math.atan2(3,5);
    const rl=box(6.6,.4,9,roof,-2.55,6.55,0);rl.rotation.z=ang;g.add(rl);
    const rr=box(6.6,.4,9,roof,2.55,6.55,0);rr.rotation.z=-ang;g.add(rr);
    g.add(box(3.4,3.7,.2,dm,0,1.85,4.05));g.add(box(3.8,.2,.22,trm,0,3.78,4.08));
    g.add(box(.2,3.8,.22,trm,-1.8,1.9,4.08));g.add(box(.2,3.8,.22,trm,1.8,1.9,4.08));
    const xa=Math.atan2(3.6,3.4);
    const x1=box(4.6,.2,.16,trm,0,1.85,4.2);x1.rotation.z=xa;g.add(x1);
    const x2=box(4.6,.2,.16,trm,0,1.85,4.2);x2.rotation.z=-xa;g.add(x2);
    shade(g);scene.add(g);
    [-3.5,0,3.5].forEach(o=>solids.push({x:cx+o,z:cz,r:4.3}));
    const silo=new THREE.Group();silo.position.set(cx+10,0,cz-2);
    silo.add(cyl(1.9,1.9,9,std(0xc9d0d6),0,4.5,0,14));
    const dome=sph(1.9,std(0x9aa5ae),0,9,0,14);dome.scale.y=.7;silo.add(dome);
    for(let i=0;i<4;i++)silo.add(cyl(1.95,1.95,.18,std(0x8d979f),0,1.5+i*2,0,14));
    shade(silo);scene.add(silo);solids.push({x:cx+10,z:cz-2,r:2.1});
    const hay=std(0xe6bf48),band=std(0xb88a2a);
    [[-8,0,3],[-8.2,0,5.2],[-7.3,1.55,4.1]].forEach(p=>{
      const b=new THREE.Group();const c=cyl(.85,.85,1.5,hay,0,0,0,12);c.rotation.z=Math.PI/2;b.add(c);
      [-.35,.35].forEach(xx=>{const s1=cyl(.88,.88,.12,band,xx,0,0,12);s1.rotation.z=Math.PI/2;b.add(s1);});
      b.position.set(cx+p[0],.85+p[1],cz+p[2]);shade(b);scene.add(b);
    });
    solids.push({x:cx-8,z:cz+3,r:1.2},{x:cx-8.2,z:cz+5.2,r:1.2});
    house(cx-26,cz-4,0,1);
    const px=cx,pz=cz+22,N=22,PR=11;
    for(let i=0;i<N;i++){
      const a0=i/N*TAU,a1=(i+1)/N*TAU,x0=px+Math.cos(a0)*PR,z0=pz+Math.sin(a0)*PR,x1=px+Math.cos(a1)*PR,z1=pz+Math.sin(a1)*PR;
      const post=box(.25,1.3,.25,wood,x0,.65,z0);post.castShadow=true;scene.add(post);
      const len=Math.hypot(x1-x0,z1-z0),yw=Math.atan2(x1-x0,z1-z0);
      [.45,.95].forEach(yy=>{const rl2=box(.1,.1,len,wood,(x0+x1)/2,yy,(z0+z1)/2);rl2.rotation.y=yw;scene.add(rl2);});
    }
    FARMS.push({px,pz});
    const fx=cx+32,fz=cz+12;
    const patch=new THREE.Mesh(new THREE.PlaneGeometry(30,24),std(0x6b4a2b));patch.rotation.x=-Math.PI/2;patch.position.set(fx,.025,fz);patch.receiveShadow=true;scene.add(patch);
    const wheat=crop==='wheat';
    const geo=wheat?new THREE.BoxGeometry(.3,1,.3):new THREE.SphereGeometry(.42,7,5);geo.translate(0,wheat?.5:.35,0);
    const nx=19,nz=15,im=new THREE.InstancedMesh(geo,std(0xffffff),nx*nz);
    const d=new THREE.Object3D(),col=new THREE.Color();let k=0;
    for(let ix=0;ix<nx;ix++)for(let iz=0;iz<nz;iz++){
      d.position.set(fx-14+ix*1.55+rnd(-.1,.1),0,fz-11+iz*1.6);d.rotation.set(0,rnd(0,TAU),0);const s=rnd(.8,1.2);d.scale.set(s,wheat?rnd(.8,1.3):s,s);d.updateMatrix();
      if(wheat)col.setHSL(rnd(.11,.14),rnd(.6,.8),rnd(.45,.58));else col.setHSL(rnd(.05,.08),rnd(.8,.95),rnd(.45,.55));
      im.setColorAt(k,col);k++;
    }
    im.castShadow=true;im.receiveShadow=true;scene.add(im);
    HOMES.push({x:cx,z:cz+8,r:30,role:'farmer',count:3});
  }
  /* six home-island cities, then five themed cities on each biome island */
  HOME_CITIES.forEach(c=>village(c.x,c.z,c.kind));
  BIOME_CITIES.forEach(c=>village(c.x,c.z,c.kind,{
    gy:.075,theme:CITY_THEMES[c.biome],biome:c.biome,
    houses:c.houses,radius:c.radius,homeR:c.homeR,count:c.count,
    turbines:c.turbines,towers:c.towers,
  }));
  farm(-120*K,-130*K,'wheat'); farm(195*K,-110*K,'pumpkin');
  staticEnd(turbines);
  /* cars are parked last, after every building and stall has added its solid */
  scatterCityCars();
}

function buildPerson(role){
  const hunter=role==='hunter',farmer=role==='farmer';
  const g=new THREE.Group();
  const skin=std([0xf0c49a,0xd9a577,0xa86f45,0x7a4a2a][Math.floor(rand()*4)]);
  const shirt=std(hunter?0x7a5a32:new THREE.Color().setHSL(rand(),.5,.5)),pants=std(hunter?0x3e4a2a:rand()<.5?0x2f3f66:0x4a3a2a);
  const hair=std([0x2a1a10,0x6a4a2a,0xd8b060,0x888888][Math.floor(rand()*4)]),blk=std(0x111111);
  g.add(box(.5,.7,.28,shirt,0,1.15,0));
  /* the head (and whatever is worn on it) sits on a neck joint so people can look at you */
  const head=pivot(g,0,1.5,0);
  head.add(sph(.17,skin,0,.18,0,8));head.add(box(.3,.1,.3,hair,0,.3,-.02));
  [-1,1].forEach(s=>eyeOn(head,sph(.02,blk,s*.06,.2,.15,5)));
  const arms=[],legs=[];
  [-1,1].forEach(s=>{
    const a=pivot(g,s*.33,1.45,0);a.add(box(.12,.6,.12,shirt,0,-.3,0));a.add(box(.11,.12,.11,skin,0,-.62,0));arms.push(a);
    const l=pivot(g,s*.13,.8,0);l.add(box(.16,.8,.16,pants,0,-.4,0));legs.push(l);
  });
  if(farmer){const straw=std(0xe0c068);head.add(cyl(.32,.32,.04,straw,0,.36,0,10));head.add(cyl(.18,.18,.14,straw,0,.43,0,10));}
  let flash=null,alert=null,meatHand=null;
  if(hunter){
    const coat=std(0x5d452a),coatDark=std(0x3d2d1b),leather=std(0x4a2e18),
          leather2=std(0x6d4a2a),metal=std(0x2b2f36),steel=std(0x777f88),
          wood=std(0x744922),scarf=std(0x9b3428),brass=std(0xd0a54a),
          hat=std(0x7c5c38),band=std(0x332417);
    /* open hunting coat over a darker shirt */
    g.add(box(.56,.62,.3,coat,0,1.15,0));
    [-1,1].forEach(s=>{
      g.add(box(.17,.52,.045,coatDark,s*.18,1.18,.16));
      g.add(box(.15,.12,.055,leather2,s*.18,1.04,.19));
      g.add(box(.16,.035,.06,leather,s*.18,1.105,.193));
      g.add(box(.16,.1,.055,coat,s*.18,1.39,.18));
    });
    g.add(box(.59,.09,.33,leather,0,.94,0));
    g.add(box(.12,.075,.035,brass,0,.94,.18));
    g.add(box(.27,.07,.3,coatDark,0,1.46,0));
    /* bandolier with four brass rounds */
    const bando=box(.115,.78,.035,leather,0,1.16,.18);
    bando.rotation.z=.6;g.add(bando);
    for(let i=0;i<4;i++)g.add(box(.055,.075,.045,brass,.14-i*.085,1.4-i*.145,.2));
    /* neckerchief, satchel and shoulder patch */
    g.add(box(.24,.1,.07,scarf,0,1.46,.14));
    const knot=box(.1,.1,.07,scarf,0,1.39,.17);knot.rotation.z=Math.PI/4;g.add(knot);
    g.add(box(.34,.3,.14,leather2,0,1.18,-.2));
    g.add(box(.38,.055,.16,leather,0,1.02,-.2));
    g.add(box(.1,.1,.025,brass,-.28,1.36,.17));
    /* nose, ears, brows and stubble */
    head.add(box(.065,.06,.09,skin,0,.15,.19));
    [-1,1].forEach(s=>{
      head.add(sph(.035,skin,s*.17,.18,0,6));
      head.add(box(.075,.03,.03,hair,s*.06,.235,.17));
    });
    head.add(box(.27,.13,.035,hair,0,.08,.16));
    /* wide-brimmed hat with band, buckle and feather */
    head.add(cyl(.41,.41,.05,hat,0,.34,0,14));
    head.add(cyl(.23,.27,.2,hat,0,.45,0,12));
    head.add(cyl(.235,.255,.05,band,0,.37,0,12));
    head.add(box(.085,.055,.045,brass,0,.37,.25));
    const feather=box(.035,.24,.025,scarf,.3,.54,-.02);feather.rotation.z=-.45;head.add(feather);
    /* boots, cuffs and gloves */
    legs.forEach(l=>{
      l.add(box(.175,.16,.24,leather,0,-.72,.035));
      l.add(box(.185,.045,.27,leather2,0,-.795,.055));
      l.add(box(.17,.1,.09,coatDark,0,-.62,.055));
    });
    arms.forEach(a=>{
      a.add(box(.14,.075,.14,coatDark,0,-.45,0));
      a.add(box(.13,.13,.13,leather2,0,-.64,.01));
    });
    /* lever-action rifle: walnut stock, long barrel, loop lever and muzzle flash */
    const rifle=new THREE.Group();rifle.position.set(0,-.65,.05);
    rifle.add(box(.09,.34,.13,wood,0,.27,0));
    rifle.add(box(.1,.14,.14,wood,0,.05,0));
    rifle.add(box(.085,.24,.11,metal,0,-.05,0));
    rifle.add(box(.075,.3,.09,wood,0,-.30,.012));
    rifle.add(cyl(.022,.028,.72,steel,0,-.42,0,8));
    rifle.add(box(.026,.05,.05,steel,0,-.73,0));
    const lever=new THREE.Mesh(new THREE.TorusGeometry(.075,.014,6,10),metal);
    lever.rotation.x=Math.PI/2;lever.position.set(0,-.01,.085);rifle.add(lever);
    rifle.add(box(.035,.07,.055,metal,0,.09,-.055));
    const rf=new THREE.Group();
    const fmat=new THREE.MeshBasicMaterial({color:0xffd27a,transparent:true,opacity:.95,depthWrite:false,blending:THREE.AdditiveBlending,side:THREE.DoubleSide});
    const f1=new THREE.Mesh(new THREE.PlaneGeometry(.28,.28),fmat);rf.add(f1);
    const f2=f1.clone();f2.rotation.z=Math.PI/4;rf.add(f2);
    const f3=f1.clone();f3.rotation.y=Math.PI/2;rf.add(f3);
    const smoke=new THREE.Mesh(new THREE.SphereGeometry(.13,6,5),new THREE.MeshBasicMaterial({color:0xbfbfbf,transparent:true,opacity:.3,depthWrite:false}));
    smoke.position.set(0,-.08,.02);rf.add(smoke);
    rf.position.set(0,-.79,0);rf.visible=false;rifle.add(rf);
    arms[1].add(rifle);flash=rf;
    /* a red alert mark appears when the hunter is provoked */
    alert=new THREE.Group();
    const red=new THREE.MeshBasicMaterial({color:0xff3b30,depthTest:false,depthWrite:false});
    alert.add(box(.075,.24,.035,red,0,.2,0));
    alert.add(box(.085,.085,.035,red,0,0,0));
    alert.position.set(0,2.3,0);alert.visible=false;g.add(alert);
    meatHand=pivot(arms[0],0,-.55,.03);
  }
  g.userData={arms,legs,head,flash,alert,meatHand};
  shade(g);
  if(flash)flash.traverse(o=>{if(o.isMesh)o.castShadow=false;});
  if(alert)alert.traverse(o=>{if(o.isMesh)o.castShadow=false;});
  return g;
}
function spawnPerson(home){
  const g=rigUp(buildPerson(home.role)),a=rnd(0,TAU),r=Math.sqrt(rand())*home.r*.6;
  const x=home.x+Math.cos(a)*r,z=home.z+Math.sin(a)*r,gy=home.gy||0;
  g.position.set(x,gy,z);g.rotation.y=rnd(0,TAU);scene.add(g);
  const c={g,home,wild:!!home.wild,kind:home.role==='villager'?'human':home.role,person:true,hp:home.role==='hunter'?5:home.role==='farmer'?4:3,role:home.role,biome:home.biome||null,gy,st:rnd(0,4),moving:false,sp:rnd(1.1,1.6),run:rnd(3.2,4.0),fleeSide:rand()<.5?-1:1,fleeing:false,ph:rnd(0,TAU),tx:x,tz:z,line:Math.floor(rand()*6),talk:0,knock:0,landed:false,y:0,vx:0,vz:0,vy:0,sx:0,sz:0,dead:false,deadT:0,huntCd:rnd(1.5,6),shotT:0,flashT:0,angry:0,angerSaid:false,meal:null,mealState:null,mealT:0};
  persons.push(c);return registerEntity(c,'person');
}
function updatePerson(c,dt,t){
  if(!aiFrozen)personBrain(c,dt,t);
  /* arms, legs and head are posed from how the brain just moved the body and the state it set */
  if(c.g.parent)animateEntity(c,dt,t);
}
function personBrain(c,dt,t){
  const g=c.g,p=g.position,u=g.userData;
  if(u.flash)u.flash.visible=false;
  if(u.alert)u.alert.visible=false;
  if(c.dead){
    c.deadT-=dt;
    if(c.deadT<=0){
      burst(p.x,.35,p.z,0xcdbb8a,8);
      scene.remove(g);
      netGone(c);
      if(c.id)entitiesById.delete(c.id);
      const di=persons.indexOf(c);if(di>=0)persons.splice(di,1);
      return;
    }
  }
  if(c.knock>0){
    c.knock-=dt;
    p.x+=c.vx*dt;p.z+=c.vz*dt;
    c.vy-=22*dt;c.y+=c.vy*dt;
    if(c.y>0){
      g.rotation.x+=c.sx*dt;g.rotation.z+=c.sz*dt;
      c.state='air';
    }else{
      c.y=0;
      if(!c.landed){
        c.landed=true;c.vy=0;c.vx*=.25;c.vz*=.25;
        g.rotation.x=0;g.rotation.z=(Math.sin(g.rotation.z)>=0?1:-1)*1.45;
        burst(p.x,.3,p.z,0xcdbb8a,10);
      }
      c.state=c.dead?'dead':'down';
    }
    p.y=(c.gy||0)+c.y;
    pushOut(p,.4);if(!c.adminRoam)boundPerson(p,c);
    if(c.knock<=0&&c.landed){
      if(c.dead){c.knock=0;p.y=c.gy||0;c.y=0;return;}
      c.knock=0;c.landed=false;p.y=c.gy||0;c.y=0;
      g.rotation.set(0,g.rotation.y,0);
      c.st=0;c.moving=false;c.state='idle';
    }
    return;
  }
  if(c.dead){p.y=c.gy||0;c.state='dead';return;}
  if(c.held){
    if(c===P.holding)heldTurn(c,HELD_YAW+Math.sin(t*3)*.05);
    return;
  }
  let threat=null,td=99;
  if(!c.angry){
    /* plain loops: this runs for every person every frame, so it must not allocate */
    for(let i=0;i<bulls.length;i++){
      const f=bulls[i];
      if(f.held||(f.state!=='wind'&&f.state!=='charge'&&f.state!=='ride'))continue;
      const bd=Math.hypot(f.g.position.x-p.x,f.g.position.z-p.z);
      const rad=f.target===c?26:(f.state!=='wind'?14:9);
      if(bd<rad&&bd<td){td=bd;threat=f;}
    }
    for(let i=0;i<pets.length;i++){
      const f=pets[i];
      if(f.kind!=='bear'||f.held)continue;
      if(f.bmode!=='chase'&&f.bmode!=='wind')continue;
      const bd=Math.hypot(f.g.position.x-p.x,f.g.position.z-p.z);
      const rad=f.bt===c?22:11;
      if(bd<rad&&bd<td){td=bd;threat=f;}
    }
  }
  if(threat&&td>1.2){
    const bx=threat.g.position.x,bz=threat.g.position.z;
    let ax=p.x-bx,az=p.z-bz;
    const ad=Math.hypot(ax,az)||1;
    c.dir=Math.atan2(ax/ad,az/ad)+Math.sin(t*3+c.ph)*.16*c.fleeSide;
    const spd=c.run;
    c.state='flee';c.v=spd;
    p.x+=Math.sin(c.dir)*spd*dt;p.z+=Math.cos(c.dir)*spd*dt;
    if(pushOut(p,.4))c.fleeSide*=-1;
    if(!c.adminRoam)boundPerson(p,c);
    g.rotation.y+=angDiff(g.rotation.y,c.dir)*Math.min(1,dt*9);
    c.talk=0;c.moving=false;c.st=0;c.fleeing=true;
    /* already running from the real thing: its bellow must not make them stop and duck */
    c.panicT=0;c.cowerT=0;const sc=heardScare(p.x,p.z);if(sc)c.scT=sc.t;
    return;
  }
  /* a shot nearby: ordinary folk duck, then run from it; hunters have heard it all before */
  if(c.role!=='hunter'&&!c.angry){
    const sc=heardScare(p.x,p.z);
    if(sc&&sc.t!==c.scT){
      c.scT=sc.t;
      if(Math.hypot(sc.x-p.x,sc.z-p.z)<30){
        /* the first shot makes them duck; more shots just keep them running */
        if(!(c.panicT>0)){c.cowerT=rnd(.7,1.3);voices.say('hey',p.x,p.z,{pitch:c.ph>3?1.5:1});}
        c.panicT=Math.max(0,c.cowerT||0)+rnd(2.5,4.5);c.fx=sc.x;c.fz=sc.z;c.talk=0;c.hunt=null;
      }
    }
    if(c.panicT>0){
      c.panicT-=dt;c.cowerT-=dt;c.moving=false;c.st=0;
      if(c.cowerT>0){c.state='cower';c.v=0;return;}
      c.state='flee';
      c.dir=Math.atan2(p.x-c.fx,p.z-c.fz)+Math.sin(t*3+c.ph)*.2*c.fleeSide;
      stride(c,c.dir,c.run,dt,7,14);
      if(pushOut(p,.4))c.fleeSide*=-1;
      if(!c.adminRoam)boundPerson(p,c);
      return;
    }
  }
  c.fleeing=false;
  if(c.talk<=0&&updateHumanHunt(c,dt,t))return;
  if(c.talk>0){
    c.talk-=dt;c.moving=false;c.state='talk';c.v=0;
    g.rotation.y+=angDiff(g.rotation.y,Math.atan2(P.x-p.x,P.z-p.z))*Math.min(1,dt*6);
  }else{
    c.st-=dt;
    /* in a storm people make for the middle of home and hurry there */
    const storm=stormIntensity>.35;
    if(c.moving){
      const dx=c.tx-p.x,dz=c.tz-p.z,d=Math.hypot(dx,dz);
      if(d<.5||c.st<=0){c.moving=false;c.st=storm?rnd(4,9):rnd(2,7);}
      /* turn toward where they are going, then walk the way they face */
      else stride(c,Math.atan2(dx,dz),storm?c.run*.8:c.sp,dt,5.5,7);
    }else{
      stride(c,g.rotation.y,0,dt,5.5,7);
      if(c.st<=0){
        for(let i=0;i<10;i++){
          const a=rnd(0,TAU),r=Math.sqrt(rand())*c.home.r*(storm?.25:1),x=c.home.x+Math.cos(a)*r,z=c.home.z+Math.sin(a)*r;
          if(c.wx!=null&&(x-p.x)*c.wx+(z-p.z)*c.wz<0)continue; /* not back into the wall they just bumped */
          if(solids.some(s=>Math.hypot(s.x-x,s.z-z)<s.r+.8))continue;
          c.tx=x;c.tz=z;c.moving=true;c.st=rnd(6,14);break;
        }
        c.wx=null;
        if(!c.moving)c.st=1;
      }
    }
    c.state=c.moving?'walk':'idle';
  }
  /* someone standing still cannot walk into a wall: only sweep for collisions while they move */
  const ox=p.x,oz=p.z;
  if((c.moving||c.v>.02)&&pushOut(p,.4)&&c.moving&&facing(g.rotation.y,c.tx-p.x,c.tz-p.z)){c.moving=false;c.st=rnd(.5,2);c.wx=p.x-ox;c.wz=p.z-oz;}
}
/* everyday humans swat the bugs around them; hunters carry a rifle and
   bring down game animals. Big game takes two well-placed shots. */
const HUNT_KINDS=new Set(['cow','sheep','chicken','deer','bunny','horse','camel','zebra','meerkat','penguin','bear','snowbear','bull']);
const HUNTER_HEAVY=new Set(['bear','snowbear','bull']);
function bugPreyNear(c,r){
  const p=c.g.position;
  let best=null,bd=r;
  const consider=(a,kind)=>{
    if(!a||a===c.huntNo||a.held||a.hid||a.ridden||a.dead||!a.g.parent)return;
    const q=a.g.position;
    const d=Math.hypot(q.x-p.x,q.z-p.z);
    if(d<bd){bd=d;best={a,kind};}
  };
  hoppers.forEach(a=>consider(a,'hopper'));
  ants.forEach(a=>consider(a,'ant'));
  bees.forEach(a=>consider(a,'bee'));
  butterflies.forEach(a=>consider(a,'butterfly'));
  pets.forEach(a=>{if(a.kind==='locust')consider(a,'locust');});
  const ib=insects.preyNear('human',p.x,p.z,bd,c.huntNo);if(ib)best={a:ib,kind:ib.kind};
  return best;
}
function hunterPreyNear(c,r){
  const p=c.g.position;
  let best=null,bd=r;
  const consider=(a,kind)=>{
    if(!a||a.held||a.ridden||a.dead||!a.g.parent)return;
    if(!HUNT_KINDS.has(kind))return;
    const q=a.g.position;
    const d=Math.hypot(q.x-p.x,q.z-p.z);
    if(d<bd){bd=d;best={a,kind};}
  };
  cows.forEach(a=>consider(a,'cow'));
  bulls.forEach(a=>consider(a,'bull'));
  pets.forEach(a=>consider(a,a.kind));
  return best;
}
function bugKilled(a,kind){
  if(a.insect){insects.kill(a);return;}
  if(kind==='hopper'||kind==='locust'){killEdible(a,kind,true);return;}
  const list=kind==='ant'?ants:kind==='bee'?bees:butterflies;
  const i=list.indexOf(a);if(i>=0)list.splice(i,1);
  const q=a.g.position;
  burst(q.x,Math.max(.2,q.y),q.z,kind==='bee'?0xf2c230:kind==='butterfly'?0xffb050:0x8a2a1a,5);
  scene.remove(a.g);
}
function updateHumanHunt(c,dt,t){
  if(c.role==='hunter')return updateHunterHunt(c,dt,t);
  if(c.hunt&&(c.hunt.a.held||c.hunt.a.dead||c.hunt.a.hid||!c.hunt.a.g.parent))c.hunt=null;
  if(!c.hunt){
    c.huntCd=Math.max(0,(c.huntCd||0)-dt);
    if(c.huntCd>0)return false;
    c.hunt=bugPreyNear(c,c.role==='farmer'&&nearFarm(c.g.position.x,c.g.position.z,60)?17:11);
    c.hitT=.4;c.huntT=8;c.huntNo=null;
    if(!c.hunt){c.huntCd=rnd(3,7);return false;}
  }
  /* out of reach behind water or a wall: give up, and pick something else next time */
  c.huntT-=dt;if(c.huntT<=0){c.huntNo=c.hunt.a;c.hunt=null;c.huntCd=rnd(5,11);return false;}
  const p=c.g.position,u=c.g.userData,a=c.hunt.a,q=a.g.position;
  const dx=q.x-p.x,dz=q.z-p.z,d=Math.hypot(dx,dz)||1;
  c.dir=Math.atan2(dx,dz);c.moving=false;c.st=0;
  c.g.rotation.y+=angDiff(c.g.rotation.y,c.dir)*Math.min(1,dt*7);
  if(d>1.7){
    const sp=3.1;
    c.state='walk';c.v=sp;
    p.x+=Math.sin(c.dir)*sp*dt;p.z+=Math.cos(c.dir)*sp*dt;
    if(pushOut(p,.4))c.dir+=Math.PI*rnd(.5,1.2);
    if(!c.adminRoam)boundPerson(p,c);
    return true;
  }
  c.hitT-=dt;c.state='swat';c.v=0;
  if(c.hitT<=0){
    c.hitT=1.15;
    bugKilled(a,c.hunt.kind);
    c.hunt=null;c.huntCd=rnd(5,11);
  }
  return true;
}
function hunterFindMeat(x,z,r){
  let best=null,bd=r;
  for(let i=0;i<meats.length;i++){
    const m=meats[i];
    if(!m||m.held||!m.g||!m.g.parent)continue;
    const p=m.g.position,d=Math.hypot(p.x-x,p.z-z);
    if(d<bd){bd=d;best=m;}
  }
  return best;
}
function hunterDropMeal(c){
  const m=c.meal;
  if(m&&m.held&&m.g.parent){
    c.g.userData.meatHand.remove(m.g);
    const p=c.g.position,a=c.g.rotation.y+Math.PI*.5;
    m.g.position.set(p.x+Math.sin(a)*.9,0,p.z+Math.cos(a)*.9);
    m.g.rotation.set(0,rnd(0,TAU),0);m.g.scale.setScalar(1);climbing.rest(m,.2,c.inCave);scene.add(m.g);m.held=false;
  }
  c.meal=null;c.mealState=null;c.mealT=0;
}
function hunterEatMeal(c){
  const m=c.meal;if(!m)return;
  const i=meats.indexOf(m);if(i>=0)meats.splice(i,1);
  netGone(m);
  if(m.id)entitiesById.delete(m.id);
  if(m.g.parent)m.g.parent.remove(m.g);
  const p=c.g.position;
  burst(p.x,1.55,p.z,0xcf4436,7);
  burst(p.x,1.58,p.z,0xf1dcc0,4);
  c.meal=null;c.mealState=null;c.mealT=0;
}
function hunterStartMeal(c,x,z){
  const m=hunterFindMeat(x,z,5);
  if(!m)return false;
  c.meal=m;c.mealState='walk';c.mealT=0;c.hunt=null;return true;
}
function updateHunterMeal(c,dt,t){
  const m=c.meal,u=c.g.userData,p=c.g.position;
  if(!m||m.dead||!m.g||meats.indexOf(m)<0||(m.held&&c.mealState!=='hold')){
    c.meal=null;c.mealState=null;c.mealT=0;return false;
  }
  if(c.mealState==='walk'){
    const q=m.g.position,dx=q.x-p.x,dz=q.z-p.z,d=Math.hypot(dx,dz)||1;
    c.dir=Math.atan2(dx,dz);c.moving=false;c.st=0;
    c.g.rotation.y+=angDiff(c.g.rotation.y,c.dir)*Math.min(1,dt*8);
    if(d>1.15){
      const sp=3.1;
      c.state='walk';c.v=sp;
      p.x+=Math.sin(c.dir)*sp*dt;p.z+=Math.cos(c.dir)*sp*dt;
      if(pushOut(p,.4))c.dir+=Math.PI*rnd(.5,1.2);
      if(!c.adminRoam)boundPerson(p,c);
      return true;
    }
    m.held=true;scene.remove(m.g);
    m.g.position.set(0,-.03,.02);m.g.rotation.set(-.5,0,0);m.g.scale.setScalar(.78);
    if(u.meatHand)u.meatHand.add(m.g);else c.g.add(m.g);
    c.mealState='hold';c.mealT=rnd(1.05,1.55);
    return true;
  }
  c.moving=false;c.st=0;c.state='eat';c.v=0;
  c.g.rotation.y+=angDiff(c.g.rotation.y,Math.atan2(P.x-p.x,P.z-p.z))*Math.min(1,dt*3);
  c.mealT-=dt;
  if(c.mealT<=0){
    hunterEatMeal(c);
    const next=hunterFindMeat(p.x,p.z,4.5);
    if(next){c.meal=next;c.mealState='walk';c.mealT=0;}
    else{c.mealState=null;c.huntCd=rnd(5,10);}
  }
  return true;
}
function hunterTracer(x1,y1,z1,x2,y2,z2){
  try{
    const geo=new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(x1,y1,z1),new THREE.Vector3(x2,y2,z2)]);
    const mat=new THREE.LineBasicMaterial({color:0xffdf7a,transparent:true,opacity:.9});
    const line=new THREE.Line(geo,mat);scene.add(line);
    setTimeout(()=>{scene.remove(line);geo.dispose();mat.dispose();},70);
  }catch(_){}
}
function provokeHunter(c,silent){
  if(!c||c.dead||c.role!=='hunter')return;
  if(c.meal)hunterDropMeal(c);
  c.angry=22;c.hunt=null;c.huntCd=0;c.shotT=.8;c.talk=0;c.angerSaid=false;
  if(!silent)toast('The hunter turns on you!');
}
function updateHunterHunt(c,dt,t){
  const P=foeOf(c),{mode:state,toast}=P;
  const u=c.g.userData,p=c.g.position;
  if(u.flash)u.flash.visible=false;
  if(c.flashT>0){c.flashT-=dt;if(u.flash)u.flash.visible=true;}
  if(c.angry>0){
    if(P.hp<=0||state!=='play'||c.dead){c.angry=0;return false;}
    c.angry-=dt;
    if(u.alert)u.alert.visible=true;
    if(c.meal)hunterDropMeal(c);
    c.hunt=null;
    const dx=P.x-p.x,dz=P.z-p.z,d=Math.hypot(dx,dz)||1;
    c.dir=Math.atan2(dx,dz);c.moving=false;c.st=0;
    c.g.rotation.y+=angDiff(c.g.rotation.y,c.dir)*Math.min(1,dt*9);
    if(d>38){c.angry=0;if(u.alert)u.alert.visible=false;return false;}
    if(d>8.5){
      const sp=4.2;
      c.state='walk';c.v=sp;
      p.x+=Math.sin(c.dir)*sp*dt;p.z+=Math.cos(c.dir)*sp*dt;
      if(pushOut(p,.4))c.dir+=Math.PI*rnd(.5,1.2);
      if(!c.adminRoam)boundPerson(p,c);
      return true;
    }
    c.state='aim';c.v=0;
    c.shotT-=dt;
    if(c.shotT<=0){
      c.shotT=rnd(.95,1.3);c.flashT=.08;scare(p.x,p.z,45);
      if(u.flash)u.flash.visible=true;
      if(state==='play'&&Math.hypot(p.x-ME.x,p.z-ME.z)<45)gunSfx(.85);
      const fx=Math.sin(c.g.rotation.y),fz=Math.cos(c.g.rotation.y);
      hunterTracer(p.x+fx*.8,(c.gy||0)+(c.gh||0)+1.45,p.z+fz*.8,P.x,P.gy+(P.baseY||0)+(P.jy||0)+1.05,P.z);
      burst(p.x+fx*.65,(c.gy||0)+1.4,p.z+fz*.65,0xffd76a,5);
      burst(p.x+fx*.7,(c.gy||0)+1.38,p.z+fz*.7,0xc9a24a,2);
      if(rand()<.84||d<7){
        if(!c.angerSaid){c.angerSaid=true;toast('The hunter shoots you — run or fight!');}
        const fl=P===ME&&$('flash');if(fl){fl.classList.add('on');setTimeout(()=>fl.classList.remove('on'),90);}
        hurt(2,'hunter',P);
      }else burst(P.x,P.gy+(P.baseY||0)+1.1,P.z,0xcdbb8a,4);
    }
    return true;
  }
  if(c.mealState&&updateHunterMeal(c,dt,t))return true;
  if(c.hunt&&(c.hunt.a.held||c.hunt.a.ridden||c.hunt.a.dead||!c.hunt.a.g.parent))c.hunt=null;
  if(!c.hunt){
    c.huntCd=Math.max(0,(c.huntCd||0)-dt);
    if(c.huntCd>0)return false;
    c.hunt=hunterPreyNear(c,30);
    c.shotT=.55;
    if(!c.hunt){c.huntCd=rnd(3,7);return false;}
  }
  const a=c.hunt.a,q=a.g.position,kind=c.hunt.kind;
  const dx=q.x-p.x,dz=q.z-p.z,d=Math.hypot(dx,dz)||1;
  c.dir=Math.atan2(dx,dz);c.moving=false;c.st=0;
  c.g.rotation.y+=angDiff(c.g.rotation.y,c.dir)*Math.min(1,dt*7);
  if(d>8.5){
    if(d>36){c.hunt=null;c.huntCd=rnd(2,5);return false;}
    const sp=3.5;
    c.state='walk';c.v=sp;
    p.x+=Math.sin(c.dir)*sp*dt;p.z+=Math.cos(c.dir)*sp*dt;
    if(pushOut(p,.4))c.dir+=Math.PI*rnd(.5,1.2);
    if(!c.adminRoam)boundPerson(p,c);
    return true;
  }
  c.state='aim';c.v=0;
  c.shotT-=dt;
  if(c.shotT<=0){
    c.shotT=rnd(1,1.45);c.flashT=.09;scare(p.x,p.z,45);
    if(u.flash)u.flash.visible=true;
    if(state==='play'&&Math.hypot(p.x-ME.x,p.z-ME.z)<45)gunSfx(.75);
    if(HUNTER_HEAVY.has(kind))gunSfx(1.15);
    const cy=a.cy||1;
    burst(q.x,q.y+cy,q.z,kind==='bull'||kind==='bear'||kind==='snowbear'?0xffb04a:0xffd76a,kind==='bull'?7:4);
    burst(q.x,q.y+cy,q.z,0xcf4436,kind==='bull'?7:5);
    const max=ANIMAL_HP[kind]||2;
    const dmg=HUNTER_HEAVY.has(kind)?Math.ceil(max/2):2;
    a.hp=(a.hp==null?max:a.hp)-dmg;
    if(a.hp<=0){
      const hx=q.x,hz=q.z;
      killEdible(a,kind,true);
      hunterStartMeal(c,hx,hz);
      c.hunt=null;c.huntCd=rnd(8,15);
      if(HUNTER_HEAVY.has(kind)&&state==='play'&&Math.hypot(p.x-P.x,p.z-P.z)<50)toast('A hunter brings down the '+kind+'!');
    }
  }
  return true;
}
function findPerson(){
  if(P.baseY>0.2)return null;
  const f=fwdVec();let best=null,bd=.4;
  persons.forEach(c=>{if(c.knock>0||c.dead||c.held||apart(c.g.position))return;const dx=c.g.position.x-P.x,dz=c.g.position.z-P.z,d=Math.hypot(dx,dz);if(d>4.5)return;const dot=(dx*f.x+dz*f.z)/(d||1);if(dot>bd){bd=dot;best=c;}});
  return best;
}
function personNear(){return !!findPerson();}
function talkNear(){
  const c=findPerson();if(!c)return false;
  const L=LINES[c.role];toast('“'+L[c.line%L.length]+'”',true);c.line++;c.talk=3;return true;
}

function nearestPerson(p,r){
  let best=null,bd=r;
  persons.forEach(c=>{
    if(c.knock>0||c.dead||c.held)return;
    const d=Math.hypot(c.g.position.x-p.x,c.g.position.z-p.z);
    if(d<bd){bd=d;best=c;}
  });
  return best;
}

/* the land above the plain: ridges, trails and caves (lib/world/mountains.js).
   It answers heightAt/slopeAt/resolveGround/pushCave for whoever walks there. */
let mountainLand=null;
function buildMountains() {
  /* the cones that used to stand here took two numbers each from the world's
     stream; they are still drawn so the world that follows is unchanged */
  MOUNTS.forEach(()=>{rnd(0,TAU);rnd(.8,1.15);});
  if(!mountainLand)mountainLand=createMountains(worldSeed,MOUNTS,{
    springs:HIGHLAND_RIVER?[{x:HIGHLAND_RIVER.pts[0][0],z:HIGHLAND_RIVER.pts[0][1]}]:[],
    avoid:LAKES.concat(SITES).map(s=>({x:s.x,z:s.z,r:s.r})),rivers:RIVERS});
  climbing.setLand(mountainLand,MOUNTS);
  const m=createMountainMeshes({THREE,land:mountainLand});
  m.massifs.concat(m.caves).forEach(o=>scene.add(o));
}

const birds=[],ants=[],HILLS=[],SAV_HILLS=[];
function buildHills() {
  staticBegin();
  let tries=0;const dirt=std(0x8a6a48),crumbM=std(0xf6ecd2);
  while(HILLS.length<6&&tries<400){tries++;
    const a=rnd(0,TAU),d=rnd(25,50*S*.8),x=Math.cos(a)*d,z=Math.sin(a)*d,fa=rnd(0,TAU),fd=rnd(7,11),fx=x+Math.cos(fa)*fd,fz=z+Math.sin(fa)*fd;
    if(solids.some(s=>Math.hypot(s.x-x,s.z-z)<s.r+4||Math.hypot(s.x-fx,s.z-fz)<s.r+3))continue;
    if(SITES.some(s=>Math.hypot(s.x-x,s.z-z)<s.r+8||Math.hypot(s.x-fx,s.z-fz)<s.r+8))continue;
    HILLS.push({x,z,fx,fz});
    const gh=climbing.heightAt(x,z),m=cone(1.3,1.0,dirt,x,gh+.5,z,9);m.receiveShadow=true;scene.add(m);solids.push({x,z,r:1.0});
    for(let k=0;k<5;k++)scene.add(box(.14,.1,.14,crumbM,fx+rnd(-.35,.35),climbing.heightAt(fx,fz)+.05,fz+rnd(-.35,.35)));
  }
  staticEnd();
}

/* ---------- biome scenery: desert cacti + rocks, snowy pines + drifts ----------
   The biomes are island-sized now, so each prop is a batch of InstancedMeshes:
   hundreds of cacti/pines at a handful of draw calls. */
function buildBiomeProps(){
  const placed=[];
  const spot=(x,z,r)=>{
    if(nearSite(x,z,r+2))return false;
    if(nearRiver(x,z,r+1.5))return false;
    if(LAKES.some(L=>Math.hypot(x-L.x,z-L.z)<L.r+r+3))return false;
    for(let i=0;i<placed.length;i++){const p=placed[i];if(Math.hypot(p.x-x,p.z-z)<p.r+r+1.4)return false;}
    placed.push({x,z,r});return true;
  };

  /* desert cacti */
  const cacti=[];
  for(let i=0;i<300;i++){
    const a=rnd(0,TAU),d=Math.sqrt(rand())*DESERT.r*.94;
    const x=DESERT.x+Math.cos(a)*d,z=DESERT.z+Math.sin(a)*d,s=rnd(.8,1.4);
    if(!spot(x,z,.9*s))continue;
    cacti.push({x,z,s,ry:rnd(0,TAU)});
    solids.push({x,z,r:.55*s});
  }
  flora.add('saguaro',cacti.filter(c=>floraHash(c.x,c.z)<.68));
  flora.add('pear',cacti.filter(c=>floraHash(c.x,c.z)>=.68));

  /* desert rocks */
  const rocks=[];
  for(let i=0;i<130;i++){
    const a=rnd(0,TAU),d=Math.sqrt(rand())*DESERT.r*.94;
    const x=DESERT.x+Math.cos(a)*d,z=DESERT.z+Math.sin(a)*d,r=rnd(.6,1.8);
    if(!spot(x,z,r*.9))continue;
    rocks.push({x,y:r*.42,z,rx:rnd(0,TAU),ry:rnd(0,TAU),rz:rnd(0,TAU),sx:r,sy:r*.7,sz:r});
    solids.push({x,z,r:r*.8});
  }
  /* they used to tumble to any angle; settled flat side down they read as boulders */
  rocks.forEach(k=>{k.rx=Math.sin(k.rx)*.22;k.rz=Math.sin(k.rz)*.22;k.y*=.85;k.color=new THREE.Color(0xa9835a).multiplyScalar(.82+.36*floraHash(k.x,k.z));terra.mark('rocky',k.x,k.z,k.sx*2.6,.6,k.sx);});
  flora.add('boulder',rocks);

  /* snowy pines */
  const pines=[];
  for(let i=0;i<340;i++){
    const a=rnd(0,TAU),d=Math.sqrt(rand())*SNOWZ.r*.94;
    const x=SNOWZ.x+Math.cos(a)*d,z=SNOWZ.z+Math.sin(a)*d,s=rnd(.85,1.4);
    if(!spot(x,z,s))continue;
    pines.push({x,z,s,ry:rnd(0,TAU)});
    solids.push({x,z,r:.6*s});
  }
  pines.forEach(p=>terra.mark('canopy',p.x,p.z,3*p.s,.85,.9*p.s));
  flora.add('frostpine',pines);

  /* snow drifts */
  const drifts=[];
  for(let i=0;i<190;i++){
    const a=rnd(0,TAU),d=Math.sqrt(rand())*SNOWZ.r*.94;
    const x=SNOWZ.x+Math.cos(a)*d,z=SNOWZ.z+Math.sin(a)*d,r=rnd(.8,2.1);
    if(!spot(x,z,r*.9))continue;
    drifts.push({x,y:rnd(.05,.2),z,sx:r,sy:r*rnd(.25,.45),sz:r});
  }
  drifts.forEach(k=>{k.ry=.6;k.y=0;k.sy*=1.25;k.color=0xdde8f2;});
  flora.add('drift',drifts);

  /* savanna: umbrella-thorn acacias, dry grass tufts and termite mounds */
  const acacias=[];
  for(let i=0;i<1150;i++){
    const a=rnd(0,TAU),d=Math.sqrt(rand())*SAVAN.r*.95;
    const x=SAVAN.x+Math.cos(a)*d,z=SAVAN.z+Math.sin(a)*d,s=rnd(.9,1.5);
    if(!spot(x,z,s*2.0))continue;
    acacias.push({x,z,s,ry:rnd(0,TAU)});
    solids.push({x,z,r:.5*s});
  }
  acacias.forEach(k=>{const h=floraHash(k.x,k.z);k.color=new THREE.Color(0x5b6b2b).lerp(new THREE.Color(0x7d7d34),h);k.sy=k.s*(.88+.24*floraHash(k.z,k.x));terra.mark('canopy',k.x,k.z,3.6*k.s,.8,1.6*k.s);});
  flora.add('acacia',acacias);
  insects.note('acacias',acacias);

  const tufts=[],tuftsDry=[];
  for(let i=0;i<5200;i++){
    const a=rnd(0,TAU),d=Math.sqrt(rand())*SAVAN.r*.97;
    const x=SAVAN.x+Math.cos(a)*d,z=SAVAN.z+Math.sin(a)*d;
    if(nearSite(x,z,0)||nearRiver(x,z,1))continue;
    const it={x,y:0,z,ry:rnd(0,TAU),
      sx:rnd(.8,1.5),sy:rnd(.75,1.45),sz:rnd(.8,1.5)};
    (rand()<.62?tuftsDry:tufts).push(it);
  }
  /* 5200 fixed tufts used to be drawn from anywhere on the map; the streamed
     cover (lib/world/groundcover.js) grows the savanna's grass now. The numbers
     that shaped them are still drawn, so the world that follows is unchanged. */
  for(let i=0;i<7*4;i++)rand();

  const mounds=[];
  for(let i=0;i<70;i++){
    const a=rnd(0,TAU),d=Math.sqrt(rand())*SAVAN.r*.9;
    const x=SAVAN.x+Math.cos(a)*d,z=SAVAN.z+Math.sin(a)*d,s=rnd(.7,1.5);
    if(!spot(x,z,1.1*s))continue;
    mounds.push({x,y:0,z,s,ry:rnd(0,TAU)});
    solids.push({x,z,r:.9*s});
  }
  mounds.forEach(k=>terra.mark('worn',k.x,k.z,2.6*k.s,.7,1.1*k.s));
  flora.add('mound',mounds);

  /* two savanna ant hills, with their own little colonies */
  for(let k=0;k<2;k++){
    let x=0,z=0,ok=false;
    for(let t=0;t<60&&!ok;t++){
      const a=rnd(0,TAU),d=rnd(SAVAN.r*.2,SAVAN.r*.75);
      x=SAVAN.x+Math.cos(a)*d;z=SAVAN.z+Math.sin(a)*d;
      if(spot(x,z,2.2))ok=true;
    }
    if(!ok)continue;
    const fa=rnd(0,TAU),fd=rnd(7,11),fx=x+Math.cos(fa)*fd,fz=z+Math.sin(fa)*fd;
    SAV_HILLS.push({x,z,fx,fz,sav:true});
    const m=cone(1.3,1.0,std(0x5e4830),x,.5,z,9);m.receiveShadow=true;scene.add(m);
    solids.push({x,z,r:1.0});
    const crumbM=std(0xf6ecd2);
    for(let j=0;j<5;j++)scene.add(box(.14,.1,.14,crumbM,fx+rnd(-.35,.35),climbing.heightAt(fx,fz)+.05,fz+rnd(-.35,.35)));
  }
}
/* ---------- flowers: low-poly blossom patches on every island ---------- */
function buildFlowers(){
  /* every static builder has run: bake the shore, path and canopy masks the ground is painted from */
  terra.bake({scene,lakes:LAKES,rivers:RIVERS,mounts:MOUNTS,cities:CITY_SPOTS,farms:FARMS,solids});
  staticFlush();
  const groups={
    yellow:{color:0xf2cf3a,center:0x8a5a1f,items:[]},
    white:{color:0xf7f4e4,center:0xd8a53a,items:[]},
    pink:{color:0xe86a9a,center:0x8a4a1f,items:[]},
    blue:{color:0x7a8ef0,center:0xf0d070,items:[]},
    orange:{color:0xf08a2a,center:0x6b3a10,items:[]},
    purple:{color:0xb06ae8,center:0xf0d070,items:[]},
  };
  const flowerSpot=(x,z)=>{
    if(nearSite(x,z,1.5))return false;
    if(nearRiver(x,z,1.5))return false;
    if(nearFarm(x,z,50))return false;
    for(let i=0;i<LAKES.length;i++){
      const L=LAKES[i];
      if(Math.hypot(x-L.x,z-L.z)<L.r+1.2)return false;
    }
    for(let i=0;i<solids.length;i++){
      const s=solids[i];
      if(Math.hypot(s.x-x,s.z-z)<(s.r||.8)+.8)return false;
    }
    return true;
  };
  const push=(x,z,colors)=>{
    if(!flowerSpot(x,z))return;
    const g=groups[colors[(rand()*colors.length)|0]];
    const biome=biomeAt(x,z);
    g.items.push({x,y:biome ? .07 : climbing.steepAt(x,z) ? -9 : climbing.heightAt(x,z),z,s:rnd(.72,1.3),ry:rnd(0,TAU)});
  };
  const patch=(cx,cz,reach,colors,count)=>{
    for(let t=0;t<10;t++){
      const a=rnd(0,TAU),d=Math.sqrt(rand())*reach;
      const px=cx+Math.cos(a)*d,pz=cz+Math.sin(a)*d;
      if(!flowerSpot(px,pz))continue;
      const R=rnd(2.4,6.8);
      for(let i=0;i<count;i++){
        const aa=rnd(0,TAU),dd=Math.sqrt(rand())*R;
        push(px+Math.cos(aa)*dd,pz+Math.sin(aa)*dd,colors);
      }
      return;
    }
  };
  const HOME=['yellow','yellow','white','pink','blue','purple','yellow','white','pink'];
  for(let i=0;i<18;i++)patch(0,6,20,HOME,16); /* a dense welcome meadow around the spawn */
  for(let i=0;i<360;i++)patch(0,0,54*S,HOME,10);
  const SAV=['yellow','orange','white','pink','purple','yellow'];
  for(let i=0;i<150;i++)patch(SAVAN.x,SAVAN.z,SAVAN.r*.86,SAV,9);
  const DES=['orange','yellow','white','orange'];
  for(let i=0;i<70;i++)patch(DESERT.x,DESERT.z,DESERT.r*.84,DES,6);
  const SNOW=['white','white','blue','purple'];
  for(let i=0;i<50;i++)patch(SNOWZ.x,SNOWZ.z,SNOWZ.r*.84,SNOW,6);
  insects.note('flowers',groups);

  /* one blossom geometry, tinted per flower: every colour in the same draw call */
  Object.keys(groups).forEach(k=>groups[k].items.forEach(it=>{it.color=groups[k].color;}));
  flora.add('flower',[].concat(...Object.keys(groups).map(k=>groups[k].items)));
  cover=createGroundCover({heightAt:climbing.heightAt,THREE,scene,kit:plantKit,terra,seed:worldSeed,quality:gfx.quality});
}
/* ants live in lib/world/insects.js too; the seeded draws stay as they were */
function buildAnt(){return insects.build('ant',rand()<.5?0:1);}
function spawnAntOn(h){
  if(!h)return;
  const variant=rand()<.5?0:1;rand();rand();rand();rand();
  return insects.spawn('ant',h.x,h.z,{hill:h,variant});
}
function spawnAnt(i){spawnAntOn(HILLS[i%HILLS.length]);}
function releaseAnt(a){insects.release(a);}
function updateAnt(a,dt,t){a.up(a,dt,t);}
function buildBird(){
  const g=new THREE.Group();g.rotation.order='YXZ';
  const cols=[0xc8372d,0x3f7fd0,0x8a6a4a,0xf0c030,0x2a2a30,0xe8e4da];
  const col=cols[Math.floor(rand()*cols.length)],c=std(col),wc=std(col,{roughness:.8}),dk=std(0x222222),org=std(0xf29a2e);
  const body=sph(.2,c,0,.28,0,8);body.scale.set(.9,.9,1.3);g.add(body);
  const head=pivot(g,0,.38,.2);head.add(sph(.12,c,0,.04,.04,8));
  const beak=cone(.04,.14,org,0,.02,.19,4);beak.rotation.x=Math.PI/2;head.add(beak);
  [-1,1].forEach(s=>head.add(sph(.02,dk,s*.07,.07,.12,5)));
  g.add(box(.1,.03,.28,dk,0,.28,-.32));
  [-1,1].forEach(s=>g.add(box(.02,.16,.02,org,s*.06,.08,0)));
  const wings=[];[-1,1].forEach(s=>{const p=pivot(g,s*.15,.32,0);p.add(box(.45,.025,.22,wc,s*.225,0,0));wings.push({p,s});});
  g.scale.setScalar(1.4);g.userData={head,wings};return g;
}
function spawnBird(){
  const g=buildBird(),sp=nearSpot(30,100,6,null,true),fly=rand()<.4;
  g.position.set(sp.x,fly?rnd(6,14):0,sp.z);g.rotation.y=rnd(0,TAU);scene.add(g);
  birds.push({g,bird:true,held:false,ambient:true,state:fly?'fly':'ground',land:false,tx:sp.x,ty:g.position.y,tz:sp.z,sp:rnd(6,9),st:rnd(3,10),ph:rnd(0,TAU),cr:rnd(0,3),eat:0,huntCd:rnd(4,14),prey:null});
}
/* how high the top of a solid thing is (a tree, a roof): measured once with a
   ray from above and remembered, so birds have somewhere real to perch */
const PERCH=new WeakMap(),_pRay=new THREE.Raycaster(),_pO=new THREE.Vector3(),_pD=new THREE.Vector3(0,-1,0),_pHits=[],_pList=[];
let perchAt=-9;
/* only the things that could be under the ray are tested: instanced sets of
   modest size (trees, rocks) and objects whose footprint covers the spot.
   A ray against the whole scene costs milliseconds; this costs almost nothing. */
function perchCandidates(x,z){
  _pList.length=0;
  const kids=scene.children;
  for(let i=0;i<kids.length;i++){
    const o=kids[i];
    if(!o.visible||o.isSprite||o.isPoints||o.isLine)continue;
    if(o.isInstancedMesh){if(o.count<=1500)_pList.push(o);continue;}
    const b=o.userData._cb,q=o.position;
    if(b){if(x<q.x+b.x0-.5||x>q.x+b.x1+.5||z<q.z+b.z0-.5||z>q.z+b.z1+.5)continue;}
    else if(Math.abs(q.x-x)>30||Math.abs(q.z-z)>30)continue;
    _pList.push(o);
  }
  return _pList;
}
function perchHeight(s){
  let h=PERCH.get(s);
  if(h!==undefined)return h;
  if(clock-perchAt<.6)return -1;        /* one measurement at a time; try again later */
  perchAt=clock;h=0;
  try{
    /* sprites (name tags, health bars) need a camera to be ray-tested at all */
    _pO.set(s.x,48,s.z);_pRay.set(_pO,_pD);_pRay.far=47;_pRay.camera=camera;_pHits.length=0;
    _pRay.intersectObjects(perchCandidates(s.x,s.z),true,_pHits);
    for(let i=0;i<_pHits.length;i++){
      const o=_pHits[i].object,m=o.material;
      if(!o.isMesh||!m||m.transparent||!o.visible)continue;
      h=_pHits[i].point.y;break;
    }
  }catch(_){h=0;}
  PERCH.set(s,h);
  return h;
}
/* how many other birds already sit on, or are heading for, this perch */
function perchLoad(s,me){let n=0;for(let i=0;i<birds.length;i++){const o=birds[i];if(o!==me&&o.perchOn===s)n++;}return n;}
/* landing: true = on the ground, 'perch' = on top of something tall if there is one */
function birdTarget(b,landing){
  const p=b.g.position;
  b.ft=0;b.perchOn=null;
  if(landing==='perch'){
    /* every solid thing near enough is a candidate: pick one already known to be
       tall at random, and measure one unknown one per call so the list grows */
    let pick=null,seen=0,fresh=null,fd=1e9;
    for(let i=0;i<solids.length;i++){
      const s=solids[i];
      if(s.water||!s.r||s.r>5)continue;
      const dx=s.x-p.x,dz=s.z-p.z,d2=dx*dx+dz*dz;
      if(d2<36||d2>85*85)continue;
      const h=PERCH.get(s);
      if(h===undefined){if(d2<fd){fd=d2;fresh=s;}}
      else if(h>=2.2&&h<=20&&perchLoad(s,b)<2&&Math.random()*(++seen)<1)pick=s;
    }
    if(fresh){const h=perchHeight(fresh);if(h>=2.2&&h<=20&&(!pick||Math.random()<.5))pick=fresh;}
    if(pick&&(b.adminRoam||Math.hypot(pick.x,pick.z)<=52*S)){
      /* sit just under the very top, each bird on its own side */
      const a=Math.random()*TAU;
      b.perchOn=pick;b.tx=pick.x+Math.cos(a)*.34;b.tz=pick.z+Math.sin(a)*.34;b.ty=PERCH.get(pick)-.5;b.land='perch';return;
    }
    landing=true;
  }
  /* birds of a feather: often as not, go where a bird already in the air is going */
  if(!landing&&Math.random()<.6){
    for(let i=0;i<birds.length;i++){
      const o=birds[i];
      if(o===b||o.held||o.state!=='fly'||o.land||o.prey)continue;
      const q=o.g.position;
      if(Math.hypot(q.x-p.x,q.z-p.z)>55)continue;
      b.tx=o.tx+(Math.random()-.5)*7;b.tz=o.tz+(Math.random()-.5)*7;b.ty=clamp(o.ty+(Math.random()-.5)*2.5,5,15);b.land=false;return;
    }
  }
  for(let i=0;i<20;i++){
    const a=rnd(0,TAU),d=rnd(20,45),x=p.x+Math.cos(a)*d,z=p.z+Math.sin(a)*d;
    if(!b.adminRoam&&Math.hypot(x,z)>52*S)continue;
    if(landing&&solids.some(s=>Math.hypot(s.x-x,s.z-z)<s.r+1.5))continue;
    b.tx=x;b.tz=z;b.ty=landing?0:rnd(6,14);b.land=landing;return;
  }
  b.tx=0;b.tz=0;b.ty=landing?0:10;b.land=false;
}
/* everything on the ground or a perch within r takes off at once, away from (x,z) */
function flushBirds(x,z,r,from){
  let n=0;
  for(let i=0;i<birds.length;i++){
    const b=birds[i];
    if(b.held||b.state==='fly'||b.knock>0)continue;
    const q=b.g.position,dx=q.x-x,dz=q.z-z,d=Math.hypot(dx,dz)||1;
    if(d>r)continue;
    b.state='fly';b.land=false;b.ft=0;b.v=3;b.wake=clock+25;b.perchOn=null;
    b.tx=q.x+dx/d*rnd(22,40)+rnd(-8,8);b.tz=q.z+dz/d*rnd(22,40)+rnd(-8,8);b.ty=rnd(7,13);
    n++;
  }
  if(n&&from)voices.say('flap',from.x,from.z,{vol:Math.min(1.6,.7+n*.2)});
  return n;
}
function setWings(u,t,ph,flap,speed){u.wings.forEach(w=>{w.p.rotation.z=w.s*(flap?Math.sin(t*speed+ph)*.8:-1.2);});}
function releaseBird(b,P=ME){
  const g=b.g;g.scale.setScalar(1.4);g.rotation.set(0,0,0);
  const f=fwdVec(P),fl=Math.hypot(f.x,f.z)||1;
  g.position.set(P.x+f.x/fl,1.4,P.z+f.z/fl);layDown(b,0,false,P);g.rotation.y=Math.atan2(f.x,f.z);scene.add(g);
  b.held=false;b.state='fly';birdTarget(b,false);toast('It flies away');
}
/* birds hunt the little things: grasshoppers first, then ants, bees and butterflies */
function birdPreyNear(b){
  const p=b.g.position;
  let best=null,bd=46;
  const consider=(a,kind)=>{
    if(!a||a.held||a.hid||!a.g.parent)return;
    const q=a.g.position,d=Math.hypot(q.x-p.x,q.z-p.z);
    if(d<bd){bd=d;best={a,kind};}
  };
  if(netRole!=='client')hoppers.forEach(a=>consider(a,'grasshopper')); /* a guest's hoppers belong to the host */
  ants.forEach(a=>consider(a,'ant'));
  bees.forEach(a=>consider(a,'bee'));
  butterflies.forEach(a=>consider(a,'butterfly'));
  const ib=insects.preyNear('bird',p.x,p.z,bd);if(ib)best={a:ib,kind:ib.kind};
  return best;
}
function eatBirdPrey(b,pr){
  if(pr.a.insect){insects.kill(pr.a);b.prey=null;b.eat=1.3;b.huntCd=rnd(14,30);return;}
  const list=pr.kind==='grasshopper'?hoppers:pr.kind==='ant'?ants:pr.kind==='butterfly'?butterflies:bees;
  const i=list.indexOf(pr.a);if(i>=0)list.splice(i,1);
  const q=pr.a.g.position;
  scene.remove(pr.a.g);
  burst(q.x,Math.max(.2,q.y+.1),q.z,pr.kind==='bee'?0xf2c230:pr.kind==='ant'?0x8a2a1a:pr.kind==='butterfly'?0xffb050:0x6ec228,5);
  b.prey=null;b.eat=1.3;b.huntCd=rnd(14,30);
}
/* Birds fly in arcs instead of straight lines: they bank into turns, flap in
   bursts and glide between them, flare to land, hop and peck on the ground,
   perch on trees and roofs, sing by day, roost at night, travel in loose
   flocks and scatter together when something rushes them. */
function flyBird(b,dt,t){climbing.under(b);updateBird(b,dt,t);climbing.soar(b,dt);}
function updateBird(b,dt,t){
  const g=b.g,u=g.userData,p=g.position;
  if(b.pitch==null){b.pitch=.8+Math.random()*.5;b.gl=Math.random()*2;b.glide=false;b.bank=0;b.hopN=0;b.hopT=Math.random()*2;b.hk=-1;b.pk=0;b.look=0;b.lookT=1;b.v=b.sp;b.ft=0;}
  const night=nightFlag,storm=stormIntensity>.35,dx0=p.x-P.x,dz0=p.z-P.z,dp=Math.hypot(dx0,dz0);
  b.cr-=dt;
  if(b.cr<=0){b.cr=b.held?rnd(.9,2):rnd(3,9)*(dayT<.09?.5:1);
    if(b.held)voices.say('song',P.x,P.z,{vol:1.3,pitch:b.pitch*1.1});
    else if(state==='play'&&!night&&!storm&&dp<46&&(b.state!=='fly'||Math.random()<.3))voices.say('song',p.x,p.z,{pitch:b.pitch});}
  if(b.held){setWings(u,t,b.ph,true,26);u.head.rotation.x=Math.sin(t*6)*.2;u.head.rotation.y=0;g.rotation.y=HELD_YAW+Math.sin(t*3)*.12;g.rotation.z=0;return;}
  if(stepKnock(b,dt,t)){
    /* knocked off its perch: it comes down on the ground, not back on the branch */
    if(b.state==='perch'){b.state='ground';b.perchOn=null;b.st=1;b.hk=-1;}
    setWings(u,t,b.ph,true,26);return;
  }
  /* catch a grasshopper, ant or bee if one is close */
  b.huntCd=Math.max(0,(b.huntCd||0)-dt);
  if(b.prey&&(b.prey.a.held||b.prey.a.hid||!b.prey.a.g.parent)){b.prey=null;b.huntCd=rnd(4,9);}
  if(!b.prey&&b.huntCd<=0&&!night&&!storm){b.prey=birdPreyNear(b);if(!b.prey)b.huntCd=rnd(3,7);}
  if(b.prey){
    const q=b.prey.a.g.position;
    const dx=q.x-p.x,dy=(q.y+.25)-p.y,dz=q.z-p.z,d=Math.hypot(dx,dy,dz)||1;
    if(Math.hypot(dx,dz)<1.0&&Math.abs(dy)<1.8){eatBirdPrey(b,b.prey);return;}
    const k=Math.min(1,11*dt/d);
    p.x+=dx*k;p.y+=dy*k;p.z+=dz*k;
    b.state='fly';b.v=9;
    setWings(u,t,b.ph,true,24);
    u.head.rotation.x=.3;u.head.rotation.y=0;
    const dd=angDiff(g.rotation.y,Math.atan2(dx,dz))*Math.min(1,dt*7);
    g.rotation.y+=dd;
    g.rotation.x=-Math.asin(clamp(dy/d,-.7,.7));
    g.rotation.z+=(clamp(-dd/Math.max(dt,.001)*.2,-.7,.7)-g.rotation.z)*Math.min(1,dt*5);
    return;
  }
  if(b.eat>0){
    b.eat-=dt;setWings(u,t,b.ph,b.state==='fly',26);
    u.head.rotation.x=.3+Math.max(0,Math.sin(t*20+b.ph))*.5;
    if(b.eat<=0&&b.state==='fly'){b.ty=Math.max(b.ty||0,6);birdTarget(b,false);}
    return;
  }
  if(b.state==='ground'||b.state==='perch'){
    const perched=b.state==='perch';
    const asleep=night&&perched&&!(b.wake>clock);
    g.rotation.x=0;g.rotation.z+=(0-g.rotation.z)*Math.min(1,dt*8);
    /* wings folded, with a shuffle and resettle now and then */
    const ruffle=Math.sin(t*.37+b.ph*3)>.985?Math.sin(t*30)*.25:0;
    for(let i=0;i<u.wings.length;i++){const w=u.wings[i];w.p.rotation.z=w.s*(-1.2+ruffle);}
    if(!perched&&!asleep){
      /* little two-footed hops in a run of two or three, then a pause to peck */
      if(b.hk>=0){
        b.hk+=dt/.2;
        const k=Math.min(1,b.hk);
        p.x+=Math.sin(g.rotation.y)*1.5*dt;p.z+=Math.cos(g.rotation.y)*1.5*dt;
        p.y=Math.sin(Math.PI*k)*.11;
        if(k>=1){b.hk=-1;p.y=0;b.hopT=b.hopN>0?.12:rnd(1.2,3.2);if(pushOut(p,.3))g.rotation.y+=Math.PI*.6;}
      }else{
        b.hopT-=dt;
        if(b.hopT<=0){
          if(b.hopN<=0){b.hopN=2+Math.floor(Math.random()*3);g.rotation.y+=(Math.random()-.5)*2.4;}
          b.hopN--;b.hk=0;
        }
      }
    }else if(perched)p.y=b.ty;
    /* the head: stab at the ground, or flick from one thing to the next */
    const pecking=!perched&&b.hk<0&&b.hopT>.5&&Math.sin(t*1.1+b.ph)>-.2;
    const pk=pecking?Math.pow(Math.max(0,Math.sin(t*7+b.ph)),4):0;
    b.pk+=(pk-b.pk)*Math.min(1,dt*24);
    b.lookT-=dt;
    if(b.lookT<=0){b.lookT=.4+Math.random()*1.6;b.look=(Math.random()*2-1)*1.1;}
    u.head.rotation.x=asleep?.55:b.pk*.95;
    u.head.rotation.y+=((asleep?1.9:pecking?0:b.look)-u.head.rotation.y)*Math.min(1,dt*(asleep?3:22));
    b.st-=dt;
    /* what makes it fly: someone coming (sooner if they run), a bang, or simply time to go */
    const rush=state==='play'&&dp<flushDistance(plSpd,asleep);
    const sc=heardScare(p.x,p.z);
    if(rush||(sc&&sc.t!==b.scT)){
      if(sc)b.scT=sc.t;
      flushBirds(p.x,p.z,11,p);
      return;
    }
    if(b.st<=0&&!asleep&&!storm){
      if(night&&!(b.wake>clock)&&!perched){b.state='fly';b.v=3;birdTarget(b,'perch');}
      else if(night&&perched)b.st=rnd(5,12);
      else{b.state='fly';b.v=3;birdTarget(b,false);b.ty=rnd(5,12);}
    }
    return;
  }
  /* ---- in the air ---- */
  u.head.rotation.x=0;u.head.rotation.y+=(0-u.head.rotation.y)*Math.min(1,dt*10);
  const dx=b.tx-p.x,dy=b.ty-p.y,dz=b.tz-p.z,dh=Math.hypot(dx,dz),d=Math.hypot(dh,dy)||1;
  b.ft+=dt;
  const landing=!!b.land&&dh<10;
  /* slow down to land, otherwise cruise */
  const want=landing?Math.max(2.4,b.sp*dh/10):b.sp;
  b.v+=clamp(want-b.v,-9*dt,6*dt);
  /* turn toward the target no faster than a bird can, tighter when it is close */
  const dd=angDiff(g.rotation.y,Math.atan2(dx,dz));
  const tr=(dh<9?4.2:1.9)*dt,turn=clamp(dd,-tr,tr);
  g.rotation.y+=turn;
  b.bank+=(clamp(-turn/Math.max(dt,.001)*.3,-.85,.85)-b.bank)*Math.min(1,dt*4);
  const vy=clamp(dy*b.v/Math.max(dh,.8),-5,3.4);
  const ahead=Math.abs(dd)<1.4?1:.55;
  p.x+=Math.sin(g.rotation.y)*b.v*ahead*dt;p.z+=Math.cos(g.rotation.y)*b.v*ahead*dt;p.y=Math.max(0,p.y+vy*dt);
  g.rotation.x+=(-Math.asin(clamp(vy/(b.v+.5),-.6,.6))-(landing?.3:0)-g.rotation.x)*Math.min(1,dt*6);
  g.rotation.z=b.bank;
  /* flap in bursts, glide in between; always flap to climb, take off or land */
  b.gl-=dt;
  if(b.gl<=0){b.glide=!b.glide;b.gl=b.glide?rnd(.5,1.5):rnd(1.1,2.6);}
  const mustFlap=vy>.6||landing||b.v<4.5;
  if(b.glide&&!mustFlap){for(let i=0;i<u.wings.length;i++){const w=u.wings[i];w.p.rotation.z+=(w.s*(.14+Math.sin(t*1.7+b.ph)*.04)-w.p.rotation.z)*Math.min(1,dt*10);}}
  else setWings(u,t,b.ph,true,landing?24:vy>.6?20:15);
  if(dh<(b.land?1.1:2.2)&&Math.abs(dy)<(b.land?.6:3)){
    if(b.land){
      b.state=b.land==='perch'?'perch':'ground';b.st=b.land==='perch'?rnd(8,20):rnd(5,12);
      p.set(b.tx,b.ty,b.tz);g.rotation.x=0;b.bank=0;b.hk=-1;b.hopN=0;b.hopT=rnd(.3,1.2);b.land=false;return;
    }
    birdTarget(b,storm?true:night?'perch':Math.random()<.3?'perch':Math.random()<.35);
  }else if(b.ft>16)birdTarget(b,night?'perch':false);
  if((night||storm)&&!b.land&&b.ft>2&&!(b.wake>clock))birdTarget(b,storm?true:'perch');
}

function buildCow(){
  const g=new THREE.Group();
  const white=std(0xf4f1ea),pink=std(0xf2a6b5),dkPatch=rand()<.75?std(0x1c1c1c):std(0x6b3f24),horn=std(0xefe6c8),hoof=std(0x2a2118),eye=std(0x111111);
  g.add(box(1.15,1.1,2.5,white,0,1.45,0));
  for(let i=0;i<4;i++){
    const sd=rand()<.5?-1:1;
    g.add(box(.06,rnd(.3,.6),rnd(.4,.9),dkPatch,sd*.58,rnd(1.25,1.8),rnd(-.9,.9)));
  }
  g.add(box(rnd(.4,.7),.05,rnd(.5,.9),dkPatch,rnd(-.2,.2),2.0,rnd(-.6,.6)));
  const head=pivot(g,0,1.75,1.2);
  head.add(box(.72,.7,.8,white,0,0,.4));
  head.add(box(.52,.38,.3,pink,0,-.15,.88));
  head.add(box(.2,.2,.02,dkPatch,.2,.2,.8));
  [-1,1].forEach(s=>{
    eyeOn(head,sph(.07,eye,s*.3,.12,.72,6));
    head.add(cone(.07,.28,horn,s*.3,.5,.2,6));
    const ear=box(.4,.1,.22,white,s*.55,.28,.1);ear.rotation.z=-s*.25;earOn(head,ear);
    head.add(box(.04,.04,.04,eye,s*.12,-.1,1.04));
  });
  const tail=pivot(g,0,1.9,-1.25);tail.add(box(.1,.9,.1,white,0,-.45,0));tail.add(box(.16,.25,.16,dkPatch,0,-.95,0));tail.rotation.x=.15;
  const udder=sph(.34,pink,0,.92,-.65,8);udder.scale.y=.8;g.add(udder);
  const legs=[];
  [[-.38,.9],[.38,.9],[-.38,-.9],[.38,-.9]].forEach(p=>{const l=pivot(g,p[0],1.0,p[1]);l.add(box(.27,1.0,.27,white,0,-.5,0));l.add(box(.3,.14,.32,hoof,0,-.95,.02));legs.push(l);});
  g.scale.setScalar(.9);
  g.userData={head,tail,legs,udder};
  return rigUp(shade(g));
}
function buildBull(){
  const g=new THREE.Group();
  const dark=std(0x4b2f22),dark2=std(0x3a2218),snout=std(0xc9a27e),horn=std(0xf3ead0),gold=std(0xe0b030);
  const eyeMat=std(0x111111,{emissive:0xff2200,emissiveIntensity:0});
  g.add(box(2.0,1.7,3.2,dark,0,2.0,0));
  g.add(box(1.9,.9,1.4,dark2,0,3.0,.9));
  const head=pivot(g,0,2.4,2.3);
  head.add(box(1.2,1.2,1.3,dark,0,0,0));
  head.add(box(.9,.6,.5,snout,0,-.3,.8));
  const ring=new THREE.Mesh(new THREE.TorusGeometry(.18,.045,6,12),gold);ring.position.set(0,-.55,1.05);head.add(ring);
  [-1,1].forEach(s=>{
    const e=sph(.12,eyeMat,s*.48,.2,.55,6);e.userData.eye=true;eyeOn(head,e);
    const h1=cone(.18,.9,horn,s*.8,.55,0,6);h1.rotation.z=-s*1.15;head.add(h1);
    const h2=cone(.13,.6,horn,s*1.25,.95,.05,6);h2.rotation.z=-s*.35;head.add(h2);
    const ear=box(.45,.1,.28,dark2,s*.75,.3,-.2);ear.rotation.z=-s*.35;earOn(head,ear);
  });
  const legs=[];
  [[-.7,1.1],[.7,1.1],[-.7,-1.1],[.7,-1.1]].forEach(p=>{const l=pivot(g,p[0],1.2,p[1]);l.add(box(.5,1.2,.5,dark2,0,-.6,0));l.add(box(.54,.2,.56,std(0x1c1109),0,-1.1,0));legs.push(l);});
  const tail=pivot(g,0,2.97,-1.57);tail.rotation.x=.3;tail.add(box(.15,1.2,.15,dark2,0,-.6,0));tail.add(box(.24,.34,.24,std(0x1c1109),0,-1.3,0));
  g.userData={head,legs,tail,eyeMat};
  return rigUp(shade(g));
}
const HS=.06;
const BUG_PALETTES={
  green:{body:0x60c62b,body2:0x4aa51f,light:0x8cdc43,lt:0xa9e75c,pale:0xd6f394,dark:0x2a7316,leg:0x58b328,joint:0x235f10,wing:0x4ba922},
  brown:{body:0x9a6b32,body2:0x7d5525,light:0xbd8d4d,lt:0xd0a76c,pale:0xe0c58e,dark:0x4f3515,leg:0xa57538,joint:0x3f2a10,wing:0x8a5a28},
  orange:{body:0xe08a2a,body2:0xc4731c,light:0xf2ad52,lt:0xf7c477,pale:0xffd79a,dark:0x8a4a10,leg:0xd9842a,joint:0x6d390b,wing:0xc97620},
  yellow:{body:0xe0c23a,body2:0xc4a92a,light:0xf2dc72,lt:0xf7e89a,pale:0xfff1ae,dark:0x7a6510,leg:0xd6b632,joint:0x63500c,wing:0xc9a92c},
  pink:{body:0xe86a9a,body2:0xcf5585,light:0xf59ab8,lt:0xf7b4ca,pale:0xffcfe0,dark:0x8a2f50,leg:0xe2749c,joint:0x71243f,wing:0xd45a88},
};
function pickBugPalette(locust){
  const r=rand();
  if(locust)return r<.30?'yellow':r<.60?'orange':r<.80?'brown':r<.95?'green':'pink';
  return r<.40?'green':r<.65?'brown':r<.85?'orange':r<.95?'yellow':'pink';
}
function buildHopper(opts){
  const locust=!!(opts&&opts.locust);
  const pal=BUG_PALETTES[(opts&&opts.palette)||pickBugPalette(locust)];
  const g=new THREE.Group(),b=new THREE.Group();g.add(b);g.rotation.order='YXZ';const wings=[],hl=[];
  const green=std(pal.body),green2=std(pal.body2),bodyLt=std(pal.light),lt=std(pal.lt),pale=std(pal.pale),
        dk=std(pal.dark),leg=std(pal.leg),jointC=std(pal.joint),
        eyeM=std(0x0b2030,{roughness:.45,metalness:.1}),
        wingM=std(pal.wing,{side:THREE.DoubleSide});

  /* blocky segmented abdomen, tapering to a blunt tail */
  b.add(box(1.52,1.16,1,green,0,1.52,-.55));
  b.add(box(1.36,1.05,.96,green,0,1.47,-1.43));
  b.add(box(1.14,.9,.86,green,0,1.42,-2.22));
  b.add(box(.82,.64,.64,green2,0,1.34,-2.85));
  /* lighter top plates and dark seams give the segmented shell */
  b.add(box(1.44,.06,.82,bodyLt,0,2.12,-.55));
  b.add(box(1.28,.06,.78,bodyLt,0,2.01,-1.43));
  b.add(box(1.04,.06,.68,bodyLt,0,1.88,-2.22));
  b.add(box(1.48,.08,.15,dk,0,2.15,-1.02));
  b.add(box(1.32,.08,.15,dk,0,2.04,-1.92));
  b.add(box(1.08,.08,.15,dk,0,1.91,-2.6));

  /* thorax and neck */
  b.add(box(1.54,1.2,1.18,green,0,1.54,.38));
  b.add(box(1.48,.07,.94,dk,0,2.16,.35));
  b.add(box(1.02,.9,.72,green2,0,1.58,1.12));

  /* head: broad wedge, huge faceted eye, swept-back antennae */
  const headGrp=pivot(b,0,1.7,1.7);
  headGrp.add(box(1.18,1.02,1.1,green,0,0,0));
  headGrp.add(box(.92,.48,.6,green2,0,-.32,.42));
  headGrp.add(box(.56,.12,.22,dk,0,-.55,.6));
  [-1,1].forEach(s=>{
    const eye=cyl(.37,.37,.07,eyeM,s*.6,.06,.18,6);
    eye.rotation.z=Math.PI/2;
    headGrp.add(eye);
    const ant=pivot(headGrp,s*.3,.5,.18);
    ant.rotation.x=-.45;ant.rotation.z=-s*.16;
    headGrp.add(ant);
    ant.add(box(.085,1.04,.085,green2,0,.52,0));
    const tip=pivot(ant,0,1.04,0);tip.rotation.x=-.35;ant.add(tip);
    tip.add(box(.07,.8,.07,lt,0,.4,0));
  });

  /* folded wings: slim, dark-edged covers along the back; locusts get a long tip */
  const wingLen=locust?3.7:2.6,wingW=locust?.5:.46;
  [-1,1].forEach(s=>{
    const wing=pivot(b,s*.37,2.17,.2);
    wing.rotation.y=s*.04;wing.rotation.x=-.02;
    wing.add(box(wingW,.09,wingLen,wingM,0,0,-wingLen/2));
    wing.add(box(wingW+.06,.05,wingLen,dk,0,.07,-wingLen/2));
    if(locust){
      wing.add(box(wingW*.72,.07,wingLen*.42,wingM,0,.01,-wingLen*1.18));
      wing.add(box(wingW*.78,.045,wingLen*.42,dk,0,.075,-wingLen*1.18));
    }
    b.add(wing);wings.push(wing);
  });

  /* four small legs, bent and splayed out at the sides */
  const mkLeg=(s,z,tilt,bend)=>{
    const hip=pivot(b,s*.72,1.08,z);
    hip.rotation.x=tilt;hip.rotation.z=-s*.22;b.add(hip);
    hip.add(box(.16,.6,.16,green2,0,-.3,0));
    const knee=pivot(hip,0,-.6,0);
    knee.rotation.x=bend;knee.add(box(.13,.6,.13,leg,0,-.3,0));
    knee.add(box(.2,.1,.36,dk,0,-.62,.11));
  };
  [-1,1].forEach(s=>{
    mkLeg(s,1.15,-.55,.95);
    mkLeg(s,.38,.18,.55);
  });

  /* oversized hind legs: thick striped femur, long tibia, blocky knee */
  [-1,1].forEach(s=>{
    const t=pivot(b,s*.82,1.54,-.28);t.rotation.x=1.1;b.add(t);
    t.add(box(.58,.7,1.55,green,0,0,-.75));
    t.add(box(.05,.38,1.28,pale,s*.3,.03,-.75));
    t.add(box(.6,.08,1.55,dk,0,-.34,-.75));
    t.add(box(.66,.66,.66,jointC,0,0,-1.56));
    const sh=pivot(t,0,0,-1.58);sh.rotation.x=-.85;t.add(sh);
    sh.add(box(.27,3.05,.27,leg,0,-1.525,0));
    sh.add(box(.05,2.2,.12,lt,s*.15,-1.2,0));
    sh.add(box(.46,.18,.8,dk,0,-3,.2));
    hl.push({t,sh});
  });

  const baseScale=HS*(locust?1.2:1);
  g.scale.setScalar(baseScale);
  g.userData={b,hl,wings,head:headGrp,locust,baseScale};
  return shade(g);
}

/* ---------- state ---------- */
let state='menu';
let godMode=false,adminUnlocked=false,adminFly=false,adminLift=false,adminOneShot=false;
const P={x:0,z:6,kx:0,kz:0,walkT:0,holding:null,ride:null,car:null,bump:0,sw:0,seaY:0,ocean:false,inW:false,jy:0,jv:0,fl:0,hp:10,hunger:10,punchT:0,starve:0,hungerWarn:false,sword:false,swordIdx:0,swordDmg:6,baseY:0,gy:0,inCave:false,floor:0,tower:-1,lift:null,tornado:null,tornadoCool:0,
  armorName:'Traveler Clothes',armorRed:0,swords:new Set()};
/* Animals and actions take "the player" as a parameter: P itself, or the host's
   view of a guest (netFoe) with the same fields. ME is P where P is shadowed. */
const ME=P;
Object.defineProperties(P,{ok:{get:()=>state==='play'&&ME.hp>0},mode:{get:()=>state},noise:{get:()=>plNoise},spd:{get:()=>plSpd},toast:{value:t=>toast(t)}});
const keys={};let fireHeld=false;const joy={x:0,y:0};
let yaw=0,pitch=-0.08;
let cows=[],bulls=[],hoppers=[];
let toastT=0,clock=0;

/* ---------- multiplayer state ---------- */
let net=null;
let netRole=boot && boot.role ? boot.role : 'solo';
let netSelfId=boot && boot.peerId ? boot.peerId : null;
let netSelfName=(boot && boot.name) || 'You';
let netHostPeerId=boot && boot.hostPeerId ? boot.hostPeerId : null;
let netConnected=false;
let netInputT=0;
let netSnapT=0;
let netSeq=0;
let cmdSeq=0;
let netLastSnapTick=0;
let netWorldChecksum='';
let inviteOpen=false;
let inventoryOpen=false,mapOpen=false;
let netWelcome=null;
let netReconnectAttempts=0;
let netReconnectTimer=null;
let netLeaving=false;
let netEverOpen=false;
let netPing=null;
let netStatusT=0;
let netUnloadWired=false;
let netRestarting=false;
let netFatal=false;
let netGrant=false;      /* guest: carrying out what the host just allowed */
let netHurtTo=null;      /* guest: hearts left after the host's hit being shown */
let netHn=0;             /* guest: number of the last heart change seen from the host */
let netLiftAll=false;    /* guest: the host switched "lift everything" on */
let toastFor=null;       /* host: the guest whose action is being carried out, or 'mute' */
let tornadoSeq=0;
const netRemotes=new Map(); /* id -> actor { id, name, x, z, ... } */
const netRoster=new Map();  /* id -> { id, name, host } */

/* Small read-only debug surface used by the browser integration test and by
   developers inspecting a live room from DevTools. */
if(typeof window!=='undefined'){
  window.__GH_NET__={
    get role(){return netRole;},
    get state(){return state;},
    get connected(){return netConnected;},
    get room(){return boot?boot.room:null;},
    get self(){return netSelfId;},
    get hostPeer(){return netHostPeerId;},
    get seed(){return worldSeed;},
    get checksum(){return netWorldChecksum;},
    get ping(){return netPing;},
    get reconnecting(){return netReconnectTimer!=null;},
    get reconnectAttempts(){return netReconnectAttempts;},
    get peers(){return net?Array.from(net.peers.keys()):[];},
    get remoteCount(){return netRemotes.size;},
    get remotes(){return Array.from(netRemotes.values()).map(a=>{
      const u=a.avatar&&a.avatar.userData;
      return {id:a.id,name:a.name,worn:u?u.lookSig:null,
        look:u?u.look:null,
        x:a.x,y:a.y,z:a.z,yaw:a.yaw,seq:a.seq,inputAge:a.inputT,
        rx:a.rx,ry:a.iy,rz:a.rz,ryaw:a.ry,mode:a.ib?a.ib.mode:null,
        walkT:a.walkT,netSpeed:a.netSpeed,legX:u&&u.legs?u.legs[0].hip.rotation.x:null,
        armX:u&&u.arms?u.arms[0].sh.rotation.x:null,
        held:!!a.held,ride:!!a.ride,scale:a.avatar?a.avatar.scale.x:null,
        carId:a.carId||null,cave:!!a.inCave,jy:a.jy||0,
        morph:a.morphKind||null,morphVisible:!!(a.morphG&&a.morphG.visible)};
    });},
    get counters(){return net?{sent:net.sentMessages,received:net.receivedMessages,relay:net.relayMode,opened:net.opened,pendingRelay:net.pendingRelay,relayPoll:!!net.relayPollTimer,relayBusy:net.relayBusy,relayFailures:net.relayFailures,lastRelayError:net.lastRelayError}:null;},
    get recent(){return net?net.recent:[];},
    get welcome(){return !!netWelcome;},
    get keys(){return {...keys};},
    get dayT(){return dayT;},
    get weather(){return {active:stormActive,left:+stormLeft.toFixed(2),len:+stormLen.toFixed(2),intensity:+stormIntensity.toFixed(3),tornadoes:tornadoes.length,natural:stormHasTornado,tornadoIn:stormHasTornado&&P.tornadoT!=null?+P.tornadoT.toFixed(1):null,flash:+stormFlash.toFixed(3)};},
    /* world layout used by the browser integration test */
    get world(){return {
      bridges:BRIDGES.map(b=>({x:b.x,z:b.z,yaw:b.yaw,len:b.len,wid:b.wid})),
      biomeCities:BIOME_CITIES.map(c=>({biome:c.biome,kind:c.kind,x:c.x,z:c.z,clear:c.clear})),
      homeCities:HOME_CITIES.map(c=>({kind:c.kind,x:c.x,z:c.z})),
      biomes:Object.fromEntries(Object.entries(BIOME_BY_NAME).map(([k,B])=>[k,{x:B.x,z:B.z,r:B.r}])),
      rivers:RIVERS.map(R=>({w:R.w,biome:R.biome||null,pts:R.pts.map(p=>[p[0],p[1]])})),
      villages:HOMES.filter(h=>h.role==='villager').map(h=>({x:h.x,z:h.z,biome:h.biome||null})),
      citySpots:CITY_SPOTS.map(c=>({x:c.x,z:c.z,radius:c.radius,kind:c.kind,gy:c.gy,biome:c.biome||null})),
      cars:CARS.map(c=>({id:c.id,kind:c.kind,x:c.g.position.x,z:c.g.position.z,color:c.colorHex})),
    };},
    /* water/bridge probe used by the browser integration test */
    probeBridge(x,z){
      x=Number(x);z=Number(z);
      const onDeck=!!bridgeAt(x,z);
      return {onDeck,water:(!!lakeAt(x,z)||riverAt(x,z))&&!onDeck};
    },
    sendInput(ax=0,ay=0,btn=0){
      if(netRole!=='client'||!net||!netConnected)return false;
      return net.send(CHANNEL.STATE,{
        t:MSG.INPUT,seq:++netSeq,
        ax:+clamp(Number(ax)||0,-1,1).toFixed(3),
        ay:+clamp(Number(ay)||0,-1,1).toFixed(3),
        yaw:+yaw.toFixed(3),pitch:+pitch.toFixed(3),
        btn:Number(btn)||0,l:lookToWire(playerLook),m:morphKind||'',
        sw:+P.sw.toFixed(2),h:P.holding?1:0,rd:P.ride?1:(P.car?1:0),pt:+P.punchT.toFixed(3),
        car:P.car?{i:P.car.id,x:+P.car.g.position.x.toFixed(2),y:+P.car.g.position.y.toFixed(3),z:+P.car.g.position.z.toFixed(2),r:+P.car.g.rotation.y.toFixed(3),s:+P.car.speed.toFixed(2)}:null,
      },true);
    },
    /* deterministic animation tick for the browser integration test */
    tickRemotes(dt=.05){
      updateRemoteAvatars(clamp(Number(dt)||.05,.001,.1));
      return Array.from(netRemotes.values()).map(a=>({
        id:a.id,walkT:a.walkT,netSpeed:a.netSpeed,
        morph:a.morphKind||null,morphVisible:!!(a.morphG&&a.morphG.visible),
        legX:a.avatar&&a.avatar.userData.legs?a.avatar.userData.legs[0].hip.rotation.x:null,
        armX:a.avatar&&a.avatar.userData.arms?a.avatar.userData.arms[0].sh.rotation.x:null,
      }));
    },
    get focus(){return {hasFocus:typeof document!=='undefined'&&document.hasFocus(),active:typeof document!=='undefined'&&document.activeElement&&document.activeElement.id};},
    get entityCount(){return entitiesById.size;},
    get player(){return {gy:P.gy,jy:P.jy,cave:P.inCave,x:P.x,y:P.gy+P.baseY+P.jy+(P.seaY||0),z:P.z,yaw};},
    get car(){return P.car?{id:P.car.id,kind:P.car.kind,x:P.car.g.position.x,y:P.car.g.position.y,z:P.car.g.position.z,r:P.car.g.rotation.y,speed:P.car.speed}:null;},
    get thirdPerson(){return thirdPerson;},
    get avatarVisible(){return avatar.visible;},
    get look(){return normalizeLook(playerLook);},
    get morph(){return morphKind;},
    get morphActive(){return !!morphModel;},
    /* connection state plus the smoothing counters:
       guest - debug.snap: measured snapshot interval/jitter (ms), the current
         interpolation delay, how often the playhead ran past the newest
         snapshot (extrapolations), and what the host holds for us;
       host - per peer: corrections (reports the host clamped or pushed out of
         a wall), back-pressure and the guest's input cadence. */
    get debug(){
      if(!net)return null;
      const channel=(link,label)=>link&&link.channels&&link.channels[label]?link.channels[label].readyState:null;
      const ms=v=>+(Number(v)||0).toFixed(1);
      if(netRole==='host'){
        return {role:'host',snapshots:netSnapN,skipped:netStats.skipped,dropped:net.droppedMessages,
          peers:Array.from(net.peers.values()).map(p=>{
          const a=netRemotes.get(p.id),mc=a&&a.mc,po=a&&a.po,backlog=net.stateBacklog(p.id);
          return {
          id:p.id,open:p.open,
          relay:!!p.relay,
          pc:p.link&&p.link.pc?p.link.pc.connectionState:null,
          ice:p.link&&p.link.pc?p.link.pc.iceConnectionState:null,
          ctrl:channel(p.link,'ctrl'),state:channel(p.link,'state'),
          backlog:Number.isFinite(backlog)?backlog:null,skipped:a?a.snapSkip:0,
          reported:!!(a&&a.posAt!=null),car:a?a.carId:null,mount:a?a.mountId:null,
          corrections:a?a.netFix:0,clamps:mc?mc.clamps:0,teleports:mc?mc.teleports:0,rejects:mc?mc.rejects:0,
          worst:mc?+mc.worst.toFixed(2):0,
          inputInterval:po?ms(po.interval):null,inputJitter:po?ms(po.jitter):null,delay:po?ms(po.delay):null,
          };
        })};
      }
      return {role:'client',relay:net.relayMode,link:net.link?{
        pc:net.link.pc.connectionState,ice:net.link.pc.iceConnectionState,
        ctrl:channel(net.link,'ctrl'),state:channel(net.link,'state'),
      }:null,polling:!!net.pollTimer,
      snap:{
        interp:netInterpOn,applied:netStats.applied,stale:netStats.stale,
        interval:ms(netPlay.interval),hostInterval:ms(netPlay.remoteInterval),jitter:ms(netPlay.jitter),
        delay:ms(netPlay.delay),extrapolations:netPlay.underruns,extrapolating:netStats.extrap,rebases:netPlay.rebases,
        tracks:netLive.length,ghosts:netStats.ghosts,dropped:net.droppedMessages,
        ack:netStats.ack,selfError:+netStats.selfErr.toFixed(2),corrections:netStats.fixes,
      }};
    },
    /* debug switches: draw snapshots raw (the pre-interpolation behaviour); stop
       reporting our own position so the host falls back to replaying keys; stop
       the automatic input messages so only sendInput() above talks to the host */
    setInterp(on){netInterpOn=on!==false;return netInterpOn;},
    setPosReports(on){netPosReports=on!==false;return netPosReports;},
    setAutoInput(on){netAutoInput=on!==false;return netAutoInput;},
    /* where a snapshot entity is drawn right now (browser test: smoothness) */
    entity(id){
      const e=entitiesById.get(id);
      if(!e||!e.g)return null;
      const u=e.g.userData,l=u&&u.legs&&u.legs[0];
      return {id:e.id,type:e.netType,kind:e.kind||null,state:e.state||'',
        x:e.g.position.x,y:e.g.position.y,z:e.g.position.z,r:e.g.rotation.y,
        speed:e.netSpeed||0,tracked:!!e.nb,mode:e.nb?e.nb.mode:null,idle:!!e.netIdle,seen:e.lastNetSeen!=null,
        legX:l&&l.rotation?l.rotation.x:null};
    },
    get entityIds(){return Array.from(entitiesById.keys());},
  };
}
/* development only, like __GH_DEBUG__: these can hand out gear and admin rights */
if(typeof window!=='undefined'&&process.env.NODE_ENV!=='production'){
  Object.defineProperties(window.__GH_NET__,Object.getOwnPropertyDescriptors({
    debugTornado(){
      const f=fwdVec();
      const T=spawnTornadoAt(P.x+f.x*45,P.z+f.z*45);
      return {x:T.x,z:T.z,count:tornadoes.length};
    },
    allowJump(id,metres){return netAllowJump(id,metres);},
    /* mounting from script */
    get riding(){return P.ride?P.ride.id:null;},
    mount(id){const e=entitiesById.get(id);if(!e||!e.g||P.ride||P.car||state!=='play')return false;mountRide(e);return true;},
    dismount(){if(!P.ride)return false;dismountRide();return true;},
    /* guests as full players (tests/browser-guests.mjs) */
    get me(){return {state,hp:P.hp,hunger:P.hunger,x:P.x,z:P.z,y:P.jy,holding:P.holding?P.holding.id||'local':null,ride:P.ride?P.ride.id:null,tornado:!!P.tornado,heldBy:P.heldBy||null,
      guns:GUN_DEFS.map(d=>d.owned?d.ammo:-1),armed:guns.armed,weapon:guns.weapon,swords:Array.from(P.swords),armor:P.armorRed,rod:rod.owned,liftAll:canLiftAll(),toast:$('toast').textContent};},
    get actors(){return Array.from(netRemotes.values()).map(a=>({id:a.id,x:a.x,z:a.z,y:a.y,ry:a.ry,hp:a.hp,dead:!!a.dead,holding:a.holding?a.holding.id:null,heldBy:a.heldBy||null,mount:a.mountId,ride:!!a.ride,tornado:!!a.tornado,twist:a.twist,
      gear:a.gear?gearToWire(a.gear):null,avatar:a.avatar?{x:a.avatar.position.x,y:a.avatar.position.y,z:a.avatar.position.z}:null}));},
    find(k,r){const out=[];for(const e of entitiesById.values()){if(!e.g||((e.kind||'')!==k&&netKindOf(e)!==k&&!e[k]))continue;const q=e.g.position,d=Math.hypot(q.x-P.x,q.z-P.z);if(d<(r||1e9))out.push({id:e.id,kind:e.kind||null,x:q.x,y:q.y,z:q.z,d,hp:e.hp,held:!!e.held,holder:e.holder||null,ridden:!!e.ridden,rb:e.rb||e.netRider||null,driver:e.car?netDriverOf(e)||e.netDriver||null:null,opened:!!e.opened,loot:e.loot,ripe:e.ripe,state:e.state||'',vis:e.g.visible,inScene:!!e.g.parent});}return out.sort((a,b)=>a.d-b.d);},
    has(id){const e=entitiesById.get(id);return !!(e&&e.g&&e.g.parent);},
    /* F on this entity, whatever the crosshair is on (which skips taken things too) */
    act(what,id){const e=thingOf(id);const f={lift,eat:eatMeat,use:openChest,fruit:eatFruit,mount:mountRide,feed:x=>feedHeld({a:x,type:x.bird?'bird':x.kind})}[what];if(!e||!f||(netRole==='host'&&(e.held||e.ridden)))return false;f(e);return true;},
    body(id){const b=playerBodies.get(id);if(!b||!b.g.parent)return null;b.g.updateWorldMatrix(true,true);const v=new THREE.Vector3(),av=bodyAvatar(b);av.getWorldPosition(v);return {x:v.x,y:v.y,z:v.z,in:av.parent===b.g,visible:av.visible};},
    die(){die('test');},
    press(what){({slip:slipAway,use:useGrab,release,punch,shoot,dismount:dismountRide,respawn,holster:holsterGuns,noRestock:()=>{chestRestockT=1e9;},catch:()=>{rod.cast=rod.cast||{x:P.x,z:P.z};catchFish();}})[what]();},
    cmd(type,extra){return sendCmd(type,extra);},
    put(id,x,z){const e=entitiesById.get(id);if(!e)return false;e.g.position.set(x,0,z);climbing.rest(e,.4,false);if(e.st!=null)e.st=0;return true;},
    set(id,o){const e=entitiesById.get(id);if(!e)return false;Object.assign(e,o);return true;},
    gear(id,prize){const a=netRemotes.get(id);if(!a)return false;grantPrize(a.gear,prize,PRIZE_DEFS);netSend(a,{type:'loot',p:prize,x:a.x,z:a.z});return true;},
    tornadoAt(x,z){return spawnTornadoAt(x,z).nid;},
    harm(id,n){const a=netRemotes.get(id);if(a)netHurt(a,Number(n)||0,'test');},
    heal(id){const a=netRemotes.get(id);if(a&&!a.dead){a.vit.heal(HEART_MAX);a.hp=a.vit.hp;netSend(a,{type:'alive',hp:a.hp,hn:a.vit.hn});}},
    hunger(v){P.hunger=clamp(Number(v)||0,0,HUNGER_MAX);updateHunger();},
    get bag(){return {...bag};},
    pack(k){return bagAdd(bag,k);},
    setHp(v){P.hp=Number(v)||0;updateHearts();}, /* what a cheating guest would do */
    sendRaw(o){return net.send(CHANNEL.STATE,{t:MSG.INPUT,seq:++netSeq,ts:Math.round(netNow()),ax:0,ay:0,yaw,pitch,hp:P.hp,hn:netHn,...o},true);},
    liftAll(on){adminUnlocked=true;setLiftAll(!!on);},
    get swordDmg(){return P.swordDmg;},
    stopTornado,
    setYaw(id,r){const e=entitiesById.get(id);if(e)e.g.rotation.y=Number(r)||0;},
    enterCar(id){const c=entitiesById.get(id);if(c&&c.car)enterCar(c);return P.car===c;},
    exitCar(){exitCar();},
    name(id){const a=netRemotes.get(id);return a?a.name:null;},
    feedback(){return {punchT:P.punchT,recoil:guns.recoil,cool:guns.cool,ammo:GUN_DEFS[guns.weapon].ammo};},
    get feel(){return feel;},
    get tornadoes(){return tornadoes.map(T=>({id:T.nid,x:T.x,y:T.gy||0,z:T.z,age:T.age,life:T.life}));},
  }));
}
const entitiesById=new Map();
let nextEntityId=1;
function newEntityId(prefix='e'){return prefix+'_'+(nextEntityId++);}
function registerEntity(e,netType){
  if(!e)return e;
  if(!e.id)e.id=newEntityId();
  e.netType=netType||e.netType||'entity';
  entitiesById.set(e.id,e);
  return e;
}

/* ---------- collection: field notes ---------- */
const FOUND_TOTAL=30+NEW_FIND_COUNT;
const found=new Set();
function speciesOf(h){
  if(h.insect)return insects.species(h);
  if(h.hopper)return 'grasshopper';
  if(h.eel)return 'eel';
  if(h.fish)return 'fish';
  if(h.bee)return 'bee';
  if(h.bird)return 'bird';
  if(h.ant)return 'ant';
  if(h.cow)return 'cow';
  if(h.bull)return 'bull';
  if(h.pet)return h.kind;
  return null;
}
function updateFound(){const n=found.size;$('foundN').textContent=n+'/'+FOUND_TOTAL;$('foundPill').classList.toggle('done',n>=FOUND_TOTAL);}
const HEART_MAX=10;
function updateHearts(){
  const el=$('hearts');
  if(el.children.length!==HEART_MAX){el.innerHTML='';for(let i=0;i<HEART_MAX;i++){const s=document.createElement('span');s.className='ht';s.textContent='♥';el.appendChild(s);}}
  const hp=Math.max(0,P.hp||0);
  for(let i=0;i<HEART_MAX;i++)el.children[i].classList.toggle('off',i>=hp);
  const fill=$('hpFill');
  if(fill){fill.style.width=(clamp(hp/HEART_MAX,0,1)*100)+'%';fill.parentElement.classList.toggle('low',hp<=3);}
  const n=$('hpN');if(n)n.textContent=Math.ceil(hp)+'/'+HEART_MAX;
}
/* ---------- hunger ---------- */
const HUNGER_MAX=10;
const HUNGER_DRAIN=26;      /* seconds of play per hunger point */
const STARVE_TICK=3.4;      /* seconds between heart losses once starving */
function updateHunger(){
  const el=$('hunger');
  if(el.children.length!==HUNGER_MAX){
    el.innerHTML='';
    for(let i=0;i<HUNGER_MAX;i++){const s=document.createElement('span');s.className='hg';el.appendChild(s);}
  }
  const h=clamp(P.hunger==null?HUNGER_MAX:P.hunger,0,HUNGER_MAX);
  for(let i=0;i<HUNGER_MAX;i++){
    const c=el.children[i];
    c.classList.toggle('off',i>=Math.ceil(h));
    c.classList.toggle('low',h<=3&&i<Math.ceil(h));
  }
  const fill=$('foodFill');
  if(fill){fill.style.width=(h/HUNGER_MAX*100)+'%';fill.parentElement.classList.toggle('low',h<=3);}
  const n=$('foodN');if(n)n.textContent=h.toFixed(1)+'/'+HUNGER_MAX;
}
function starve(n){
  if(P.hp<=0)return;
  const fl=$('flash');fl.classList.add('on');setTimeout(()=>fl.classList.remove('on'),120);
  toast('You are starving! Eat something!');
  hurt(n,'starve');
}
function markFound(sp){
  if(!sp||found.has(sp))return false;
  found.add(sp);updateFound();return true;
}
(function initHud(){
  updateFound();updateHearts();updateHunger();
})();

/* Every player can repaint their avatar: skin, hair, eyes, shirt and pants,
   plus a hairstyle and a hat. Colours stay as #rrggbb strings so the colour
   inputs and the multiplayer protocol can carry them unchanged. */
const LOOK_DEFAULT={skin:'#e9b98e',hair:'#35251a',eye:'#16120e',shirt:'#3f6d4a',pants:'#2f5639',hairStyle:'short',hat:'straw'};
const AVATAR_SCALE=.94;
const HAIR_STYLES=new Set(['short','long','buzz','curly','ponytail','none']);
const HAT_STYLES=new Set(['none','straw','cap','cowboy','crown','beanie']);
const HEX_COLOR=/^#[0-9a-f]{6}$/i;
function hexInt(v,fallback){
  if(typeof v==='string'&&HEX_COLOR.test(v))return parseInt(v.slice(1),16);
  return typeof fallback==='number'?fallback:0xffffff;
}
/* 0x9fd0e8 is the colour the night shader lights up as a window pane (lib/fx/sky.js): keep it off avatars */
function avatarHex(v,fallback){const h=hexInt(v,fallback);return h===0x9fd0e8?0x9fd0e9:h;}
function normalizeLook(look){
  const d=LOOK_DEFAULT,src=look||{};
  const pick=k=>typeof src[k]==='string'&&HEX_COLOR.test(src[k])?src[k].toLowerCase():d[k];
  const hairStyle=HAIR_STYLES.has(src.hairStyle)?src.hairStyle:d.hairStyle;
  const hat=HAT_STYLES.has(src.hat)?src.hat:d.hat;
  return {skin:pick('skin'),hair:pick('hair'),eye:pick('eye'),shirt:pick('shirt'),pants:pick('pants'),hairStyle,hat};
}
function lookToWire(look){const l=normalizeLook(look);return [l.skin,l.hair,l.eye,l.shirt,l.pants,l.hairStyle,l.hat];}
function lookFromWire(v){
  if(!Array.isArray(v)||v.length<7)return null;
  const [skin,hair,eye,shirt,pants,hairStyle,hat]=v;
  if(![skin,hair,eye,shirt,pants].every(c=>typeof c==='string'&&HEX_COLOR.test(c)))return null;
  if(!HAIR_STYLES.has(hairStyle)||!HAT_STYLES.has(hat))return null;
  return {skin:skin.toLowerCase(),hair:hair.toLowerCase(),eye:eye.toLowerCase(),shirt:shirt.toLowerCase(),pants:pants.toLowerCase(),hairStyle,hat};
}
function lookSig(look){return lookToWire(look).join('|');}
let playerLook=normalizeLook(null);
let lookCustomized=false;
/* the first-person arms and everything they hold (lib/world/viewmodel.js) */
const meshKit=createMeshKit(THREE);
const vm=createViewModel({THREE,kit:meshKit,std});
/* ---------- player avatar factory (local player + every remote player) ---------- */
/* Each avatar gets its own materials so changing one player's colours
   never repaints anybody else. Shapes and poses live in lib/world/playerbody.js. */
const playerBody=createPlayerBody({THREE,kit:meshKit,std});
function applyAvatarLook(g,look){
  const u=g.userData;
  if(!u||!u.mats)return;
  const L=normalizeLook(look);
  playerBody.setLook(g,{scale:AVATAR_SCALE,skin:avatarHex(L.skin),hair:avatarHex(L.hair),eye:avatarHex(L.eye),
    shirt:avatarHex(L.shirt),pants:avatarHex(L.pants),hairStyle:L.hairStyle,hat:L.hat});
  u.look=L;u.lookSig=lookSig(L);
}
function buildPlayerAvatar(look){
  const g=playerBody.build();
  applyAvatarLook(g,look);
  return g;
}

const hand=new THREE.Group();hand.position.set(.32,-.34,-.62);hand.visible=false;camera.add(hand);
/* the carried object hangs in front of the camera at its real size */
const carry=new THREE.Group();camera.add(carry);

/* ---------- the fist: your bare hand, ready to punch ---------- */
/* fist, fistLeft, hand and carry are only anchors now: the camera code moves
   and shows them, and the view model keeps two articulated arms inside
   whichever of them (or the sword, gun or rod root) is in use. */
const fist=new THREE.Group();fist.position.set(.30,-.34,-.62);fist.visible=false;camera.add(fist);
const fistLeft=new THREE.Group();
fistLeft.name='leftHand';
fistLeft.position.set(-.30,-.34,-.62);
fistLeft.visible=false;
camera.add(fistLeft);
vm.attach({fist,fistLeft,hand,carry});

/* ---------- third-person avatar (F3) ---------- */
const avatar=buildPlayerAvatar();
avatar.visible=false;
scene.add(avatar);
/* a carried thing rides on the avatar's chest frame, between its hands (syncHeldView) */
const avatarHold=new THREE.Group();
avatar.userData.spine.add(avatarHold);
const avatarHeld=vm.createHeld(avatar.userData.arms[0].wr,avatar.userData.spine,playerBody.SHY-.455);

/* ---------- live preview in the customize-avatar panel ---------- */
/* The menu draws the character you are building in a small renderer of its own,
   so a colour, hairstyle or hat change shows up before the world starts. The
   second WebGL context is only created the first time the panel opens: players
   who never customize never pay for it. */
const avPreviewCanvas=$('avPreview');
const avPreviewScene=new THREE.Scene();
const avPreviewCamera=new THREE.PerspectiveCamera(32,1,.1,24);
avPreviewCamera.position.set(0,1.3,5);
avPreviewCamera.lookAt(0,1.2,0);
avPreviewScene.add(new THREE.HemisphereLight(0xffffff,0x6c7a58,.82));
const avPreviewKey=new THREE.DirectionalLight(0xfff2d2,.62);
avPreviewKey.position.set(1.7,3.1,2.8);avPreviewScene.add(avPreviewKey);
const avPreviewFill=new THREE.DirectionalLight(0xcfe4ff,.35);
avPreviewFill.position.set(-2.1,1.5,-2.6);avPreviewScene.add(avPreviewFill);
/* a soft contact shadow so the character is not floating in the frame */
const avPreviewShadow=new THREE.Mesh(
  new THREE.CircleGeometry(.6,28),
  new THREE.MeshBasicMaterial({color:0x33402a,transparent:true,opacity:.16,depthWrite:false})
);
avPreviewShadow.rotation.x=-Math.PI/2;avPreviewShadow.position.y=.004;
avPreviewScene.add(avPreviewShadow);
const avPreviewMesh=buildPlayerAvatar(playerLook);
avPreviewScene.add(avPreviewMesh);
const avPreviewStill=!!(window.matchMedia&&window.matchMedia('(prefers-reduced-motion: reduce)').matches);
let avPreviewRenderer=null,avPreviewUnavailable=false;
let avPreviewYaw=.55,avPreviewDragging=false,avPreviewIdle=0,avPreviewT=0,avPreviewW=0,avPreviewH=0;
function ensureAvatarPreview(){
  if(avPreviewRenderer||avPreviewUnavailable)return avPreviewRenderer;
  if(!avPreviewCanvas)return null;
  try{
    avPreviewRenderer=new THREE.WebGLRenderer({canvas:avPreviewCanvas,antialias:true,alpha:true,powerPreference:'low-power'});
    avPreviewRenderer.setPixelRatio(Math.min(window.devicePixelRatio||1,2));
  }catch(err){
    console.warn('[avatar] preview unavailable',err);
    avPreviewUnavailable=true;
    avPreviewCanvas.hidden=true;
    const note=$('avPreviewNote');if(note)note.textContent='Preview needs WebGL';
    return null;
  }
  return avPreviewRenderer;
}
function sizeAvatarPreview(){
  if(!avPreviewRenderer||!avPreviewCanvas)return;
  const w=Math.round(avPreviewCanvas.clientWidth)||320;
  const h=Math.round(avPreviewCanvas.clientHeight)||240;
  if(w===avPreviewW&&h===avPreviewH)return;
  avPreviewW=w;avPreviewH=h;
  avPreviewRenderer.setSize(w,h,false);
  avPreviewCamera.aspect=w/h;
  avPreviewCamera.updateProjectionMatrix();
}
function renderAvatarPreview(dt){
  const panel=$('avatarPanel');
  if(!panel||panel.hidden||!avPreviewCanvas||avPreviewCanvas.hidden)return;
  if(!ensureAvatarPreview())return;
  sizeAvatarPreview();
  avPreviewT+=dt;
  if(!avPreviewDragging){
    avPreviewIdle+=dt;
    if(avPreviewIdle>2&&!avPreviewStill)avPreviewYaw+=dt*.45;
  }
  avPreviewMesh.rotation.y=avPreviewYaw;
  if(!avPreviewStill){
    avPreviewMesh.position.y=Math.sin(avPreviewT*1.8)*.012;
    poseAvatar(avPreviewMesh.userData,{walkT:0,mv:0,swim:0,dt});
  }
  avPreviewRenderer.render(avPreviewScene,avPreviewCamera);
}
(function wireAvatarPreview(){
  const cv=avPreviewCanvas;
  if(!cv)return;
  let lastX=0;
  cv.addEventListener('pointerdown',e=>{
    avPreviewDragging=true;avPreviewIdle=0;lastX=e.clientX;
    try{cv.setPointerCapture(e.pointerId);}catch(_){}
    cv.style.cursor='grabbing';
    e.preventDefault();
  });
  cv.addEventListener('pointermove',e=>{
    if(!avPreviewDragging)return;
    const dx=e.clientX-lastX;lastX=e.clientX;
    if(dx)avPreviewYaw+=dx*.012;
    avPreviewIdle=0;
  });
  const endDrag=e=>{
    if(!avPreviewDragging)return;
    avPreviewDragging=false;avPreviewIdle=0;
    cv.style.cursor='grab';
    try{if(cv.hasPointerCapture(e.pointerId))cv.releasePointerCapture(e.pointerId);}catch(_){}
  };
  cv.addEventListener('pointerup',endDrag);
  cv.addEventListener('pointercancel',endDrag);
  cv.addEventListener('keydown',e=>{
    if(e.key==='ArrowLeft'){avPreviewYaw-=.22;avPreviewIdle=0;e.preventDefault();}
    else if(e.key==='ArrowRight'){avPreviewYaw+=.22;avPreviewIdle=0;e.preventDefault();}
  });
})();

/* F3: first person <-> third person, where you can see your avatar */
let thirdPerson=false;
function avatarStandY(){
  if(P.ride){
    const a=P.ride;
    return a.g.position.y+(a.bull?1.85:a.kind==='camel'?1.05:.78);
  }
  return P.gy+P.baseY+P.jy+(P.seaY||0)-.95*P.sw;
}
/* Where a rider or driver sits, in world space. */
function seatOn(e,out){
  const p=e.g.position,a=e.g.rotation.y;let lx=0,ly,lz;
  if(e.car){const c=carCabin.seat(e.kind);lx=c[0];ly=c[1];lz=c[2];out.kind='car';}
  else if(e.bull){ly=2.85;lz=-.42;out.kind='bull';}
  else if(e.kind==='camel'){ly=2.08;lz=.04;out.kind='camel';}
  else{ly=1.78;lz=-.12;out.kind='horse';}
  if(e.pet&&e.g.rotation.x){const k=e.g.rotation.x,c=Math.cos(k),s=Math.sin(k),y=ly;ly=y*c-lz*s;lz=y*s+lz*c;}
  out.x=p.x+lx*Math.cos(a)+lz*Math.sin(a);out.y=p.y+ly;out.ry=a;out.z=p.z-lx*Math.sin(a)+lz*Math.cos(a);
  return out;
}
function mountNear(x,z){
  let best=null,bd=6.25;
  for(let i=0;i<CARS.length;i++){const p=CARS[i].g.position,d=(p.x-x)*(p.x-x)+(p.z-z)*(p.z-z);if(d<bd){bd=d;best=CARS[i];}}
  for(let i=0;i<bulls.length;i++){const p=bulls[i].g.position,d=(p.x-x)*(p.x-x)+(p.z-z)*(p.z-z);if(d<bd){bd=d;best=bulls[i];}}
  for(let i=0;i<pets.length;i++){const e=pets[i];if(e.kind!=='horse'&&e.kind!=='camel')continue;const p=e.g.position,d=(p.x-x)*(p.x-x)+(p.z-z)*(p.z-z);if(d<bd){bd=d;best=e;}}
  return best;
}
/* Remote players arrive as {walkT,mv,punch,ride,jump,hold} only. What those six
   do not say, the world does: which animal or car they are sitting on, and
   whether they are standing in water. The local avatar passes both itself. */
const poseIn={};
function poseAvatar(u,o){
  const st=u&&playerBody.state(u);if(!st)return;
  if(o&&(o.swim!=null||o.seat)){playerBody.pose(u,o);return;}
  const p=st.g.position,q=poseIn;
  q.walkT=o&&o.walkT||0;q.mv=o&&o.mv||0;q.punch=o&&o.punch||0;q.ride=!!(o&&o.ride);q.jump=!!(o&&o.jump);q.hold=!!(o&&o.hold);q.carry=o&&o.carry||'';q.box=o&&o.box||null;
  if(!(clock-st.probeT<.2&&clock>=st.probeT)||q.ride!==st.probeRide){
    st.probeT=clock;st.probeRide=q.ride;
    st.mount=q.ride?mountNear(p.x,p.z):null;
    st.wet=!q.ride&&p.y<.3&&!bridgeAt(p.x,p.z)&&waterSurfaceAt(p.x,p.z)!=null;
  }
  q.seat=st.mount?seatOn(st.mount,st.seat||(st.seat={})):null;
  q.swim=st.wet?1:0; /* no sink: the network height already holds the swim drop (avatarStandY) */
  playerBody.pose(u,q);
}
/* scripted overrides for screenshots and tests, set through __GH_DEBUG__.player */
const bodyDebug={punch:null,pose:null,remote:null,remotePose:null};
/* first-person arms: which grip they are in follows what the player is doing */
const vmState={mode:'idle',punch:0,weapon:0,reel:false,hold:null};
function updateHands(dt){
  if(thirdPerson||morphModel||P.car)return;
  const h=P.holding;
  vmState.mode=h?(h.viewMode||'hug'):P.ride?'ride':guns.armed?'gun':rod.equipped?'rod':P.sword?'sword':'idle';
  vmState.punch=P.punchT>0?Math.sin((1-P.punchT/.32)*Math.PI):0;
  vmState.weapon=guns.weapon;vmState.reel=!!rod.cast;vmState.hold=h?h.viewBox:null;
  /* the rod and the sword share the right hand: the one in use is the one drawn */
  vm.sword.group.visible=!rod.equipped;
  vm.update(dt,vmState);
}
/* the local avatar's pose inputs, refilled every frame */
const avatarPose={},avatarSeat={};let avatarHp=0,avatarHurt=0;
function updateAvatar(dt){
  if(bodyDebug.punch!=null)P.punchT=.32*(1-Math.asin(bodyDebug.punch)/Math.PI);
  if(bodyDebug.remote)poseAvatar(bodyDebug.remote.userData,bodyDebug.remotePose);
  updateHands(dt);
  if((!thirdPerson&&!P.car)||state!=='play'||morphModel){
    avatar.visible=false;avatarHp=P.hp;avatarHurt=0; /* old wounds are no flinch when it is next shown */
    /* a morphed angler still casts from the hidden body's rod tip */
    if(morphModel){avatar.position.set(P.x,avatarStandY(),P.z);avatar.rotation.y=yaw+Math.PI;}
    return;
  }
  avatar.visible=true;
  const u=avatar.userData,m=P.car||P.ride,h=P.holding,o=avatarPose;
  if(P.heldBy){avatar.position.set(0,0,0);avatar.rotation.set(0,0,0);}
  else{avatar.position.set(P.x,P.car?P.car.g.position.y:avatarStandY(),P.z);avatar.rotation.y=m?m.g.rotation.y:yaw+Math.PI;}
  const mv=Math.min(1,Math.hypot(P.x-(u.px??P.x),P.z-(u.pz??P.z))/Math.max(dt,.001)/4.5);
  u.px=P.x;u.pz=P.z;
  if(P.hp<avatarHp-.2)avatarHurt=1;
  avatarHp=P.hp;avatarHurt=Math.max(0,avatarHurt-dt*3);
  const armed=!h&&!m&&!P.heldBy,held=avatarHeld.show(!armed?'':guns.armed?'gun':rod.equipped?'rod':P.sword?'sword':'',guns.weapon);
  o.dt=dt;o.walkT=P.walkT;o.mv=mv;o.punch=P.punchT>0?Math.sin((1-P.punchT/.32)*Math.PI):0;o.swing=1-P.punchT/.32;
  o.ride=!!m;o.jump=P.jy>.05;o.hold=!!h;o.swim=P.sw;
  o.seat=m?seatOn(m,avatarSeat):null;o.steer=P.car?P.car.steer||0:0;
  o.carry=h?h.viewMode||'hug':'';o.box=h&&h.viewBox||null;
  o.tool=held.tool;o.grip=held.grip;o.support=held.support;o.aim=pitch;o.recoil=guns.recoil;o.reel=!!rod.cast;o.hurt=avatarHurt;
  if(bodyDebug.pose)Object.assign(o,bodyDebug.pose);
  poseAvatar(u,o);
}
function toggleThirdPerson(){
  if(state!=='play')return;
  if(P.car){toast('The car keeps its own chase camera');return;}
  if(morphModel){toast('Restore your normal form to switch views');return;}
  thirdPerson=!thirdPerson;
  avatar.visible=thirdPerson;
  syncHeldView();
  toast(thirdPerson?'Third person — press F3 to see through your eyes again':'First person');
}


function applyLocalAppearance(){
  const L=normalizeLook(playerLook);
  playerLook=L;
  /* the first-person arms wear the same skin, sleeve and cuff as the avatar */
  vm.setLook({skin:avatarHex(L.skin),sleeve:avatarHex(L.shirt),cuff:avatarHex(L.pants),map:null});
  applyAvatarLook(avatar,L);
  applyAvatarLook(avPreviewMesh,L);
  if(netSelfId)netRoster.set(netSelfId,{id:netSelfId,name:netSelfName,host:netRole==='host',look:L});
  netInputT=0; /* send the new appearance with the next input tick */
  if(inviteOpen)refreshInvite();
}
let avSavedReady=false,avSavedFlash=0,avSavedReset=0;
/* The look saves itself on every change; the pill in the panel confirms it so
   nobody has to wonder whether the colours stick after a reload. */
function showAvatarSaved(ok){
  const el=$('avSaved');if(!el||!avSavedReady)return;
  clearTimeout(avSavedFlash);clearTimeout(avSavedReset);
  el.textContent=ok?'Saved on this device':'This browser blocked the save';
  el.classList.remove('flash');
  if(!ok)return;
  avSavedFlash=setTimeout(()=>{
    el.textContent='Saved ✓';el.classList.add('flash');
    avSavedReset=setTimeout(()=>{
      el.textContent='Saved on this device';el.classList.remove('flash');
    },1500);
  },350);
}
function saveLook(){
  let ok=false;
  try{
    if(lookCustomized)localStorage.setItem('grasshopperLook',JSON.stringify(lookToWire(playerLook)));
    else localStorage.removeItem('grasshopperLook');
    ok=true;
  }catch(_){ok=false;}
  showAvatarSaved(ok);
}
function syncAvatarControls(){
  const L=normalizeLook(playerLook);
  const set=(id,value)=>{const el=$(id);if(el)el.value=value;};
  set('avSkin',L.skin);set('avHair',L.hair);set('avEye',L.eye);
  set('avShirt',L.shirt);set('avPants',L.pants);
  set('avHairStyle',L.hairStyle);set('avHat',L.hat);
}
function applyPlayerLook(patch){
  playerLook=normalizeLook(Object.assign({},playerLook,patch||{}));
  lookCustomized=true;
  applyLocalAppearance();
  saveLook();
  syncAvatarControls();
}
function resetPlayerLook(){
  lookCustomized=false;
  playerLook=normalizeLook(null);
  applyLocalAppearance();
  saveLook();
  syncAvatarControls();
  toast('Avatar reset');
}
(function wirePlayerLook(){
  let savedLook=null;
  try{
    localStorage.removeItem('grasshopperGender'); /* players no longer have one */
    savedLook=localStorage.getItem('grasshopperLook');
  }catch(_){}
  if(savedLook){
    try{
      const look=lookFromWire(JSON.parse(savedLook));
      /* the retired question-mark figure had grey skin: nobody chose that */
      if(look&&look.skin==='#b9b6c4')look.skin=LOOK_DEFAULT.skin;
      if(look){playerLook=look;lookCustomized=true;}
    }catch(_){}
  }
  applyLocalAppearance();
  const bind=(id,key,event)=>{
    const el=$(id);if(!el)return;
    el.addEventListener(event||'input',()=>applyPlayerLook({[key]:el.value}));
  };
  bind('avSkin','skin');bind('avHair','hair');bind('avEye','eye');
  bind('avShirt','shirt');bind('avPants','pants');
  bind('avHairStyle','hairStyle','change');bind('avHat','hat','change');
  const reset=$('avReset');if(reset)reset.addEventListener('click',resetPlayerLook);
  syncAvatarControls();
  avSavedReady=true;
})();

/* ---------- admin morph: become an animal, person or object ---------- */
const MORPH_MIN_HEIGHT=1.05;
const MORPH_PET_KINDS=new Set(['cat','horse','bear','deer','bunny','wolf','sheep','chicken','camel','cobra','snake','penguin','snowbear','lion','tiger','elephant','zebra','meerkat','locust','dog']);
let morphModel=null,morphKind=null,morphCam=null,morphOffsetY=0,morphWasFirstPerson=false,morphPrevX=0,morphPrevZ=0;
function morphOptionLabel(kind){
  const sel=$('abMorphKind');
  if(sel){
    for(const o of sel.options)if(o.value===kind)return o.textContent;
  }
  return kind;
}
function buildMorphMesh(kind){
  if(kind==='cow')return buildCow();
  if(kind==='bull')return buildBull();
  if(kind==='hopper')return buildHopper();
  if(kind==='human')return buildPerson('villager');
  if(kind==='farmer'||kind==='traveler'||kind==='hunter')return buildPerson(kind);
  if(kind==='bale')return buildBale();
  if(kind==='rock')return buildRock();
  if(kind==='barrel')return buildBarrel();
  if(kind==='chest')return buildChest().g;
  if(kind==='meat')return buildMeat();
  if(kind==='fish')return buildFish();
  if(kind==='eel')return buildEel();
  if(kind==='bee')return buildBee();
  if(kind==='butterfly')return buildButterfly();
  if(kind==='bird')return buildBird();
  if(kind==='ant')return buildAnt();
  if(MORPH_PET_KINDS.has(kind))return buildPetMesh(kind);
  return null;
}
function prepareMorphModel(kind){
  const g=buildMorphMesh(kind);
  if(!g)return null;
  g.updateMatrixWorld(true);
  let box=new THREE.Box3().setFromObject(g),size=box.getSize(new THREE.Vector3());
  if(size.y>0&&size.y<MORPH_MIN_HEIGHT){
    g.scale.multiplyScalar(MORPH_MIN_HEIGHT/size.y);
    g.updateMatrixWorld(true);
    box.setFromObject(g);box.getSize(size);
  }
  const span=Math.max(size.x,size.z,size.y*.8);
  return {
    g,size,
    offsetY:-box.min.y,
    camH:clamp(size.y*.68,.35,3.4),
    camD:clamp(span*1.8+1.2,3,15),
  };
}
function animateMorphModel(g,walkT,mv,t){
  const u=g&&g.userData;
  if(!u)return;
  if(insects.has(u.kind)){insects.poseMorph(g,walkT,mv,t);return;}
  const amp=mv*.55;
  if(u.legs)u.legs.forEach((l,i)=>{
    if(l&&l.l&&l.l.rotation)l.l.rotation.y=Math.sin(walkT+(i%2)*Math.PI)*amp;
    else if(l&&l.rotation)l.rotation.x=Math.sin(walkT+(i%2?Math.PI:0))*amp;
  });
  if(u.arms)u.arms.forEach((a,i)=>{if(a&&a.rotation)a.rotation.x=-Math.sin(walkT+(i%2?0:Math.PI))*amp*.8;});
  if(u.wings)u.wings.forEach((w,i)=>{
    if(!w)return;
    if(w.p&&w.p.rotation)w.p.rotation.z=(i?-1:1)*(.15+Math.sin(t*22+i)*.35);
    else if(w.rotation)w.rotation.z=(i?-1:1)*Math.sin(t*45+i)*.65;
  });
  if(u.flips)u.flips.forEach((f,i)=>{if(f&&f.rotation)f.rotation.z=(i?-1:1)*(.18+Math.sin(t*2.6+i)*.05);});
  if(u.tail&&u.tail.rotation)u.tail.rotation.z=Math.sin(t*2.6)*.14;
  if(u.segs)u.segs.forEach((s,i)=>{if(s&&s.rotation)s.rotation.y=Math.sin(t*4-i*.55)*(.07+mv*.10);});
  if(u.trunk&&u.trunk.rotation)u.trunk.rotation.z=Math.sin(t*1.7)*.06;
}
function refreshMorphUi(){
  const btn=$('abMorphBtn'),restore=$('abMorphRestore');
  if(btn)btn.classList.toggle('on',!!morphModel);
  if(restore)restore.disabled=!morphModel;
}
function removeMorphModel(){
  if(morphModel)scene.remove(morphModel);
  morphModel=null;morphKind=null;morphCam=null;morphOffsetY=0;
}
function applyMorph(kind){
  if(!adminUnlocked)return;
  kind=kind||($('abMorphKind')?$('abMorphKind').value:'');
  if(!kind)return;
  const m=prepareMorphModel(kind);
  if(!m){adminMsg('No morph form for '+kind);return;}
  if(!morphModel)morphWasFirstPerson=!thirdPerson;
  if(P.car)exitCar(true);
  if(P.ride)dismountRide();
  if(P.holding)release();
  removeMorphModel();
  morphModel=m.g;morphKind=kind;morphCam={h:m.camH,d:m.camD};morphOffsetY=m.offsetY;
  morphPrevX=P.x;morphPrevZ=P.z;
  morphModel.position.set(P.x,avatarStandY()+morphOffsetY,P.z);
  morphModel.rotation.y=yaw+Math.PI;
  scene.add(morphModel);
  if(!thirdPerson){thirdPerson=true;avatar.visible=false;syncHeldView();}
  refreshMorphUi();
  adminMsg('Morphed into '+morphOptionLabel(kind)+' — Restore me to change back');
  closeAdmin();
}
function restoreMorph(){
  if(!morphModel)return;
  const wasFirstPerson=morphWasFirstPerson;
  removeMorphModel();
  morphWasFirstPerson=false;
  if(wasFirstPerson&&thirdPerson){thirdPerson=false;avatar.visible=false;syncHeldView();}
  refreshMorphUi();
  adminMsg('Back in your own body');
  closeAdmin();
}
function updateMorph(dt){
  if(!morphModel)return;
  morphModel.visible=true;
  morphModel.position.set(P.x,avatarStandY()+morphOffsetY,P.z);
  morphModel.rotation.y=P.ride?P.ride.g.rotation.y:yaw+Math.PI;
  const speed=Math.hypot(P.x-morphPrevX,P.z-morphPrevZ)/Math.max(dt,.001);
  morphPrevX=P.x;morphPrevZ=P.z;
  animateMorphModel(morphModel,P.walkT,clamp(speed/5.8,0,1),clock);
}
function setRemoteMorph(a,kind){
  kind=kind||'';
  if((a.morphKind||'')===kind)return;
  a.morphKind=kind||null;
  if(a.morphG){scene.remove(a.morphG);a.morphG=null;}
  if(!kind)return;
  const m=prepareMorphModel(kind);
  if(!m)return;
  const g=m.g;
  g.userData.morphOffsetY=m.offsetY;
  const tag=makeNameTag(a.name||'Player');
  tag.position.y=m.size.y+.55;
  g.add(tag);g.userData.tag=tag;
  g.position.set(a.rx||0,(a.iy||0)+m.offsetY,a.rz||0);
  g.rotation.y=a.ry||0;
  scene.add(g);
  a.morphG=g;
}

/* ---------- loot swords: one blade is drawn, thirty are hidden in chests ---------- */
const SWORD_DEFS=[
  {name:'Rusty Shortsword',   dmg:6,  col:0x9a6b45},
  {name:'Wooden Practice Blade',dmg:5,col:0xb98a4a},
  {name:"Farmer's Machete",   dmg:8,  col:0x9aa0a6},
  {name:"Hunter's Knife",     dmg:10, col:0xc9a24a},
  {name:'Iron Sword',         dmg:12, col:0xb8c4cc},
  {name:'Steel Saber',        dmg:15, col:0xd7e2e8},
  {name:'Twin Fang',          dmg:18, col:0xe8eef2},
  {name:'Bone Cleaver',       dmg:22, col:0xe6dcc0},
  {name:'Copper Edge',        dmg:26, col:0xd08a4a},
  {name:'Obsidian Blade',     dmg:30, col:0x4a3f5a},
  {name:'Frostfang',          dmg:36, col:0x9adcf0},
  {name:'Sandreaver',         dmg:40, col:0xe0b060},
  {name:'Cactus Spine',       dmg:44, col:0x6fae4a},
  {name:'Storm Saber',        dmg:48, col:0x8ab6f0},
  {name:'Ember Blade',        dmg:52, col:0xff7a3a},
  {name:'Glacier Edge',       dmg:56, col:0xbfefff},
  {name:'Mirage Sword',       dmg:60, col:0xf0d080},
  {name:'Thunderclap',        dmg:65, col:0xffe066},
  {name:'Nightfall',          dmg:70, col:0x7a6ad0},
  {name:'Bloodstone',         dmg:75, col:0xd03a3a},
  {name:'Sunspear',           dmg:80, col:0xffb020},
  {name:'Mooncleaver',        dmg:85, col:0xc0d8ff},
  {name:'Voidreaver',         dmg:90, col:0x9a5aff},
  {name:'Scorpion Sting',     dmg:95, col:0xd8a03a},
  {name:'Avalanche',          dmg:100,col:0xd8f4ff},
  {name:"Pharaoh's Wrath",    dmg:110,col:0xffd24a},
  {name:"Winter's End",       dmg:120,col:0xaee8ff},
  {name:"Pni's Feather",      dmg:130,col:0xcfe8ff},
  {name:'Relic Blade',        dmg:140,col:0xffe08a},
  {name:'Worldbreaker',       dmg:150,col:0xff5a3a},
];
const swordRoot=new THREE.Group();
swordRoot.position.set(.30,-.36,-.55);swordRoot.visible=false;camera.add(swordRoot);
vm.attach({sword:swordRoot});
function setSwordSkin(d){
  if(d)vm.setSword(d);
}

/* ---------- fishing rod ----------
   Found in loot chests. R takes it out, E casts and reels it back in. The rod
   hangs in the right hand where the sword does, and a real line runs from the
   tip to the float. A bite only lasts a moment, so reel in fast. */
const rod={owned:false,equipped:false,cast:null};
const rodRoot=new THREE.Group();
rodRoot.position.set(.34,-.44,-.52);
rodRoot.rotation.set(.55,.30,-.10);
rodRoot.visible=false;
camera.add(rodRoot);
const rodTip=vm.rodTip;
const rodLine=new THREE.Line(new THREE.BufferGeometry(),
  new THREE.LineBasicMaterial({color:0xf2f0e2,transparent:true,opacity:.8}));
rodLine.visible=false;rodLine.frustumCulled=false;scene.add(rodLine);
const bobber=new THREE.Group();
bobber.visible=false;scene.add(bobber);
(function buildRod(){
  vm.attach({rod:rodRoot});
  /* the float: white bottom, red top, thin antenna */
  bobber.add(sph(.075,std(0xf4f2e6),0,0,0,8));
  bobber.add(sph(.075,std(0xd8402a),0,.05,0,8));
  bobber.add(cyl(.011,.011,.1,std(0x2a2a2a),0,.14,0,5));
})();
function giveRod(silent){
  const had=rod.owned;
  rod.owned=true;updateGearHud();
  if(silent)return;
  burst(P.x,1.2,P.z,0xd8b06a,14);
  toast(had?'Chest: another rod and a fresh line':'Chest: a fishing rod! Press R to fish');
}
function stowRod(silent){
  if(!rod.equipped)return;
  rod.equipped=false;
  cancelCast();
  rodRoot.visible=false;
  if(P.sword&&swordRoot)swordRoot.visible=true;
  if(!silent)toast('Rod put away');
  updateGearHud();
}
function toggleRod(){
  if(P.car){toast('Get out of the car first');return;}
  if(P.heldBy)return;
  if(P.holding||P.ride){toast('Let go first');return;}
  if(!rod.owned){toast('Find a fishing rod in a chest');return;}
  if(rod.equipped){stowRod();return;}
  rod.equipped=true;
  guns.armed=false;gunRoot.visible=false;
  if(swordRoot)swordRoot.visible=false;
  rodRoot.visible=true;
  updateAmmoHud();updateGearHud();
  toast('Fishing rod ready — press E to cast, R to put it away');
}
/* the water surface at a point, or null for dry land */
function waterSurfaceAt(x,z){
  const L=lakeAt(x,z);
  if(L)return L.waterY==null?(L.biome?.06:0)+.035:L.waterY;
  for(let i=0;i<RIVERS.length;i++){
    const R=RIVERS[i];
    if(segDist(R.pts,x,z)<R.w/2)return R.waterY==null?(R.biome?.06:0)+.035:R.waterY;
  }
  if(!onIslandLand(x,z))return -.52;
  return null;
}
function nearCastingWater(dist){
  const f=fwdVec();
  for(let s=2;s<=(dist||20);s+=2){
    if(waterSurfaceAt(P.x+f.x*s,P.z+f.z*s)!=null)return true;
  }
  return false;
}
function castRod(){
  if(rod.cast){reelRod();return;}
  if(!nearCastingWater(22)){toast('Face the water and cast');return;}
  rodRoot.updateMatrixWorld(true);
  const tip=new THREE.Vector3();(thirdPerson&&avatarHeld.tip||rodTip).getWorldPosition(tip);
  const f=fwdVec(),fl=Math.hypot(f.x,f.z)||1;
  rod.cast={
    state:'fly',x:tip.x,y:tip.y,z:tip.z,
    vx:f.x/fl*15,vy:6.5+Math.max(0,f.y)*4,vz:f.z/fl*15,
    t:0,wait:0,bite:0,
  };
  bobber.visible=true;rodLine.visible=true;
  bobber.position.set(tip.x,tip.y,tip.z);
  burst(P.x,.5,P.z,0xe8f4ff,4);
}
function cancelCast(msg){
  if(!rod.cast)return;
  rod.cast=null;rodLine.visible=false;bobber.visible=false;
  if(msg)toast(msg);
}
function reelRod(){
  const c=rod.cast;if(!c)return;
  if(c.state==='bite'){catchFish();return;}
  cancelCast(c.state==='fly'?'You reel the empty line in':'Nothing on the line');
}
function dropCaughtFish(x,z){
  const g=buildRiverFish();
  g.scale.setScalar(.62);
  g.rotation.set(0,rnd(0,TAU),Math.PI/2);
  g.position.set(x,.09,z);
  scene.add(g);
  const item={g,meatItem:true,fishItem:true,kind:'fish',rad:.35,cy:.1,held:false,t:rnd(0,6)};
  meats.push(item);return registerEntity(item,'meat');
}
function catchFish(){
  const c=rod.cast;if(!c)return;
  burst(c.x,.12,c.z,0xbfe6ff,14);
  burst(c.x,.16,c.z,0xfff2c9,8);
  cancelCast();
  const f=fwdVec(),fl=Math.hypot(f.x,f.z)||1;
  if(!sendCmd('catch'))dropCaughtFish(P.x+f.x/fl*1.1,P.z+f.z/fl*1.1);
  toast('You land a fish! Press F to pick it up and eat it');
}
function fishAction(){
  if(!rod.equipped||P.car||P.ride||P.holding)return;
  if(rod.cast)reelRod();else castRod();
}
function updateFishing(dt,t){
  const c=rod.cast;
  if(!c){if(rodLine.visible){rodLine.visible=false;bobber.visible=false;}return;}
  rodRoot.updateMatrixWorld(true);
  const tip=new THREE.Vector3();(thirdPerson&&avatarHeld.tip||rodTip).getWorldPosition(tip);
  c.t+=dt;
  if(c.state==='fly'){
    c.vy-=19*dt;
    c.x+=c.vx*dt;c.y+=c.vy*dt;c.z+=c.vz*dt;
    const surf=waterSurfaceAt(c.x,c.z);
    if(surf!=null&&c.vy<0&&c.y<=surf+.04){
      c.y=surf+.03;c.state='wait';c.wait=rnd(2.4,6.5);
      c.vx=c.vy=c.vz=0;
      burst(c.x,surf+.05,c.z,0xbfe6ff,10);
    }else if(c.y<=.02&&surf==null){
      cancelCast('The hook lands on dry ground');return;
    }
  }else if(c.state==='wait'){
    c.wait-=dt;
    c.y+=Math.sin(t*2.4)*.004;
    if(c.wait<=0){
      c.state='bite';c.bite=2.2;
      burst(c.x,c.y,c.z,0xbfe6ff,8);
      toast('A fish is biting! Press E to reel it in');
    }
  }else if(c.state==='bite'){
    c.bite-=dt;
    c.y+=Math.sin(t*22)*.02-.02;
    if(c.bite<=0){cancelCast('The fish got away — reel in faster next time');return;}
  }
  if(Math.hypot(c.x-P.x,c.z-P.z)>55){cancelCast('You walk away and the line comes back');return;}
  bobber.position.set(c.x,c.y,c.z);
  const pos=rodLine.geometry.attributes.position;
  if(!pos||pos.count<2){
    rodLine.geometry.setFromPoints([new THREE.Vector3(tip.x,tip.y,tip.z),new THREE.Vector3(c.x,c.y,c.z)]);
  }else{
    pos.setXYZ(0,tip.x,tip.y,tip.z);
    pos.setXYZ(1,c.x,c.y,c.z);
    pos.needsUpdate=true;
    rodLine.geometry.computeBoundingSphere();
  }
}

function toast(t,dialog){
  if(toastFor){if(toastFor!=='mute')netTell(toastFor,t);return;}
  const el=$('toast');if(!el)return;
  el.textContent=t;
  /* gameplay notes sit low; only face-to-face dialogue uses the top slot */
  el.classList.toggle('low',!dialog);
  el.classList.add('on');
  clearTimeout(toastT);
  toastT=setTimeout(()=>el.classList.remove('on'),1900);
}

/* ---------- multiplayer: avatars, input, snapshots ---------- */
let playStarted=false;

/* Smooth guests. lib/net/interp.js turns the 15 Hz snapshot stream into
   per-frame motion (a guest draws the host's world ~100 ms in the past, between
   two snapshots); lib/net/movecheck.js is the host's envelope for the position
   a guest reports for itself. None of it runs in solo play. */
const netNow=()=>performance.now();
const netR2=v=>Math.round(v*100)/100,netR3=v=>Math.round(v*1000)/1000;
const netNum=(v,d)=>{v=Number(v);return Number.isFinite(v)?v:d;};
const netPlay=createPlayout();                    /* guest: the host's timeline */
const NET_ENT_TRACK=interpOptions();              /* animals, people, props, cars */
const NET_PLAYER_TRACK=interpOptions({snapSpeed:45});
const netS=createSample();                        /* shared result of Track.sample() */
const netLive=[];                                 /* guest: entities drawn from a track */
const netLimit={tornado:false,car:false,ride:false,sprint:false,swim:false};
const netStats={applied:0,stale:0,skipped:0,extrap:0,selfErr:0,fixes:0,ack:0,ghosts:0};
let netInterpOn=true,netPosReports=true,netAutoInput=true; /* debug switches on __GH_NET__ */
let netAppliedAt=-1e9;  /* guest: when the last snapshot came in */
let netHead=NaN,netHeadAt=-1e9,netCleanAt=0;
let netSnapN=0,netSlotSeq=0,netLookDirty=true,netLookAt=-9;
let netSelfTp=0,netSelfDead=false;
/* wire objects are reused: a snapshot is serialised before the next is built */
const netSnapMsg={t:MSG.SNAP,tick:0,ts:0,dayT:0,storm:null,players:[],ents:null,ack:undefined,cx:undefined,cz:undefined,cn:undefined,tor:undefined,la:undefined};
const netSelfRec={i:'',n:'',g:'',l:undefined,m:'',x:0,y:0,z:0,r:0,p:0,hp:0,hunger:0,h:0,rd:0,j:0,sw:0,pt:0,w:0,sword:0,tp:undefined};
const netEntsOut=[];
const netInCar={i:'',x:0,y:0,z:0,r:0,s:0},netInMount={i:'',r:0,s:0};
const netInMsg={t:MSG.INPUT,seq:0,ts:0,ax:0,ay:0,yaw:0,pitch:0,btn:0,g:undefined,l:undefined,m:'',sw:0,h:0,rd:0,car:null,mt:undefined,pt:0,hp:0,hn:0,px:undefined,py:undefined,pz:undefined,jy:undefined};
/* the remote time a guest draws right now; avatars and animals of one frame
   share it (the wall clock, not `clock`: it must move even if frames do not) */
function netHeadNow(){
  const now=netNow();
  if(now-netHeadAt>=1){netHeadAt=now;netHead=netPlay.playhead(now);}
  return netHead;
}
function netInWater(x,z){return !bridgeAt(x,z)&&(!!lakeAt(x,z)||riverAt(x,z)||!onIslandLand(x,z));}
/* true while a remote player stands within sqrt(r2) of (x,z); used by the AI sleep gate */
function netNearRemote(x,z,r2){
  for(const a of netRemotes.values()){const dx=a.x-x,dz=a.z-z;if(dx*dx+dz*dz<r2)return true;}
  return false;
}

const TAG_Y=2.6; /* above a standing player's feet */
function makeNameTag(name){
  const c=document.createElement('canvas');c.width=256;c.height=64;
  const g=c.getContext('2d');
  g.clearRect(0,0,c.width,c.height);
  g.font='700 28px Nunito, sans-serif';
  g.textAlign='center';g.textBaseline='middle';
  g.lineWidth=6;g.strokeStyle='rgba(0,0,0,.55)';g.strokeText(name,128,32);
  g.fillStyle='#fff7dc';g.fillText(name,128,32);
  const tex=new THREE.CanvasTexture(c);
  tex.minFilter=THREE.LinearFilter;
  const sprite=new THREE.Sprite(new THREE.SpriteMaterial({map:tex,transparent:true,depthWrite:false}));
  sprite.scale.set(3.4,.85,1);
  sprite.position.y=TAG_Y;
  return sprite;
}

function makeRemoteAvatar(a){
  const g=buildPlayerAvatar(a.look);
  g.add(g.userData.tag=makeNameTag(a.name||'Player'));
  scene.add(g);
  return g;
}
/* World height just above the lettering of a name tag shown over (x,z), or -1.
   Health bars go above it: the bar's own spot is where players carry their tag. */
const _tagV=new THREE.Vector3();
function nameTagTop(x,z){
  let top=-1;
  for(const a of netRemotes.values()){
    const g=a.morphG||a.avatar;
    if(!g||!g.userData.tag||Math.abs(a.rx-x)>1.2||Math.abs(a.rz-z)>1.2)continue;
    g.userData.tag.getWorldPosition(_tagV);
    top=Math.max(top,_tagV.y+.24);
  }
  return top;
}
function setRemoteLook(a,look){
  const L=lookFromWire(look);
  if(!L)return;
  const sig=lookSig(L);
  if(a.lookSig===sig)return;
  a.look=L;a.lookSig=sig;
  if(a.avatar)applyAvatarLook(a.avatar,L);
}

function ensureRemote(id,name){
  if(name)name=String(name).replace(/[<>&]/g,'').slice(0,24)||'Player'; /* a peer can send anything */
  let a=netRemotes.get(id);
  if(a){if(name)a.name=name;return a;}
  a={
    id,name:name||'Player',
    x:0,z:6,y:0,gy:0,inCave:false,topY:0,airAt:0,slideT:0,freeT:0,
    rx:0,rz:6,ry:0,
    baseY:0,jy:0,jv:0,kx:0,kz:0,fl:0,bump:0,iy:0,
    sw:0,punchT:0,held:false,ride:false,netSpeed:0,snapAt:null,
    yaw:0,pitch:0,walkT:0,
    hp:10,hunger:10,dead:false,
    lastInput:null,inputT:0,seq:-1,lastSeen:clock,
    avatar:null,morphKind:null,morphG:null,
    /* host: what this guest carries and rides, its hearts and gear (they outlive
       a reconnect), and the player the animals see (netFoe) */
    holding:null,heldBy:null,slipT:0,tornado:null,tornadoCool:0,twist:0,airTop:0,airT:-9,gate:createGate(),vit:null,gear:null,foe:null,
    ib:null,ibE:0,po:null,mc:null,posAt:null,netFix:0,tpN:0,tpSeen:undefined,carId:null,carAt:null,carLast:null,carT:-9,seatOf:null,mountId:null,rec:null,snapN:0,snapSkip:0,
  };
  netRemotes.set(id,a);
  if(netRole==='host'){const L=netLedgerOf(id);a.vit=L.vit;a.gear=L.gear;a.hp=L.vit.hp;a.dead=L.vit.dead;a.foe=netFoe(a);}
  netLookDirty=true; /* a new player needs everyone's look in the next snapshot */
  return a;
}

function ensureRemoteAvatar(a){
  if(!a.avatar){a.avatar=makeRemoteAvatar(a);a.avatar.position.set(a.rx,a.y,a.rz);}
  return a.avatar;
}

/* a free spot to appear on, for this player or for guest `who` (lib/net/spawn.js) */
function spawnSpot(who){
  const others=[];
  for(const a of netRemotes.values())if(a!==who)others.push(a);
  if(who)others.push(P);
  return pickSpawn(others,(x,z)=>pushOut({x,z},.6));
}
function removeRemote(id){
  const a=netRemotes.get(id);
  if(!a)return;
  netReleaseCar(a);netReleaseMount(a);
  if(P.heldBy===id){if(netRole==='host')hostFree(netSelfId,'put');else selfFreed(null,'put');}
  if(a.heldBy){
    const b=bodyOf(id);
    if(netRole==='host')hostFree(id,'put');
    else if(P.holding===b)netGranted(release);
    else netSetHolder(b,null);
  }
  playerBodies.delete(id);
  if(a.holding){if(netRole==='host')netPutDown(a);else netLoseHeld(a);}
  if(a.avatar){scene.remove(a.avatar);a.avatar=null;}
  if(a.morphG){scene.remove(a.morphG);a.morphG=null;}
  netRemotes.delete(id);
}

function netCarFree(car,a){
  if(car===P.car)return false;
  for(const o of netRemotes.values())if(o!==a&&o.carId===car.id)return false;
  return true;
}
/* who sits at the wheel: goes on the wire, so nobody gets into a taken car */
function netDriverOf(car){
  if(car===P.car)return netSelfId;
  for(const a of netRemotes.values())if(a.carId===car.id)return a.id;
  return undefined;
}
function carTaken(car){
  return netRole==='host'?!netCarFree(car,null)&&car!==P.car:netRole==='client'&&!!car.netDriver&&car.netDriver!==netSelfId;
}
/* guest: the last report from the wheel is up to a twentieth of a second old, a
   metre or more at speed: say exactly where the car was left */
function netLeaveCar(car){
  if(netRole!=='client')return;
  const g=car.g;car.leftAt=clock;
  sendCmd('park',{target:car.id,x:netR2(g.position.x),y:netR3(g.position.y),z:netR2(g.position.z),r:netR3(g.rotation.y)});
}
function netPark(a,msg){
  const car=entitiesById.get(msg.target),at=a.carAt,x=Number(msg.x),z=Number(msg.z);
  /* only the car it drove last, only a step from its last report, and nobody else in it */
  if(!car||!car.car||!at||a.carLast!==car.id||clock-a.carT>2||!netCarFree(car,a)||!(Math.hypot(x-at.x,z-at.z)<4))return;
  at.x=x;at.z=z;at.r=netNum(msg.r,at.r);
  car.g.position.set(x,at.y,z);car.g.rotation.y=at.r;car.speed=0;
}
function netReleaseCar(a){
  if(!a.carId)return;
  const car=entitiesById.get(a.carId);
  if(car&&car.car&&car!==P.car){
    /* where the driver left it, not where it was drawn a moment ago */
    car.speed=0;
    if(a.carAt){car.g.position.set(a.carAt.x,a.carAt.y,a.carAt.z);car.g.rotation.y=a.carAt.r;}
  }
  a.carId=null;
}
/* Host: the next position report of this guest may jump up to `metres` without
   being clamped. Call it when the host itself moves a guest (a knock-back, an
   admin teleport); walking, cars, mounts, lifts and respawn are known already. */
function netAllowJump(id,metres){
  const a=netRemotes.get(id);
  if(!a||netRole!=='host')return false;
  (a.mc||(a.mc=createMoveCheck())).allow(Math.max(0,Number(metres)||0));
  return true;
}
/* host: stop drawing this guest from its position reports; its keys are replayed instead */
function netReplayMode(a){
  if(a.posAt==null)return;
  a.posAt=null;
  if(a.ib)a.ib.reset();
}
/* host: this guest (re)connected. It may have reloaded: its input numbers and its
   clock start over, and it stands at the spawn point again */
function netRejoined(a){
  a.lastSeq=null;a.lastInput=null;
  hostFree(a.id,'put');
  netReleaseCar(a);netReleaseMount(a);netPutDown(a);netReplayMode(a);
  a.tornado=null;
  if(a.po)a.po.reset();
  if(a.mc)a.mc.allowAt(NET_SPAWN.x,NET_SPAWN.z,SPAWN_ACCEPT);
}
/* host: this guest is no longer in the saddle. It is told so unless it asked */
function netReleaseMount(a,asked){
  if(!a.mountId)return;
  const m=entitiesById.get(a.mountId),id=a.mountId;
  a.mountId=null;a.ride=false;
  /* its reports start again from wherever the animal had carried it */
  if(a.ib)a.ib.reset();
  if(a.mc)a.mc.push(8,netNow(),2000); /* the step down; a window, for reports still under way */
  if(!asked)netSend(a,{type:'off',i:id});
  if(!m||m.netRider!==a.id)return;
  m.netRider=null;m.ridden=false;m.rideSpd=0;m.warned=false;m.state='rest';m.st=2;
  if(m.bull)m.cd=6;
  m.g.position.y=(m.gy||0)+(m.gh||0);m.g.rotation.x=0;
  if(m.g.userData.head)m.g.userData.head.rotation.x=0;
}

function applyRemoteInput(id,msg){
  let a=netRemotes.get(id);
  /* back after its tab was hidden for a while: the roster still knows its name */
  if(!a){const known=netRoster.get(id);a=ensureRemote(id,known&&known.name);}
  const seq=Number(msg.seq)||0;
  /* older than the last applied input - unless the guest reloaded and counts from 1 again */
  if(a.lastSeq!=null&&seq<a.lastSeq&&a.lastSeq-seq<200)return;
  a.lastSeq=seq;
  a.lastSeen=clock;
  a.lastInput={
    ax:clamp(netNum(msg.ax,0),-1,1),
    ay:clamp(netNum(msg.ay,0),-1,1),
    yaw:netNum(msg.yaw,0),
    pitch:clamp(netNum(msg.pitch,0),-1.45,1.45),
    btn:Number(msg.btn)||0,
  };
  a.seq=seq;
  a.inputT=0;
  /* appearance and pose state travel with the movement input */
  if(msg.g){
    const entry=netRoster.get(id);
    if(!entry)netRoster.set(id,{id,name:a.name,host:false});
    if(inviteOpen)refreshInvite();
  }
  if(msg.l)setRemoteLook(a,msg.l);
  a.sw=clamp(netNum(msg.sw,0),0,1);
  a.held=!!msg.h;
  const wasDead=a.dead;
  /* starving happens on the guest; everything else that costs hearts does not */
  a.vit.report(msg.hp,msg.hn);
  a.hp=a.vit.hp;
  if(a.vit.dead&&!wasDead)netGuestDied(a);
  netApplyReport(a,msg);
  if(msg.m!=null){if(msg.m&&a.heldBy)hostFree(a.id,'slip');setRemoteMorph(a,msg.m);}
  if(Number(msg.pt)>0)a.punchT=Math.max(a.punchT||0,Number(msg.pt));
}

/* Host: a guest moves its own player and says where it is (px,py,pz,jy, or the
   car it drives). Take that position if it is believable - inside the movement
   envelope since the last accepted one, see lib/net/movecheck.js - and clamp it
   otherwise. Collision with the static world and the world bounds stay here.
   Without a usable position the input replay in stepRemoteActors carries on. */
function netApplyReport(a,msg){
  if(a.heldBy){a.pitch=a.lastInput.pitch;a.posAt=clock;return;} /* it is where its carrier is (stepRemoteActors) */
  const mc=a.mc||(a.mc=createMoveCheck());
  const now=netNow();
  let car=null,x=NaN,z=NaN;
  if(msg.car&&msg.car.i){
    const c=entitiesById.get(msg.car.i);
    /* only a car nobody else is driving, and only one this player could reach */
    if(c&&c.car&&c!==P.car&&(a.carId===c.id||(netCarFree(c,a)&&(!mc.ready||Math.hypot(c.g.position.x-mc.x,c.g.position.z-mc.z)<8)))){
      car=c;x=Number(msg.car.x);z=Number(msg.car.z);
    }
  }
  if(!car){x=Number(msg.px);z=Number(msg.pz);}
  if(!Number.isFinite(x)||!Number.isFinite(z)){
    if(msg.px!=null||msg.car)mc.rejects++;
    netReleaseCar(a);netReleaseMount(a);
    netReplayMode(a);
    return;
  }
  /* the legitimate jumps: into and out of a car, on and off a mount, respawning */
  if(car&&a.carId!==car.id)mc.claim(6,now);
  else if(!car&&a.carId)mc.claim(4.5,now);
  /* saying "I ride" earns nothing: only a mount the host gave out does */
  const mount=!car&&a.mountId?entitiesById.get(a.mountId):null;
  a.ride=!!(car||mount);
  /* on a bull the bull decides where the rider is (stepRemoteActors) */
  if(mount&&mount.bull){a.pitch=a.lastInput.pitch;a.posAt=clock;return;}
  /* reports from where it died may still be under way: wait for the first from the spawn point */
  const respawned=!!a.respawned&&Math.hypot(x-NET_SPAWN.x,z-NET_SPAWN.z)<=SPAWN_ACCEPT;
  if(respawned)a.respawned=false;
  if(respawned)mc.allowAt(NET_SPAWN.x,NET_SPAWN.z,SPAWN_ACCEPT);
  /* a slide is as fast as a sprint, whatever the keys say; so is the fall after it */
  if(climbing.steepAt(x,z))a.slideT=now+2500;
  netLimit.car=!!car;netLimit.ride=!!mount;netLimit.tornado=!!a.tornado;netLimit.sprint=!!(a.lastInput.btn&INPUT.SPRINT)||now<a.slideT;
  netLimit.swim=!car&&!a.ride&&mc.ready&&netInWater(x,z)&&netInWater(mc.x,mc.z);
  const code=mc.report(now,x,z,speedLimit(netLimit));
  if(code===MOVE.REJECT){netReleaseCar(a);netReleaseMount(a);return;}
  if(code===MOVE.CLAMP)a.netFix++;
  a.x=mc.x;a.z=mc.z;
  if(a.tornado){
    /* inside the funnel, whatever the guest says (see suckPlayer) */
    const T=a.tornado,dx=a.x-T.x,dz=a.z-T.z,d=Math.hypot(dx,dz),R=9+a.twist*.32;
    if(d>R){a.x=T.x+dx/d*R;a.z=T.z+dz/d*R;}
  }
  if(!car&&!a.tornado)pushClimber(a,.5,true);
  boundPlayer(a);
  if(a.x!==mc.x||a.z!==mc.z){
    if(Math.hypot(a.x-mc.x,a.z-mc.z)>.05)a.netFix++;
    mc.place(a.x,a.z);
  }
  a.pitch=a.lastInput.pitch;
  if(car){
    if(a.carId!==car.id){netReleaseCar(a);a.carId=car.id;a.carAt=null;}
    netPutDown(a); /* nobody drives with their hands full */
    netReleaseMount(a);
    car.speed=clamp(netNum(msg.car.s,0),-8,28);
    /* a.yaw is a look direction: the avatar (and the car) face yaw+PI */
    a.yaw=netNum(msg.car.r,0)-Math.PI;
    a.ride=true;a.jy=0;a.jv=0;a.baseY=0;a.gy=0;a.inCave=false;
    a.y=clamp(netNum(msg.car.y,0),-1,3);
    const at=a.carAt||(a.carAt={x:0,y:0,z:0,r:0});at.x=a.x;at.y=a.y;at.z=a.z;at.r=a.yaw+Math.PI;a.carLast=car.id;a.carT=clock;
  }else{
    netReleaseCar(a);
    a.yaw=a.lastInput.yaw;
    /* a guest's own horse or camel goes where the guest rides it */
    const mt=msg.mt;
    if(mount){
      if(mt&&mt.i===mount.id){mount.rideSpd=clamp(netNum(mt.s,0),-5,12);a.yaw=netNum(mt.r,mount.g.rotation.y)-Math.PI;}
      else a.yaw=mount.g.rotation.y-Math.PI;
    }else if(a.mountId)netReleaseMount(a);
    /* height: a jump is bounded by the envelope, a floor above the ground only
       exists inside a tower, a saddle is at most a bull's back high */
    let by=netNum(msg.py,0)-netNum(msg.jy,0);
    /* the land is ours to know: the report only tells a cave from the slope above it */
    if(code!==MOVE.ACCEPT||a.posAt==null)a.freeT=now+3000;
    if(climbing.judge(a,by,now<a.freeT))a.netFix++;
    by-=a.gy;
    /* any height an ordinary hop reaches counts as touching: reports are too
       sparse to catch the one frame between two hops */
    const rj=netNum(msg.jy,0);if(rj<=clampJump(rj)){a.topY=a.gy;a.airAt=now;}
    let jy=clampFall(msg.jy,a.gy,a.topY,(now-a.airAt)/1000);
    if(clock<a.airT)jy=Math.max(jy,clamp(netNum(msg.jy,0),0,a.airTop)); /* thrown: higher than a jump */
    if(a.ride)by=clamp(by,-.5,2.4);
    else if(by>.3){
      const T=towerAt(a.x,a.z,1.5),top=T?towerFloorY(T,T.floors-1)+.2:0;
      if(by>top){by=top;a.netFix++;}
    }else if(by<-1.4)by=-1.4;
    a.baseY=by;a.jy=jy;a.jv=0;a.y=a.gy+by+jy;
  }
  /* feed the host's own smooth view of this guest (updateRemoteAvatars) */
  const rt=netNum(msg.ts,now);
  const po=a.po||(a.po=createPlayout());
  po.note(rt,now);
  const tr=a.ib||(a.ib=createTrack(NET_PLAYER_TRACK));
  if(a.ibE!==po.epoch){tr.reset();a.ibE=po.epoch;}
  if(respawned)a.tpN++;
  tr.push(rt,a.x,a.y,a.z,a.yaw,respawned);
  a.posAt=clock;
}

function stepRemoteActors(dt){
  netRefreshFoes(dt);
  for(const a of netRemotes.values()){
    if(a.lastInput){
      a.inputT+=dt;
      if(a.inputT>2){a.lastInput=null;}
    }
    if(a.heldBy){
      const c=a.heldBy===netSelfId?P:netRemotes.get(a.heldBy);
      if(!c){hostFree(a.id,'put');continue;}
      a.x=c.x;a.z=c.z;a.gy=c.gy||0;a.inCave=!!c.inCave;a.baseY=0;a.jy=0;a.jv=0;a.y=a.gy;a.netSpeed=0;
      if(a.mc&&a.mc.ready)a.mc.place(a.x,a.z);
      continue;
    }
    /* a guest that went quiet (or died) lets go of its car and its mount */
    if((a.carId||a.mountId)&&(!a.lastInput||a.dead)){netReleaseCar(a);netReleaseMount(a);}
    if(a.mountId){
      const m=entitiesById.get(a.mountId);
      if(m&&m.bull){
        /* the bull goes where it likes and takes its rider along */
        a.x=m.g.position.x;a.z=m.g.position.z;a.yaw=m.g.rotation.y-Math.PI;a.netSpeed=11.5;a.jy=0;a.jv=0;
        if(a.mc)a.mc.place(a.x,a.z);
        climbing.place(a);
        continue;
      }
    }
    if(a.carId){
      const car=entitiesById.get(a.carId);
      a.netSpeed=Math.abs((car&&car.speed)||0);
      a.jy=0;a.jv=0;a.ride=true;
      continue;
    }
    /* the guest reports where it is; replaying its keys is only the fallback
       (an input without a position switches over at once, silence after 1.5 s) */
    if(a.posAt!=null&&clock-a.posAt<1.5)continue;
    netReplayMode(a);
    const inp=a.lastInput;
    if(!inp||a.dead){a.netSpeed=0;continue;}
    const sprint=!!(inp.btn&INPUT.SPRINT);
    const speed=sprint?9.5:5.8;
    const fx=-Math.sin(inp.yaw),fz=-Math.cos(inp.yaw);
    const rx=Math.cos(inp.yaw),rz=-Math.sin(inp.yaw);
    const mx=fx*inp.ay+rx*inp.ax,mz=fz*inp.ay+rz*inp.ax;
    a.yaw=inp.yaw;a.pitch=inp.pitch;
    if((inp.btn&INPUT.JUMP)&&a.jy<=0&&a.jv<=0)a.jv=7;
    a.jv-=20*dt;a.jy+=a.jv*dt;if(a.jy<=0){a.jy=0;a.jv=0;}
    const px=a.x,pz=a.z;
    a.x+=(mx*speed+a.kx)*dt;a.z+=(mz*speed+a.kz)*dt;
    const kd=Math.pow(a.jy>0?.35:.01,dt);a.kx*=kd;a.kz*=kd;
    pushClimber(a,.5,true);pushFrom(a,.5,cows,1.15);pushFrom(a,.5,bulls,1.6);pushFrom(a,.5,props,.9);pushFrom(a,.5,persons,.55);pushFrom(a,.5,CARS,1.45);boundPlayer(a);
    a.netSpeed=Math.hypot(a.x-px,a.z-pz)/Math.max(dt,.001);
    climbing.step(a,px,pz,dt);
    a.y=a.gy+a.baseY+a.jy;
    a.x=clamp(a.x,-4000,4000);a.z=clamp(a.z,-4000,4000);
    /* if position reports come back they are judged from where the replay got to */
    if(a.mc&&a.mc.ready)a.mc.place(a.x,a.z);
  }
}

/* lying in somebody's arms: its body hangs where netDrawHeld or syncHeldView put it */
function drawCarried(a,g,dt){
  const c=a.heldBy===netSelfId?null:netRemotes.get(a.heldBy);
  a.rx=c?c.rx:P.x;a.rz=c?c.rz:P.z;a.iy=c?c.iy:avatarStandY();a.netSpeed=0;
  g.visible=true;g.position.set(0,0,0);g.rotation.set(0,0,0);
  a.punchT=Math.max(0,(a.punchT||0)-dt);
  poseAvatar(g.userData,{walkT:0,mv:0,punch:0,ride:false,jump:false,hold:false,carry:'',box:null});
}
function updateRemoteAvatars(dt){
  if(!netRemotes.size)return;
  const k=Math.min(1,dt*14),guest=netRole==='client',now=netNow();
  for(const a of netRemotes.values()){
    const g=ensureRemoteAvatar(a);
    let speed=a.netSpeed||0,drawn=false;
    if(a.heldBy){drawCarried(a,g,dt);if(!guest&&clock-a.lastSeen>8)removeRemote(a.id);continue;}
    /* draw from the interpolation track: on a guest the host's snapshots, on
       the host this guest's own position reports */
    const tr=a.ib;
    if(netInterpOn&&tr&&tr.n&&(guest||(a.po&&a.posAt!=null))){
      if(tr.sample(guest?netHeadNow():a.po.playhead(now),netS)){
        a.rx=netS.x;a.iy=netS.y;a.rz=netS.z;a.ry=netS.yaw+Math.PI;
        speed+=(netS.speed-speed)*Math.min(1,dt*10);
        if(speed<.02)speed=0;
        a.netSpeed=speed;
        drawn=true;
      }
    }
    if(!drawn){
      a.rx+=(a.x-a.rx)*k;
      a.rz+=(a.z-a.rz)*k;
      a.iy+=(a.y-a.iy)*k;
      a.ry+=angDiff(a.ry,a.yaw+Math.PI)*Math.min(1,dt*10);
    }
    g.position.set(a.rx,a.iy,a.rz);
    g.rotation.y=a.ry;
    /* the host draws a guest's car and mount where it draws the guest */
    if(!guest&&drawn&&(a.carId||a.mountId)){
      const car=a.carId?entitiesById.get(a.carId):null,m=a.mountId?entitiesById.get(a.mountId):null;
      if(car&&car.car&&car!==P.car){
        car.g.position.set(a.rx,a.iy,a.rz);car.g.rotation.y=a.ry;
        const w=car.wheels;if(w)for(let i=0;i<w.length;i++)w[i].rotation.x-=(car.speed||0)*dt/.38;
      }
      if(m&&!m.bull&&m.netRider===a.id){m.g.rotation.y=a.ry;m.dir=a.ry;}
    }
    if(!guest&&a.mountId)netSeat(a,entitiesById.get(a.mountId));
    else if(guest&&a.seatOf){if(a.seatOf.rb===a.id)netSeat(a,a.seatOf);else a.seatOf=null;}
    a.punchT=Math.max(0,(a.punchT||0)-dt);
    const mv=clamp(speed/5.8,0,1);
    if(mv>.05)a.walkT+=dt*(speed>7?12:9);
    const punch=a.punchT>0?Math.sin((1-a.punchT/.32)*Math.PI):0;
    poseAvatar(g.userData,{
      walkT:a.walkT,mv,punch,
      ride:!!a.ride,jump:!a.ride&&(a.jy>.05||a.sw>.15),hold:!!a.held||!!a.holding,carry:a.holding?a.holding.viewMode:'',box:a.holding?a.holding.viewBox:null,
    });
    /* in a saddle the hips sit higher than on foot: the tag goes up with them */
    g.userData.tag.position.y=TAG_Y+(a.ride?Math.max(0,g.userData.hips.position.y-playerBody.HIP):0);
    if(a.morphG){
      g.visible=false;
      a.morphG.position.set(a.rx,a.iy+(a.morphG.userData.morphOffsetY||0),a.rz);
      a.morphG.rotation.y=a.ry;
      animateMorphModel(a.morphG,a.walkT,mv,clock);
    }else{
      g.visible=true;
    }
    if(a.holding)netDrawHeld(a);
    /* a guest hears about players who left from the snapshots (applySnapshot) */
    if(!guest&&clock-a.lastSeen>8)removeRemote(a.id);
  }
}

function playerSnapshot(){
  const snap=netSnapMsg,players=snap.players;
  players.length=0;
  /* looks are seven strings per player: once a second, and when someone joins */
  const full=netLookDirty||(netSnapN&15)===0;
  netLookDirty=false;
  const deadNow=state==='dead';
  if(netSelfDead&&!deadNow)netSelfTp++;
  netSelfDead=deadNow;
  const r=netSelfRec;
  r.i=netSelfId||'host';r.n=netSelfName;
  r.l=full?lookToWire(playerLook):undefined;r.m=morphKind||'';
  r.x=netR2(P.x);r.y=netR2(P.car?P.car.g.position.y:avatarStandY());r.z=netR2(P.z);
  r.r=netR3(yaw);r.p=netR3(pitch);
  r.hp=P.hp;r.hunger=Math.round(P.hunger||0);
  r.h=P.holding?1:0;r.rd=P.ride?1:(P.car?1:0);r.j=netR2(P.jy);r.sw=netR2(P.sw);
  r.pt=netR3(P.punchT);r.w=guns.weapon;r.sword=P.sword?1:0;
  r.tp=netSelfTp||undefined;r.cb=P.heldBy||undefined;
  players.push(r);
  for(const a of netRemotes.values()){
    const q=a.rec||(a.rec={i:a.id,n:'',g:'',l:undefined,m:'',x:0,y:0,z:0,r:0,p:0,hp:0,hunger:0,h:0,rd:0,j:0,sw:0,pt:0,w:0,sword:0,tp:undefined});
    q.n=a.name;
    q.l=full&&a.look?lookToWire(a.look):undefined;q.m=a.morphKind||'';
    /* everyone else sees a guest where the host draws it: already smooth */
    q.x=netR2(a.rx);q.y=netR2(a.iy||0);q.z=netR2(a.rz);
    q.r=netR3(a.ry-Math.PI);q.p=netR3(a.pitch);
    q.hp=a.hp;q.hunger=Math.round(a.hunger||0);
    q.h=a.held||a.holding?1:0;q.rd=a.ride?1:0;q.j=netR2(a.jy||0);q.sw=netR2(a.sw||0);
    q.pt=netR3(a.punchT||0);
    q.tp=a.tpN||undefined;q.cb=a.heldBy||undefined;
    players.push(q);
  }
  snap.tick=Math.round(clock*1000);
  /* the host's wall clock: the time base a guest interpolates on */
  snap.ts=Math.round(netNow());
  snap.dayT=+dayT.toFixed(5);
  snap.storm=stormActive?{left:+stormLeft.toFixed(1),len:+stormLen.toFixed(1)}:null;
  snap.tor=tornadoes.length?tornadoes.map(netTornadoRec):undefined;
  snap.la=adminUnlocked&&adminLift?1:undefined;
  return snap;
}

function sendSnapshot(){
  if(netRole!=='host'||!net||!netConnected)return;
  netSnapN++;
  const snap=playerSnapshot();
  for(const peer of net.peers.values()){
    if(!peer.open)continue;
    const a=netRemotes.get(peer.id);
    /* back-pressure: a peer that has not drained the last snapshots gets none
       until it has - a newer one will replace what it missed */
    if(!net.stateReady(peer.id)){netStats.skipped++;if(a)a.snapSkip++;continue;}
    snap.ents=snapshotEntitiesFor(a?a.x:P.x,a?a.z:P.z,a?++a.snapN:netSnapN);
    /* what the host holds for this guest: last input applied, proxy position, corrections */
    snap.ack=a?a.seq:undefined;
    snap.cx=a?netR2(a.x):undefined;snap.cz=a?netR2(a.z):undefined;
    snap.cn=a?a.netFix:undefined;
    net.sendTo(peer.id,CHANNEL.STATE,snap,true);
  }
  snap.ents=null;
}

const NET_ENTITY_TYPES=new Set(['cow','bull','hopper','pet','person','prop','meat','chest','car']);

function netKindOf(e){
  if(!e)return null;
  if(e.cow)return 'cow';
  if(e.bull)return 'bull';
  if(e.hopper)return 'hopper';
  if(e.pet)return 'pet';
  if(e.person)return 'person';
  if(e.obj)return 'prop';
  if(e.meatItem)return 'meat';
  if(e.chest)return 'chest';
  if(e.car)return 'car';
  return null;
}

/* interest radius, and how many entities one snapshot may carry: everything
   near the player always fits, far ones share what is left */
const NET_R2=180*180,NET_NEAR2=70*70,NET_FAR_CAP=80,NET_CAP=150;

/* Host: one wire record per entity, refreshed once per snapshot tick and shared
   by every peer. Returns the record; e.netHot says until which tick the entity
   counts as changing. */
function netRecord(e,type){
  let r=e.netRec;
  if(!r){
    r=e.netRec={i:e.id,k:type,x:NaN,y:0,z:0,r:0,s:'',kd:undefined,col:undefined,sp:undefined,f:0,hp:undefined,tx:undefined,tz:undefined,w:undefined,rb:undefined,dr:undefined};
    e.netSlot=netSlotSeq++;e.netHot=0;
  }
  const g=e.g,p=g.position;
  const x=netR2(p.x),y=netR2(p.y),z=netR2(p.z);
  /* meat only spins on the spot; every guest spins its own copy */
  const yaw=e.meatItem?0:netR3(g.rotation.y||0);
  let f=0;
  if(e.ridden)f|=2;
  if(e.dead)f|=4;
  if(e.opened)f|=8;
  if(e.kind==='wolf'&&dayT<.5&&!e.adminRoam)f|=16; /* wolves are not out by day */
  const rb=e.ridden?e.netRider||(e===P.ride?netSelfId:undefined):undefined,dr=e.car?netDriverOf(e):undefined;
  const s=e.state||'',sp=e.car?netR2(e.speed||0):undefined;
  const tx=Math.abs(g.rotation.x)>.05?netR2(g.rotation.x):undefined,tz=Math.abs(g.rotation.z)>.05?netR2(g.rotation.z):undefined;
  const changed=x!==r.x||y!==r.y||z!==r.z||yaw!==r.r||f!==r.f||s!==r.s||sp!==r.sp||e.hp!==r.hp||tx!==r.tx||tz!==r.tz||rb!==r.rb||dr!==r.dr;
  /* "woke": it stood still until the previous tick, so a guest must not start
     the move from its last half-second-old state */
  r.w=changed&&e.netHot<netSnapN&&e.netRecN===netSnapN-1?1:undefined;
  r.i=e.id;r.k=type;r.x=x;r.y=y;r.z=z;r.r=yaw;r.s=s;
  r.kd=e.pet||e.person||e.obj||e.car||e.fishItem?e.kind:undefined;
  r.col=e.car?e.colorHex:undefined;
  r.sp=sp;r.f=f;r.hp=e.hp;r.tx=tx;r.tz=tz;r.rb=rb;r.dr=dr;
  /* an unreliable channel: keep sending for half a second after the last change */
  if(changed)e.netHot=netSnapN+8;
  e.netRecN=netSnapN;
  return r;
}
function netGather(list,type,px,pz,n,out){
  for(let i=0;i<list.length;i++){
    const e=list[i];
    if(!e||!e.g||e.held||!e.id)continue;
    const p=e.g.position,dx=p.x-px,dz=p.z-pz,d2=dx*dx+dz*dz;
    if(d2>NET_R2)continue;
    const r=e.netRecN===netSnapN?e.netRec:netRecord(e,type);
    /* nothing changed: refresh it twice a second instead of fifteen times
       (counted in snapshots this peer actually got, so skipped ones starve nobody) */
    if(e.netHot<netSnapN&&((e.netSlot+n)&7))continue;
    if(out.length>=(d2<NET_NEAR2?NET_CAP:NET_FAR_CAP))continue;
    out.push(r);
  }
}
function snapshotEntitiesFor(px,pz,n){
  const out=netEntsOut;
  out.length=0;
  if(n==null)n=netSnapN;
  netGather(cows,'cow',px,pz,n,out);
  netGather(bulls,'bull',px,pz,n,out);
  netGather(hoppers,'hopper',px,pz,n,out);
  netGather(pets,'pet',px,pz,n,out);
  netGather(persons,'person',px,pz,n,out);
  netGather(props,'prop',px,pz,n,out);
  netGather(meats,'meat',px,pz,n,out);
  netGather(chests,'chest',px,pz,n,out);
  netGather(CARS,'car',px,pz,n,out);
  netGatherHeld(px,pz,out);
  return out;
}

function netDrop(list,e){const i=list.indexOf(e);if(i>=0)list.splice(i,1);}
function removeNetEntity(id){
  const e=entitiesById.get(id);
  if(!e)return;
  /* never pull an animal out from under (or out of the hands of) this player */
  if(e===P.ride||e===P.holding)return;
  if(e.holder)netSetHolder(e,null);
  if(e.g){scene.remove(e.g);freeModel(e.g);}
  netDrop(cows,e);netDrop(bulls,e);netDrop(hoppers,e);netDrop(pets,e);netDrop(persons,e);
  netDrop(props,e);netDrop(meats,e);netDrop(chests,e);netDrop(CARS,e);netDrop(fishes,e);netDrop(birds,e);
  if(e.nb){netDrop(netLive,e);e.nb=null;}
  entitiesById.delete(id);
}

function spawnNetEntity(e){
  /* A guest's own id counter must never hand out an id the host already used:
     the spawners below register a temporary local id, and a clash would knock a
     live host entity out of the registry (a frozen duplicate nobody removes). */
  if(nextEntityId<1e9)nextEntityId=1e9;
  const pos={x:Number(e.x)||0,z:Number(e.z)||0};
  let created=null;
  if(e.k==='cow')created=spawnCow(pos);
  else if(e.k==='bull')created=spawnBull(false,pos);
  else if(e.k==='hopper')created=spawnHopper(pos);
  else if(e.k==='pet')created=spawnPet(e.kd||'dog',null,pos);
  else if(e.k==='person')created=spawnPerson({x:pos.x,z:pos.z,r:0,role:e.kd||'human',wild:true});
  else if(e.k==='prop'){created=spawnProp(e.kd||'bale',false);if(created&&created.g)created.g.position.set(pos.x,0,pos.z);}
  else if(e.k==='meat')created=e.kd==='fish'?dropCaughtFish(pos.x,pos.z):dropMeat(pos.x,pos.z);
  else if(e.k==='chest')created=spawnChest(pos.x,pos.z);
  else if(e.k==='car')created=spawnCarAt(pos.x,pos.z,Number(e.r)||0,{
    kind:e.kd,color:e.col,id:e.i,fromNet:true,
    gy:Number.isFinite(Number(e.y))?Number(e.y):undefined,
  });
  if(!created)return null;
  if(Number.isFinite(Number(e.y)))created.g.position.y=Number(e.y);
  const oldId=created.id;
  if(oldId)entitiesById.delete(oldId);
  created.id=e.i;
  created.netType=e.k;
  entitiesById.set(e.i,created);
  created.lastNetSeen=clock;created.lastNetN=netStats.applied;
  return created;
}

/* Guest: one entity of a snapshot stamped `ts` (the host's clock). Its
   position goes into the entity's interpolation track; updateNetEntities draws
   it every frame. Without `ts` (or with interpolation switched off) the
   position is written straight through, as before. */
function applyEntitySnapshot(e,ts){
  if(!e||!e.i||netTomb.has(e.i))return; /* a late packet about something that is gone */
  const wild=e.k==='fish'||e.k==='bird'; /* every device runs its own; only reported while carried */
  if(!wild&&!NET_ENTITY_TYPES.has(e.k))return;
  let ent=wild?netWild(e.i,e.k,e.kd):entitiesById.get(e.i);
  if(!ent)ent=spawnNetEntity(e);
  if(!ent)return;
  ent.lastNetSeen=clock;ent.lastNetN=netStats.applied;
  if(netRole==='client'&&netApplyClaims(ent,e))return;
  if(netRole==='client'&&ent.car){
    ent.netDriver=e.dr||null;
    /* two got in at once and the other one was first (records about the previous
       driver may still be under way just after we took it) */
    if(ent===P.car&&e.dr&&e.dr!==netSelfId&&clock-(ent.tookAt||0)>.8){exitCar(true);toast('Someone else is driving this car');}
    /* ours, or still ours as far as the host knows: it lags behind what we see */
    if(ent===P.car||e.dr===netSelfId||clock-(ent.leftAt||-9)<.6){netLetGo(ent);return;}
  }
  /* a guest drives its own car and steers its own horse; host snapshots must
     not fight that */
  if(netRole==='client'&&(ent===P.car||(ent===P.ride&&!ent.bull)))return;
  const g=ent.g;
  if(g){
    const x=netNum(e.x,0),z=netNum(e.z,0),y=netNum(e.y,g.position.y),r=netNum(e.r,0);
    if(ts!=null&&netInterpOn&&netRole==='client'){
      let tr=ent.nb;
      if(!tr){tr=ent.nb=createTrack(NET_ENT_TRACK);ent.nbE=netPlay.epoch;ent.netSpeed=0;ent.netTurn=0;ent.netVy=0;netLive.push(ent);}
      if(ent.nbE!==netPlay.epoch){tr.reset();ent.nbE=netPlay.epoch;}
      /* it had not moved since its last (up to half a second old) state: pin
         that pose one snapshot back, so the move starts when it really did */
      if(e.w&&tr.n){
        const t0=tr.newestT,step=netPlay.remoteInterval||66;
        if(ts-t0>step*1.5&&ts-t0<900)tr.hold(ts-step);
      }
      if(tr.push(ts,x,y,z,r)===NET_PUSH.SNAP){
        /* first sight or a teleport: be there now, not in 100 ms */
        g.position.set(x,y,z);
        if(!ent.meatItem)g.rotation.y=r;
      }
      ent.netIdle=false;
    }else{
      g.position.x=x;g.position.z=z;g.position.y=y;
      g.rotation.y=r;
    }
  }
  /* '' is a state too (the host's animal went idle): a stale one must not stick */
  if(typeof e.s==='string')ent.state=e.s;
  if(e.k==='pet'&&e.kd)ent.kind=e.kd;
  if(e.k==='person'&&e.kd)ent.kind=e.kd;
  if(e.k==='prop'&&e.kd)ent.kind=e.kd;
  if(e.k==='car'&&e.sp!=null)ent.speed=Number(e.sp)||0;
  if(e.hp!=null)ent.hp=e.hp;
  if(e.f&4)ent.dead=true;
  /* both ways: the host restocks opened chests */
  const opened=!!(e.f&8);
  if(ent.chest&&opened!==!!ent.opened){
    ent.opened=opened;
    if(ent.lid)ent.lid.rotation.x=opened?-1.95:0;
    if(ent.glow)ent.glow.visible=!opened;
  }
  /* someone else is on it (their own mount is skipped above) */
  if(ent.pet||ent.bull)ent.ridden=!!(e.f&2);
  if(ent.kind==='wolf'&&ent.netHid!==!!(e.f&16)){ent.netHid=!!(e.f&16);if(g)g.visible=!ent.netHid;}
  ent.netTx=netNum(e.tx,0);ent.netTz=netNum(e.tz,0);
}

/* Guest-side animation for an entity that is only known from snapshots: swing
   whatever joints its model exposes, at the pace it is seen to move. Generic on
   purpose - the creatures agent's animateEntity(e,dt,t) is meant to replace it
   (see the call site in updateNetEntities). */
function animateNetEntity(ent,speed,dt,t){
  const g=ent.g,u=g.userData;
  if(ent.car){
    const w=ent.wheels,s=ent.speed||0;
    if(w&&s)for(let i=0;i<w.length;i++)w[i].rotation.x-=s*dt/.38;
    return;
  }
  if(ent.meatItem){g.rotation.y+=dt*.9;return;}
  if(!u||ent.obj||ent.chest)return;
  const ph=ent.t||0,mv=ent.dead?0:clamp(speed/1.1,0,1);
  if(mv>.03)ent.netGait=(ent.netGait||0)+dt*Math.min(22,3.6+speed*1.5);
  const w=ent.netGait||0,legs=u.legs;
  if(legs&&legs.length){
    const amp=mv*(ent.person?.8:ent.bull?.55:.42),four=legs.length===4;
    for(let i=0;i<legs.length;i++){
      const l=legs[i];
      if(!l)continue;
      if(l.l)l.l.rotation.y=Math.sin(w+(i%2)*Math.PI)*amp;
      else if(l.rotation)l.rotation.x=Math.sin(w+((four?(i===0||i===3):(i%2===0))?0:Math.PI))*amp;
    }
  }
  if(ent.person&&u.arms)for(let i=0;i<u.arms.length;i++){
    const arm=u.arms[i];arm.rotation.z=0;arm.rotation.x=-Math.sin(w+(i%2?Math.PI:0))*mv*.7;
  }
  /* a grasshopper's legs fold on the ground and stretch in the air */
  if(u.hl){
    const air=clamp((g.position.y-climbing.groundAt(g.position.x,g.position.z,g.position.y))/.5,0,1);
    for(let i=0;i<u.hl.length;i++){const l=u.hl[i];l.t.rotation.x=1.1-.6*air;l.sh.rotation.x=-.85+.55*air;}
  }
  if(u.tail&&u.tail.rotation){
    if(ent.kind==='lizard'||ent.kind==='crocodile')u.tail.rotation.y=Math.sin(t*(mv>.1?13:2.2)+ph)*(mv>.1?.5:.18);
    else u.tail.rotation.z=Math.sin(t*(2.2+mv*4)+ph)*.25;
  }
  if(u.segs)for(let i=0;i<u.segs.length;i++)u.segs[i].rotation.y=Math.sin(t*4-i*.55+ph)*(.07+mv*.1);
  if(u.flips)for(let i=0;i<u.flips.length;i++)u.flips[i].rotation.z=(i?-1:1)*(.18+Math.sin(t*2.6+i)*.05+mv*.22*Math.sin(w));
  if(u.trunk&&u.trunk.rotation)u.trunk.rotation.z=Math.sin(t*1.7+ph)*.06;
  if(ent.cow&&u.head)u.head.rotation.x+=((ent.state==='graze'&&!ent.dead?.95:0)-u.head.rotation.x)*Math.min(1,dt*3);
  if(ent.bull){
    const wind=ent.state==='wind',hot=wind||ent.state==='charge';
    if(u.eyeMat)u.eyeMat.emissiveIntensity=hot?1.6:0;
    if(u.head)u.head.rotation.x=wind?.35+Math.sin(t*20)*.1:hot?.25:0;
    if(wind&&legs&&legs[0])legs[0].rotation.x=Math.sin(t*18)*.6;
  }
}

/* Guest, every frame (called from loop right after updateRemoteAvatars): draw
   each snapshot entity where the host had it a moment ago, interpolated between
   two snapshots, and animate it from the speed that motion implies. */
function updateNetEntities(dt){
  if(netRole!=='client')return;
  const t=clock,head=netHeadNow(),on=netInterpOn&&Number.isFinite(head);
  let extrap=0;
  for(let i=0;i<netLive.length;i++){
    const ent=netLive[i],g=ent.g;
    /* this guest is moving it itself: its car, its horse, what it carries */
    if(ent===P.holding||ent.holder){
      if(ent.hopper)updateHopper(ent,dt,t);
      else{if(ent===P.holding)g.rotation.y=HELD_YAW+Math.sin(t*3)*.12;animateEntity(ent,dt,t);}
      continue;
    }
    if(ent===P.ride)ent.riderT=(ent.riderT||0)+dt;
    if(ent.netIdle||ent===P.car||(ent===P.ride&&!ent.bull))continue;
    if(on&&ent.nb.sample(head,netS)){
      g.position.set(netS.x,netS.y,netS.z);
      if(!ent.meatItem)g.rotation.y=netS.yaw;
      ent.netSpeed+=(netS.speed-ent.netSpeed)*Math.min(1,dt*12);
      ent.netTurn=netS.turn;ent.netVy=netS.vy;
      if(netS.mode===NET_MODE.EXTRAP)extrap++;
      /* props, chests and parked cars at rest need no per-frame work */
      else if(netS.mode===NET_MODE.HOLD&&(ent.obj||ent.chest||(ent.car&&!ent.speed))&&!ent.netTx&&!ent.netTz)ent.netIdle=true;
    }
    /* tumbling after a hit, lying where it fell */
    if(ent.netTx||ent.netTz||g.rotation.x||g.rotation.z){
      const k=Math.min(1,dt*14);
      g.rotation.x+=(ent.netTx-g.rotation.x)*k;g.rotation.z+=(ent.netTz-g.rotation.z)*k;
      if(!ent.netTx&&!ent.netTz&&Math.abs(g.rotation.x)+Math.abs(g.rotation.z)<.002){g.rotation.x=0;g.rotation.z=0;}
    }
    /* the same poses the host shows, driven by how the entity really moves;
       cars, meat, hoppers and locusts are not in that dispatcher */
    if(ent.cow||ent.bull||ent.person||(ent.pet&&ent.kind!=='locust'))animateEntity(ent,dt,t);
    else animateNetEntity(ent,ent.netSpeed,dt,t);
    if(ent.rb)netSeat(netRemotes.get(ent.rb),ent);
  }
  for(const a of netRemotes.values())if(a.holding){
    netDrawHeld(a);
    /* a fish or bird is only reported while carried: silence means put down */
    if((a.holding.fish||a.holding.bird)&&isForgotten(t-(a.holding.lastNetSeen||0),netStats.applied-(a.holding.lastNetN||0)))netLoseHeld(a);
  }
  netStats.extrap=extrap;
  /* twice a second: forget what the host stopped reporting */
  if(t-netCleanAt<.5)return;
  netCleanAt=t;
  if(t-netAppliedAt>1)return; /* the host is silent (its tab is hidden, the link stalls): the world waits */
  for(const ent of entitiesById.values()){
    if(ent.car||!ent.g||!NET_ENTITY_TYPES.has(ent.netType))continue; /* city cars are generated locally */
    if(ent.lastNetSeen!=null){
      if(isForgotten(t-ent.lastNetSeen,netStats.applied-(ent.lastNetN||0)))removeNetEntity(ent.id);
    }else if(netStats.applied>0){
      /* built here at load and never confirmed by the host: once it has been
         inside the range the host reports for a few seconds, it does not exist */
      const p=ent.g.position,dx=p.x-P.x,dz=p.z-P.z;
      if(dx*dx+dz*dz>150*150)ent.netGhostT=0;
      else if((ent.netGhostT=(ent.netGhostT||0)+.5)>3){netStats.ghosts++;removeNetEntity(ent.id);}
    }
  }
}

function applySnapshot(msg){
  if(!msg)return;
  /* older than the last applied snapshot (the state channel is unordered); a
     tick far in the past means the host started over, not a late packet */
  if(msg.tick&&netLastSnapTick&&msg.tick<netLastSnapTick&&netLastSnapTick-msg.tick<5000){netStats.stale++;return;}
  if(msg.tick)netLastSnapTick=msg.tick;
  const guest=netRole==='client';
  /* the host's clock for this snapshot, and when it reached us */
  const ts=netNum(msg.ts,netNum(msg.tick,netNow()));
  netPlay.note(ts,netNow());
  netStats.applied++;netAppliedAt=clock;
  /* the host owns the clock, so every device sees the same time of day */
  if(msg.dayT!=null&&guest){
    const v=Number(msg.dayT);
    if(Number.isFinite(v))dayT=((v%1)+1)%1;
  }
  if(guest&&msg.storm!==undefined){
    const was=stormActive;
    stormActive=!!msg.storm;
    if(stormActive){
      stormLeft=Math.max(0,Number(msg.storm.left)||0);
      stormLen=Math.max(stormLeft,Number(msg.storm.len)||stormLeft);
    }
    if(stormActive&&!was&&state==='play')toast('A storm rolls in — gray sky, rain and lightning');
    else if(!stormActive&&was&&state==='play')toast('The storm passes');
  }
  if(guest){netTornadoes(msg.tor);netLiftAll=!!msg.la;}
  /* what the host holds for this guest (debug: __GH_NET__.debug.snap) */
  if(msg.cx!=null){
    netStats.selfErr=Math.hypot(P.x-netNum(msg.cx,P.x),P.z-netNum(msg.cz,P.z));
    netStats.fixes=Number(msg.cn)||0;netStats.ack=Number(msg.ack)||0;
  }
  if(Array.isArray(msg.players)){
    for(let i=0;i<msg.players.length;i++){
      const p=msg.players[i];
      if(!p||!p.i)continue;
      const entry=netRoster.get(p.i),host=p.i===netHostPeerId;
      if(!entry||(p.n&&entry.name!==p.n)||entry.host!==host){
        netRoster.set(p.i,{id:p.i,name:p.n||(entry&&entry.name)||'Player',host});
      }
      if(p.i===netSelfId){if(guest)netApplyCarried(p.i,p.cb);continue;}
      const a=ensureRemote(p.i,p.n,p.g);
      if(p.l)setRemoteLook(a,p.l);
      const ox=a.x,oz=a.z,prevAt=a.snapAt;
      a.x=Number(p.x)||0;a.z=Number(p.z)||0;a.y=Number(p.y)||0;
      a.yaw=Number(p.r)||0;a.pitch=Number(p.p)||0;
      a.hp=Number(p.hp)||0;a.hunger=Number(p.hunger)||0;
      a.jy=Number(p.j)||0;
      a.sw=clamp(Number(p.sw)||0,0,1);
      a.held=!!p.h;a.ride=!!p.rd;
      a.punchT=Number(p.pt)||0;
      if(p.m!=null)setRemoteMorph(a,p.m);
      /* interpolation track; a respawn (tp changed) snaps instead of sliding */
      const tr=a.ib||(a.ib=createTrack(NET_PLAYER_TRACK));
      if(a.ibE!==netPlay.epoch){tr.reset();a.ibE=netPlay.epoch;}
      const tp=a.tpSeen!==p.tp;
      a.tpSeen=p.tp;
      tr.push(ts,a.x,a.y,a.z,a.yaw,tp&&tr.n>0);
      if(prevAt!=null&&!netInterpOn){
        const sdt=Math.max(clock-prevAt,.02);
        a.netSpeed=Math.min(14,Math.hypot(a.x-ox,a.z-oz)/sdt);
      }
      a.snapAt=clock;
      a.lastSeen=clock;
      ensureRemoteAvatar(a);
      if(guest)netApplyCarried(p.i,p.cb);
    }
    for(const a of netRemotes.values()){
      if(clock-a.lastSeen>4)removeRemote(a.id);
    }
  }
  if(guest&&Array.isArray(msg.ents)){
    for(let i=0;i<msg.ents.length;i++)applyEntitySnapshot(msg.ents[i],ts);
  }
}

function sendWelcome(peerId,at){
  const players=[{id:netSelfId,name:netSelfName,host:true}];
  for(const p of net.peers.values()){
    const a=netRemotes.get(p.id);
    players.push({id:p.id,name:p.name,host:false});
  }
  net.sendTo(peerId,CHANNEL.CTRL,{
    t:MSG.WELCOME,
    self:peerId,
    host:netSelfId,
    seed:worldSeed,
    checksum:netWorldChecksum,
    dayT:+dayT.toFixed(5),
    at:[at.x,at.z], /* where it appears, unless it is playing already */
    players,
  });
}

function currentInviteLink(){
  const u=new URL(window.location.origin+window.location.pathname);
  if(boot&&boot.room)u.searchParams.set('join',boot.room);
  return u.toString();
}

function refreshInvite(){
  if(!boot)return;
  const code=$('inviteCode'),link=$('inviteLink'),qr=$('inviteQr'),list=$('invitePlayers');
  if(code)code.textContent=boot.room;
  const url=currentInviteLink();
  if(link)link.value=url;
  const hint=$('inviteHint');
  if(hint){
    const local=['localhost','127.0.0.1','::1','[::1]'].includes(window.location.hostname);
    hint.textContent=local
      ? 'You opened localhost. For phones on Wi-Fi, use the Network URL printed by Next (for example 192.168.x.x:3000) or replace localhost in the link with this PC\'s IP.'
      : 'Scan the QR or send this link. The room code is enough if the link is inconvenient.';
  }
  if(qr){
    QRCode.toCanvas(qr,url,{width:220,margin:1,color:{dark:'#24331c',light:'#fff7dc'}}).catch(()=>{});
  }
  if(list){
    /* Roster is built from welcome + snapshots, so it stays correct when more
       players join after this client connected. */
    const players=Array.from(netRoster.values()).sort((a,b)=>(b.host?1:0)-(a.host?1:0));
    const roster=players.length?players:[
      {id:netSelfId,name:netSelfName,host:netRole==='host'},
    ];
    list.replaceChildren();
    for(const p of roster){
      const el=document.createElement('div');
      el.className='invitePlayer'+(p.host?' host':'');
      el.textContent=(p.name||'Player')+(p.id===netSelfId?' (you)':p.host?' · host':'');
      list.appendChild(el);
    }
  }
  const btn=$('inviteCloseRoom');
  if(btn)btn.textContent=netRole==='host'?'Close room':'Leave room';
}

function openInvite(){
  if(!boot){toast('Join a room first');return;}
  if(inventoryOpen)closeInventory();if(mapOpen)closeMap();
  inviteOpen=true;
  for(const k in keys)keys[k]=false;
  try{document.exitPointerLock();}catch(_){}
  $('invitePanel').hidden=false;
  refreshInvite();
}

function closeInvite(){
  if(!inviteOpen)return;
  inviteOpen=false;
  $('invitePanel').hidden=true;
  if(state==='play')reqLock();
}

/* ---------- inventory (Tab) ---------- */
function invItem(parent,{name,meta,icon,active=false,onClick=null}){
  const el=document.createElement(onClick?'button':'div');
  if(onClick)el.type='button';
  el.className='invItem'+(active?' active':'')+(onClick?'':' static');
  const label=document.createElement('span');
  label.className='invName';
  label.textContent=name;
  const value=document.createElement('span');
  value.className='invMeta';
  value.textContent=meta||'';
  if(icon&&ICONS[icon]){const pic=document.createElement('span');pic.className='invIcon';pic.innerHTML=ICONS[icon];el.append(pic);}
  el.append(label,value);
  if(onClick)el.addEventListener('click',onClick);
  parent.appendChild(el);
  return el;
}
function invEmpty(parent,text){
  const el=document.createElement('div');
  el.className='invEmpty';
  el.textContent=text;
  parent.appendChild(el);
}
function renderInventory(){
  const stats=$('invStats');
  if(stats)stats.textContent='Hearts '+Math.max(0,Math.round(P.hp||0))+'/'+HEART_MAX+
    ' · Food '+Math.max(0,Math.round(P.hunger||0))+'/'+HUNGER_MAX+
    ' · Armor '+Math.round((P.armorRed||0)*100)+'%';

  const foodBox=$('invFood');
  if(foodBox){
    foodBox.replaceChildren();
    $('invBagN').textContent=bagCount(bag)+'/'+BAG_MAX;
    for(const k in bag){
      const d=foodOf(k);
      invItem(foodBox,{name:d.name+' × '+bag[k],meta:'+'+d.hunger+' food'+(d.hp?' +'+d.hp+' ♥':'')+' · Eat',icon:k,onClick:()=>eatFromBag(k)});
    }
    if(!bagCount(bag))invEmpty(foodBox,'Nothing packed. Walk up to meat, fish or fruit and choose Pack it (C).');
  }
  const gunBox=$('invGuns');
  if(gunBox){
    gunBox.replaceChildren();
    const owned=[];
    GUN_DEFS.forEach((d,i)=>{if(d.owned)owned.push(i);});
    invItem(gunBox,{name:'Empty hands',meta:'X',icon:'hand',active:!guns.armed&&!P.sword&&!rod.equipped,onClick:()=>{emptyHands();renderInventory();}});
    if(rod.owned)invItem(gunBox,{name:'Fishing rod',meta:'R',icon:'rod',active:rod.equipped,onClick:()=>{if(!rod.equipped)toggleRod();renderInventory();}});
    if(!owned.length)invEmpty(gunBox,'No firearms yet — search loot chests.');
    owned.forEach(i=>{
      const d=GUN_DEFS[i];
      invItem(gunBox,{
        name:d.name,icon:d.id,
        meta:(guns.infAmmo?'∞':d.ammo+'/'+d.cap)+' · '+d.dmg+' dmg',
        active:guns.armed&&!rod.equipped&&guns.weapon===i,
        onClick:()=>{
          if(rod.equipped||!guns.armed||guns.weapon!==i)selectGun(i); /* here a click only ever equips */
          updateAmmoHud();
          renderInventory();
        },
      });
    });
  }

  const swordBox=$('invSwords');
  if(swordBox){
    swordBox.replaceChildren();
    const owned=Array.from(P.swords).sort((a,b)=>a-b);
    if(!owned.length)invEmpty(swordBox,'No blades yet — loot chests to find one.');
    owned.forEach(i=>{
      const d=SWORD_DEFS[i];
      if(!d)return;
      invItem(swordBox,{
        name:d.name,icon:'sword',
        meta:d.dmg+' dmg',
        active:P.sword&&!guns.armed&&!rod.equipped&&P.swordIdx===i,
        onClick:()=>{
          if(rod.equipped)stowRod(true);
          P.swordIdx=i;drawSword();
          renderInventory();
        },
      });
    });
  }

  const armorBox=$('invArmor');
  if(armorBox){
    armorBox.replaceChildren();
    invItem(armorBox,{
      name:P.armorName||'Traveler Clothes',icon:'armor',
      meta:Math.round((P.armorRed||0)*100)+'% blocked',
    });
  }

  const notes=$('invNotes');
  if(notes){
    notes.replaceChildren();
    const head=document.createElement('div');
    head.className='invNotes';
    const count=document.createElement('div');
    count.innerHTML='<b>'+found.size+'</b> / '+FOUND_TOTAL+' creatures logged';
    head.appendChild(count);
    if(found.size){
      const chips=document.createElement('div');
      chips.className='invChips';
      const label=s=>String(s).replace(/([a-z])([A-Z])/g,'$1 $2').replace(/[_-]+/g,' ')
        .replace(/\b\w/g,c=>c.toUpperCase());
      Array.from(found).sort().forEach(s=>{
        const chip=document.createElement('span');
        chip.className='invChip';
        chip.textContent=label(s);
        chips.appendChild(chip);
      });
      head.appendChild(chips);
    }else{
      const empty=document.createElement('div');
      empty.className='invEmpty';
      empty.textContent='Lift or ride creatures to fill your field notes.';
      head.appendChild(empty);
    }
    notes.appendChild(head);
  }
}
function openInventory(){
  if(inventoryOpen||state!=='play')return;
  if(mapOpen)closeMap();
  inventoryOpen=true;
  for(const k in keys)keys[k]=false;
  try{document.exitPointerLock();}catch(_){}
  renderInventory();
  $('inventoryPanel').hidden=false;
}
function closeInventory(){
  if(!inventoryOpen)return;
  inventoryOpen=false;
  $('inventoryPanel').hidden=true;
  if(state==='play')reqLock();
}
/* ---------- quick bar: what you own, at the bottom of the screen ----------
   Desktop shows a slot for everything you own. A phone shows what is in your
   hands (tap for the next thing), the rod, the food and the bag. */
let hotKey='';
function updateHotbar(){
  const bar=$('hotbar');if(!bar)return;
  const inHand=rod.equipped?'rod':guns.armed?'g'+guns.weapon:P.sword?'sword':'hand',slots=[];
  slots.push(['hand','hand','X','','Empty hands']);
  GUN_DEFS.forEach((d,i)=>{if(d.owned)slots.push(['g'+i,d.id,i+1,guns.infAmmo?'∞':d.ammo,d.name,!guns.infAmmo&&d.ammo<=Math.max(1,Math.ceil(d.cap*.25))]);});
  if(P.swords.size)slots.push(['sword','sword','Q',P.sword?(SWORD_DEFS[P.swordIdx]||SWORD_DEFS[0]).dmg:'','Sword']);
  if(rod.owned)slots.push(['rod','rod','R','','Fishing rod']);
  const n=bagCount(bag),next=bestFood(bag,HUNGER_MAX-hungerNow(),x=>foodOf(x).hunger);
  slots.push(['food',next||'meat','H',n||'',n?'Eat '+foodOf(next).name.toLowerCase()+' from your bag':'No food in your bag',false,!n]);
  slots.push(['bag','bag','Tab','','Inventory']);
  /* room for all of it? On a touch screen the stick and the buttons take their share */
  const touch=document.body.classList.contains('touch'),u=hudScale,W=sizedW||window.innerWidth;
  const side=14*u+(touch&&W>sizedH?Math.max(128*u,2*Math.max(56,76*u)+12*u)+8:0);
  const free=W-2*side-4,gap=6*u,full=Math.max(44,50*u),fit=(free-gap*(slots.length-1))/slots.length;
  const few=touch&&fit<44;
  const key=inHand+few+Math.round(fit)+JSON.stringify(slots);
  if(key===hotKey)return;
  hotKey=key;
  bar.classList.toggle('few',few);
  bar.style.setProperty('--slot',(few?full:Math.max(30,Math.min(full,fit)))+'px');
  bar.replaceChildren(...slots.map(([id,icon,k,num,title,low,off])=>{
    const b=document.createElement('button');
    b.type='button';b.dataset.slot=id;b.title=title+' ('+k+')';b.setAttribute('aria-label',title);b.tabIndex=-1;
    b.className='slot'+(id===inHand?' active':'')+(/^(food|bag|rod)$/.test(id)?' keep':'')+(low?' low':'')+(off?' off':'');
    b.innerHTML=ICONS[icon]+'<kbd>'+k+'</kbd>'+(num!==''?'<b>'+num+'</b>':'');
    return b;
  }));
}
function useSlot(id,isActive){
  if(state!=='play')return;
  if(id==='bag'){openInventory();return;}
  if(id==='food'){eatFromBag();return;}
  if(isActive&&(document.documentElement.classList.contains('compact')||$('hotbar').classList.contains('few'))){if(GUN_DEFS.some(d=>d.owned)||P.swords.size)cycleGun();else openInventory();return;}
  if(id==='hand')emptyHands();
  else if(id==='rod')toggleRod();
  else if(id==='sword')cycleSword();
  else selectGun(Number(id.slice(1)));
}
/* On letting go, not on click: a phone sends no click for a second finger while the
   thumb is on the stick. Not on touching down either: a panel would open under the finger. */
function onTap(el,fn){
  let id=null,from=null;
  /* or the same tap would also click whatever the panel puts under the finger */
  el.addEventListener('touchstart',e=>e.preventDefault(),{passive:false});
  el.addEventListener('pointerdown',e=>{e.preventDefault();id=e.pointerId;from=e.target;});
  el.addEventListener('pointerup',e=>{
    if(e.pointerId!==id)return;
    id=null;const r=from.getBoundingClientRect();
    if(e.clientX>=r.left-8&&e.clientX<=r.right+8&&e.clientY>=r.top-8&&e.clientY<=r.bottom+8||!from.isConnected)fn(from);
  });
  el.addEventListener('pointercancel',()=>{id=null;});
}
onTap($('hotbar'),t=>{const b=t.closest('.slot');if(b)useSlot(b.dataset.slot,b.classList.contains('active'));});

/* ---------- maps: the round one in the corner, the world on N ---------- */
const MINI_METRES=190,MAP_ZOOMS=[420,1100,2300,5200],BEASTS=new Set(['bear','snowbear','wolf','lion','tiger','cobra']);
let miniMap=null,bigMap=null,mapZoom=2,miniT=0;
function mapWorld(){
  const isl=[{x:0,z:0,r:58*S,kind:'home'},{...DESERT,kind:'desert'},{...SNOWZ,kind:'snow'},{...SAVAN,kind:'savanna'}];
  return {
    lands:isl,shores:[{x:0,z:0,r:ISLAND_R}],lakes:LAKES,rivers:RIVERS,mounts:MOUNTS,towns:CITY_SPOTS,houses:HOUSE_SPOTS,towers:TOWERS,
    caves:()=>mountainLand?mountainLand.caves.flatMap(c=>c.mouths):[],
    names:[{x:0,z:40,text:'Home Island'},{x:DESERT.x,z:DESERT.z,text:'Desert'},{x:SNOWZ.x,z:SNOWZ.z,text:'Snowfield'},{x:SAVAN.x,z:SAVAN.z-70,text:'Savanna'}],
  };
}
const mapMarks=[];
function gatherMarks(reach){
  mapMarks.length=0;
  const near=q=>Math.abs(q.x-P.x)<reach&&Math.abs(q.z-P.z)<reach;
  const add=(e,k)=>{if(e.held||e.dead||e.tornadoed||!e.g.visible)return;const q=e.g.position;if(near(q))mapMarks.push({x:q.x,z:q.z,k});};
  persons.forEach(c=>add(c,'person'));
  CARS.forEach(c=>{if(c!==P.car)add(c,'car');});
  pets.forEach(c=>{if(BEASTS.has(c.kind))add(c,'beast');else if((c.kind==='horse'||c.kind==='camel')&&c!==P.ride)add(c,'mount');});
  bulls.forEach(b=>{if(b!==P.ride)add(b,'beast');});
  chests.forEach(c=>{if(!c.opened)add(c,'chest');});
  tornadoes.forEach(T=>mapMarks.push({x:T.x,z:T.z,k:'storm'}));
  for(const a of netRemotes.values()){mapMarks.push({x:a.rx,z:a.rz,k:'friend',name:a.name,yaw:a.yaw});}
  return mapMarks;
}
function updateMaps(dt){
  miniT-=dt;
  if(miniT>0)return;
  miniT=.1;
  updateHotbar(); /* the next bite changes as you get hungry */
  if(!miniMap){const w=mapWorld();miniMap=createMap($('miniCanvas'),w);bigMap=createMap($('mapCanvas'),w);}
  if(mapOpen)drawBigMap();
  else miniMap.draw({x:P.x,z:P.z,yaw,cx:P.x,cz:P.z,metres:MINI_METRES,marks:gatherMarks(MINI_METRES/2+6),size:Math.max(.9,hudScale)});
}
function drawBigMap(){
  const m=MAP_ZOOMS[mapZoom],all=mapZoom===MAP_ZOOMS.length-1;
  bigMap.draw({x:P.x,z:P.z,yaw,cx:all?(DESERT.x-DESERT.r+ISLAND_R)/2:P.x,cz:all?(SNOWZ.z-SNOWZ.r+SAVAN.z+SAVAN.r)/2:P.z,metres:m,names:true,marks:gatherMarks(m/2),size:1.15});
}
function zoomMap(d){
  mapZoom=clamp(mapZoom+d,0,MAP_ZOOMS.length-1);
  $('mapIn').disabled=mapZoom===0;$('mapOut').disabled=mapZoom===MAP_ZOOMS.length-1;
  miniT=0;
}
function openMap(){
  if(mapOpen||state!=='play')return;
  if(inventoryOpen)closeInventory();
  mapOpen=true;
  for(const k in keys)keys[k]=false;
  try{document.exitPointerLock();}catch(_){}
  $('mapPanel').hidden=false;zoomMap(0);
}
function closeMap(){
  if(!mapOpen)return;
  mapOpen=false;$('mapPanel').hidden=true;miniT=0;
  if(state==='play')reqLock();
}
onTap($('miniMap'),openMap);
$('mapClose').addEventListener('click',closeMap);
$('mapIn').addEventListener('click',()=>zoomMap(-1));
$('mapOut').addEventListener('click',()=>zoomMap(1));
$('mapPanel').addEventListener('pointerdown',e=>{if(e.target===$('mapPanel'))closeMap();});
(function wireInventory(){
  const close=$('invClose');
  if(close)close.addEventListener('click',closeInventory);
  const panel=$('inventoryPanel');
  if(panel)panel.addEventListener('click',e=>{if(e.target===panel)closeInventory();});
})();

async function copyInvite(){
  const url=currentInviteLink();
  try{
    await navigator.clipboard.writeText(url);
    toast('Invite link copied');
  }catch(_){
    const input=$('inviteLink');
    if(input){input.select();try{document.execCommand('copy');toast('Invite link copied');}catch(__){}}
  }
}

async function shareInvite(){
  const url=currentInviteLink();
  if(navigator.share){
    try{await navigator.share({title:'Wildcloud',text:'Join my Wildcloud room '+boot.room,url});return;}catch(_){}
  }
  copyInvite();
}

async function leaveCurrentRoom(){
  if(netRole==='host'&&!window.confirm('Close the room for everyone?'))return;
  netLeaving=true;
  if(netReconnectTimer){clearTimeout(netReconnectTimer);netReconnectTimer=null;}
  try{if(boot)await leaveRoom(boot);}catch(_){}
  clearSession();
  try{if(net)net.stop();}catch(_){}
  window.location.href='/';
}

function sendCmd(type,extra){
  if(netRole!=='client'||!net||!netConnected)return false;
  return net.send(CHANNEL.CTRL,{t:MSG.CMD,cid:++cmdSeq,type,...(extra||{})},false);
}

/* a guest's F: the same decisions as everybody's; useGrab's parts ask the host */
function sendUseCommand(){useGrab();}

/* F on a guest: useGrab, whose parts ask the host; insects it handles itself */
function guestUse(){useGrab();}

function sendLocalInput(dt){
  if(netRole!=='client'||!net||!netConnected||!netAutoInput)return;
  netInputT-=dt;
  if(netInputT>0)return;
  netInputT=.05;
  let ax=(keys.d||keys.arrowright?1:0)-(keys.a||keys.arrowleft?1:0)+joy.x;
  let ay=(keys.w||keys.arrowup?1:0)-(keys.s||keys.arrowdown?1:0)-joy.y;
  const len=Math.hypot(ax,ay);if(len>1){ax/=len;ay/=len;}
  let btn=0;
  if(keys[' '])btn|=INPUT.JUMP;
  if(keys.shift)btn|=INPUT.SPRINT;
  if(fireHeld)btn|=INPUT.FIRE;
  if(keys.f)btn|=INPUT.USE;
  const m=netInMsg;
  m.seq=++netSeq;
  m.ts=Math.round(netNow()); /* this guest's clock: the host interpolates our avatar on it */
  m.ax=netR3(ax);m.ay=netR3(ay);
  m.yaw=netR3(yaw);m.pitch=netR3(pitch);m.btn=btn;
  /* appearance rarely changes: once a second is plenty */
  const look=clock-netLookAt>1;
  if(look)netLookAt=clock;
  m.l=look?lookToWire(playerLook):undefined;
  m.m=morphKind||'';
  m.sw=netR2(P.sw);
  m.h=P.holding?1:0;
  m.rd=P.ride?1:(P.car?1:0);
  if(P.car){
    const c=netInCar,cg=P.car.g;
    c.i=P.car.id;c.x=netR2(cg.position.x);c.y=netR3(cg.position.y);c.z=netR2(cg.position.z);
    c.r=netR3(cg.rotation.y);c.s=netR2(P.car.speed);
    m.car=c;
  }else m.car=null;
  /* our own horse or camel: the host moves its copy with us */
  if(P.ride&&!P.ride.bull){
    const q=netInMount;
    q.i=P.ride.id;q.r=netR3(P.ride.g.rotation.y);q.s=netR2(P.ride.rideSpd||0);
    m.mt=q;
  }else m.mt=undefined;
  m.pt=netR3(P.punchT);
  m.hp=Math.round(Math.max(0,P.hp||0)*10)/10;
  m.hn=netHn; /* the last heart change of the host's that number includes */
  /* we move ourselves; the host checks this against the movement envelope */
  if(netPosReports){
    m.px=netR2(P.x);m.pz=netR2(P.z);
    m.py=netR2(P.car?P.car.g.position.y:avatarStandY());
    m.jy=netR2(P.jy);
  }else{m.px=m.py=m.pz=m.jy=undefined;}
  net.send(CHANNEL.STATE,m,true);
}

function showNetLost(message){
  const el=$('netLost');
  if(!el)return;
  const msg=$('netLostMsg');
  if(msg)msg.textContent=message||'The connection was lost.';
  el.hidden=false;
  const retry=$('netRetryBtn');
  if(retry)retry.disabled=netRole==='host';
  updateNetStatus(true);
}
function hideNetLost(){
  const el=$('netLost');
  if(el)el.hidden=true;
  netFatal=false;
  updateNetStatus(true);
}
function updateNetStatus(force){
  if(!boot)return;
  if(force!==true&&clock-netStatusT<.4)return;
  netStatusT=clock;
  const pill=$('netPill'),label=$('netRoom');
  if(!pill||!label)return;
  label.textContent=boot.room||'—';
  let players=netRoster.size||1;
  if(netRole==='host'&&net&&net.peers)players=net.peers.size+1;
  const bits=[players+(players===1?' player':' players')];
  if(netRole==='client')bits.push(net&&net.relayMode?'relay':'direct');
  else bits.push('host');
  if(netRole==='client'&&netPing!=null)bits.push(netPing+' ms');
  if(!netConnected)bits.push(netLeaving?'leaving':netFatal?'offline':'connecting');
  pill.title='Room '+(boot.room||'')+' · '+bits.join(' · ');
}
function applyRoster(list,hostId){
  if(!Array.isArray(list))return;
  for(const p of list){
    if(!p||!p.id)continue;
    netRoster.set(p.id,{id:p.id,name:p.name||'Player',host:!!p.host||p.id===hostId});
  }
}
function handleNetFatal(message){
  netFatal=true;
  netReconnectAttempts=0;
  if(netReconnectTimer){clearTimeout(netReconnectTimer);netReconnectTimer=null;}
  netConnected=false;
  try{if(net)net.stop();}catch(_){}
  showNetLost(message);
}
function scheduleReconnect(){
  if(netLeaving||netFatal||netRole!=='client'||!boot)return;
  if(netReconnectAttempts>=5){
    showNetLost('Could not reach the host. Check your connection, then retry.');
    return;
  }
  netReconnectAttempts++;
  const attempt=netReconnectAttempts;
  const delay=Math.min(8000,1000*Math.pow(2,attempt-1));
  showNetLost(attempt===1?'Connection lost — reconnecting…':'Reconnecting (attempt '+attempt+'/5)…');
  if(netReconnectTimer)clearTimeout(netReconnectTimer);
  netReconnectTimer=setTimeout(()=>{netReconnectTimer=null;void reconnectClient();},delay);
}
async function reconnectClient(){
  if(netLeaving||netRole!=='client'||!boot)return;
  try{
    const re=await rejoinRoom(boot);
    if(re&&re.seed)boot.seed=re.seed;
    if(re&&re.token){boot.token=re.token;saveSession(boot);}
    const iceServers=await getIceServers(boot);
    await startNetSession(boot,iceServers);
  }catch(err){
    console.warn('[net] reconnect failed',err);
    const code=err&&err.code;
    if(code==='host_offline'||code==='room_not_found'||code==='room_expired'||code==='version_mismatch'||code==='peer_not_found'){
      handleNetFatal(code==='host_offline'?'The host is offline right now.':'The room has ended.');
      return;
    }
    scheduleReconnect();
  }
}
async function startNetSession(cfg,iceServers){
  netRestarting=true;
  try{if(net)net.stop();}catch(_){}
  net=new NetSession({role:cfg.role,session:cfg,callbacks:makeNetCallbacks(cfg),iceServers});
  try{await net.start();}
  finally{netRestarting=false;}
}
function makeNetCallbacks(cfg){
  return {
    onError:(err)=>{
      if(netRestarting||netLeaving)return;
      console.warn('[net]',err);
      const code=err&&err.code;
      if(code==='room_expired'||code==='room_not_found'){
        if(netRole==='host')handleNetFatal('This room expired. Create a new room to keep playing.');
        else handleNetFatal('The room has ended.');
        return;
      }
      if(code==='host_offline'||code==='peer_not_found'){
        if(netRole==='client')handleNetFatal('The host is offline right now.');
        return;
      }
      if(netRole==='client'&&!netConnected)toast('Connection problem — '+(code||'network'));
    },
    onPeerOpen:(peerId,name)=>{
      netConnected=true;
      const existed=netRemotes.has(peerId);
      const joined=ensureRemote(peerId,name);
      if(existed)netRejoined(joined);
      /* a player who died and left comes back on its feet */
      if(joined.vit.dead){joined.vit.respawn();joined.hp=joined.vit.hp;joined.dead=false;}
      netRoster.set(peerId,{id:peerId,name:name||'Player',host:false});
      const at=spawnSpot(joined);
      if(!existed){joined.x=joined.rx=at.x;joined.z=joined.rz=at.z;}
      sendWelcome(peerId,at);
      netSend(joined,{type:'sync',hp:joined.hp,hn:joined.vit.hn,gear:gearToWire(joined.gear),gone:Array.from(netWildGone)});
      sendSnapshot();
      if(!existed)toast(name+' joined');
      if(inviteOpen)refreshInvite();
      updateNetStatus(true);
    },
    onPeerMessage:(peerId,channel,msg)=>{
      if(!msg)return;
      if(msg.t===MSG.INPUT)applyRemoteInput(peerId,msg);
      else if(msg.t===MSG.PING)net.sendTo(peerId,CHANNEL.STATE,{t:MSG.PONG,at:msg.at},true);
      else if(msg.t===MSG.CMD)handleRemoteCommand(peerId,msg);
    },
    onPeerClose:(peerId,name)=>{
      if(netLeaving||netRestarting)return;
      removeRemote(peerId);
      netRoster.delete(peerId);
      if(name)toast(name+' left');
      netConnected=!!(net&&net.peers&&net.peers.size>0);
      if(inviteOpen)refreshInvite();
      updateNetStatus(true);
    },
    onOpen:()=>{
      netConnected=true;
      netEverOpen=true;
      netReconnectAttempts=0;
      netFatal=false;
      if(netReconnectTimer){clearTimeout(netReconnectTimer);netReconnectTimer=null;}
      hideNetLost();
      try{net.ping();}catch(_){}
      if(netWelcome)startClientPlay();
      else toast('Connected — waiting for host');
      updateNetStatus(true);
    },
    onMessage:(channel,msg)=>{
      if(!msg)return;
      if(msg.t===MSG.WELCOME){
        /* pressed Play before the host answered, and still standing there: step aside now.
           Only the first welcome of this page: a reconnect never moves anybody. */
        if(!netWelcome&&playStarted&&state==='play'&&!P.car&&!P.ride&&Math.hypot(P.x-NET_SPAWN.x,P.z-NET_SPAWN.z)<1.5){
          const at=readSpawn(msg.at);
          if(at){P.x=at.x;P.z=at.z;}
        }
        netWelcome=msg;
        /* A welcome proves the link works even if onOpen was superseded by a
         * late WebRTC close during the relay fallback. */
        netConnected=true;
        if(msg.dayT!=null){
          const v=Number(msg.dayT);
          if(Number.isFinite(v))dayT=((v%1)+1)%1;
        }
        applyRoster(msg.players,msg.host||cfg.peerId);
        netRoster.set(netSelfId,{id:netSelfId,name:netSelfName,host:netRole==='host'});
        hideNetLost();
        startClientPlay();
        if(inviteOpen)refreshInvite();
        updateNetStatus(true);
      }
      else if(msg.t===MSG.SNAP)applySnapshot(msg);
      else if(msg.t===MSG.EV){
        if(netRole==='client'&&NET_EVENTS[msg.type])NET_EVENTS[msg.type](msg);
        else if(msg.text)toast(msg.text);
      }
      else if(msg.t===MSG.PING)net.send(CHANNEL.STATE,{t:MSG.PONG,at:msg.at},true);
    },
    onPing:(rtt)=>{netPing=rtt;updateNetStatus();},
    onStall:()=>{if(netRole==='client')toast('Waiting for the host — keep its tab open');},
    onTransport:(mode,reason)=>{
      console.info('[net] transport',mode,reason);
      if(mode==='relay')toast('Direct connection blocked — using the relay');
    },
    onClose:(reason)=>{
      if(netRestarting||netLeaving)return;
      netConnected=false;
      netEverOpen=false;
      console.warn('[net] closed',reason);
      if(netRole==='client')scheduleReconnect();
    },
  };
}
function wireNetUnload(){
  if(netUnloadWired)return;
  netUnloadWired=true;
  const bye=()=>{
    if(!boot)return;
    /* A host leaving kills the room. A client keeps its session so a reload
       can re-register and reconnect through the rejoin route. */
    if(netRole==='host'){leaveRoom(boot);clearSession();}
    else markSessionRejoin();
  };
  window.addEventListener('beforeunload',bye);
  window.addEventListener('pagehide',e=>{if(!e.persisted)bye();});
  window.addEventListener('online',()=>{
    if(netRole==='client'&&!netConnected&&!netLeaving&&!netFatal){
      netReconnectAttempts=0;
      void reconnectClient();
    }
  });
  document.addEventListener('visibilitychange',()=>{
    if(document.hidden&&netRole==='host'&&boot)toast('Keep this tab open — the world runs here');
  });
}
function beginMultiplayer(cfg){
  netRole=cfg.role;
  netSelfId=cfg.peerId;
  netSelfName=cfg.name||'Player';
  netHostPeerId=cfg.hostPeerId||cfg.peerId;
  netRoster.clear();
  netRoster.set(netSelfId,{id:netSelfId,name:netSelfName,host:cfg.role==='host'});
  const run=async()=>{
    wireNetUnload();
    if(cfg.role==='client'&&cfg.rejoin){
      try{
        const re=await rejoinRoom(cfg);
        if(re&&re.seed)cfg.seed=re.seed;
        if(re&&re.token)cfg.token=re.token;
        cfg.rejoin=false;
        saveSession(cfg);
      }catch(err){
        console.warn('[net] rejoin failed',err);
        clearSession();
        toast('Room is no longer available — host a new one or join again');
        $('menu').hidden=false;
        return;
      }
    }
    let iceServers;
    try{iceServers=await getIceServers(cfg);}catch(_){iceServers=undefined;}
    try{await startNetSession(cfg,iceServers);}
    catch(err){
      console.warn('[net] start failed',err);
      toast('Multiplayer unavailable in this browser');
      $('menu').hidden=false;
      return;
    }
    if(cfg.role==='host'){
      beginPlay();
      toast('Room '+cfg.room+' — share the code');
      updateNetStatus(true);
    }
  };
  void run();
}

function startClientPlay(){
  if(playStarted)return;
  if(netWelcome&&netWelcome.checksum&&netWorldChecksum&&netWelcome.checksum!==netWorldChecksum){
    toast('World mismatch — ask the host to restart the room');
    try{net.stop();}catch(_){}
    clearSession();
    return;
  }
  const at=readSpawn(netWelcome&&netWelcome.at);
  if(at){P.x=at.x;P.z=at.z;}
  beginPlay();
}

const PVP_MAX_DMG=60;
function pvpHitRemote(actor,dmg,by,attackerId,isShoot){
  if(!actor||actor.dead||actor.hp<=0)return false;
  const d=clamp(Number(dmg)||1,1,PVP_MAX_DMG);
  const g=actor.morphG||actor.avatar;
  if(g)burst(actor.rx,actor.iy+1.1,actor.rz,0xe0453c,10);
  const vname=actor.name||'a player';
  const verb=isShoot?'shot':'punched';
  if(net&&netConnected&&actor.id){
    if(attackerId&&attackerId!==netSelfId)net.sendTo(attackerId,CHANNEL.CTRL,{t:MSG.EV,type:'hit',text:'You '+verb+' '+vname+' (-'+Math.round(d)+')'},true);
  }
  if(!attackerId)toast('You '+verb+' '+vname+' (-'+Math.round(d)+')');
  netHurt(actor,d,'pvp',{type:'damage',dmg:d,by,verb});
  if(actor.dead){
    const text=by+' eliminated '+vname;
    if(net&&netConnected)net.broadcast(CHANNEL.CTRL,{t:MSG.EV,type:'kill',text});
    toast(text);
  }
  return true;
}
function pvpHitHost(dmg,by,attackerId,isShoot){
  if(state==='dead'||P.hp<=0)return false;
  const d=clamp(Number(dmg)||1,1,PVP_MAX_DMG);
  const verb=isShoot?'shot':'punched';
  const hname=netSelfName||'the host';
  P.lastKiller=by;
  hurt(d,'pvp');
  const fl=$('flash');if(fl){fl.classList.add('on');setTimeout(()=>fl.classList.remove('on'),110);}
  toast(by+' '+verb+' you!');
  if(net&&netConnected&&attackerId)net.sendTo(attackerId,CHANNEL.CTRL,{t:MSG.EV,type:'hit',text:'You '+verb+' '+hname+' (-'+Math.round(d)+')'},true);
  if(P.hp<=0){
    const text=by+' eliminated '+hname;
    if(net&&netConnected)net.broadcast(CHANNEL.CTRL,{t:MSG.EV,type:'kill',text});
    toast(text);
  }
  return true;
}

/* ---------- guests as full players ----------
   A guest asks, the host decides. useGrab, punch and shoot run on a guest as in
   solo up to the point where the shared world would change; there netAsk sends a
   command instead. The host checks it (lib/net/actions.js), does it, and answers
   with an event on the reliable channel; the guest then runs the same function
   again under netGrant. Snapshots repeat who holds and rides what, so a lost
   agreement heals itself (netApplyClaims). */
const netLedger=new Map();   /* host: peer id -> hearts and gear; survives a reconnect */
const netFoes=[];            /* host: every player the animals can go for */
const netTomb=new Set();     /* guest: ids that are gone for good */
const netWildGone=new Set(); /* host: fish and birds nobody will see again */
function netLedgerOf(id){
  let L=netLedger.get(id);
  if(!L)netLedger.set(id,L={vit:createVitals(HEART_MAX),gear:createGear(GUN_DEFS)});
  return L;
}
function netSend(a,ev){if(net&&netRole==='host'){ev.t=MSG.EV;net.sendTo(a.id,CHANNEL.CTRL,ev);}}
/* tell every guest (but one) */
function netSay(ev,but){if(netRole==='host')for(const a of netRemotes.values())if(a.id!==but)netSend(a,ev);}
function netTell(a,text){netSend(a,{type:'toast',text});}
function netNo(a,c,i,why){netSend(a,{type:'no',c,i,why});}
/* is this something the host owns, or (insects) this device's own affair? */
function netShared(e){return !!(e&&e.id&&!e.insect&&(netKindOf(e)||e.fish||e.bird||e.fruit));}
/* guest: ask instead of doing. False when there is nobody to ask. */
function netAsk(type,e,intoBag){
  if(netRole!=='client'||netGrant||!netShared(e))return false;
  if(!sendCmd(type,intoBag?{target:e.id,bag:1}:{target:e.id}))toast('No connection to the host');
  return true;
}
function netGranted(fn){const was=netGrant;netGrant=true;try{return fn();}finally{netGrant=was;}}
/* guest: an entity this player carried or rode is the host's to move again */
function netLetGo(e){if(e&&e.nb){e.nb.reset();e.netIdle=false;}}

/* --- the players as the animals see them --- */
function netFoe(a){
  return {guest:a,x:a.x,z:a.z,gy:0,inCave:false,baseY:0,jy:0,hp:10,ride:null,car:null,holding:null,tornado:null,dead:false,inW:false,sw:0,bump:0,ok:false,mode:'play',noise:1,spd:0,toast:t=>netTell(a,t)};
}
function netRefreshFoe(a){
  const v=a.foe;
  v.x=a.x;v.z=a.z;v.gy=a.gy;v.inCave=a.inCave;v.baseY=a.baseY;v.jy=a.jy;v.hp=a.hp;v.dead=a.dead;v.sw=a.sw;
  v.ride=a.mountId?entitiesById.get(a.mountId)||null:null;v.car=a.carId;v.holding=a.holding;v.tornado=a.tornado;
  v.ok=!a.dead&&!!a.lastInput;
  v.heldBy=a.heldBy;
  v.spd=a.netSpeed||0;v.noise=v.ride?.8:v.spd>7.5?1.3:v.spd<2.6?.7:1;
  return v;
}
function netRefreshFoes(dt){
  netFoes.length=0;netFoes.push(P);
  for(const a of netRemotes.values()){
    const v=netRefreshFoe(a);
    v.bump-=dt;
    /* wading is measured here, not taken from the guest: crocodiles go by it */
    if((netSnapN&3)===0)v.inW=!v.ride&&!v.car&&netInWater(a.x,a.z);
    v.sw=v.inW?1:0;
    netFoes.push(v);
  }
}
/* the player this animal (or hunter) is concerned with; in solo always P */
function foeOf(e){
  if(netRole!=='host'||!netRemotes.size||!netFoes.length)return P;
  const p=e.g.position;
  return e.foe=nearestFoe(netFoes,p.x,p.z,e.foe)||P;
}

/* --- hearts, knocks, death --- */
function netHurt(a,n,why,ev){
  if(!a||a.dead)return;
  a.vit.hurt(n,a.gear.armor);
  netShowHurt(a,why,ev);
}
function netShowHurt(a,why,ev){
  a.hp=a.vit.hp;
  ev=ev||{type:'hurt'};ev.why=why;ev.hp=a.hp;ev.hn=a.vit.hn;
  netSend(a,ev);
  if(a.vit.dead)netGuestDied(a);
}
function netGuestDied(a){
  if(a.dead)return;
  a.dead=true;a.tornado=null;
  hostFree(a.id,'hit');netReleaseMount(a);netPutDown(a);netReleaseCar(a);
}
/* the host moves a guest through the air: let its reports follow */
function netFling(a,metres,sec,top){
  (a.mc||(a.mc=createMoveCheck())).push(metres,netNow(),sec*1000);
  a.airTop=top;a.airT=clock+sec;
}
/* bonk, maul, bite, chomp and venom for a guest: hearts here, the flight there */
function guestHit(v,k,fx,fz,dmg,bump,v0,jv,x){
  const a=v.guest;
  if(v.bump>0||a.dead||outOfReach(fx,fz,v))return;
  v.bump=bump;
  hostFree(a.id,'hit');netReleaseMount(a);netPutDown(a);
  netFling(a,knockReach(v0,jv)+2,jv/10+1.5,jv*jv/40+.4);
  netHurt(a,dmg,k==='chomp'?'croc':undefined,{type:'atk',k,x:netR2(fx),z:netR2(fz),d:dmg,p:x});
}
function netBuck(b){
  const a=netRemotes.get(b.netRider);
  b.ridden=false;b.state='rest';b.st=2;b.cd=6;
  if(!a){b.netRider=null;return;}
  netReleaseMount(a,true);
  b.g.position.y=0; /* inside climbing.under/over, like buckOff */
  netFling(a,knockReach(17,14)+6,3,5.4);
  burst(b.g.position.x,2,b.g.position.z,0xcdbb8a,16);
  netSend(a,{type:'buck',i:b.id});
}

/* --- players carrying players ---
   To the hands a friend is one more thing to lift: a "body" whose group holds the
   friend's avatar while it lies in somebody's arms. The host decides who holds
   whom (hostGrab, hostFree); players[].cb repeats it in every snapshot. The one
   who is carried goes where the carrier goes and can jump off at any time. */
const playerBodies=new Map();
function bodyOf(id){
  let b=playerBodies.get(id);
  if(!b){
    playerBodies.set(id,b={id:'player:'+id,player:id,person:true,kind:'player',heavy:.8,g:new THREE.Group(),aim:new THREE.Object3D(),held:false,holder:null});
    b.g.userData.noCull=true; /* hidden far away, it would stay hidden in the next pair of hands */
  }
  return b;
}
function thingOf(id){return typeof id==='string'&&id.startsWith('player:')?bodyOf(id.slice(7)):entitiesById.get(id);}
function bodyAvatar(b){return b.player===netSelfId?avatar:ensureRemoteAvatar(ensureRemote(b.player));}
function playerName(id){const a=netRemotes.get(id),r=netRoster.get(id);return id===netSelfId?netSelfName:a&&a.name||r&&r.name||'a player';}
function bodyName(b){return playerName(b.player);}
function bodyOn(b,by){
  const av=bodyAvatar(b),a=netRemotes.get(b.player);
  b.g.add(av);av.position.set(0,0,0);av.rotation.set(0,0,0);
  if(a){a.heldBy=by;av.visible=true;if(av.userData.tag)av.userData.tag.visible=by!==netSelfId;}
}
function bodyOff(b){
  const a=netRemotes.get(b.player),av=b.player===netSelfId?avatar:a&&a.avatar;
  b.held=false;detachHeld(b);
  if(!av)return;
  scene.add(av);av.rotation.set(0,av.rotation.y,0);shade(av,true);
  if(a){a.heldBy=null;if(av.userData.tag)av.userData.tag.visible=true;if(a.ib)a.ib.reset();}
}
function sayNoLift(why){toast(why==='slip'?'They just jumped off — give them a moment':why==='far'?'Move closer to lift them':'You cannot lift them right now');}
/* host: player `by` picks up player `id`. Returns why not, or '' */
function hostGrab(by,id){
  const c=by===netSelfId?P:netRemotes.get(by),t=id===netSelfId?P:netRemotes.get(id);
  if(!c||!t||c===t||(t===P&&state!=='play')||(c===P&&state!=='play'))return 'gone';
  const v=t===P?{dead:P.hp<=0,heldBy:P.heldBy,ride:P.ride,car:P.car||P.lift,tornado:P.tornado,morph:morphKind||(adminUnlocked&&adminFly),baseY:P.baseY,slipT:P.slipT}
    :{dead:t.dead||!t.lastInput,heldBy:t.heldBy,ride:t.mountId,car:t.carId,tornado:t.tornado,morph:t.morphKind,baseY:t.baseY,slipT:t.slipT};
  const no=refuseLift(v,clock)||(c.heldBy?'busy':c.baseY>.2?'far':'');
  if(no)return no;
  if(!inReach(c.x,c.z,t.x,t.z,REACH.lift)||Math.abs((c.gy||0)-(t.gy||0))>3)return 'far';
  /* whatever they carry themselves comes down first */
  if(t===P){if(P.holding)release();}else netPutDown(t);
  const b=bodyOf(id);
  if(c===P)netGranted(()=>lift(b));
  else{netSetHolder(b,by);netSend(c,{type:'got',i:b.id,k:'player'});}
  if(t===P)selfCaught(by);
  else{if(t.mc)t.mc.push(8,netNow(),2000);netSend(t,{type:'caught',by});}
  return '';
}
/* host: nobody carries player `id` any more. how: 'put' down in front of the
   carrier, 'slip' jumped off, 'hit' falls where it is */
function hostFree(id,how){
  const b=playerBodies.get(id),t=id===netSelfId?P:netRemotes.get(id),by=t&&t.heldBy;
  if(!b||!by)return;
  const c=by===netSelfId?P:netRemotes.get(by);
  if(P.holding===b){P.holding=null;hand.visible=false;detachHeld(b);bodyOff(b);if(how!=='put'&&state==='play')toast(playerName(id)+' jumped off');}
  else{netSetHolder(b,null);if(c)netSend(c,{type:'drop',i:b.id,slip:how==='put'?undefined:1});}
  const at={x:t.x,z:t.z,c:false};
  if(c){
    const f=fwdVec(c===P?ME:netRefreshFoe(c)),l=Math.hypot(f.x,f.z)||1;
    at.x=c.x;at.z=c.z;at.c=!!c.inCave;at.g=c.gy||0;
    /* in front of the carrier, as far as nothing is in the way: a thin wall must not be stepped over */
    if(how!=='hit')for(let k=.25;k<1.6;k+=.25){
      const q={x:c.x+f.x/l*k,z:c.z+f.z/l*k};
      if(!at.c&&climbing.near(q.x,q.z,5)&&Math.abs(climbing.heightAt(q.x,q.z)-at.g)>2)break;
      if(pushClimber(q,.4,true))break;
      /* a cave's walls are no solids: there must be floor here and half a metre on */
      if(at.c&&!(climbing.caveAt(q.x,q.z,at.g,true)&&climbing.caveAt(q.x+f.x/l*.5,q.z+f.z/l*.5,at.g,true)))break;
      at.x=q.x;at.z=q.z;
    }
  }
  t.slipT=clock+(how==='put'?.6:2.5);
  if(t===P){netSelfTp++;selfFreed(at,how);return;} /* it clears heldBy itself */
  t.heldBy=null;
  t.x=at.x;t.z=at.z;t.gy=c&&c.gy||0;t.inCave=at.c;t.jy=0;t.jv=0;t.baseY=0;t.y=t.gy;t.rx=t.x;t.rz=t.z;t.iy=t.y;
  if(t.mc){t.mc.place(t.x,t.z);t.mc.push(8,netNow(),2000);}
  if(t.ib)t.ib.reset();
  t.tpN++;t.freeT=netNow()+3000;
  netSend(t,{type:'freed',x:netR2(at.x),z:netR2(at.z),g:netR2(t.gy),c:at.c?1:undefined,how});
}
/* this player lies in somebody's arms */
function selfCaught(by){
  if(!netRemotes.has(by))return;
  if(P.holding)netGranted(release);
  if(P.car)exitCar(true); /* it got in while the host was still deciding */
  if(rod.cast)cancelCast();
  P.heldBy=by;P.heldT=clock;P.heldOdd=null;P.lift=null;P.jy=0;P.jv=0;P.kx=0;P.kz=0;P.fl=0;
  netSetHolder(bodyOf(netSelfId),by);
  feel.pickup();
  toast(playerName(by)+' picked you up! '+(document.body.classList.contains('touch')?'JUMP':'Space')+' to jump off');
}
function selfFreed(at,how){
  if(!P.heldBy)return;
  const by=P.heldBy,b=bodyOf(netSelfId);
  P.heldBy=null;P.heldOdd=null;
  netSetHolder(b,null);bodyOff(b);avatar.visible=false;
  if(at){P.x=at.x;P.z=at.z;}
  if(at&&at.g!=null){P.gy=at.g;P.inCave=!!at.c;}
  climbing.sync(P);P.topY=P.gy;P.jy=0;P.jv=0;P.kx=0;P.kz=0;P.baseY=0;P.floor=0;P.tower=-1;
  for(const k of [' ','f'])keys[k]=false;
  if(state==='play'&&how!=='hit')toast(how==='slip'?'You jumped off':playerName(by)+' put you down');
}
/* out of the arms at once, wherever this player is (a blow, death, a teleport) */
function breakFree(){
  if(!P.heldBy)return;
  if(netRole==='host')hostFree(netSelfId,'hit');
  else{sendCmd('slip');selfFreed(null,'hit');}
}
function slipAway(){
  if(!P.heldBy||clock-P.heldT<.5||clock-(P.slipAt||-9)<.4)return;
  P.slipAt=clock;
  if(netRole==='host')hostFree(netSelfId,'slip');
  else if(!sendCmd('slip'))selfFreed(null,'slip');
}
/* where the carrier is on this screen, every frame */
function followCarrier(){
  const c=netRemotes.get(P.heldBy);
  if(!c)return false;
  P.x=c.rx;P.z=c.rz;P.gy=c.iy;P.inCave=!!c.inCave;P.topY=P.gy;P.jy=0;P.jv=0;P.kx=0;P.kz=0;
  return true;
}
/* guest: who carries whom, as the host's snapshot has it. Our own arms and feet
   follow the events; when the two disagree for longer than a packet can be late,
   the host is right (as in netApplyClaims) */
function netApplyCarried(id,by){
  by=by||null;
  if(id===netSelfId){
    if((P.heldBy||null)===by){P.heldOdd=null;return;}
    if(P.heldOdd==null)P.heldOdd=clock;
    else if(clock-P.heldOdd>1.5){if(P.heldBy)selfFreed(null,'put');if(by)selfCaught(by);}
    return;
  }
  const b=by?bodyOf(id):playerBodies.get(id);
  if(!b)return;
  const mine=P.holding===b;
  if(mine!==(by===netSelfId)){
    if(b.oddT==null)b.oddT=clock;
    else if(clock-b.oddT>1.5){b.oddT=null;if(mine)netGranted(release);else sendCmd('drop',{target:b.id});}
    return;
  }
  b.oddT=null;
  if(!mine&&(b.holder||null)!==by)netSetHolder(b,by);
}

/* --- carrying --- */
function netSetHolder(e,id){
  if((e.holder||null)===id)return;
  const old=e.holder&&netRemotes.get(e.holder),a=id&&netRemotes.get(id);
  if(id&&!a)return; /* a player we have not met yet: the next snapshot asks again */
  if(old&&old.holding===e)old.holding=null;
  if(a){
    if(a.holding)netSetHolder(a.holding,null);
    a.holding=e;
    if(e.g.parent!==scene)scene.add(e.g);
    if(e.player)bodyOn(e,id);
    measureHeld(e);
  }else{
    if(e.player)bodyOff(e);
    else{e.g.position.y=e.gy||0;e.g.rotation.x=e.g.rotation.z=0;netLetGo(e);}
  }
  e.holder=id;e.held=!!id;
}
/* every frame: what a remote player carries is in its hands: on the palm, hugged,
   or overhead, where syncHeldView puts it for the local avatar. It stays a child
   of the scene, so everything that reads its position still can. */
const _heldAt=new THREE.Vector3();
function holdPoint(h,k,out){
  const b=h.viewBox,over=h.viewMode==='over',palm=h.viewMode==='palm';
  return out.set(palm?-.16:0,palm?.1+b.hy/k:over?playerBody.OVERHEAD+b.hy/k:Math.max(.1,.02+b.hy*.35/k),palm?.46:over?.06:.17+b.hz/k);
}
function netDrawHeld(a){
  const e=a.holding,av=a.avatar,sp=av&&av.userData.spine;
  if(!sp||!e.viewBox)return;
  sp.updateWorldMatrix(true,false);
  holdPoint(e,av.scale.x||1,_heldAt).applyMatrix4(sp.matrixWorld);
  const s=Math.sin(a.ry),c=Math.cos(a.ry),q=e.carryCtr;
  heldTurn(e,a.ry+HELD_YAW); /* as measureHeld turned it */
  e.g.position.set(_heldAt.x-c*q.x-s*q.z,_heldAt.y-q.y,_heldAt.z+s*q.x-c*q.z);
}
/* host: the carrier lets go (F, a knock, death, gone) */
function netPutDown(a){
  const e=a.holding;
  if(!e)return;
  if(e.player){hostFree(e.player,'put');return;}
  netSetHolder(e,null);
  const v=netRefreshFoe(a),was=toastFor;
  toastFor='mute';try{putDown(e,v);}finally{toastFor=was;}
  netSend(a,{type:'drop',i:e.id});
  netWildDrop(e,v,a.id);
}
/* guest: the carrier is gone before the host said where the thing went */
function netLoseHeld(a){
  const e=a.holding,wild=e.fish||e.bird,was=toastFor;
  netSetHolder(e,null);
  if(!wild)return;
  toastFor='mute';try{putDown(e,{x:a.x,z:a.z,gy:a.gy||0,inCave:!!a.inCave,guest:a});}finally{toastFor=was;}
}
/* a fish or bird swims or flies on by itself on every device: say from where */
function netWildDrop(e,v,by){
  if(netRole!=='host'||!(e.fish||e.bird)||!e.id)return;
  netSay({type:'wild',i:e.id,k:e.bird?'bird':'fish',kd:e.eel?'eel':undefined,x:netR2(v.x),z:netR2(v.z),r:netR3(v.guest?v.guest.yaw:yaw),g:netR2(v.gy),c:v.inCave?1:undefined},by);
}
function netWild(id,k,kd){
  let e=entitiesById.get(id);
  if(!e){
    if(k==='bird'){spawnBird();e=birds[birds.length-1];}
    else e=kd==='eel'?spawnEelAt(P.x,P.z):spawnFishAt(P.x,P.z);
    e.id=id;entitiesById.set(id,e);
  }
  /* culled here while it lived on elsewhere */
  const list=e.bird?birds:fishes;
  if(list.indexOf(e)<0){list.push(e);if(!e.g.parent)scene.add(e.g);}
  return e;
}
/* carried things are left out of the lists above; their record names the holder */
function netHeldRecord(e,id,x,z,px,pz,out){
  if(!e.id){if(!e.fish&&!e.bird)return;e.id='wild_'+(netSlotSeq++);entitiesById.set(e.id,e);}
  if(!netShared(e))return;
  const dx=x-px,dz=z-pz;
  if(dx*dx+dz*dz>NET_R2)return;
  const r=e.heldRec||(e.heldRec={i:'',k:'',kd:undefined,x:0,z:0,ho:''});
  if(r.ho!==id){r.ho=id;e.heldN=netSnapN;}
  /* the carrier's place is in players[]; this only has to be roughly right */
  r.i=e.id;r.k=e.fish?'fish':e.bird?'bird':netKindOf(e);r.kd=e.eel?'eel':e.kind;r.x=Math.round(x);r.z=Math.round(z);
  if(netSnapN-e.heldN>8&&(netSnapN&3))return;
  out.push(r);
}
function netGatherHeld(px,pz,out){
  const h=P.holding;
  if(h&&!h.player)netHeldRecord(h,netSelfId,P.x,P.z,px,pz,out);
  for(const a of netRemotes.values())if(a.holding&&!a.holding.player)netHeldRecord(a.holding,a.id,a.x,a.z,px,pz,out);
}
/* guest: who holds (e.ho) and who rides (e.rb) this, according to the host.
   True when the record holds nothing more for us. Our own hands and saddle change
   on the reliable events; if the two disagree for longer than any packet can be
   late, the host is right. */
function netApplyClaims(ent,e){
  const ho=e.ho||null,rb=e.rb||null,mine=ent===P.holding,riding=ent===P.ride;
  /* a snapshot can overtake the event that says why (got, mount, drop, buck...) */
  const odd=mine!==(ho===netSelfId)||(!ho&&riding!==(rb===netSelfId));
  let settle=false;
  if(!odd)ent.oddT=null;
  else if(ent.oddT==null)ent.oddT=clock;
  else if(clock-ent.oddT>1.5){settle=true;ent.oddT=null;}
  if(mine){if(settle)netGranted(release);return true;}
  if(settle&&!riding)sendCmd(ho?'drop':'dismount',{target:ent.id});
  if(ho===netSelfId)return true;
  if(ho!==(ent.holder||null))netSetHolder(ent,ho);
  if(ho)return true;
  ent.rb=rb===netSelfId?null:rb;
  if(settle&&riding)netGranted(dismountRide);
  return false;
}

/* --- riding --- */
/* rider and mount are one picture: same place, same heading, bottom on saddle */
function netSeat(a,m){
  if(!a||!m||!a.avatar)return;
  const q=m.g.position,av=a.morphG||a.avatar;
  if(netRole==='host'&&m.bull){a.rx=q.x;a.rz=q.z;a.ry=m.g.rotation.y;}
  else{q.x=a.rx;q.z=a.rz;}
  a.iy=q.y+(m.bull?1.85:m.kind==='camel'?1.05:.78); /* avatarStandY */
  av.position.set(a.rx,a.iy+(a.morphG?a.morphG.userData.morphOffsetY||0:0),a.rz);
  av.rotation.y=m.g.rotation.y;
  /* the pose sits on this animal, not on whichever stands nearest (poseAvatar) */
  const st=playerBody.state(a.avatar.userData);
  if(st){st.mount=m;st.probeT=clock;st.probeRide=true;}
  a.seatOf=m;
}

/* --- things that are eaten, killed or fed --- */
function netGone(e,eater){
  if(netRole!=='host'||!e||!e.id)return;
  if(e===P.ride)dismountRide();
  if(e.netRider){const a=netRemotes.get(e.netRider);if(a)netReleaseMount(a);}
  if(e.holder)netSetHolder(e,null);
  entitiesById.delete(e.id);
  if(e.fish||e.bird)netWildGone.add(e.id);
  netSay({type:'gone',i:e.id,to:eater&&eater.bird?eater.id:undefined});
}
function netForget(id){
  const e=entitiesById.get(id);
  netTomb.add(id);
  if(!e)return;
  if(e===P.holding){P.holding=null;hand.visible=false;detachHeld(e);}
  if(e===P.ride)netGranted(dismountRide);
  removeNetEntity(id);
}

/* --- tornadoes --- */
function suckGuests(T,dt){
  if(netRole!=='host')return;
  for(const a of netRemotes.values()){
    if(a.dead||a.heldBy||(a.tornado&&a.tornado!==T))continue; /* one in somebody's arms falls out first */
    const d=Math.hypot(a.x-T.x,a.z-T.z);
    if(!a.tornado){
      if(d>TORNADO_R||clock<a.tornadoCool||!a.lastInput||a.inCave)continue;
      netReleaseMount(a);netPutDown(a);netReleaseCar(a);
      a.tornado=T;a.twist=0;a.twistT=clock;
      /* the funnel is narrow at the bottom: the first step is a long one */
      netFling(a,TORNADO_R+4,2,T.killY+.5);
      netSend(a,{type:'twister',T:netTornadoRec(T)});
    }
    /* the same climb as suckPlayer. It starts when the guest's own does, or it would
       die by the length of the link below the top; nobody can decline it */
    a.airTop=T.killY+.5;a.airT=clock+4;
    if(!a.twist&&a.jy<.2&&clock-a.twistT<1)continue;
    a.twist=Math.min(T.killY,a.twist+dt*(5+(1-Math.min(d,TORNADO_R)/TORNADO_R)*12));
    if(a.twist>=T.killY-.001){a.vit.kill();netShowHurt(a,'tornado');}
  }
}
function dropGuests(T){
  if(netRole==='host')for(const a of netRemotes.values())if(a.tornado===T){a.tornado=null;a.tornadoCool=clock+4;}
}
function netTornadoRec(T){return {i:T.nid,x:netR2(T.x),z:netR2(T.z),vx:netR2(T.vx),vz:netR2(T.vz),a:netR2(T.age),l:netR2(T.life)};}
/* guest: the host's tornadoes; updateTornado draws and moves them in between */
function netTornadoes(list){
  if(!list&&!tornadoes.length)return;
  if(Array.isArray(list))for(const r of list){
    let T=tornadoes.find(T=>T.nid===r.i);
    if(!T){
      if(!(r.a<r.l))continue; /* one that is just breaking up */
      T=spawnTornadoAt(netNum(r.x,0),netNum(r.z,0));T.nid=r.i;
      toast('A tornado touches down!');
    }
    T.toldAt=clock;
    const dx=netNum(r.x,T.x)-T.x,dz=netNum(r.z,T.z)-T.z,k=Math.hypot(dx,dz)>20?1:.2;
    T.x+=dx*k;T.z+=dz*k;T.vx=netNum(r.vx,0);T.vz=netNum(r.vz,0);
    T.hold=T.vx||T.vz?0:1;
    if(Math.abs(T.age-r.a)>.4)T.age=r.a;
    T.life=r.l;
  }
  /* gone from the snapshots - but one that was built before the tornado may
     arrive after the event that announced it */
  for(const T of tornadoes)if(clock-(T.toldAt||0)>.6)T.age=Math.max(T.age,T.life);
}

/* --- guest: a shot. The rays are cast here, against what the player sees; the
   host looks up the gun, the ammunition, the range and the damage. --- */
function guestShot(d){
  const h=[];let bugs=0;
  for(let i=0;i<d.pellets;i++){
    const t=gunRay(d.range,d.spread),id=t&&t.a.id;
    bugs+=shootInsects();
    if(!id)continue;
    const row=h.find(o=>o[0]===id);
    if(row)row[1]++;else h.push([id,1]);
    const p=t.a.g.position;burst(p.x,p.y+(t.cy||1),p.z,0xcf4436,6);
    if(!t.player)feel.shotHit(t.a,p.x,p.y+(t.cy||1),p.z,false);
  }
  sendCmd('shoot',{w:guns.weapon,h});
  feel.shot(d.power,h.length>0||bugs>0,bugs>0);
  const c=$('cross');
  if(c){c.classList.add('on');setTimeout(()=>c.classList.remove('on'),90);}
}

/* --- guest: what the host says --- */
function netTakeHit(msg,fn){
  netHn=Number(msg.hn)||0;
  netHurtTo=netNum(msg.hp,P.hp);
  try{netGranted(fn);}finally{netHurtTo=null;}
}
const NET_ATTACKS={
  bonk:m=>bonk(m.x,m.z,m.p),maul:m=>maul(m.x,m.z),bite:m=>bite(m.x,m.z),
  chomp:m=>chomp(m.x,m.z),venom:m=>venom(m.x,m.z,m.p,m.d),
};
function redFlash(){const fl=$('flash');if(fl){fl.classList.add('on');setTimeout(()=>fl.classList.remove('on'),110);}}
const NET_EVENTS={
  atk(m){if(NET_ATTACKS[m.k])netTakeHit(m,()=>{P.bump=0;NET_ATTACKS[m.k](m);});},
  hurt(m){netTakeHit(m,()=>{if(m.why==='hunter')redFlash();hurt(0,m.why);});},
  damage(m){
    if(state==='dead'||P.hp<=0){netHn=Number(m.hn)||0;return;}
    P.lastKiller=m.by||'A player';
    netTakeHit(m,()=>hurt(0,'pvp'));
    redFlash();toast((m.by||'A player')+' '+(m.verb||'hit')+' you!');
  },
  alive(m){netHn=Number(m.hn)||0;P.hp=netNum(m.hp,P.hp);updateHearts();},
  /* after (re)connecting: hearts and gear as the host has them */
  sync(m){
    netHn=Number(m.hn)||0;P.hp=netNum(m.hp,P.hp);updateHearts();
    const g=m.gear||{};
    if(Array.isArray(g.g))GUN_DEFS.forEach((d,i)=>{const n=g.g[i];d.owned=n>=0;if(n>=0)d.ammo=n;});
    /* a reconnect must not put a sword back into hands that are empty or busy */
    const had=P.swords.size>0;
    if(Array.isArray(g.s))g.s.forEach(i=>{if(!had)giveSword(i,true);else if(SWORD_DEFS[i])P.swords.add(i);});
    const ar=ARMOR_DEFS.find(a=>a.red===g.a);if(ar)giveArmor(ar.id,true);
    if(g.r)giveRod(true);
    setBag(g.b);
    updateGearHud();
    if(Array.isArray(m.gone))m.gone.forEach(netForget);
  },
  no(m){
    if(m.c==='snack')snackAt=-9;
    if(m.c==='lift'&&String(m.i).startsWith('player:'))sayNoLift(m.why);
    else if(m.why==='gone')toast('Someone else got there first');
    else if(m.why==='far')toast('Too far away');
    else if(m.why==='heavy')toast('Too heavy to lift');
    else if(m.why==='full'&&(m.c==='eat'||m.c==='fruit')&&bagCount(bag)>=BAG_MAX)toast('Your bag is full');
  },
  got(m){
    const e=m.k==='fish'||m.k==='bird'?netWild(m.i,m.k,m.kd):thingOf(m.i);
    if(!e||state!=='play'||P.heldBy||P.holding||P.ride||P.car||P.tornado){sendCmd('drop',{target:m.i});return;}
    if(e.holder)netSetHolder(e,null);
    netGranted(()=>lift(e));
  },
  drop(m){const h=P.holding;if(h&&h.id===m.i){netGranted(release);if(m.slip)toast(bodyName(h)+' jumped off');}},
  caught(m){if(state!=='play'||P.heldBy){if(!P.heldBy)sendCmd('slip');return;}selfCaught(m.by);},
  freed(m){selfFreed(m,m.how);},
  mount(m){
    const e=entitiesById.get(m.i);
    if(!e||state!=='play'||P.holding||P.ride||P.car||P.tornado){sendCmd('dismount');return;}
    e.rb=null;
    netGranted(()=>mountRide(e));
  },
  off(m){const a=P.ride;if(a&&a.id===m.i)netGranted(dismountRide);},
  buck(m){const a=P.ride;if(a&&a.id===m.i)buckOff(a);},
  wild(m){
    const e=netWild(m.i,m.k,m.kd);
    if(e===P.holding)return;
    netSetHolder(e,null);
    toastFor='mute';try{putDown(e,{x:m.x,z:m.z,gy:netNum(m.g,0),inCave:!!m.c,guest:{yaw:m.r,pitch:0}});}finally{toastFor=null;}
  },
  gone(m){netForget(m.i);const b=m.to&&entitiesById.get(m.to);if(b)b.eat=1.6;},
  loot(m){burst(m.x,.9,m.z,0xffd76a,18);feel.chest(m.x,m.z);takePrize(m.p,m.x,m.z);},
  ate(m){if(m.bag)setBag(m.bag);const e=entitiesById.get(m.i);if(e){netGranted(()=>eatMeat(e,!!m.bag));if(e.nb){netDrop(netLive,e);e.nb=null;}}},
  fed(m){
    const e=entitiesById.get(m.i);
    if(e&&P.holding)netGranted(()=>feedHeld({a:e,type:e.bird?'bird':e.kind}));
  },
  fruit(m){
    const f=entitiesById.get(m.i);
    if(!f||!f.fruit)return;
    if(m.by===netSelfId){if(m.bag)setBag(m.bag);netGranted(()=>eatFruit(f,m.n,!!m.bag));NET_EVENTS.alive(m);}
    else pickFruit(f,m.n);
  },
  snack(m){snackAt=-9;setBag(m.bag);ateFromBag(m.k);NET_EVENTS.alive(m);},
  twister(m){
    netTornadoes(m.T?[m.T]:null);
    const T=m.T&&tornadoes.find(T=>T.nid===m.T.i);
    if(T)netGranted(()=>{P.tornadoCool=0;startPlayerTornado(T);});
  },
};

/* --- host: what a guest asks for --- */
/* on a mountain the cave below is close on the map and still out of reach */
function netNear(a,p,r){return inReach(a.x,a.z,p.x,p.z,r)&&(!climbing.near(a.x,a.z,5)||Math.abs(p.y-a.gy)<5);}
/* near enough to where the thing is - or, for a fish that swims a slightly
   different round on every device, to its stretch of water. A bird is somewhere
   else on every screen: whoever asks first has it. */
function netReach(a,e){
  const p=e.g.position;
  if(e.bird)return true;
  if(e.fish)return e.land?netNear(a,p,REACH.fish):e.L?inReach(a.x,a.z,e.L.x,e.L.z,e.L.r+4):inReach(a.x,a.z,e.cx,e.cz,(e.rr||1)+REACH.fish);
  return netNear(a,p,REACH.lift+(e.rad||0));
}
function netCastable(a){
  for(let i=0;i<16;i++)for(let r=0;r<=24;r+=3)if(waterSurfaceAt(a.x+Math.sin(i*TAU/16)*r,a.z+Math.cos(i*TAU/16)*r)!=null)return true;
  return false;
}
const NET_COMMANDS={
  use(a,e){
    if(!e.chest)return 'unknown';
    if(e.opened||e.held)return 'gone';
    if(!netNear(a,e.g.position,REACH.use))return 'far';
    openChest(e,a.foe);
    const text=a.name+' opened a chest';
    toast(text);netSay({type:'chest',text},a.id);
  },
  eat(a,e,msg){
    if(!e.meatItem)return 'unknown';
    if(e.held||meats.indexOf(e)<0)return 'gone';
    const p=e.g.position;
    if(!netNear(a,p,REACH.eat))return 'far';
    const packed=!!msg.bag;
    if(packed&&!bagAdd(a.gear.bag,foodKind(e)))return 'full';
    meats.splice(meats.indexOf(e),1);scene.remove(e.g);freeModel(e.g);
    burst(p.x,.7,p.z,0xffd08a,12);
    netSend(a,{type:'ate',i:e.id,bag:packed?a.gear.bag:undefined}); /* before "gone", or there is nothing left to eat */
    netGone(e);
  },
  fruit(a,e,msg){
    if(!e.fruit)return 'unknown';
    const n=e.nodes.findIndex(n=>n.ripe);
    if(n<0)return 'gone';
    if(!netNear(a,e.g.position,REACH.fruit))return 'far';
    const packed=!!msg.bag;
    if(packed&&!bagAdd(a.gear.bag,foodKind(e)))return 'full';
    pickFruit(e,n);
    if(!packed){a.vit.heal(foodOf(foodKind(e)).hp);a.hp=a.vit.hp;}
    netSay({type:'fruit',i:e.id,n},a.id);
    netSend(a,{type:'fruit',i:e.id,n,by:a.id,hp:a.hp,hn:a.vit.hn,bag:packed?a.gear.bag:undefined});
  },
  lift(a,e){
    if(!netShared(e)||e.car||e.fruit)return 'unknown';
    if(e.held||e.ridden||e.dead||e.tornadoed)return 'gone';
    if((e.chest||e.meatItem||e.cow||e.bull)&&!canLiftAll())return 'heavy';
    if(!netReach(a,e))return 'far';
    if(e.meal)hunterDropMeal(e);
    if(e.fish||e.bird)netWild(e.id,e.bird?'bird':'fish');
    e.knock=0;
    netSetHolder(e,a.id);
    netSend(a,{type:'got',i:e.id,k:e.fish?'fish':e.bird?'bird':netKindOf(e),kd:e.eel?'eel':undefined});
  },
  feed(a,e){
    const h=a.holding,food=heldFood(h),kind=e.bird?'bird':e.kind,p=e.g.position;
    if(!food||!FEED[kind]||FEED[kind].indexOf(food)<0||e.held)return 'unknown';
    if(!e.bird&&!netNear(a,p,REACH.feed))return 'far';
    netSetHolder(h,null);
    scene.remove(h.g);freeModel(h.g);netDrop(hoppers,h);netDrop(fishes,h);
    e.eat=e.bird?1.6:1.4;
    netSend(a,{type:'fed',i:e.id});
    netGone(h,e);
  },
  mount(a,e){
    const k=e.bull?'bull':e.pet&&(e.kind==='horse'||e.kind==='camel')?e.kind:'';
    if(!k)return 'unknown';
    if(e.ridden||e.held||e.dead||e.tornadoed)return 'gone';
    if(a.inCave||e.inCave||!netNear(a,e.g.position,REACH[k]))return 'far';
    a.mountId=e.id;a.ride=true;e.netRider=a.id;e.ridden=true;
    e.riderT=0;e.boltT=0;e.warned=false;e.rideSpd=0;e.hitP=[];
    if(e.bull){e.state='ride';e.st=0;}else{e.state='walk';e.st=999;}
    if(a.mc)a.mc.push(8,netNow(),2000);
    netSend(a,{type:'mount',i:e.id});
  },
};
function handleRemoteCommand(peerId,msg){
  if(!msg||typeof msg.type!=='string')return;
  const a=netRemotes.get(peerId),type=msg.type;
  if(!a||netRole!=='host')return;
  /* letting go is always allowed */
  if(type==='drop'){if(a.holding&&(!msg.target||msg.target===a.holding.id))netPutDown(a);return;}
  if(type==='slip'){hostFree(a.id,'slip');return;}
  if(type==='dismount'){netReleaseMount(a,true);return;}
  if(type==='park'){netPark(a,msg);return;}
  if(type==='respawn'){
    if(a.dead){a.vit.respawn();a.hp=a.vit.hp;a.dead=false;a.respawned=true;a.tornadoCool=clock+2;}
    netSend(a,{type:'alive',hp:a.hp,hn:a.vit.hn});
    return;
  }
  const why=refuse(type,netRefreshFoe(a)),now=netNow();
  if(why){netNo(a,type,msg.target,why);return;}
  if(type==='shoot'||type==='punch'){netStrike(a,msg,type==='shoot',now);return;}
  if(!a.gate.take(type,now)){netNo(a,type,msg.target,'often');return;}
  if(type==='catch'){
    if(!a.gear.rod||!netCastable(a)){netNo(a,type,undefined,'far');return;}
    const f=fwdVec(a.foe),fl=Math.hypot(f.x,f.z)||1;
    dropCaughtFish(a.x+f.x/fl*1.1,a.z+f.z/fl*1.1);
    return;
  }
  if(type==='snack'){
    if(!bagTake(a.gear.bag,msg.food)){netNo(a,type,undefined,'empty');return;}
    a.vit.heal(foodOf(msg.food).hp);a.hp=a.vit.hp;
    netSend(a,{type:'snack',k:msg.food,bag:a.gear.bag,hp:a.hp,hn:a.vit.hn});
    return;
  }
  if(type==='lift'&&typeof msg.target==='string'&&msg.target.startsWith('player:')){
    const bad=hostGrab(a.id,msg.target.slice(7));
    if(bad)netNo(a,type,msg.target,bad);
    return;
  }
  const e=typeof msg.target==='string'?entitiesById.get(msg.target):null;
  const no=!e||!e.g?'gone':NET_COMMANDS[type](a,e,msg);
  if(no)netNo(a,type,msg.target,no);
}
/* a guest's blow or shot: its weapon comes from the host's ledger */
function netStrike(a,msg,isShoot,now){
  let dmg,range=6.4,hits;
  if(isShoot){
    const d=gunFor(a.gear,msg.w,GUN_DEFS);
    if(!d){netNo(a,'shoot',undefined,'gun');return;}
    if(!a.gate.take('shoot',now,d.rate*1000,d.rate<.2?5:1.5))return;
    a.gear.ammo[msg.w]--;
    scare(a.x,a.z,60);
    dmg=d.dmg;range=d.range+6;hits=shotHits(msg.h,d.pellets);
  }else{
    if(!a.gate.take('punch',now))return;
    dmg=punchDamage(a.gear,msg.w,SWORD_DEFS);hits=shotHits([[msg.target,1]],1);
  }
  for(let i=0;i<hits.length;i++)netHit(a,hits[i][0],hits[i][1],dmg,range,isShoot);
}
function netHit(a,id,n,dmg,range,isShoot){
  /* other players, the host included */
  if(id===netSelfId||id==='host'){
    if(inReach(a.x,a.z,P.x,P.z,range,0))pvpHitHost(dmg*n,a.name,a.id,isShoot);
    return;
  }
  const victim=netRemotes.get(id);
  if(victim){
    if(victim!==a&&inReach(a.x,a.z,victim.x,victim.z,range,0))pvpHitRemote(victim,dmg*n,a.name,a.id,isShoot);
    return;
  }
  const e=entitiesById.get(id);
  if(!e||!e.g||e.held||e.dead||(!isShoot&&e.bull&&e.ridden))return;
  const kind=e.cow?'cow':e.bull?'bull':e.hopper?'hopper':e.pet||e.person?e.kind:'',p=e.g.position;
  if(!kind||!inReach(a.x,a.z,p.x,p.z,range,0)||(!isShoot&&!netNear(a,p,range)))return;
  e.hitX=a.x;e.hitZ=a.z; /* where the danger came from: see startled() */
  e.hp=(e.hp==null?EDIBLE_HP[kind]||(isShoot?3:2):e.hp)-dmg*n;
  burst(p.x,p.y+(isShoot?e.cy||1:1),p.z,isShoot?0xcf4436:0xefe8da,8);
  if(e.hp<=0){
    const was=toastFor;
    toastFor=a;
    try{if(e.person)killPerson(e,kind,undefined,a.foe);else if(isShoot)gunKill(e,kind);else killEdible(e,kind);}
    finally{toastFor=was;}
    const text=a.name+' killed a '+kind;
    toast(text);netSay({type:'kill',text},a.id);
    return;
  }
  const dx=p.x-a.x,dz=p.z-a.z,d=Math.hypot(dx,dz)||1,k=isShoot?.16*n:.3;
  p.x+=dx/d*k;p.z+=dz/d*k;
  const hunter=!isShoot&&e.person&&e.role==='hunter';
  if(hunter){provokeHunter(e,true);e.foe=a.foe;}
  netSend(a,{type:'hit',text:hunter?'The hunter turns on you!':'Hit the '+kind+' ('+Math.ceil(e.hp)+' left)'});
}

function pushOut(p,r,sw){if(solidGrid)return solidGrid.pushOut(p,r,sw,climbing.skip);let hit=false;for(let i=0;i<solids.length;i++){const s=solids[i];if(sw&&s.water||s.mount&&climbing.skip)continue;
  if(s.w&&s.d){
    const c=Math.cos(s.yaw),sn=Math.sin(s.yaw);
    const dx=p.x-s.x,dz=p.z-s.z;
    let lx=dx*c-dz*sn,lz=dx*sn+dz*c;
    const hx=s.w/2+r,hz=s.d/2+r;
    if(Math.abs(lx)<hx&&Math.abs(lz)<hz){
      const ox=hx-Math.abs(lx),oz=hz-Math.abs(lz);
      if(ox<oz)lx=lx>=0?hx:-hx;else lz=lz>=0?hz:-hz;
      p.x=s.x+lx*c+lz*sn;p.z=s.z-lx*sn+lz*c;hit=true;
    }
    continue;
  }
  const dx=p.x-s.x,dz=p.z-s.z,m=r+s.r,d2=dx*dx+dz*dz;if(d2<m*m){const d=Math.sqrt(d2)||.001;p.x=s.x+dx/d*m;p.z=s.z+dz/d*m;hit=true;}}return hit;}
/* players climb: the mountains' circles are for everybody else */
function pushClimber(p,r,sw){climbing.skip=true;const hit=pushOut(p,r,sw);climbing.skip=false;return hit;}
/* put something down in front of you: off the walls, on the slope or the cave's floor */
function layDown(e,r,sw,P=ME){if(r){climbing.skip=P.gy>.2||P.inCave;pushOut(e.g.position,r,sw);climbing.skip=false;}climbing.rest(e,.4,P.inCave);}
/* on a slope two things can be close on the map and far apart: out of arm's reach, or with rock between */
function apart(q){return climbing.near(P.x,P.z,5)&&Math.abs(q.y-P.gy)>3.4;}
function walled(q,d){
  if(!climbing.near(P.x,P.z,5))return false;
  if(Math.abs(q.y-P.gy)>3.4)return true;
  const y=P.gy+P.jy+1.4,l=Math.hypot(d,q.y+.8-y)||1;
  return climbing.rock(P.x,y,P.z,(q.x-P.x)/l,(q.y+.8-y)/l,(q.z-P.z)/l,l)<l-.7;
}
/* an animal at (x,z) that cannot get its teeth up to where you stand */
function outOfReach(x,z,P=ME){return climbing.near(P.x,P.z,6)&&Math.abs(climbing.groundAt(x,z,P.gy,P.inCave)-P.gy)>2.6;}
function pushFrom(p,r,list,ar){list.forEach(a=>{if(a.held||(p.gy>.3||a.gh)&&Math.abs(a.g.position.y-(p.gy||0))>2.5)return;const dx=p.x-a.g.position.x,dz=p.z-a.g.position.z,m=r+ar,d2=dx*dx+dz*dz;if(d2<m*m){const d=Math.sqrt(d2)||.001;p.x=a.g.position.x+dx/d*m;p.z=a.g.position.z+dz/d*m;}});}
function bound(p,R){const d=Math.hypot(p.x,p.z);if(d>R){p.x*=R/d;p.z*=R/d;return true;}return false;}
function boundDisc(p,B,R){const dx=p.x-B.x,dz=p.z-B.z,d=Math.hypot(dx,dz);if(d>R){p.x=B.x+dx/d*R;p.z=B.z+dz/d*R;return true;}return false;}
function biomeOfKind(kind){
  if(kind==='camel'||kind==='cobra')return DESERT;
  if(kind==='penguin'||kind==='snowbear')return SNOWZ;
  if(SAV_KINDS.indexOf(kind)>=0)return SAVAN;
  return null;
}
/* biome animals live out on their island, so clamp them to it, not the pasture */
function boundPet(p,kind,who){
  if(who&&who.adminRoam)return boundPlayer(p);
  const B=who&&who.biome?BIOME_BY_NAME[who.biome]:biomeOfKind(kind);
  return B?boundDisc(p,B,B.r-6):bound(p,52*S);
}
/* villagers of a biome city stay on their own island */
function boundPerson(p,c){
  if(c&&c.settled)return boundDisc(p,c.home,30); /* carried here: this is home now (releasePerson) */
  const B=c&&c.biome?BIOME_BY_NAME[c.biome]:null;
  return B?boundDisc(p,B,B.r-8):bound(p,52*S);
}
/* the player may roam the pasture plus the three ocean islands, and swim on
   into open water: the sea has no shelf or invisible wall at the beach */
function onIslandLand(x,z){
  return Math.hypot(x,z)<=ISLAND_R||
    Math.hypot(x-DESERT.x,z-DESERT.z)<=DESERT.r||
    Math.hypot(x-SAVAN.x,z-SAVAN.z)<=SAVAN.r||
    Math.hypot(x-SNOWZ.x,z-SNOWZ.z)<=SNOWZ.r;
}
const SEA_BOUND=3000;
function boundPlayer(p){
  if(onIslandLand(p.x,p.z))return false;
  const d=Math.hypot(p.x,p.z);
  if(d<=SEA_BOUND)return false;
  p.x*=SEA_BOUND/d;p.z*=SEA_BOUND/d;return true;
}
function freeSpot(minD,maxD,avoid){
  for(let i=0;i<60;i++){const a=rnd(0,TAU),d=rnd(minD,maxD),x=Math.cos(a)*d,z=Math.sin(a)*d;
    if(solids.some(s=>Math.hypot(s.x-x,s.z-z)<s.r+2.5))continue;
    if(SITES.some(s=>Math.hypot(s.x-x,s.z-z)<s.r*.6))continue;
    if(avoid&&Math.hypot(P.x-x,P.z-z)<avoid)continue;
    return {x,z};}
  return {x:rnd(-20,20),z:rnd(0,20)};
}
function biomeSpot(B,rMin,rMax,avoid){
  for(let i=0;i<50;i++){const a=rnd(0,TAU),d=rnd(rMin,rMax),x=B.x+Math.cos(a)*d,z=B.z+Math.sin(a)*d;
    if(solids.some(s=>Math.hypot(s.x-x,s.z-z)<s.r+1.8))continue;
    if(avoid&&Math.hypot(P.x-x,P.z-z)<avoid)continue;
    return {x,z};}
  return {x:B.x,z:B.z};
}
/* spawn around the player, never out in a far-away part of the world */
function nearSpot(minD,maxD,avoid,biome,anywhere){
  for(let i=0;i<70;i++){
    const a=rnd(0,TAU),d=rnd(minD,maxD),x=P.x+Math.cos(a)*d,z=P.z+Math.sin(a)*d;
    if(biome){if(biomeAt(x,z)!==biome)continue;}
    else if(!anywhere&&biomeAt(x,z))continue;
    if(biome){
      const B=BIOME_BY_NAME[biome];
      if(!B||Math.hypot(x-B.x,z-B.z)>B.r-8)continue;
    }else if(anywhere){
      const onLand=Math.hypot(x,z)<ISLAND_R-6||Math.hypot(x-DESERT.x,z-DESERT.z)<DESERT.r-6||
        Math.hypot(x-SAVAN.x,z-SAVAN.z)<SAVAN.r-6||Math.hypot(x-SNOWZ.x,z-SNOWZ.z)<SNOWZ.r-6;
      if(!onLand)continue;
    }else if(Math.hypot(x,z)>ISLAND_R-6)continue;
    if(solids.some(s=>Math.hypot(s.x-x,s.z-z)<s.r+2.5))continue;
    if(SITES.some(s=>Math.hypot(s.x-x,s.z-z)<s.r*.6))continue;
    if(avoid&&Math.hypot(P.x-x,P.z-z)<avoid)continue;
    return {x,z};
  }
  return {x:P.x+rnd(-8,8),z:P.z+rnd(-8,8)};
}
function nearBiomeSpot(B,rMin,rMax,avoid){
  for(let i=0;i<60;i++){
    const a=rnd(0,TAU),d=rnd(rMin,rMax),x=P.x+Math.cos(a)*d,z=P.z+Math.sin(a)*d;
    if(Math.hypot(x-B.x,z-B.z)>B.r-8)continue;
    if(solids.some(s=>Math.hypot(s.x-x,s.z-z)<s.r+2.2))continue;
    if(avoid&&Math.hypot(P.x-x,P.z-z)<avoid)continue;
    return {x,z};
  }
  return {x:B.x,z:B.z};
}
/* every speck lives in two pooled InstancedMesh draws (lib/fx/particles.js);
   `feel` is built in the audio section, once the shared synth exists */
let feel=null;
function burst(x,y,z,color,n){const gy=climbing.groundAt(x,z,P.inCave?0:1e3,P.inCave);if(y<gy)y+=gy;if(feel)feel.fx.burst(x,y,z,color,n);}

/* ---------- spawning ---------- */
function spawnCow(pos){
  const sp=pos||nearSpot(35,140,10);
  const g=buildCow();g.position.set(sp.x,0,sp.z);g.rotation.y=rnd(0,TAU);scene.add(g);
  const c={g,cow:true,ambient:true,rad:1.4,cy:1.3,heavy:.7,base:.9,held:false,state:'graze',st:rnd(1,5),dir:g.rotation.y,t:rnd(0,9)};
  cows.push(c);return registerEntity(c,'cow');
}
function spawnBull(edge,pos){
  const g=buildBull();g.userData.eyeMat=g.userData.eyeMat.clone();
  g.userData.head.children.forEach(ch=>{if(ch.userData&&ch.userData.eye)ch.material=g.userData.eyeMat;});
  const sp=pos||nearSpot(45,150,18);
  g.position.set(sp.x,0,sp.z);g.rotation.y=rnd(0,TAU);scene.add(g);
  const b={g,bull:true,ambient:true,rad:1.9,cy:2,heavy:.5,base:1,held:false,r:1.6,state:'wander',wt:rnd(0,2),dir:rnd(0,TAU),st:0,cd:rnd(4,8),cx:0,cz:1,hit:false,hitP:[],t:0,target:null,ridden:false,riderT:0,boltT:0,warned:false};
  bulls.push(b);return registerEntity(b,'bull');
}
function spawnHopper(pos){
  const sp=pos||nearSpot(25,120,5);
  const g=buildHopper();g.position.set(sp.x,0,sp.z);g.rotation.y=rnd(0,TAU);scene.add(g);
  const h={hopper:true,ambient:true,rub:0,ct:rnd(.3,4),g,state:'wait',wait:rnd(.2,2),t:0,dur:.45,sx:0,sz:0,ex:0,ez:0,held:false};
  hoppers.push(h);return registerEntity(h,'hopper');
}

/* ---------- hunting: punch an edible animal, eat the meat ---------- */
const meats=[];
/* ---------- wild fruit: apples, acorns and berries ---------- */
const FRUIT_DEFS={
  apple:     {name:'Apple',       col:0xd8342b, leaf:0x4f9a34, hunger:1.6, hp:1},
  blueberry: {name:'Blueberries', col:0x4a6ad8, leaf:0x4f8a34, hunger:1.0, hp:.5},
  strawberry:{name:'Strawberry',  col:0xe23a4a, leaf:0x3f8a2c, hunger:1.2, hp:1},
  blackberry:{name:'Blackberries',col:0x3a2a4a, leaf:0x3d6b2a, hunger:1.1, hp:1},
  berry:     {name:'Wild Berry',  col:0x9a3ac0, leaf:0x4a7a30, hunger:.8,  hp:.5},
  oak:       {name:'Acorn',       col:0x9a6b32, leaf:0x3f6b2f, hunger:.6,  hp:.5},
};
const FRUIT_REGROW=7;
const fruits=[];
const ANIMAL_HP={player:10,cow:3,sheep:3,chicken:2,bull:30,bear:50,snowbear:50,wolf:4,deer:4,camel:6,cobra:3,snake:2,crocodile:9,lizard:2,penguin:2,bunny:2,horse:5,cat:2,dog:2,hopper:1,human:3,villager:3,farmer:4,traveler:3,hunter:5,lion:14,tiger:16,elephant:34,zebra:7,meerkat:2,locust:1};
const MEAT_N={cow:2,bull:3,bear:3,snowbear:3,deer:2,camel:3,horse:2,wolf:1,cobra:1,snake:1,crocodile:3,lizard:0,penguin:1,bunny:1,sheep:1,chicken:1,cat:0,dog:0,hopper:0,lion:3,tiger:3,elephant:5,zebra:2,meerkat:0,locust:0};
const EDIBLE_HP=ANIMAL_HP;
/* Other players are valid targets in multiplayer. These lightweight wrappers
   give the animal targeting code the same shape without touching the remote
   actor state directly. */
function pvpTargets(){
  const out=[];
  if(netRole!=='host'&&netRole!=='client')return out;
  for(const a of netRemotes.values()){
    if(!a||a.dead||a.hp<=0||a.heldBy===netSelfId)continue;
    let g=a.morphG||a.avatar;
    if(!g)continue;
    if(a.heldBy){
      /* lying in somebody's arms: the middle of the body, a metre up from its feet */
      const b=bodyOf(a.id);g=b.aim;
      g.position.set(0,1,0).applyQuaternion(b.g.quaternion).add(b.g.position);
    }
    out.push({
      a:{g,hp:a.hp,id:a.id,kind:'player',player:true,name:a.name||'Player',remote:a},
      kind:'player',rad:a.heldBy?.8:.7,cy:a.heldBy?.01:1.05,player:true,remote:a,id:a.id,
    });
  }
  return out;
}
function edibleNear(){
  if(P.baseY>0.2)return null;
  const f=fwdVec(),ex=P.x,ez=P.z;
  let best=null,bd=.58;
  const bonus=P.sword?.8:0;
  const check=(a,r)=>{
    if(!a||a.held||a.dead)return;
    const p=a.g.position,dx=p.x-ex,dz=p.z-ez,d=Math.hypot(dx,dz);
    if(d>r||walled(p,d))return;
    const dot=(dx*f.x+dz*f.z)/(d||1);
    if(dot>bd){bd=dot;best=a;}
  };
  cows.forEach(c=>check(c,3.4+bonus));
  bulls.forEach(b=>{if(!b.ridden)check(b,3.8+bonus);});
  pets.forEach(c=>check(c,3.4+bonus+Math.min(.8,(c.rad||0)*.4)));
  hoppers.forEach(c=>check(c,2.6+bonus));
  persons.forEach(c=>check(c,3.5+bonus));
  pvpTargets().forEach(t=>check(t.a,3.4+bonus));
  return best;
}
function buildMeat(){
  const g=new THREE.Group();
  const meat=std(0xb8443a),fat=std(0xf1dcc0),bone=std(0xf6efdf);
  const m=box(.34,.15,.26,meat,0,.09,0);m.rotation.y=rnd(0,TAU);g.add(m);
  g.add(box(.36,.05,.1,fat,0,.16,0));
  g.add(box(.1,.1,.12,bone,0,.09,0));
  return shade(g);
}
function dropMeat(x,z,who=toastFor&&toastFor.foe||P){ /* who: in a cave, meat falls on the floor of whoever made it */
  const g=buildMeat();
  g.position.set(x,0,z);g.rotation.y=rnd(0,TAU);
  scene.add(g);
  const item={g,meatItem:true,rad:.35,cy:.12,held:false,t:rnd(0,6)};climbing.rest(item,.2,who.inCave);
  meats.push(item);return registerEntity(item,'meat');
}
/* ---------- fruit bushes and trees ---------- */
function buildFruitBush(kind){
  const d=FRUIT_DEFS[kind]||FRUIT_DEFS.berry;
  const g=new THREE.Group();
  const bark=std(0x6a4628),leaf=std(d.leaf),leaf2=std(new THREE.Color(d.leaf).multiplyScalar(.8).getHex());
  const nodes=[];
  const fruitMat=std(d.col);
  const addFruitNode=(x,y,z,oak)=>{
    const node=new THREE.Group();node.position.set(x,y,z);
    if(oak){
      const acorn=sph(.15,fruitMat,0,0,0,6);acorn.scale.y=1.3;node.add(acorn);
      const cap=cyl(.16,.17,.07,bark,0,.13,0,6);node.add(cap);
      node.add(box(.025,.06,.025,bark,0,.2,0));
    }else{
      const fruit=sph(.18,fruitMat,0,0,0,7);node.add(fruit);
      node.add(box(.035,.14,.035,bark,0,.2,0));
    }
    g.add(node);nodes.push(node);
  };
  if(kind==='apple'){
    /* a proper full-size apple tree: tall trunk and a broad layered crown */
    g.add(cyl(.3,.5,3.6,bark,0,1.8,0,8));
    [[0,4.6,0,1.9],[1.35,4.2,.3,1.35],[-1.3,4.35,-.25,1.3],[.15,5.65,.25,1.4],[-.5,5.15,-.9,1.15]]
      .forEach((c,i)=>g.add(sph(c[3],i%2?leaf2:leaf,c[0],c[1],c[2],8)));
    [[1.7,4.3,.3],[-1.7,4.5,-.2],[.3,4.7,1.8],[-.2,4.4,-1.9],
     [1.15,5.35,.9],[-1.2,5.5,-.85],[.5,3.6,1.1],[-.6,3.7,-1.2],
     [1.9,5.0,-.6],[-1.85,4.9,.7]].forEach(p=>addFruitNode(p[0],p[1],p[2],false));
  }else if(kind==='oak'){
    /* the new oak: a thicker, taller tree with acorns tucked in the crown */
    g.add(cyl(.48,.8,4.3,bark,0,2.15,0,9));
    const b1=cyl(.17,.32,2.2,bark,.8,4.6,.15,7);b1.rotation.z=-1.0;g.add(b1);
    const b2=cyl(.15,.28,2.0,bark,-.7,4.9,-.3,7);b2.rotation.z=.95;b2.rotation.x=.3;g.add(b2);
    [[0,5.9,0,2.25],[1.6,5.2,.3,1.55],[-1.55,5.35,-.3,1.5],[.4,7.25,.2,1.5],[-.8,6.45,-1.05,1.25],[1.0,6.5,.8,1.3]]
      .forEach((c,i)=>g.add(sph(c[3],i%2?leaf2:leaf,c[0],c[1],c[2],9)));
    [[1.9,5.2,.4],[-1.85,5.3,-.4],[.35,5.55,2.1],[-.4,5.2,-2.15],
     [1.35,6.5,1.0],[-1.4,6.6,-.9],[.6,4.4,1.3],[-.7,4.5,-1.4],
     [1.95,6.1,-.5],[-1.9,6.0,.6],[.2,7.9,.7],[-.5,7.6,-.8]].forEach(p=>addFruitNode(p[0],p[1],p[2],true));
  }else{
    const bush=sph(.62,leaf,0,.38,0,8);bush.scale.set(1.1,.72,1.1);g.add(bush);
    g.add(sph(.4,leaf2,.38,.28,.2,7));
    g.add(sph(.34,leaf2,-.34,.3,-.16,7));
    const n=7;
    for(let i=0;i<n;i++){
      const a=i/n*TAU,rr=.25+rand()*.38;
      const berry=sph(.075,fruitMat,Math.cos(a)*rr,.35+rand()*.4,Math.sin(a)*rr,6);
      g.add(berry);nodes.push(berry);
    }
  }
  g.userData={fruitNodes:nodes};
  shade(g);return g;
}
function spawnFruitBush(kind,x,z){
  const g=buildFruitBush(kind);
  g.position.set(x,0,z);g.rotation.y=rnd(0,TAU);scene.add(g);
  const nodes=(g.userData.fruitNodes||[]).map(obj=>({obj,ripe:true,regrow:0,grow:1}));
  const tree=kind==='apple'||kind==='oak';
  if(tree)solids.push({x,z,r:kind==='apple'?.9:1.15});
  const f={g,fruit:true,kind,tree,eaten:false,rad:tree?1.1:.55,cy:tree?2:.55,t:rnd(0,6),baseY:climbing.heightAt(x,z),nodes,ripe:nodes.length};
  fruits.push(f);return registerEntity(f,'fruit');
}
function fruitSpot(B,rMin,rMax,kind){
  const gap=kind==='apple'||kind==='oak'?5:3;
  for(let i=0;i<40;i++){
    const a=rnd(0,TAU),d=rnd(rMin,rMax),x=B.x+Math.cos(a)*d,z=B.z+Math.sin(a)*d;
    if(LAKES.some(L=>Math.hypot(x-L.x,z-L.z)<L.r+2))continue;
    if(riverAt(x,z))continue;
    if(solids.some(s=>Math.hypot(s.x-x,s.z-z)<s.r+2))continue;
    if(fruits.some(f=>Math.hypot(f.g.position.x-x,f.g.position.z-z)<gap))continue;
    if(chests.some(c=>Math.hypot(c.g.position.x-x,c.g.position.z-z)<3))continue;
    return {x,z};
  }
  return null;
}
function scatterFruits(){
  const kinds=['apple','oak','blueberry','strawberry','blackberry','berry'];
  const counts={apple:10,oak:8,blueberry:12,strawberry:12,blackberry:10,berry:12};
  kinds.forEach(kind=>{
    for(let i=0;i<counts[kind];i++){
      const sp=fruitSpot({x:0,z:0},10,52*S,kind);
      if(sp)spawnFruitBush(kind,sp.x,sp.z);
    }
  });
  /* a few berry patches follow the warmer islands */
  for(const B of [SAVAN,DESERT]){
    for(let i=0;i<6;i++){
      const sp=fruitSpot(B,8,B.r*.8,'berry');
      if(sp)spawnFruitBush(i%2?'berry':'strawberry',sp.x,sp.z);
    }
  }
}
function targetFruit(){
  if(P.baseY>0.2||P.holding||P.ride)return null;
  const f=fwdVec(),ex=P.x,ez=P.z;let best=null,bd=.45;
  fruits.forEach(a=>{
    if(!a.ripe)return;
    const p=a.g.position,dx=p.x-ex,dz=p.z-ez,d=Math.hypot(dx,dz);
    if(d>3.1||apart(p))return;
    const dot=(dx*f.x+dz*f.z)/(d||1);
    if(dot>bd){bd=dot;best=a;}
  });
  return best;
}
/* one fruit leaves the bush, on every screen the same one */
function pickFruit(f,n){
  const node=f.nodes&&f.nodes[n];
  if(!node)return false;
  if(node.ripe)f.ripe=Math.max(0,f.ripe-1);
  node.ripe=false;node.regrow=clock+FRUIT_REGROW;node.grow=0;node.obj.visible=false;
  burst(f.g.position.x,.65+node.obj.position.y*.35,f.g.position.z,(FRUIT_DEFS[f.kind]||FRUIT_DEFS.berry).col,10);
  return true;
}
/* ---------- food: eaten on the spot or carried in the bag (lib/hud/bag.js) ---------- */
const bag={};
let snackAt=-9; /* guest: when it asked the host for a bite */
const foodOf=k=>k==='meat'?{name:'Meat',hunger:3,hp:0}:k==='fish'?{name:'Fish',hunger:3,hp:0}:FRUIT_DEFS[k]||FRUIT_DEFS.berry;
const foodKind=e=>e.fruit?FRUIT_DEFS[e.kind]?e.kind:'berry':e.fishItem?'fish':'meat';
const hungerNow=()=>P.hunger==null?HUNGER_MAX:P.hunger;
/* nearly full, and nothing to heal with it: F puts it in the bag instead */
function foodToBag(e){return hungerNow()>HUNGER_MAX-1&&bagHasRoom(bag)&&!(foodOf(foodKind(e)).hp&&P.hp<HEART_MAX);}
function setBag(b){for(const k in bag)delete bag[k];Object.assign(bag,readBag(b));if(inventoryOpen)renderInventory();}
function bagged(k){toast(foodOf(k).name+' put in your bag ('+bagCount(bag)+'/'+BAG_MAX+')');if(inventoryOpen)renderInventory();}
function feedSelf(d){
  P.hunger=Math.min(HUNGER_MAX,hungerNow()+d.hunger);P.hungerWarn=false;
  if(d.hp)P.hp=Math.min(HEART_MAX,(P.hp||0)+d.hp);
  updateHunger();updateHearts();
}
/* C: whatever food is in front of you goes into the bag */
function stashFood(){
  if(state!=='play'||P.heldBy||P.car||P.ride||P.holding)return;
  const fr=targetFruit(),mt=fr?null:targetMeat();
  if(fr)eatFruit(fr,null,true);else if(mt)eatMeat(mt,true);else toast('No food here to put in your bag');
}
/* H, the food slot, or the inventory: eat out of the bag */
function eatFromBag(k){
  if(state!=='play'||P.tornado)return;
  const kind=k||bestFood(bag,HUNGER_MAX-hungerNow(),x=>foodOf(x).hunger);
  if(!kind||!bag[kind]){toast('Your bag has no food — press C at meat or fruit to pack some');return;}
  const d=foodOf(kind);
  if(hungerNow()>=HUNGER_MAX-.05&&!(d.hp&&P.hp<HEART_MAX)){toast('You are not hungry yet');return;}
  if(netRole==='client'){
    /* one bite at a time: the second would be wasted on a full stomach */
    if(clock-snackAt<1.5)return;
    if(sendCmd('snack',{food:kind}))snackAt=clock;else toast('No connection to the host');
    return;
  }
  if(bagTake(bag,kind))ateFromBag(kind);
}
function ateFromBag(kind){
  const d=foodOf(kind);feedSelf(d);feel.ate();
  toast('Ate '+d.name.toLowerCase()+' from your bag — hunger '+Math.round(P.hunger)+'/'+HUNGER_MAX);
  if(inventoryOpen)renderInventory();
}
function eatFruit(f,k,stash){
  if(!f||(!f.ripe&&k==null))return;
  const kind=foodKind(f),d=foodOf(kind);
  if(!netGrant){
    if(!stash)stash=foodToBag(f);
    else if(!bagHasRoom(bag)){toast('Your bag is full');return;}
  }
  if(netAsk('fruit',f,stash))return;
  const n=k==null?f.nodes?f.nodes.findIndex(n=>n.ripe):-1:k;
  if(!pickFruit(f,n))return;
  if(k==null)netSay({type:'fruit',i:f.id,n});
  if(stash){if(!netGrant)bagAdd(bag,kind);bagged(kind);return;}
  feedSelf(d);
  toast('Ate '+d.name.toLowerCase()+' — hunger +'+d.hunger.toFixed(1)+(d.hp>0?' and +'+d.hp+' heart':'')+'. More in '+FRUIT_REGROW+'s');
}
function updateFruits(t,dt){
  for(const f of fruits){
    if(!f.g)continue;
    f.g.rotation.z=Math.sin(t*1.4+f.t)*(f.tree?.006:.025);
    f.g.position.y=f.baseY+Math.abs(Math.sin(t*1.1+f.t))*(f.tree?.004:.015);
    for(const n of f.nodes||[]){
      if(!n.ripe){
        if(t>=n.regrow){
          n.ripe=true;f.ripe++;
          n.obj.visible=true;n.grow=0;
          burst(f.g.position.x,.65+n.obj.position.y*.35,f.g.position.z,(FRUIT_DEFS[f.kind]||FRUIT_DEFS.berry).col,4);
        }
      }else if(n.grow<1){
        n.grow=Math.min(1,n.grow+(dt||.016)*3.5);
        n.obj.scale.setScalar(.25+.75*n.grow);
      }
    }
  }
}

/* ---------- gear progression and HUD ---------- */
function updateGearHud(){
  const ap=$('armorPill'),an=$('armorN');
  if(ap){
    ap.hidden=!(P.armorRed>0);
    if(an)an.textContent=Math.round((P.armorRed||0)*100)+'%';
    ap.title=(P.armorName||'Traveler Clothes')+' — blocks '+Math.round((P.armorRed||0)*100)+'% of incoming damage';
  }
  updateAmmoHud();
}
function giveSword(i,silent){
  if(rod.equipped)stowRod(true);
  let idx=i;
  if(idx==null||idx<0||idx>=SWORD_DEFS.length){
    const pool=[];
    for(let k=0;k<SWORD_DEFS.length;k++)if(!P.swords.has(k))pool.push(k);
    idx=pool.length?pool[Math.floor(rand()*pool.length)]:P.swordIdx;
  }
  const d=SWORD_DEFS[idx];
  if(!d)return false;
  const isNew=!P.swords.has(idx);
  P.swords.add(idx);
  P.sword=true;P.swordIdx=idx;P.swordDmg=d.dmg;
  setSwordSkin(d);
  swordRoot.visible=true;
  updateGearHud();
  if(!silent)toast(isNew?'Chest: '+d.name+'! '+d.dmg+' damage — press Q to cycle swords':'Chest: '+d.name+' polish — already owned');
  return isNew;
}
function cycleSword(){
  if(!P.swords.size)return;
  if(rod.equipped){stowRod(true);drawSword();return;}
  /* a sheathed sword is drawn first; Q again goes to the next blade */
  if(guns.armed||!P.sword){drawSword();return;}
  const owned=Array.from(P.swords).sort((a,b)=>a-b);
  P.swordIdx=owned[(owned.indexOf(P.swordIdx)+1)%owned.length];
  drawSword();
}
function drawSword(){
  if(!P.swords.has(P.swordIdx))P.swordIdx=Math.min(...P.swords);
  const d=SWORD_DEFS[P.swordIdx];
  guns.armed=false;guns.flash=0;gunRoot.visible=false;
  P.sword=true;P.swordDmg=d.dmg;setSwordSkin(d);
  updateAmmoHud();updateGearHud();
  toast(d.name+' — '+d.dmg+' damage');
}
function giveArmor(id,silent){
  const d=typeof id==='string'?armorDef(id):null;
  if(!d)return false;
  if(d.red<=P.armorRed+.001){
    if(!silent)toast('Chest: '+d.name+' — your current armor is already stronger');
    return false;
  }
  P.armorName=d.name;P.armorRed=d.red;
  updateGearHud();
  if(!silent)toast('Chest: '+d.name+'! Damage blocked: '+Math.round(d.red*100)+'%');
  return true;
}
function killEdible(a,kind,quiet){
  const px=a.g.position.x,py=a.g.position.y,pz=a.g.position.z;
  burst(px,py+.8,pz,0xcf4436,20);
  burst(px,py+1.0,pz,0xf4efe6,10);
  feel.killed(kind,px,py+.9,pz);
  netGone(a);
  if(a.id)entitiesById.delete(a.id);
  scene.remove(a.g);
  let i=cows.indexOf(a);if(i>=0)cows.splice(i,1);
  i=pets.indexOf(a);if(i>=0)pets.splice(i,1);
  i=bulls.indexOf(a);if(i>=0)bulls.splice(i,1);
  i=hoppers.indexOf(a);if(i>=0)hoppers.splice(i,1);
  const n=MEAT_N[kind]==null?1:MEAT_N[kind];
  for(let k=0;k<n;k++)dropMeat(px+rnd(-.6,.6),pz+rnd(-.6,.6));
  if(!quiet)toast(kind==='hopper'?'You squashed the grasshopper!':kind==='chicken'?'You killed a chicken — it dropped meat!':kind==='bull'?'You felled the bull — meat on the ground!':'You killed a '+kind+' — meat on the ground!');
}
function killPerson(c,kind,fling,by=P){
  if(!c||c.dead)return;
  if(c.meal)hunterDropMeal(c);
  const p=c.g.position;
  c.dead=true;c.deadT=5;c.hp=0;
  if(fling!==false){
    c.knock=3.2;c.landed=false;c.y=0;
    const dx=p.x-by.x,dz=p.z-by.z,d=Math.hypot(dx,dz)||1;
    c.vx=dx/d*rnd(4,7);c.vz=dz/d*rnd(4,7);
    c.vy=rnd(16,22);c.sx=rnd(-8,8);c.sz=rnd(-8,8);
  }else{
    /* non-bull animals knock a human down where they stand; no flying */
    c.knock=1.1;c.landed=false;c.y=0;
    c.vx=0;c.vz=0;c.vy=0;c.sx=0;c.sz=0;
  }
  burst(p.x,.9,p.z,0xcf4436,16);
  burst(p.x,1.2,p.z,0xf4efe6,8);
}
function punch(){
  if(state!=='play'||P.heldBy||P.ride||P.car||P.holding)return;
  if(P.punchT>0)return;
  P.punchT=.32;
  feel.swing(!!P.sword);
  const a=edibleNear(),bug=insectNear();
  /* an animal in reach takes the blow, unless the crosshair is right on the insect */
  if(bug&&(!a||bug.aimed)){slayInsect(bug,P.sword?'sliced':'squashed');return;}
  if(!a)return;
  if(netRole==='client'){
    /* the look and sound of the blow are ours at once; what it did is the host's to say */
    const kind=a.player?'player':a.cow?'cow':a.bull?'bull':a.hopper?'hopper':a.kind,f=fwdVec(),fl=Math.hypot(f.x,f.z)||1,p=a.g.position;
    feel.struck(a.player?null:a,kind,p.x,p.y+(a.player?1.1:feel.bodyHeight(a)),p.z,a.player?0:f.x/fl,a.player?0:f.z/fl,false,!!P.sword);
    sendCmd('punch',{target:a.id,w:P.sword?P.swordIdx:-1});
    return;
  }
  if(a.player&&a.remote){feel.struck(null,'player',a.g.position.x,a.g.position.y+1.1,a.g.position.z,0,0,false,!!P.sword);pvpHitRemote(a.remote,P.sword?P.swordDmg:1,netSelfName||'You',null,false);return;}
  const kind=a.cow?'cow':a.bull?'bull':a.hopper?'hopper':a.kind;
  const dmg=adminOneShot?9999:P.sword?P.swordDmg:1;
  a.hp=(a.hp==null?EDIBLE_HP[kind]||2:a.hp)-dmg;
  const f=fwdVec(),fl=Math.hypot(f.x,f.z)||1,p=a.g.position;
  const hy=feel.bodyHeight(a);
  burst(p.x,p.y+hy,p.z,kind==='chicken'?0xf6f2e6:0xefe8da,8);
  feel.struck(a,kind,p.x,p.y+hy,p.z,f.x/fl,f.z/fl,a.hp<=0,!!P.sword);
  if(a.hp<=0){if(a.person)killPerson(a,kind);else killEdible(a,kind);return;}
  const hunter=a.person&&a.role==='hunter';
  p.x+=f.x/fl*.3;p.z+=f.z/fl*.3;
  if(hunter)provokeHunter(a,true);
  toast(hunter?(P.sword?'You slash the hunter — he turns on you!':'You punch the hunter — he turns on you!'):((P.sword?'You slash the ':'You punch the ')+kind+'! ('+a.hp+' more)'));
}
function targetMeat(){
  if(P.baseY>0.2)return null;
  const f=fwdVec(),ex=P.x,ez=P.z;
  let best=null,bd=.55;
  meats.forEach(m=>{
    if(m.held)return;
    const p=m.g.position,dx=p.x-ex,dz=p.z-ez,d=Math.hypot(dx,dz);
    if(d>2.8||apart(p))return;
    const dot=(dx*f.x+dz*f.z)/(d||1);
    if(dot>bd){bd=dot;best=m;}
  });
  return best;
}
function eatMeat(m,stash){
  if(!m)return;
  const kind=foodKind(m);
  if(!netGrant){
    if(!stash)stash=foodToBag(m);
    else if(!bagHasRoom(bag)){toast('Your bag is full');return;}
    if(!stash&&hungerNow()>=HUNGER_MAX){toast('You are not hungry, and your bag is full');return;}
  }
  if(netAsk('eat',m,stash))return;
  const i=meats.indexOf(m);if(i>=0)meats.splice(i,1);
  netGone(m);
  if(m.id)entitiesById.delete(m.id);
  const px=m.g.position.x,pz=m.g.position.z;
  scene.remove(m.g);
  if(stash){if(!netGrant)bagAdd(bag,kind);bagged(kind);return;}
  feedSelf(foodOf(kind));
  burst(px,.7,pz,0xffd08a,12);
  feel.ate();
  toast((m.fishItem?'You eat the fish':'You eat the meat')+' — hunger '+Math.round(P.hunger)+'/'+HUNGER_MAX);
}

/* ---------- loot chests ---------- */
const chests=[];
function buildChest(){
  const g=new THREE.Group();
  const wood=std(0x8a5a2b),wood2=std(0xa06c34),dark=std(0x5d3a1a),band=std(0x3c3f45),gold=std(0xc9a24a);
  g.add(box(1.06,.6,.72,wood,0,.3,0));
  g.add(box(1.1,.07,.76,dark,0,.035,0));
  for(const x of [-.4,.4])g.add(box(.075,.62,.76,band,x,.3,0));
  for(const x of [-.42,.42])for(const z of [-.25,.25])g.add(box(.12,.09,.12,dark,x,.045,z));
  g.add(box(.22,.2,.07,gold,0,.44,.38));
  const lid=pivot(g,0,.62,-.36);
  lid.add(box(1.1,.18,.78,wood2,0,.09,.39));
  for(const x of [-.4,.4])lid.add(box(.075,.2,.8,band,x,.09,.39));
  lid.add(box(.17,.14,.07,gold,0,0,.79));
  shade(g);
  const glow=new THREE.Mesh(new THREE.OctahedronGeometry(.15,0),new THREE.MeshBasicMaterial({color:0xffd75e,transparent:true,opacity:.92}));
  glow.position.y=1.32;glow.castShadow=false;g.add(glow);
  return {g,lid,glow};
}
function rollChestLoot(){
  const roll=rand();
  return roll<.16?'ammo':roll<.34?'food':roll<.46?'rod':roll<.62?'sword':roll<.80?'gun':roll<.90?'armor':roll<.965?'ak47':'biggame';
}
function spawnChest(x,z){
  const c=buildChest();
  c.g.position.set(x,0,z);c.g.rotation.y=rnd(0,TAU);
  scene.add(c.g);
  const ch={g:c.g,lid:c.lid,glow:c.glow,opened:false,loot:rollChestLoot(),chest:true,rad:.85,cy:.6,held:false};
  climbing.rest(ch,.5,P.inCave);chests.push(ch);return registerEntity(ch,'chest');
}
function spawnChestInFront(){
  const f=fwdVec(),fl=Math.hypot(f.x,f.z)||1;
  const x=P.x+f.x/fl*3.2,z=P.z+f.z/fl*3.2;
  const ch=spawnChest(x,z);
  ch.g.rotation.y=Math.atan2(P.x-x,P.z-z);
  burst(x,.9,z,0xffd76a,14);
  toast('A loot chest appears in front of you');
}
function villageChestSpot(h){
  for(let i=0;i<60;i++){
    const a=rnd(0,TAU),r=rnd(11,h.r*.82);
    const x=h.x+Math.cos(a)*r,z=h.z+Math.sin(a)*r;
    if(LAKES.some(L=>Math.hypot(x-L.x,z-L.z)<L.r+2))continue;
    if(riverAt(x,z))continue;
    if(solids.some(s=>Math.hypot(s.x-x,s.z-z)<s.r+2.4))continue;
    if(chests.some(c=>Math.hypot(c.g.position.x-x,c.g.position.z-z)<5))continue;
    return {x,z};
  }
  return null;
}
function scatterChests(){
  chests.forEach(c=>scene.remove(c.g));chests.length=0;
  chestRestockT=CHEST_RESTOCK;
  HOMES.filter(h=>h.role==='villager').forEach(h=>{
    for(let i=0;i<Math.min(3,h.count);i++){const sp=villageChestSpot(h);if(sp)spawnChest(sp.x,sp.z);}
  });
}
function targetChest(){
  if(P.baseY>0.2)return null;
  const f=fwdVec(),ex=P.x,ez=P.z;let best=null,bd=.5;
  chests.forEach(c=>{
    if(c.opened||c.held)return;
    const p=c.g.position,dx=p.x-ex,dz=p.z-ez,d=Math.hypot(dx,dz);
    if(d>3.6||walled(p,d))return;
    const dot=(dx*f.x+dz*f.z)/(d||1);
    if(dot>bd){bd=dot;best=c;}
  });
  return best;
}
function giveChestAmmo(){
  const owned=GUN_DEFS.filter(d=>d.owned);
  if(!owned.length){
    giveGun(0,true);
    toast('Chest: a pistol with a full mag!');
    return;
  }
  let loaded=0;
  owned.forEach(d=>{loaded+=Math.max(0,d.cap-d.ammo);d.ammo=d.cap;});
  updateAmmoHud();
  toast(loaded>0
    ?'Chest: ammo! '+owned.map(d=>d.name).join(', ')+' reloaded'
    :'Chest: ammo! Your guns are already full');
}
/* the chest's contents, for the player who opened it: the host itself or (who) a guest */
function openChest(c,who){
  if(!c||c.opened||netAsk('use',c))return;
  c.opened=true;
  const px=c.g.position.x,pz=c.g.position.z;
  burst(px,.9,pz,0xffd76a,18);
  feel.chest(px,pz);
  const prize=chestPrize(c.loot||rollChestLoot(),who?who.guest.gear:myGear(),PRIZE_DEFS,rand);
  if(prize.k==='food')for(let i=0;i<3;i++)dropMeat(px+rnd(-1.2,1.2),pz+rnd(-1.2,1.2),who||P);
  else if(prize.k==='fish')dropCaughtFish(px+rnd(-.8,.8),pz+rnd(-.8,.8));
  if(who){grantPrize(who.guest.gear,prize,PRIZE_DEFS);netSend(who.guest,{type:'loot',p:prize,x:netR2(px),z:netR2(pz)});}
  else takePrize(prize,px,pz);
}
const PRIZE_DEFS={get guns(){return GUN_DEFS;},get swords(){return SWORD_DEFS;},get armors(){return ARMOR_DEFS;}};
function myGear(){return {guns:GUN_DEFS.map(d=>d.owned),swords:Array.from(P.swords),armor:P.armorRed||0,rod:rod.owned};}
function takePrize(z,px,pz){
  const k=z.k;
  if(k==='food'){
    P.hunger=Math.min(HUNGER_MAX,(P.hunger==null?HUNGER_MAX:P.hunger)+1.5);updateHunger();
    toast('Chest: food! 3 meat dropped — press F to eat');
  }else if(k==='rod')giveRod();
  else if(k==='fish'){
    burst(px,1.1,pz,0xd8b06a,10);
    toast('Chest: a spare line and a fresh fish');
  }else if(k==='armor'){burst(px,1.15,pz,0xc9d8e8,14);giveArmor(z.id);}
  else if(k==='gun'&&!z.q){
    if(z.i===3)burst(px,1.2,pz,0xff8a5c,14);
    else if(z.i===4){burst(px,1.25,pz,0xffd76a,18);burst(px,1.05,pz,0xff8a5c,10);}
    giveGun(z.i);
  }else{
    if(!z.nb)burst(px,1.1,pz,k==='sword'||z.sw?0xd7e6ea:0xffd75e,12);
    if(k==='sword')giveSword(z.i);else giveChestAmmo();
    if(k==='sword'||z.sw)toast(guns.armed?'Holster your guns and press Q to pick a blade':'Press E to swing your new blade');
  }
}
/* Every 7 seconds the villagers reroll what sits inside the chests and re-close looted ones. */
const CHEST_RESTOCK=7;
let chestRestockT=CHEST_RESTOCK;
function restockChests(){
  let nearRestock=false;
  chests.forEach(c=>{
    if(c.held)return;
    c.loot=rollChestLoot();
    const p=c.g.position,d=Math.hypot(p.x-P.x,p.z-P.z);
    if(c.opened){
      c.opened=false;c.lid.rotation.x=0;c.glow.visible=true;
      if(d<16)nearRestock=true;
    }
    if(d<28)burst(p.x,.9,p.z,0xffd76a,5);
  });
  if(nearRestock)toast('A villager restocked the chest');
}
function updateChests(dt,t){
  chestRestockT-=dt;
  if(chestRestockT<=0){chestRestockT+=CHEST_RESTOCK;restockChests();}
  chests.forEach(c=>animateChest(c,dt,t));
}
function animateChest(c,dt,t){
    if(c.held||!awake(c))return;
    if(c.opened){c.glow.visible=false;c.lid.rotation.x+=(-1.95-c.lid.rotation.x)*Math.min(1,dt*5);}
    else{c.glow.visible=true;c.glow.rotation.y+=dt*2.2;c.glow.position.y=1.32+Math.sin(t*2+c.g.position.x*.3)*.09;}
}

/* ---------- armor ---------- */
const ARMOR_DEFS=[
  {id:'scrap',    name:'Scrap Armor',       red:.15},
  {id:'leather',  name:'Leather Armor',     red:.25},
  {id:'iron',     name:'Iron Armor',        red:.40},
  {id:'frost',    name:'Frostguard Armor',  red:.50},
  {id:'raoar',    name:"Raoar's Warden Plate",red:.62},
  {id:'sun',      name:'Sunforged Aegis',   red:.70},
  {id:'pni',      name:"Pni's Skyguard",    red:.78},
];
function armorDef(id){return ARMOR_DEFS.find(a=>a.id===id)||null;}

/* ---------- guns ---------- */
const GUN_DEFS=[
  {id:'pistol', name:'Pistol',  dmg:2, rate:.30, range:80,  spread:.004,  pellets:1, cap:12, ammo:12, power:.55, owned:false},
  {id:'shotgun',name:'Shotgun', dmg:4, rate:.80, range:36,  spread:.052,  pellets:7, cap:6,  ammo:6,  power:1, owned:false},
  {id:'rifle',  name:'Rifle',   dmg:5, rate:.14, range:150, spread:.0018, pellets:1, cap:24, ammo:24, power:.8, owned:false},
  {id:'ak47',   name:'AK-47',   dmg:4, rate:.055, range:130, spread:.006, pellets:1, cap:30, ammo:30, power:.86, owned:false, rare:true, auto:true},
  {id:'biggame',name:'Big Game Rifle',dmg:35,rate:1.15,range:220,spread:.0008,pellets:1,cap:2,ammo:2,power:1.5,owned:false,rare:true},
  {id:'frost',  name:'Frostbite Rifle',dmg:55,rate:.24,range:260,spread:.0012,pellets:1,cap:12,ammo:12,power:1.35,owned:false,rare:true},
  {id:'sandstorm',name:'Sandstorm LMG',dmg:20,rate:.062,range:180,spread:.009,pellets:1,cap:60,ammo:60,power:1.05,owned:false,rare:true,auto:true},
  {id:'rpg',    name:"Pni's Bane RPG",dmg:700,rate:2.3,range:300,spread:.002,pellets:1,cap:5,ammo:5,power:2.2,owned:false,rare:true,explosive:true},
];
const guns={armed:false,weapon:0,cool:0,recoil:0,flash:0,infAmmo:false};
const gunRoot=new THREE.Group();
gunRoot.position.set(.25,-.29,-.55);
gunRoot.scale.setScalar(.72);
gunRoot.rotation.y=-.18;
gunRoot.visible=false;
camera.add(gunRoot);
vm.attach({gun:gunRoot},GUN_DEFS.map(d=>d.id));
const gunModels=vm.gunModels,gunFlashes=vm.gunFlashes;
function updateAmmoHud(){
  const b=$('btnPunch');if(b)b.textContent=rod.equipped?(rod.cast?'REEL':'CAST'):guns.armed?'FIRE':'PUNCH';
  updateHotbar();
}
function grantGuns(silent){
  guns.armed=true;
  GUN_DEFS.forEach(d=>{d.owned=true;d.ammo=d.cap;});
  P.swords.clear();
  for(let i=0;i<SWORD_DEFS.length;i++)P.swords.add(i);
  giveSword(SWORD_DEFS.length-1,true);
  P.armorName='Pni\'s Skyguard';P.armorRed=.78;
  if(!GUN_DEFS[guns.weapon]||!GUN_DEFS[guns.weapon].owned)guns.weapon=0;
  guns.cool=0;guns.recoil=0;
  updateGearHud();
  if(!silent)toast('All weapons and armor equipped — V cycles guns, 1-8 select one, Q cycles swords, E or right-click fires');
}
function giveGun(i,silent){
  const d=GUN_DEFS[i];if(!d)return;
  if(rod.equipped)stowRod(true);
  const had=!!d.owned;
  d.owned=true;d.ammo=d.cap;
  if(!guns.armed||!had){guns.armed=true;guns.weapon=i;}
  guns.cool=0;guns.recoil=0;
  updateAmmoHud();
  if(!silent){
    if(!had)toast('You found '+(i===3?'an ':'a ')+d.name+'! Press '+(i+1)+' to equip it');
    else toast('You found '+d.name+' ammo!');
  }
}
function holsterGuns(){
  guns.armed=false;guns.flash=0;gunRoot.visible=false;
  updateAmmoHud();
  toast('Gun put away — press V or a number to draw again');
}
/* nothing in the hands at all: no gun, no sword, no rod. All of it stays owned. */
function emptyHands(){
  if(rod.equipped)stowRod(true);
  guns.armed=false;guns.flash=0;gunRoot.visible=false;P.sword=false;
  updateAmmoHud();updateGearHud();
  toast('Empty hands — press V to take your weapons out again');
}
function selectGun(i){
  if(i<0||i>=GUN_DEFS.length)return;
  if(!GUN_DEFS[i].owned){if(GUN_DEFS[i].rare)toast('You do not have the '+GUN_DEFS[i].name+' yet — find a chest!');return;}
  if(guns.armed&&guns.weapon===i&&!rod.equipped){holsterGuns();return;} /* its own number again puts it away */
  if(rod.equipped)stowRod(true);
  guns.armed=true;guns.weapon=i;guns.cool=Math.max(guns.cool,.12);
  updateAmmoHud();
  toast(GUN_DEFS[i].name+' ready');
}
/* V walks through everything you own: each gun, then the sword, then nothing */
function cycleGun(){
  const owned=[],swords=P.swords.size>0;
  GUN_DEFS.forEach((d,i)=>{if(d.owned)owned.push(i);});
  if(!owned.length&&!swords){toast('Find a weapon in a chest first');return;}
  const sword=P.sword&&!rod.equipped; /* behind the rod it is not in the hand */
  if(rod.equipped)stowRod(true);
  const next=guns.armed?owned[owned.indexOf(guns.weapon)+1]:sword?undefined:owned[0];
  if(next!=null){
    guns.armed=true;guns.weapon=next;guns.cool=Math.max(guns.cool,.12);
    updateAmmoHud();toast(GUN_DEFS[next].name+' ready');
  }else if(swords&&!sword)drawSword();
  else emptyHands();
}
const GUN_HP=ANIMAL_HP;
/* ---------- hitting insects ----------
   They live on every device by themselves (nothing about them is in a snapshot),
   so host and guest both decide their own hits here. One hit kills. */
const INSECT_LISTS=[()=>insects.bugs,()=>bees,()=>butterflies,()=>ants];
function eachInsect(fn){
  for(let k=0;k<INSECT_LISTS.length;k++){
    const l=INSECT_LISTS[k]();
    for(let i=l.length-1;i>=0;i--){const e=l[i];if(e&&e.insect&&!e.held&&!e.dead&&!e.hid&&e.g.parent)fn(e);}
  }
}
/* the one a punch or a slash would land on: under the crosshair, or right at your feet */
function insectNear(){
  const f=fwdVec(),fh=Math.hypot(f.x,f.z)||1,eye=thirdPerson?avatar.position.y+1.6:camera.position.y,far=3+(P.sword?.8:0);
  let best=null,bs=0,ba=0;
  eachInsect(e=>{
    const q=e.g.position,dx=q.x-P.x,dz=q.z-P.z,h=Math.hypot(dx,dz);
    if(h>far)return;
    const dy=q.y-eye;
    if(dy>1.6||dy<-3||walled(q,h))return;
    const d=Math.hypot(h,dy)||1,aim=(dx*f.x+dy*f.y+dz*f.z)/d,flat=h<.35?1:(dx*f.x+dz*f.z)/(h*fh);
    if(aim<.9&&(flat<.6||h>2.2))return;
    const score=(aim<0?0:aim)*2+flat+1-h/far;
    if(score>bs){bs=score;best=e;ba=aim;}
  });
  if(best)best.aimed=ba>.99; /* within 8 degrees of the crosshair */
  return best;
}
function slayInsect(e,verb){
  const p=e.g.position,f=fwdVec(),fl=Math.hypot(f.x,f.z)||1,name=insects.label(e);
  feel.struck(null,e.kind,p.x,p.y+.1,p.z,f.x/fl,f.z/fl,true,!!P.sword&&!guns.armed);
  insects.slay(e);
  toast('You '+verb+' the '+name+'!');
}
/* the last bullet's path (gunRay): every insect it passes close to dies */
const shotRay={on:false,ox:0,oy:0,oz:0,x:0,y:0,z:0,d:0};
function shootInsects(){
  const r=shotRay;let n=0;
  if(!r.on)return 0;
  eachInsect(e=>{
    const q=e.g.position,vx=q.x-r.ox,vy=q.y+.08-r.oy,vz=q.z-r.oz,along=vx*r.x+vy*r.y+vz*r.z;
    if(along<.4||along>r.d)return;
    if(Math.hypot(vx-r.x*along,vy-r.y*along,vz-r.z*along)>.32+along*.012)return;
    if(climbing.rock(r.ox,r.oy,r.oz,r.x,r.y,r.z,along)<along-.5)return;
    slayInsect(e,'shot');n++;
  });
  return n;
}
function gunTargets(){
  const list=[];
  cows.forEach(a=>{if(!a.held)list.push({a,kind:'cow',rad:1.6,cy:1.25});});
  bulls.forEach(a=>{if(!a.held)list.push({a,kind:'bull',rad:2,cy:1.5});});
  pets.forEach(a=>{if(!a.held)list.push({a,kind:a.kind,rad:Math.max(.6,a.rad||.7),cy:a.cy||.8});});
  hoppers.forEach(a=>{if(!a.held)list.push({a,kind:'hopper',rad:.45,cy:.15});});
  persons.forEach(a=>{if(!a.dead&&!a.held)list.push({a,kind:a.kind,rad:.55,cy:1.05});});
  pvpTargets().forEach(t=>list.push(t));
  return list;
}
function gunRay(range,spread){
  shotRay.on=false;
  if(P.baseY>0.2)return null;
  const f=fwdVec();
  const dir={x:f.x,y:f.y,z:f.z};
  if(spread>0){dir.x+=rnd(-spread,spread);dir.y+=rnd(-spread,spread);dir.z+=rnd(-spread,spread);}
  const dl=Math.hypot(dir.x,dir.y,dir.z)||1;dir.x/=dl;dir.y/=dl;dir.z/=dl;
  const ox=camera.position.x,oy=camera.position.y,oz=camera.position.z;
  shotRay.on=true;shotRay.ox=ox;shotRay.oy=oy;shotRay.oz=oz;shotRay.x=dir.x;shotRay.y=dir.y;shotRay.z=dir.z;shotRay.d=range;
  let best=null,bestD=range;
  gunTargets().forEach(t=>{
    const p=t.a.g.position;
    const vx=p.x-ox,vy=p.y+t.cy-oy,vz=p.z-oz;
    const along=vx*dir.x+vy*dir.y+vz*dir.z;
    if(along<1||along>bestD)return;
    const px=vx-dir.x*along,py=vy-dir.y*along,pz=vz-dir.z*along;
    if(Math.hypot(px,py,pz)>t.rad)return;
    bestD=along;best=t;
  });
  /* rock stops a bullet: only looked for when there is something to hit */
  if(best&&climbing.rock(ox,oy,oz,dir.x,dir.y,dir.z,bestD)<bestD-best.rad)return null;
  if(best)shotRay.d=bestD;
  return best;
}
const _mobV=new THREE.Vector3();
function updateMobBar(){
  const el=$('mobhp');if(!el)return;
  const t=gunRay(45,0);
  if(!t||t.a.held){el.hidden=true;return;}
  const p=t.a.g.position;
  camera.updateMatrixWorld();
  _mobV.set(p.x,Math.max(p.y+(t.cy||1)+t.rad*.85+.45,nameTagTop(p.x,p.z)),p.z).project(camera);
  if(_mobV.z>1||_mobV.z<-1){el.hidden=true;return;}
  const sx=clamp((_mobV.x*.5+.5)*100,4,96),sy=clamp((-_mobV.y*.5+.5)*100,6,96);
  el.hidden=false;
  el.style.left=sx+'%';el.style.top=sy+'%';
  const max=ANIMAL_HP[t.kind]||3;
  const hp=t.a.hp==null?max:t.a.hp;
  const r=clamp(hp/max,0,1);
  const fill=$('mobfill');
  fill.style.width=(r*100)+'%';
  fill.style.background=r>.6?'#4f9a34':r>.3?'#e0913a':'#d0432f';
  /* villagers, farmers and travelers get no floating name/number label */
  const line=$('mobName').parentElement;
  line.hidden=!!t.a.person;
  $('mobName').textContent=t.player?(t.a.name||'Player'):t.kind.charAt(0).toUpperCase()+t.kind.slice(1);
  $('mobHpN').textContent=Math.max(0,Math.ceil(hp))+'/'+max;
}
function gunKill(a,kind){  const p=a.g.position;
  if(a.player)return;
  if(a.person){killPerson(a,kind);return;}
  burst(p.x,p.y+(a.cy||1),p.z,0xcf4436,24);
  burst(p.x,p.y+(a.cy||1),p.z,0xf4efe6,10);
  netGone(a);
  scene.remove(a.g);
  let i=cows.indexOf(a);if(i>=0)cows.splice(i,1);
  i=pets.indexOf(a);if(i>=0)pets.splice(i,1);
  i=bulls.indexOf(a);if(i>=0)bulls.splice(i,1);
  i=hoppers.indexOf(a);if(i>=0)hoppers.splice(i,1);
  const meatN=MEAT_N[kind]==null?1:MEAT_N[kind];
  for(let k=0;k<meatN;k++)dropMeat(p.x+rnd(-.7,.7),p.z+rnd(-.7,.7));
  toast('You shot the '+kind+(meatN?' — meat on the ground!':'!'));
}
function gunSfx(power){feel.foley.gun(power);}
function shoot(){
  if(state!=='play'||P.heldBy||P.ride||P.car||P.holding)return;
  if(!guns.armed){punch();return;}
  if(guns.cool>0)return;
  const d=GUN_DEFS[guns.weapon];
  if(!guns.infAmmo&&d.ammo<=0){guns.cool=.35;return;}
  initAudio();
  guns.cool=d.rate;guns.recoil=1;guns.flash=.07;
  if(!guns.infAmmo){d.ammo--;updateAmmoHud();}
  gunSfx(d.power);
  if(netRole==='client'){guestShot(d);return;}
  let hitKind=null,killed=false;
  for(let i=0;i<d.pellets;i++){
    const hit=gunRay(d.range,d.spread);
    if(shootInsects())killed=true;
    if(!hit)continue;
    if(hit.player&&hit.remote){
      hitKind='player';
      if(pvpHitRemote(hit.remote,d.dmg,netSelfName||'You',null,true)&&hit.remote.hp<=0)killed=true;
      continue;
    }
    hitKind=hitKind||hit.kind;
    const a=hit.a;
    a.hp=(a.hp==null?GUN_HP[hit.kind]||3:a.hp)-(adminOneShot?9999:d.dmg);
    const p=a.g.position;
    burst(p.x,p.y+(hit.cy||1),p.z,0xcf4436,6);
    feel.shotHit(a,p.x,p.y+(hit.cy||1),p.z,a.hp<=0);
    if(a.hp<=0){gunKill(a,hit.kind);killed=true;break;}
    const f=fwdVec(),fl=Math.hypot(f.x,f.z)||1;
    p.x+=f.x/fl*.16;p.z+=f.z/fl*.16;
  }
  if(killed&&!hitKind)hitKind='insect';
  if(hitKind&&!killed&&hitKind!=='player')toast('Hit the '+hitKind+'!');
  feel.shot(d.power,!!hitKind,killed);
  const c=$('cross');
  if(c){c.classList.add('on');setTimeout(()=>c.classList.remove('on'),90);}
}


/* ---------- streaming wildlife ----------
   Only a small herd lives near the player at any time. Old animals are
   removed once they fall well behind, and fresh ones appear near the player
   (or in the biome you just walked into), so distant places stay empty until
   you actually go there. */
const AMBIENT_TARGET=18,AMBIENT_DESPAWN=260;
const ambientAnchor={x:0,z:6};
const AMBIENT_CAPS={cow:6,bull:2,sheep:3,chicken:3,bunny:2,deer:2,horse:2,cat:2,dog:2,
  hopper:6,camel:4,cobra:3,snake:2,penguin:4,snowbear:2,lion:2,tiger:1,elephant:1,zebra:3,meerkat:3,locust:4,wolf:2,bear:1};
function ambientKindCount(k){
  if(k==='cow')return cows.length;
  if(k==='bull')return bulls.length;
  if(k==='hopper')return hoppers.length;
  let n=0;for(const p of pets)if(p.kind===k)n++;return n;
}
function ambientCount(){let n=cows.length+bulls.length+hoppers.length;for(const p of pets)if(p.ambient)n++;return n;}
function ambientKind(){
  const b=biomeAt(P.x,P.z);
  let kinds;
  if(b==='desert')kinds=['camel','camel','cobra'];
  else if(b==='snow')kinds=['penguin','penguin','snowbear'];
  else if(b==='savanna')kinds=['zebra','zebra','meerkat','locust','lion','tiger','elephant'];
  else if(nearFarm(P.x,P.z,70))kinds=['cow','cow','chicken','chicken','hopper','sheep'];
  else kinds=['cow','cow','hopper','hopper','sheep','chicken','bunny','deer','horse','dog','cat'];
  if(!b&&nightFlag&&rand()<.18)kinds.push('wolf');
  if(!b&&nightFlag&&rand()<.10)kinds.push('bear');
  if(!b&&nearVillage(P.x,P.z,75)&&rand()<.14)kinds=['bull','cow','chicken'];
  const ok=kinds.filter(k=>ambientKindCount(k)<(AMBIENT_CAPS[k]||2));
  return ok.length?ok[Math.floor(rand()*ok.length)]:null;
}
function spawnAmbientAnimal(kind){
  if(!kind)return null;
  let a=null;
  if(kind==='cow'){spawnCow();a=cows[cows.length-1];}
  else if(kind==='bull'){spawnBull(false);a=bulls[bulls.length-1];}
  else if(kind==='hopper'){spawnHopper();a=hoppers[hoppers.length-1];}
  else{spawnPet(kind,biomeAt(P.x,P.z));a=pets[pets.length-1];}
  if(a)a.ambient=true;
  return a;
}
function topUpAmbient(){
  if(ambientCount()>=AMBIENT_TARGET)return null;
  return spawnAmbientAnimal(ambientKind());
}
function cullFarAmbient(){
  const px=P.x,pz=P.z,R2=AMBIENT_DESPAWN*AMBIENT_DESPAWN;
  const prune=list=>{
    for(let i=list.length-1;i>=0;i--){
      const a=list[i];
      if(!a||!a.ambient||a.held||a.ridden||a.adminSpawned||P.holding===a)continue;
      const q=a.g.position,dx=q.x-px,dz=q.z-pz;
      if(dx*dx+dz*dz>R2&&!netNearRemote(q.x,q.z,R2)){if(a.id)entitiesById.delete(a.id);scene.remove(a.g);freeModel(a.g);list.splice(i,1);}
    }
  };
  prune(cows);prune(bulls);prune(hoppers);prune(pets);
}
/* insects and birds are streamed too: a handful near the player, refreshed as you walk */
function cullFarSmall(){
  const px=P.x,pz=P.z;
  const prune=(list,R)=>{
    const R2=R*R;
    for(let i=list.length-1;i>=0;i--){
      const a=list[i];
      if(!a||a.held||a.adminSpawned||P.holding===a)continue;
      const q=a.g.position,dx=q.x-px,dz=q.z-pz;
      if(dx*dx+dz*dz>R2){scene.remove(a.g);freeModel(a.g);list.splice(i,1);}
    }
  };
  prune(bees,AMBIENT_DESPAWN);prune(birds,AMBIENT_DESPAWN);prune(ants,230);prune(butterflies,AMBIENT_DESPAWN);
  insects.cull();
}
/* remove every wild animal the player has left far behind; this runs on a
   short timer so far-away places empty out even before the next spawn tick */
function despawnFarWildlife(){
  cullFarAmbient();
  cullFarSmall();
}
function topUpSmall(){
  cullFarSmall();
  /* while the world is being generated the old seeded spawns run unchanged;
     once it is live the insect module places everything by habitat and hour */
  const boot=!insects.live;
  if(boot&&bees.length<5&&biomeAt(P.x,P.z)!=='snow')spawnBee();
  if(boot&&butterflies.length<5&&biomeAt(P.x,P.z)!=='snow')spawnButterfly();
  if(birds.length<6)spawnBird();
  if(boot){
    const hs=HILLS.concat(SAV_HILLS);
    for(let i=0;i<hs.length;i++){
      const h=hs[i];
      if(Math.hypot(h.x-P.x,h.z-P.z)>110)continue;
      let n=0;for(const a of ants)if(a.hill===h)n++;
      while(n<4){spawnAntOn(h);n++;}
    }
  }else insects.topUp();
  topUpLizards();
}
/* Building an animal costs a frame's worth of work on a slow machine, and a
   fresh area used to get seven of them in one frame. Requests are queued and
   the loop builds at most one every AMBIENT_GAP frames. */
const AMBIENT_GAP=3;
let ambientDue=0,ambientWait=0;
const spawnCost={n:0,sum:0,max:0};
function spawnRandomAnimal(){
  despawnFarWildlife();
  if(Math.hypot(P.x-ambientAnchor.x,P.z-ambientAnchor.z)>70){
    ambientAnchor.x=P.x;ambientAnchor.z=P.z;
    ambientDue+=6;
  }
  ambientDue=Math.min(ambientDue+1,8);
  if(PERF_OFF.spawn){while(ambientDue>0){ambientDue--;topUpAmbient();}}
}
function drainAmbientSpawns(){
  if(ambientDue<=0)return;
  if(state!=='play'||netRole==='client'){ambientDue=0;return;}
  if(--ambientWait>0)return;
  ambientWait=AMBIENT_GAP;ambientDue--;
  const t0=performance.now();
  /* nothing left to add here (herd is full, or every kind is at its cap) */
  if(P.ocean||!topUpAmbient())ambientDue=0;
  const ms=performance.now()-t0;spawnCost.n++;spawnCost.sum+=ms;if(ms>spawnCost.max)spawnCost.max=ms;
}

/* ---------- humans wander in from the wild too ---------- */
const WILD_HUMAN_CAP=12;
function wildHumanCount(){let n=0;for(const p of persons)if(p.wild&&!p.dead)n++;return n;}
function spawnRandomHuman(){
  let sp=nearSpot(45,130,16,null,true);
  for(let i=0;i<8;i++){
    if(!LAKES.some(L=>Math.hypot(sp.x-L.x,sp.z-L.z)<L.r+3)&&!riverAt(sp.x,sp.z))break;
    sp=nearSpot(45,130,16,null,true);
  }
  const home={x:sp.x,z:sp.z,r:rnd(26,52),role:rand()<.2?'hunter':'villager',wild:true};
  spawnPerson(home);
  return persons[persons.length-1];
}

/* ---------- overcrowded herds thin themselves out ---------- */
const ANIMAL_SOFT_CAP=70;
function dieOff(a){
  const p=a.g.position;
  burst(p.x,.5,p.z,0xcdbb8a,7);
  netGone(a);
  if(a.id)entitiesById.delete(a.id);
  scene.remove(a.g);freeModel(a.g);
  let i=cows.indexOf(a);if(i>=0)cows.splice(i,1);
  i=hoppers.indexOf(a);if(i>=0)hoppers.splice(i,1);
  i=pets.indexOf(a);if(i>=0)pets.splice(i,1);
  i=bulls.indexOf(a);if(i>=0)bulls.splice(i,1);
}
function overpopulationCull(){
  despawnFarWildlife();
  const total=cows.length+bulls.length+hoppers.length+pets.length;
  if(total<=ANIMAL_SOFT_CAP)return 0;
  const want=Math.min(12,Math.max(2,Math.round((total-ANIMAL_SOFT_CAP)*.4)));
  const pool=[];
  const add=a=>{if(a&&a.ambient&&!a.held&&!a.ridden&&!a.dead&&!a.adminSpawned)pool.push(a);};
  cows.forEach(add);hoppers.forEach(add);
  pets.forEach(a=>add(a));
  let src=pool.filter(a=>Math.hypot(a.g.position.x-P.x,a.g.position.z-P.z)>18);
  if(src.length<3)src=pool;
  let killed=0;
  for(let i=0;i<want&&src.length;i++){dieOff(src.splice(Math.floor(rand()*src.length),1)[0]);killed++;}
  return killed;
}

function clearWorld() {
  entitiesById.clear();nextEntityId=1;
  insects.clear();
  pets.forEach(c=>scene.remove(c.g));pets.length=0;bees.forEach(b=>scene.remove(b.g));bees.length=0;
  butterflies.forEach(b=>scene.remove(b.g));butterflies.length=0;
  birds.forEach(b=>scene.remove(b.g));birds.length=0;ants.forEach(a=>scene.remove(a.g));ants.length=0;props.forEach(o=>scene.remove(o.g));props.length=0;persons.forEach(c=>scene.remove(c.g));persons.length=0;
  seaFishes.forEach(a=>scene.remove(a.g));seaFishes.length=0;
  seaEels.forEach(a=>scene.remove(a.g));seaEels.length=0;
  sharks.forEach(a=>scene.remove(a.g));sharks.length=0;
  whales.forEach(a=>scene.remove(a.g));whales.length=0;
  crabs.forEach(a=>scene.remove(a.g));crabs.length=0;
  starfish.forEach(a=>scene.remove(a));starfish.length=0;
  frogs.forEach(a=>scene.remove(a.g));frogs.length=0;
  lilyPads.forEach(a=>scene.remove(a));lilyPads.length=0;
  cows.forEach(c=>scene.remove(c.g));bulls.forEach(b=>scene.remove(b.g));hoppers.forEach(h=>scene.remove(h.g));if(feel)feel.clear();
  meats.forEach(m=>scene.remove(m.g));meats.length=0;
  fruits.forEach(f=>scene.remove(f.g));fruits.length=0;
  chests.forEach(c=>scene.remove(c.g));chests.length=0;
  CARS.forEach(c=>{c.driver=false;c.speed=0;scene.remove(c.g);});CARS.length=0;
  if(tornadoes.length){tornadoes.slice().forEach(removeTornado);setTornadoBtn(false);}
  stormActive=false;stormLeft=0;stormLen=0;stormGap=STORM_FIRST;stormIntensity=0;stormSpawned=0;stormHasTornado=false;stormFlash=0;lightningT=6;
  clearLightningBolt();rain.visible=false;
  swordRoot.visible=false;
  if(P.holding){detachHeld(P.holding);if(P.holding.player)bodyOff(P.holding);P.holding=null;hand.visible=false;}
  setBag(null);
  if(P.heldBy)bodyOff(bodyOf(netSelfId));
  playerBodies.clear();
  cows=[];bulls=[];hoppers=[];
  ambientAnchor.x=0;ambientAnchor.z=6;
  found.clear();updateFound();updateHearts();updateHunger();
  Object.assign(P,{heldBy:null,slipT:0,x:0,z:6,kx:0,kz:0,walkT:0,holding:null,ride:null,car:null,bump:0,sw:0,seaY:0,ocean:false,inW:false,jy:0,jv:0,fl:0,hp:10,hunger:10,punchT:0,starve:0,hungerWarn:false,sword:false,swordIdx:0,swordDmg:6,swords:new Set(),baseY:0,gy:0,inCave:false,topY:0,sliding:false,sx:0,sz:0,floor:0,tower:-1,lift:null,
    armorName:'Traveler Clothes',armorRed:0});
  TOWERS.length=0;
  yaw=0;pitch=-.08;
}

function initWorldAsync(callback) {
  clearWorld();
  $('loadingMenu').hidden = false;
  
  const steps = [
    () => { buildWorldGeometry(); buildWater(); buildBiomeProps(); spawnSeaLife(); scatterStarfish(); },
    () => { buildMountains(); buildBuildings(); buildHills(); spawnFishes(); spawnCrabs(); spawnFrogs(); buildFlowers(); },
    () => { 
      /* a small starting herd right around the player, not a packed island */
      for(let i=0;i<3;i++)spawnCow();
      spawnBull(false);
      for(let i=0;i<4;i++)spawnHopper();
      spawnPet('horse');spawnPet('sheep');spawnPet('chicken');spawnPet('chicken');
      spawnPet('dog');spawnPet('cat');spawnPet('bunny');spawnPet('deer');
    },
    () => {
      for(let i=0;i<5;i++)spawnBee();
      for(let i=0;i<4;i++)spawnButterfly();
      for(let i=0;i<6;i++)spawnBird();
      topUpSmall();
      ['bale','rock','barrel'].forEach(k=>{for(let i=0;i<2;i++)spawnProp(k,true);for(let i=0;i<2;i++)spawnProp(k,false);});
      HOMES.forEach(h=>{for(let i=0;i<Math.min(2,h.count);i++)spawnPerson(h);});
      HOMES.filter(h=>h.role==='villager').forEach((h,i)=>{if(i%3===0)spawnPerson(Object.assign({},h,{role:'hunter'}));});
      for(let i=0;i<2;i++)spawnPerson({x:15*K,z:25*K,r:80,role:'traveler'});
      spawnPerson({x:24*K,z:34*K,r:80,role:'hunter'});
      for(let i=0;i<Math.round(rnd(6,9));i++)spawnRandomHuman();
      scatterChests();
      scatterFruits();
      /* last of all: the insects move in, without touching the seeded stream */
      insects.begin();
    }
  ];

  let currentStep = 0;
  function nextStep() {
    if(currentStep < steps.length) {
      steps[currentStep]();
      currentStep++;
      /* a timer, not rAF: loading still finishes when the tab is in the background */
      setTimeout(nextStep,0);
    } else {
      $('loadingMenu').hidden = true;
      if (callback) callback();
    }
  }
  setTimeout(nextStep,0);
}

/* ---------- actions ---------- */
function fwdVec(who){
  const w=who&&who.guest,yw=w?w.yaw:yaw,pt=w?w.pitch||0:pitch,cp=Math.cos(pt);
  return {x:-Math.sin(yw)*cp,y:Math.sin(pt),z:-Math.cos(yw)*cp};
}
/* the liftable thing nearest the crosshair. Every list is scanned in place:
   this runs each frame, so it must not build a combined array */
let liftBest=null,liftBd=0;
function liftScan(list,f,ex,ey,ez){
  for(let i=0;i<list.length;i++){
    const h=list[i];
    if(h.held||h.dead||h.hid||h.ridden)continue;
    /* every creature can be carried. The big animals are slower to haul and
       hang further from the camera, but they are never blocked outright. */
    const p=h.g.position;
    const dx=p.x-ex,dy=p.y+(h.cy||(h.pet?.3:.12))-ey,dz=p.z-ez,d=Math.hypot(dx,dy,dz);
    if(h.rad){
      const proj=dx*f.x+dy*f.y+dz*f.z;if(proj<=0)continue;
      const perp=Math.sqrt(Math.max(0,d*d-proj*proj));
      if(d-h.rad>3.4||perp>h.rad)continue;
      const sc=.9+.1*(1-perp/h.rad);if(sc>liftBd){liftBd=sc;liftBest=h;}continue;
    }
    if(d>(h.fish?4.6:h.pet?3.6:3.2))continue;const dot=(dx*f.x+dy*f.y+dz*f.z)/(d||1);
    if(dot>liftBd){liftBd=dot;liftBest=h;}
  }
}
/* the admin's "lift everything"; in a room the host's switch counts for all */
function canLiftAll(){return (adminUnlocked&&adminLift)||netLiftAll;}
/* people stand tall: what counts is the part of the body the crosshair is level with */
function liftScanPeople(f,ex,ey,ez){
  const q=liftBest&&liftBd>=.9?liftBest.g.position:null,near=q?Math.hypot(q.x-ex,q.z-ez):1e9;
  let bd=q?.86:liftBd;
  const fh=Math.hypot(f.x,f.z)||1e-6;
  for(let i=0;i<persons.length;i++){
    const c=persons[i];
    if(c.held||c.dead||c.knock>0||c.tornadoed)continue;
    const p=c.g.position,dx=p.x-ex,dz=p.z-ez,h=Math.hypot(dx,dz);
    if(h>2.8||walled(p,h))continue;
    const dy=clamp(ey+f.y/fh*h,p.y+.2,p.y+1.8)-ey,dot=(dx*f.x+dy*f.y+dz*f.z)/(Math.hypot(h,dy)||1);
    /* an animal or a thing the crosshair is on stays the target, unless the person stands in front of it */
    if(near<h+.3||dot<=bd)continue;
    bd=dot;liftBest=c;
  }
  /* friends, too */
  for(const a of netRemotes.values()){
    if(a.dead||a.hp<=0||a.heldBy||a.ride||a.morphKind||!a.avatar||Math.abs(a.iy-P.gy)>2)continue;
    const p=playerBody3(a),dx=p.x-ex,dz=p.z-ez,h=Math.hypot(dx,dz);
    if(h>2.8||walled(p,h))continue;
    const dy=clamp(ey+f.y/fh*h,p.y+.2,p.y+1.8)-ey,dot=(dx*f.x+dy*f.y+dz*f.z)/(Math.hypot(h,dy)||1);
    if(near<h+.3||dot<=bd)continue;
    bd=dot;liftBest=bodyOf(a.id);
  }
}
/* where a friend stands, as the position of the thing one lifts */
function playerBody3(a){return bodyOf(a.id).g.position.set(a.rx,a.iy,a.rz);}
function targetHopper(){
  if(P.baseY>0.2)return null;
  const f=fwdVec(),ex=P.x,ey=1.7+P.gy+(P.baseY||0)+P.jy,ez=P.z;
  liftBest=null;liftBd=.86;
  liftScan(hoppers,f,ex,ey,ez);liftScan(fishes,f,ex,ey,ez);liftScan(pets,f,ex,ey,ez);liftScan(bees,f,ex,ey,ez);
  liftScan(butterflies,f,ex,ey,ez);liftScan(insects.bugs,f,ex,ey,ez);
  liftScan(birds,f,ex,ey,ez);liftScan(ants,f,ex,ey,ez);liftScan(props,f,ex,ey,ez);
  if(canLiftAll()){liftScan(chests,f,ex,ey,ez);liftScan(meats,f,ex,ey,ez);liftScan(cows,f,ex,ey,ez);liftScan(bulls,f,ex,ey,ez);}
  liftScanPeople(f,ex,ey,ez);
  return liftBest;
}
/* how a carried animal is turned. lift() measures the load at this yaw and the
   hands go to the sides it found, so every held branch must draw it like this */
const HELD_YAW=-.5;
/* people are carried lying across both arms, not standing on the hands */
function heldTurn(h,yaw){h.g.rotation.set(0,yaw,h.person?Math.PI/2:0);}
function detachHeld(h){
  if(h&&h.g&&h.g.parent)h.g.parent.remove(h.g);
}
/* move the carried object between the first-person hand, the long carry rig and
   the avatar's hand. Small things sit in the palm; big animals hang further out. */
function syncHeldView(){
  const h=P.holding;
  if(!h||!h.carryCtr)return;
  detachHeld(h);
  if(thirdPerson&&state==='play'){
    /* undo the avatar's own scale so the load keeps its real size */
    const k=avatar.scale.x||1;
    avatarHold.scale.setScalar(1/k);
    holdPoint(h,k,avatarHold.position);
    avatarHold.add(h.g);
    h.g.position.set(-h.carryCtr.x,-h.carryCtr.y,-h.carryCtr.z);
  }else if(h.handHeld){
    hand.add(h.g);
    h.g.position.copy(h.handPos);
  }else{
    carry.add(h.g);
    h.g.position.copy(h.carryPos);
  }
  heldTurn(h,HELD_YAW);
}
/* how a thing is carried, and where in the hands its middle goes */
function measureHeld(h){
  const tag=h.player&&bodyAvatar(h).userData.tag;if(tag)tag.parent.remove(tag); /* the name is no part of the load */
  animateEntity(h,0,clock); /* measure it in its carried pose, not asleep or crouching */
  /* measure the creature at its real size, then hang it in front of the camera */
  h.g.position.set(0,0,0);heldTurn(h,HELD_YAW);
  h.g.updateMatrixWorld(true);
  const bb=new THREE.Box3().setFromObject(h.g);
  const sz=bb.getSize(new THREE.Vector3()),ctr=bb.getCenter(new THREE.Vector3());
  const maxDim=Math.max(sz.x,sz.y,sz.z,.2);
  const hx=sz.x/2,hy=sz.y/2,hz=sz.z/2;
  h.carryCtr=ctr.clone();h.carrySz=sz.clone();
  /* Three ways to carry, by size. Small things sit in the cupped right palm.
     Middling ones are held against the body in both hands, low enough to see
     over. Anything bigger goes up over the head on flat palms, which keeps
     the road ahead in view. viewBox tells the arms where the load is. */
  h.viewMode=maxDim<=.55?'palm':maxDim<=1.5?'hug':'over';
  h.handHeld=h.viewMode==='palm';
  h.handPos=new THREE.Vector3(-ctr.x,hy-.012-ctr.y,-.1-ctr.z);
  const cy=h.viewMode==='over'?.4+hy:-.2-hy*.5,cz=h.viewMode==='over'?-(.22+Math.min(hz,1.5)*.55):-(.5+hz);
  h.carryPos=new THREE.Vector3(-ctr.x,cy-ctr.y,cz-ctr.z);
  h.viewBox={hx,hy,hz,cx:0,cy,cz};
  if(tag)bodyAvatar(h).add(tag);
}
function lift(h){
  if(netAsk('lift',h))return;
  if(h.player&&!netGrant){const no=hostGrab(netSelfId,h.player);if(no)sayNoLift(no);return;}
  if(h.meal)hunterDropMeal(h);
  h.held=true;P.holding=h;
  scene.remove(h.g);
  if(h.player)bodyOn(h,netSelfId);
  measureHeld(h);
  syncHeldView();
  shade(h.g,false);hand.visible=true;
  feel.pickup();
  if(h.player){toast('You picked up '+bodyName(h)+' — F to put down');return;}
  const sp=speciesOf(h);
  if(markFound(sp)){
    if(found.size>=FOUND_TOTAL){
      toast('Every creature found! Field notes complete!');
      for(let i=0;i<3;i++)burst(P.x+rnd(-1,1),1.4+rnd(0,1.2),P.z+rnd(-1,1),[0xf1c24b,0xff8a5c,0x7fd23a][i],12);
    }else toast('New find: '+sp[0].toUpperCase()+sp.slice(1)+'! ('+found.size+'/'+FOUND_TOTAL+')');
  }
  else toast(h.insect?insects.liftText(h):h.heavy?'Heavy! You move slower':h.person?'You picked up the '+liftName(h)+' — F to put down':h.eel?'Got an eel!':h.fish?'Got a fish!':h.pet?'Got a '+h.kind+'!':h.chest?'Lifted the chest!':h.meatItem?'Got the meat!':h.bee?'Got a bee!':h.bird?'Got a bird!':h.ant?'Got an ant!':'Got one!');
  if(h.insect)insects.onLift(h);
}
function releasePerson(c,P=ME){
  const g=c.g;g.rotation.set(0,g.rotation.y,0);shade(g,true);
  const f=fwdVec(P),fl=Math.hypot(f.x,f.z)||1;
  g.position.set(P.x+f.x/fl*1.8,0,P.z+f.z/fl*1.8);layDown(c,.4,false,P);g.rotation.y=Math.atan2(f.x,f.z);scene.add(g);
  c.knock=0;c.landed=false;c.y=0;c.st=0;c.moving=false;
  /* they settle where they are put down, instead of being pulled back to where they came from */
  c.home=Object.assign({},c.home,{x:g.position.x,z:g.position.z,r:12});c.settled=true;
  toast('Put the '+(c.kind==='human'?'human':c.role)+' down');
}
function releaseChest(c,P=ME){
  const g=c.g;g.scale.setScalar(1);g.rotation.set(0,0,0);shade(g,true);
  const f=fwdVec(P),fl=Math.hypot(f.x,f.z)||1;
  g.position.set(P.x+f.x/fl*2.1,0,P.z+f.z/fl*2.1);layDown(c,0,false,P);g.rotation.y=Math.atan2(f.x,f.z);scene.add(g);
  c.held=false;toast('Put the chest down');
}
function releaseMeat(m,P=ME){
  const g=m.g;g.scale.setScalar(1);g.rotation.set(0,0,0);shade(g,true);
  const f=fwdVec(P),fl=Math.hypot(f.x,f.z)||1;
  g.position.set(P.x+f.x/fl*1.4,0,P.z+f.z/fl*1.4);layDown(m,0,false,P);scene.add(g);
  m.held=false;toast('Put the meat down');
}
function release(){
  const h=P.holding;if(!h)return;
  if(h.player&&netRole==='host'){hostFree(h.player,'put');return;}
  if(!netGrant&&netShared(h))sendCmd('drop',{target:h.id});
  P.holding=null;h.held=false;hand.visible=false;detachHeld(h);
  if(h.player){bodyOff(h);return;}
  putDown(h);
  netLetGo(h);
}
/* set a carried thing down in front of the player who carried it */
function putDown(h,P=ME){
  if(h.chest){releaseChest(h,P);return;}
  if(h.meatItem){releaseMeat(h,P);return;}
  if(h.fish){releaseFish(h,P);return;}
  if(h.pet){releasePet(h,P);return;}
  if(h.person){releasePerson(h,P);return;}
  if(h.cow||h.bull){releaseHeavy(h,P);return;}
  if(h.obj){releaseProp(h,P);return;}
  if(h.insect){insects.release(h);return;}
  if(h.bee){releaseBee(h);return;}
  if(h.bird){releaseBird(h,P);return;}
  if(h.ant){releaseAnt(h);return;}
  const g=h.g;g.scale.setScalar(HS);g.rotation.set(0,0,0);shade(g,true);
  const f=fwdVec(P),fl=Math.hypot(f.x,f.z)||1;
  g.position.set(P.x+f.x/fl*1.0,0,P.z+f.z/fl*1.0);layDown(h,0,false,P);g.rotation.y=Math.atan2(f.x,f.z);scene.add(g);
  h.state='wait';h.wait=.4;toast('Let go');
}

const FEED={cat:['fish','moth'],dog:['fish'],bird:['fish','grasshopper','ant','beetle','cricket','caterpillar','moth','cicada','dragonfly','worm','snail','pill bug'],chicken:['grasshopper','ant','beetle','cricket','caterpillar','worm','snail','pill bug']};
function heldFood(h){return h.insect?insects.foodOf(h):h.hopper?'grasshopper':h.fish?'fish':h.ant?'ant':null;}
function findFeedTarget(h){
  if(netRole==='client'&&!netShared(h))return null; /* insects are only here, the animals belong to the host */
  const food=heldFood(h);if(!food)return null;
  const f=fwdVec(),ex=P.x,ez=P.z;
  let best=null,bs=.15;
  const tryA=(a,type,r)=>{
    if(a.held)return;
    const p=a.g.position,dx=p.x-ex,dz=p.z-ez,d=Math.hypot(dx,dz);
    if(d>r)return;
    const dot=(dx*f.x+dz*f.z)/(d||1);
    if(dot>bs){bs=dot;best={a,type};}
  };
  pets.forEach(a=>{const ok=FEED[a.kind];if(ok&&ok.indexOf(food)>=0)tryA(a,a.kind,3.2);});
  birds.forEach(b=>{if(b.state==='ground'||b.g.position.y<3)tryA(b,'bird',4.4);});
  return best;
}
function feedHeld(t){
  const h=P.holding;if(!h)return false;
  const food=heldFood(h);if(!food)return false;
  if(netAsk('feed',t.a))return true;
  P.holding=null;h.held=false;hand.visible=false;detachHeld(h);
  let i=hoppers.indexOf(h);if(i>=0)hoppers.splice(i,1);
  i=fishes.indexOf(h);if(i>=0)fishes.splice(i,1);
  i=ants.indexOf(h);if(i>=0)ants.splice(i,1);
  netGone(h,t.a);
  t.a.eat=t.type==='bird'?1.6:1.4;
  const p=t.a.g.position;
  burst(p.x,.8,p.z,0xffe08a,8);
  toast(t.type==='cat'?'The cat eats the '+food+'!':t.type==='dog'?'The dog wolfs down the '+food+'!':t.type==='chicken'?'The chicken pecks up the '+food+'!':'The bird snatches the '+food+'!');
  return true;
}

function targetRide(){
  if(P.baseY>0.2||P.inCave||P.heldBy)return null;
  const f=fwdVec(),fl=Math.hypot(f.x,f.z)||1,ex=P.x,ez=P.z;
  let best=null,bd=.8;
  const tryR=(a,r)=>{
    if(a.ridden||a.held||a.inCave)return;
    const p=a.g.position,dx=p.x-ex,dz=p.z-ez,d=Math.hypot(dx,dz);
    if(d>r||apart(p))return;
    const dot=(dx*f.x+dz*f.z)/(d*fl||1);
    if(dot>bd){bd=dot;best=a;}
  };
  pets.forEach(a=>{if(a.kind==='horse'||a.kind==='camel')tryR(a,a.kind==='camel'?5.0:4.4);});
  bulls.forEach(b=>tryR(b,4.8));
  return best;
}
function mountRide(a){
  if(netAsk('mount',a))return;
  P.ride=a;a.ridden=true;a.riderT=0;a.boltT=0;a.warned=false;a.rideSpd=0;a.hitP=[];
  P.jy=0;P.jv=0;P.kx=0;P.kz=0;
  if(a.bull){a.state='ride';a.st=0;toast('You jump on the bull — hang on tight!');}
  else{
    a.state='walk';a.st=999;
    const nm=a.kind==='camel'?'camel':'horse',Nm=nm==='camel'?'Camel':'Horse';
    if(markFound(nm)){
      if(found.size>=FOUND_TOTAL){
        toast('Every creature found! Field notes complete!');
        for(let i=0;i<3;i++)burst(P.x+rnd(-1,1),1.4+rnd(0,1.2),P.z+rnd(-1,1),[0xf1c24b,0xff8a5c,0x7fd23a][i],12);
      }else toast('New find: '+Nm+'! ('+found.size+'/'+FOUND_TOTAL+')');
    }else toast('You climb on the '+nm);
  }
  burst(a.g.position.x,.6,a.g.position.z,0xffffff,6);
}
function stepOff(a){
  const ry=a.g.rotation.y;
  P.x=a.g.position.x-Math.cos(ry)*1.7;
  P.z=a.g.position.z+Math.sin(ry)*1.7;
  P.jy=0;P.jv=0;P.kx=0;P.kz=0;
}
function dismountRide(){
  const a=P.ride;if(!a)return;if(!netGrant)sendCmd('dismount');P.ride=null;netLetGo(a);a.ridden=false;a.rideSpd=0;
  a.g.position.y=netRole==='client'?climbing.heightAt(a.g.position.x,a.g.position.z):a.gh||0;a.g.rotation.x=0;a.g.userData.head.rotation.x=0;
  stepOff(a);
  if(a.bull){a.state='rest';a.st=2;a.cd=6;a.warned=false;}else{a.state='rest';a.st=rnd(2,5);}
  toast('You get off');
}
function buckOff(a){
  if(a.netRider){netBuck(a);return;}
  P.ride=null;netLetGo(a);a.ridden=false;a.rideSpd=0;a.warned=false;
  a.g.position.y=netRole==='client'?climbing.heightAt(a.g.position.x,a.g.position.z):0;/* on the host inside climbing.under/over: measured from the ground */a.g.rotation.x=0;a.g.userData.head.rotation.x=0;
  const dx=Math.sin(a.g.rotation.y),dz=Math.cos(a.g.rotation.y);
  P.x=a.g.position.x+dx*1.9;P.z=a.g.position.z+dz*1.9;
  P.kx=dx*11+rnd(-4,4);P.kz=dz*11+rnd(-4,4);P.jy=.01;P.jv=14;P.fl=1.8;P.bump=1.2;
  a.state='rest';a.st=2;a.cd=6;
  const fl=$('flash');fl.classList.add('on');setTimeout(()=>fl.classList.remove('on'),130);
  burst(a.g.position.x,2,a.g.position.z,0xcdbb8a,16);
  toast('You are bucked off the bull!');
}
/* ---------- enterable skyscrapers ---------- */
function towerFloorY(T,i){return i?T.lh+(i-1)*T.fh:0;}
function towerAt(x,z,tol){
  tol=tol||0;
  for(let i=0;i<TOWERS.length;i++){
    const T=TOWERS[i],dx=x-T.x,dz=z-T.z,c=Math.cos(T.yaw),s=Math.sin(T.yaw);
    const lx=dx*c-dz*s,lz=dx*s+dz*c;
    if(Math.abs(lx)<=T.w/2+tol&&Math.abs(lz)<=T.d/2+tol)return T;
  }
  return null;
}
function liftHere(){
  if(P.lift||P.ride||P.heldBy)return null;
  const T=towerAt(P.x,P.z,.1);
  if(!T)return null;
  if(P.baseY>0.2&&TOWERS.indexOf(T)!==P.tower)return null;
  return Math.hypot(P.x-T.pad.x,P.z-T.pad.z)<=2.0?T:null;
}
function liftDing(up){feel.foley.ding(up);}
function rideLift(dir){
  if(P.lift||P.holding)return;
  const T=liftHere();if(!T)return;
  const cur=P.floor||0;
  const next=(cur+dir+T.floors)%T.floors;
  if(next===cur)return;
  P.tower=TOWERS.indexOf(T);
  P.lift={t:0,dur:.9+Math.min(3,Math.abs(next-cur))*.18,fromY:P.baseY||0,toY:towerFloorY(T,next),next:next,T:T};
  P.floor=next;
  P.jy=0;P.jv=0;P.kx=0;P.kz=0;
  liftDing(next>cur);
}
/* on upper floors the doorway is closed, so keep the player inside the shell */
function towerClamp(){
  if(P.baseY<=0.2)return;
  const T=P.tower>=0?TOWERS[P.tower]:null;
  if(!T){P.baseY=0;P.floor=0;P.tower=-1;return;}
  const c=Math.cos(T.yaw),s=Math.sin(T.yaw),dx=P.x-T.x,dz=P.z-T.z;
  const lx=dx*c-dz*s,lz=dx*s+dz*c;
  const hx=T.w/2-.9,hz=T.d/2-.9;
  const nlx=clamp(lx,-hx,hx),nlz=clamp(lz,-hz,hz);
  if(nlx!==lx||nlz!==lz){P.x=T.x+nlx*c+nlz*s;P.z=T.z-nlx*s+nlz*c;}
}
function useGrab(){
  if(state!=='play')return;
  if(P.heldBy){slipAway();return;}
  if(P.car){exitCar();return;}
  if(P.ride){dismountRide();return;}
  if(!P.holding&&liftHere()){rideLift(1);return;}
  if(P.holding){const t=findFeedTarget(P.holding);if(t&&feedHeld(t))return;release();}
  else{
    const canAll=canLiftAll();
    /* fruit is the quickest snack, even with a gun drawn */
    const fr=targetFruit();
    if(fr){eatFruit(fr);return;}
    /* a drawn gun does not stop you from eating meat off the ground */
    const mt=targetMeat();
    if(mt&&guns.armed){eatMeat(mt);return;}
    const ch=targetChest();
    /* a drawn gun keeps your hands free: open the chest instead of lifting it */
    if(ch){if(canAll&&!guns.armed)lift(ch);else openChest(ch);return;}
    const h0=canAll?targetHopper():null;
    if(h0){lift(h0);return;}
    const cr=targetCar();if(cr){enterCar(cr);return;}
    const r=targetRide();if(r){mountRide(r);return;}
    if(mt){if(canAll)lift(mt);else eatMeat(mt);return;}
    const h=targetHopper();
    if(h)lift(h);
    else if(talkNear()){}
    else{
      const big=nearBig();
      if(big)toast(big.cow||big.bull?'Too heavy to lift':'Move closer to lift it');
    }
  }
}
function die(reason){
  if(state==='dead')return;
  state='dead';
  breakFree();
  if(inventoryOpen)closeInventory();if(mapOpen)closeMap();
  if(cheatOpen)closeCheatBox();
  if($('adminPanel'))$('adminPanel').hidden=true;
  if(P.car){const car=P.car;netLeaveCar(car);P.car=null;car.driver=false;car.speed=0;}
  if(P.ride)dismountRide();
  if(P.holding)release();
  if(rod.cast)cancelCast();
  P.hp=0;updateHearts();
  P.tornado=null;P.tornadoCool=2.5;
  for(const k in keys)keys[k]=false;
  try{document.exitPointerLock();}catch(_){}
  const msg=$('deathMsg');
  if(msg)msg.textContent=reason==='fall'?'You fell from the mountain.':reason==='starve'?'You starved — your hunger ran out.':reason==='tornado'?'The tornado carried you to the top and let go.':reason==='croc'?'A crocodile dragged you under the river.':reason==='hunter'?'A hunter shot you down.':reason==='pvp'?'You were eliminated by '+(P.lastKiller||'another player')+'.':'Your hearts ran out.';
  if($('hud'))$('hud').hidden=true;
  const menu=$('deathMenu');
  if(menu)menu.hidden=false;
  const rb=$('respawnBtn');if(rb){try{rb.focus();}catch(_){}}
  burst(P.x,P.gy+(P.baseY||0)+(P.jy||0)+1.2,P.z,reason==='tornado'?0xb9c0c4:0xe0453c,22);
  feel.died();
}
function hurt(n,reason,who){
  if(who&&who!==P){netHurt(who.guest,n,reason);return;}
  if(godMode)return;
  if(P.hp<=0||state==='dead')return;
  if(netHurtTo!=null){const was=P.hp;P.hp=Math.min(P.hp,netHurtTo);updateHearts();if(P.hp<was)feel.hurt(was-P.hp,reason);if(P.hp<=0)die(reason);return;} /* a guest: the host did the sums */
  const dmg=Math.max(.05,n*(1-(P.armorRed||0)));
  P.hp=Math.max(0,P.hp-dmg);updateHearts();
  feel.hurt(dmg,reason);
  if(P.hp<=0)die(reason);
}
function respawn(){
  const menu=$('deathMenu');
  if(menu)menu.hidden=true;
  if(P.car){const car=P.car;netLeaveCar(car);P.car=null;car.driver=false;car.speed=0;}
  sendCmd('respawn');
  const at=spawnSpot();
  P.x=at.x;P.z=at.z;P.kx=0;P.kz=0;P.jy=0;P.jv=0;P.fl=0;P.bump=1.5;
  P.baseY=0;P.floor=0;P.tower=-1;P.lift=null;climbing.place(P);
  P.tornado=null;P.tornadoCool=2;
  P.punchT=0;P.walkT=0;P.sw=0;P.seaY=0;P.ocean=false;P.inW=false;
  P.hp=HEART_MAX;P.hunger=HUNGER_MAX;P.starve=0;P.hungerWarn=false;
  updateHearts();updateHunger();updateGearHud();
  state='play';
  if($('hud'))$('hud').hidden=false;
  if($('adminPanel'))$('adminPanel').hidden=true;
  reqLock();
  burst(at.x,1.4,at.z,0x7fd23a,18);
  feel.respawned();
  toast('Back on your feet — good luck!');
}
function bonk(fx,fz,k,who){
  if(who&&who!==P){guestHit(who,'bonk',fx,fz,7,1,k*2,14,k);return;}
  if(P.bump>0||netHurtTo==null&&outOfReach(fx,fz))return;P.bump=1;
  if(P.ride)dismountRide();
  const dx=P.x-fx,dz=P.z-fz,d=Math.hypot(dx,dz)||1;P.kx=dx/d*k*2;P.kz=dz/d*k*2;P.jy=.01;P.jv=14;P.fl=1.2;if(P.holding)release();
  const fl=$('flash');fl.classList.add('on');setTimeout(()=>fl.classList.remove('on'),90);
  toast('Flung by a bull!');
  hurt(7);
}
function maul(fx,fz,who){
  if(who&&who!==P){guestHit(who,'maul',fx,fz,5,1.2,13,12);return;}
  if(P.bump>0||netHurtTo==null&&outOfReach(fx,fz))return;P.bump=1.2;
  if(P.ride)dismountRide();
  const dx=P.x-fx,dz=P.z-fz,d=Math.hypot(dx,dz)||1;
  P.kx=dx/d*13;P.kz=dz/d*13;P.jy=.01;P.jv=12;P.fl=1.4;if(P.holding)release();
  const fl=$('flash');fl.classList.add('on');setTimeout(()=>fl.classList.remove('on'),110);
  toast('Mauled by a bear!');
  hurt(5);
}
function bite(fx,fz,who){
  if(who&&who!==P){guestHit(who,'bite',fx,fz,3,.9,7,7);return;}
  if(P.bump>0||netHurtTo==null&&outOfReach(fx,fz))return;P.bump=.9;
  if(P.ride)dismountRide();
  const dx=P.x-fx,dz=P.z-fz,d=Math.hypot(dx,dz)||1;
  P.kx=dx/d*7;P.kz=dz/d*7;P.jy=.01;P.jv=7;P.fl=.7;if(P.holding)release();
  const fl=$('flash');fl.classList.add('on');setTimeout(()=>fl.classList.remove('on'),110);
  toast('A wolf bites you!');
  hurt(3);
}
function chomp(fx,fz,who){
  if(who&&who!==P){guestHit(who,'chomp',fx,fz,4,1,10,9);return;}
  if(P.bump>0||netHurtTo==null&&outOfReach(fx,fz))return;P.bump=1;
  if(P.ride)dismountRide();
  const dx=P.x-fx,dz=P.z-fz,d=Math.hypot(dx,dz)||1;
  P.kx=dx/d*10;P.kz=dz/d*10;P.jy=.01;P.jv=9;P.fl=1;if(P.holding)release();
  const fl=$('flash');fl.classList.add('on');setTimeout(()=>fl.classList.remove('on'),120);
  toast('A crocodile snaps at you!');
  hurt(4,'croc');
}
function venom(fx,fz,msg,dmg,who){
  if(who&&who!==P){guestHit(who,'venom',fx,fz,dmg||2,.8,6,6,msg);return;}
  if(P.bump>0||netHurtTo==null&&outOfReach(fx,fz))return;P.bump=.8;
  if(P.ride)dismountRide();
  const dx=P.x-fx,dz=P.z-fz,d=Math.hypot(dx,dz)||1;
  P.kx=dx/d*6;P.kz=dz/d*6;P.jy=.01;P.jv=6;P.fl=.6;if(P.holding)release();
  const fl=$('flash');fl.classList.add('on');setTimeout(()=>fl.classList.remove('on'),110);
  toast(msg||'A cobra strikes!');
  hurt(dmg||2);
}
function hitPerson(c,f,dmg,fling,cause){
  if(!c||c.dead||c.held)return; /* a carried one hangs from the hands: its position is not in the world */
  if(dmg==null)dmg=6;
  c.hp=(c.hp==null?3:c.hp)-dmg;
  if(fling){
    c.knock=3.5;c.landed=false;
    c.y=0;c.vy=rnd(18,24);c.vx=f.cx*rnd(4,7);c.vz=f.cz*rnd(4,7);
    c.sx=rnd(-8,8);c.sz=rnd(-8,8);
  }else{
    c.knock=1.1;c.landed=false;c.y=0;
    c.vy=0;c.vx=0;c.vz=0;c.sx=0;c.sz=0;
  }
  c.talk=0;c.moving=false;
  burst(c.g.position.x,1.2,c.g.position.z,0xcdbb8a,10);
  if(c.hp<=0){
    killPerson(c,'human',!!fling);
    if(fling&&state==='play')toast(cause==='car'?'The car knocks down a '+c.role+'!':'The bull gores a '+c.role+'!');
  }
}
function flingFrom(o,dx,dz,pow,name,showToast){
  const p=o.g.position,d=Math.hypot(dx,dz)||1;
  o.knock=rnd(2.2,3.0);
  o.kvx=dx/d*pow*rnd(.85,1.15);
  o.kvz=dz/d*pow*rnd(.85,1.15);
  o.kvy=rnd(15,21);
  o.krx=rnd(-9,9);o.krz=rnd(-9,9);
  o.g.rotation.x=0;o.g.rotation.z=0;
  burst(p.x,Math.max(.4,p.y+.3),p.z,0xcdbb8a,12);
}
function stepKnock(o,dt,t){
  if(!(o.knock>0))return false;
  o.knock-=dt;
  const g=o.g,p=g.position,u=g.userData;
  p.x+=o.kvx*dt;p.z+=o.kvz*dt;
  o.kvy-=24*dt;p.y+=o.kvy*dt;
  if(p.y<=0){
    p.y=0;
    if(o.kvy<-3){o.kvy=-o.kvy*.32;burst(p.x,.2,p.z,0xcdbb8a,4);}
    else o.kvy=0;
  }
  if(p.y>.02){g.rotation.x+=o.krx*dt;g.rotation.z+=o.krz*dt;}
  const kd=Math.pow(.22,dt);o.kvx*=kd;o.kvz*=kd;
  pushOut(p,.3);
  /* knocked pets and people stay on their own island, not the home pasture */
  if(!o.adminRoam){
    if(o.person)boundPerson(p,o);
    else if(o.pet)boundPet(p,o.kind,o);
    else if(!o.insect)bound(p,53*S); /* insects live on every island and find their own way back */
  }
  if(u&&u.legs&&u.legs.length){
    if(u.legs[0].l)u.legs.forEach(L=>{L.l.rotation.y=Math.sin((t||0)*26+L.k*Math.PI)*.6;});
    else u.legs.forEach((l,i)=>{l.rotation.x=Math.sin((t||0)*15+i*1.7)*.9;});
  }
  if(u&&u.tail)u.tail.rotation.z=Math.sin((t||0)*12)*.6;
  if(o.knock<=0){
    o.knock=0;o.kvx=o.kvz=o.kvy=0;
    g.rotation.x=0;g.rotation.z=0;
    if(p.y>0)p.y=0;
  }
  return true;
}
function bullSweep(f){
  const p=f.g.position,R=f.r+1.6;
  let said=false;
  const hit=(o,name)=>{
    if(!o||o.held||!o.g.visible||o.knock>0||f.hitP.indexOf(o)>=0)return;
    const q=o.g.position,dx=q.x-p.x,dz=q.z-p.z;
    if(Math.hypot(dx,dz)>R)return;
    f.hitP.push(o);
    const tiny=name==='ant'||name==='bee'||name==='grasshopper';
    flingFrom(o,dx,dz,tiny?16:12,name,!said);
    said=true;
  };
  ants.forEach(a=>hit(a,'ant'));
  bees.forEach(b=>hit(b,'bee'));
  butterflies.forEach(b=>hit(b,'butterfly'));
  hoppers.forEach(h=>hit(h,'grasshopper'));
  birds.forEach(b=>hit(b,'bird'));
  pets.forEach(c=>hit(c,c.kind));
  persons.forEach(c=>{
    if(c.knock>0||f.hitP.indexOf(c)>=0)return;
    const q=c.g.position,dx=q.x-p.x,dz=q.z-p.z,d=Math.hypot(dx,dz)||1;
    if(d>R)return;
    f.hitP.push(c);
    hitPerson(c,{cx:dx/d,cz:dz/d},20,true);
    said=true;
  });
}

/* ---------- audio: chirps ---------- */
let AC=null,master=null,muted=false,audioOut=null,caveSound=null;
function initAudio(){
  if(!AC){try{AC=new (window.AudioContext||window.webkitAudioContext)();master=AC.createGain();master.gain.value=muted?0:.6;
    /* a soft limiter after the master: exactly unity below half scale, then a
       smooth knee that can never pass 0.98, so a pile of voices cannot clip */
    audioOut=master;
    try{
      const lim=AC.createWaveShaper(),n=2049,curve=new Float32Array(n);
      for(let i=0;i<n;i++){const x=i/(n-1)*2-1,ax=Math.abs(x);curve[i]=ax<=.5?x:Math.sign(x)*(.5+.48*Math.tanh((ax-.5)/.48));}
      lim.curve=curve;lim.oversample='2x';caveSound=createCaveSound(AC,master,lim);audioOut=lim;
    }catch(_){audioOut=master;}
    audioOut.connect(AC.destination);}catch(_){AC=null;return;}}
  if(AC.state!=='running'&&AC.state!=='closed'&&!document.hidden){try{AC.resume();}catch(_){}}
}
pauseAudioWhenHidden(document,()=>AC);
function chirp(vol,pan,pitch,n){
  if(!AC||muted||document.hidden||vol<.008)return;
  try{
    const t0=AC.currentTime,gap=.062;
    const o=AC.createOscillator(),g=AC.createGain();o.type='triangle';
    o.frequency.setValueAtTime(pitch,t0);o.frequency.linearRampToValueAtTime(pitch*1.06,t0+n*gap);
    g.gain.setValueAtTime(0,t0);
    for(let i=0;i<n;i++){const a=t0+i*gap;g.gain.setValueAtTime(0,a);g.gain.linearRampToValueAtTime(vol,a+.01);g.gain.linearRampToValueAtTime(0,a+.045);}
    o.connect(g);
    if(AC.createStereoPanner){const sp=AC.createStereoPanner();sp.pan.value=clamp(pan,-1,1);g.connect(sp);sp.connect(master);}else g.connect(master);
    o.start(t0);o.stop(t0+n*gap+.06);
  }catch(_){}
}
/* grasshoppers stridulate in sunshine: not at night, not in the rain, and
   never more than a few of them inside the same quarter second */
let hopperChirpAt=-9;
function hopperChirp(h){
  if(state!=='play')return;
  if(!h.held&&(nightFlag||stormIntensity>.3||clock-hopperChirpAt<.25))return;
  hopperChirpAt=clock;
  const pitch=rnd(3600,5000),n=2+Math.floor(rand()*4);
  h.rub=n*.062+.15;
  if(h.held){chirp(.28,0,pitch,n);return;}
  const dx=h.g.position.x-P.x,dz=h.g.position.z-P.z,d=Math.hypot(dx,dz)||1;
  const v=Math.pow(clamp(1-d/20,0,1),2)*.3;
  chirp(v,(dx*Math.cos(yaw)-dz*Math.sin(yaw))/d,pitch,n);
}

/* one shared synth for every system: distance falloff, pan, mute and a voice budget */
const sfx=createSfx(()=>AC&&!document.hidden?{AC,master,muted}:null);
/* insects and the other small crawlers: built, simulated and voiced in lib/world/insects.js */
const insects=createInsects({THREE,scene,P,sfx,camera,state:()=>state,dayT:()=>dayT,storm:()=>stormIntensity,netRole:()=>netRole,yaw:()=>yaw,
  biomeAt,lakeAt,riverAt,onIslandLand,LAKES,RIVERS,HILLS,SAV_HILLS,CITY_SPOTS,fruits,bees,butterflies,ants,props,meats,pets,cows:()=>cows,bulls:()=>bulls,
  burst,toast,stepKnock,hurt,drop:()=>release(),groundAt:(x,z)=>climbing.groundAt(x,z,P.inCave?0:1e3,P.inCave)});

/* ---------- creature motion, senses and voices ----------
   Brains (the update* functions below) decide where an animal goes and what
   it is doing, and write that as position, heading and a `state` string.
   animateEntity turns exactly those three things into a pose, so it works
   the same for an animal whose brain runs on another machine. */
function earOn(h,m){h.add(m);(h.userData.ears||(h.userData.ears=[])).push(m);return m;}
function eyeOn(h,m){h.add(m);(h.userData.eyes||(h.userData.eyes=[])).push(m);return m;}
/* list the eyes and ears a builder hung on the head in the root's userData too,
   where everything that gets animated is expected to be found */
function rigUp(g){
  const u=g.userData,hu=u.head&&u.head.userData;
  if(hu){if(hu.eyes&&!u.eyes)u.eyes=hu.eyes;if(hu.ears&&!u.ears)u.ears=hu.ears;}
  return g;
}
const voices=createCreatureVoices(sfx,()=>clock);
const motion=createCreatureMotion({viewer:P,makeGroup:()=>new THREE.Group(),
  onStep:(e,mass,run)=>{const q=e.g.position;voices.step(q.x,q.z,mass*(.55+run*.45));}});
/* THE pose dispatcher: the only place legs, tails, heads, arms and bodies of
   cows, bulls, pets and people are posed. It needs e.g (position + heading
   change since the last call), e.state and the kind; nothing from the AI. */
function animateEntity(e,dt,t){
  if(!e||!e.g||e.player)return;
  if(e.cow)motion.animate(e,'cow',dt,t);
  else if(e.bull)motion.animate(e,'bull',dt,t);
  else if(e.person)motion.animate(e,'person',dt,t);
  else if(e.pet&&e.kind!=='locust')motion.animate(e,e.kind,dt,t);
}
/* loud things (gunshots, a charging bull, thunder) that animals in earshot react to */
const SCARES=[{x:0,z:0,r:0,t:-99},{x:0,z:0,r:0,t:-99},{x:0,z:0,r:0,t:-99},{x:0,z:0,r:0,t:-99}];
let scareI=0;
function scare(x,z,r){const s=SCARES[scareI];scareI=(scareI+1)%SCARES.length;s.x=x;s.z=z;s.r=r;s.t=clock;}
function heardScare(x,z){
  let best=null;
  for(let i=0;i<SCARES.length;i++){const s=SCARES[i];if(clock-s.t>.7)continue;const dx=x-s.x,dz=z-s.z;if(dx*dx+dz*dz<s.r*s.r&&(!best||s.t>best.t))best=s;}
  return best;
}
/* true once for each new fright: being hit, a loud noise, or a herd-mate bolting.
   c.fx,c.fz is where the danger came from. */
function startled(c,p){
  const P=foeOf(c);
  if(c.hp!==c.hpSeen){
    const first=c.hpSeen===undefined&&c.hp==null;c.hpSeen=c.hp;
    if(!first&&c.hitX!=null){c.fx=c.hitX;c.fz=c.hitZ;c.hitX=null;return true;} /* a guest's hit: run from the guest */
    if(!first){const near=Math.hypot(P.x-p.x,P.z-p.z)<40;c.fx=near?P.x:p.x-Math.sin(c.g.rotation.y)*6;c.fz=near?P.z:p.z-Math.cos(c.g.rotation.y)*6;return true;}
  }
  const s=heardScare(p.x,p.z);
  if(s&&s.t!==c.scT){c.scT=s.t;c.fx=s.x;c.fz=s.z;return true;}
  if(c.spook){c.spook=0;return true;}
  return false;
}
/* one animal bolting sets off the same kind around it */
function spookHerd(c,list,r){
  const P=foeOf(c);
  const p=c.g.position,r2=r*r;
  for(let i=0;i<list.length;i++){
    const a=list[i];if(a===c||a.kind!==c.kind||a.held||a.state==='flee'||a.tired>0)continue;
    const q=a.g.position,dx=q.x-p.x,dz=q.z-p.z;
    if(dx*dx+dz*dz<r2){a.spook=1;a.fx=c.fx==null?P.x:c.fx;a.fz=c.fz==null?P.z:c.fz;}
  }
}
/* centre, mean heading and size of the same-kind animals around c (HERD is reused) */
const HERD={x:0,z:0,hx:0,hz:0,n:0};
function herdOf(c,list,r){
  const p=c.g.position,r2=r*r;let n=0,sx=0,sz=0,hx=0,hz=0;
  for(let i=0;i<list.length;i++){
    const a=list[i];if(a===c||a.kind!==c.kind||a.held)continue;
    const q=a.g.position,dx=q.x-p.x,dz=q.z-p.z;
    if(dx*dx+dz*dz>r2)continue;
    n++;sx+=q.x;sz+=q.z;hx+=Math.sin(a.g.rotation.y);hz+=Math.cos(a.g.rotation.y);
  }
  HERD.n=n;HERD.x=n?sx/n:p.x;HERD.z=n?sz/n:p.z;HERD.hx=hx;HERD.hz=hz;
  return HERD;
}
/* a new wandering heading that keeps a herd together and drifting the same way */
function herdDir(c,list,r,spread){
  const p=c.g.position,H=herdOf(c,list,r);
  return herdHeading(p.x,p.z,H.x,H.z,H.hx,H.hz,H.n,spread,rand(),rand());
}
/* move the way the body faces, turning and speeding up only as fast as the animal can */
function stride(c,dir,sp,dt,turn,acc){
  const g=c.g,pos=g.position;
  STEER.v=c.v||0;STEER.yaw=g.rotation.y;
  steerStep(STEER,dir,sp,dt,turn,acc);
  c.v=STEER.v;g.rotation.y=STEER.yaw;
  pos.x+=Math.sin(STEER.yaw)*STEER.go*dt;pos.z+=Math.cos(STEER.yaw)*STEER.go*dt;
  return STEER.go;
}
const STEER={v:0,yaw:0,go:0};
/* a wanderer was pushed back from (ox,oz) by a wall or the edge of its land: head clear of it */
function deflect(c,ox,oz){const p=c.g.position;c.dir=turnAway(c.dir,p.x-ox,p.z-oz,Math.random());}
/* how loud the player is being: sprinting carries, creeping does not */
let plSpd=0,plX=0,plZ=0,plNoise=1,gunSeen=0,aiFrozen=false,dbgDrive=null,dbgFollow=null,dbgWalk=null,ambT=6;
function creatureFrame(dt,t){
  if(dbgWalk){const wx=dbgWalk.x-P.x,wz=dbgWalk.z-P.z,wd=Math.hypot(wx,wz);if(wd<.2)dbgWalk=null;else{const k=Math.min(1,dbgWalk.sp*dt/wd);P.x+=wx*k;P.z+=wz*k;}}
  const d=Math.hypot(P.x-plX,P.z-plZ);plX=P.x;plZ=P.z;
  if(dt>0&&d<3)plSpd+=(d/dt-plSpd)*Math.min(1,dt*5);
  plNoise=P.ride?.8:plSpd>7.5?1.3:plSpd<2.6?.7:1;
  /* the player's own gun is heard a long way off */
  if(guns.flash>gunSeen&&state==='play')scare(P.x,P.z,60);
  gunSeen=guns.flash;
  if(dbgDrive){
    const k=dbgDrive.kind,mv=a=>{if(k!=='*'&&k!==(a.cow?'cow':a.bull?'bull':a.person?'person':a.kind))return;
      a.g.position.x+=dbgDrive.vx*dt;a.g.position.z+=dbgDrive.vz*dt;
      if(dbgDrive.vx||dbgDrive.vz)a.g.rotation.y+=angDiff(a.g.rotation.y,Math.atan2(dbgDrive.vx,dbgDrive.vz))*Math.min(1,dt*6);
      if(dbgDrive.state!=null)a.state=dbgDrive.state;};
    cows.forEach(mv);bulls.forEach(mv);pets.forEach(mv);persons.forEach(mv);
  }
  if(dbgFollow&&dbgFollow.a.g.parent){const q=dbgFollow.a.g.position;P.x=q.x+dbgFollow.ox;P.z=q.z+dbgFollow.oz;}
  ambientVoices(dt);
}
/* the soundscape nobody in particular makes: gulls over the beach, an owl at night */
function ambientVoices(dt){
  if(state!=='play')return;
  ambT-=dt;if(ambT>0)return;
  ambT=4+Math.random()*9;
  const r=Math.hypot(P.x,P.z),a=Math.random()*TAU,d=18+Math.random()*30;
  if(stormIntensity>.4)return;
  if(!nightFlag&&(P.ocean||r>52*S))voices.say('gull',P.x+Math.cos(a)*d,P.z+Math.sin(a)*d);
  else if(nightFlag&&!P.biome&&Math.random()<.35)voices.say('hoot',P.x+Math.cos(a)*d*1.5,P.z+Math.sin(a)*d*1.5);
}

/* ---------- game feel: locomotion, camera springs, particles, foley, ambience ---------- */
/* what the feet are on, for footstep sounds and the colour of the dust */
function feelGround(x,z){
  if(P.baseY>.2||P.inCave||towerAt(x,z))return 'stone';
  /* roughly what lib/world/mountains.js paints there: turf, scree and trails, rock, snow */
  const gh=climbing.heightAt(x,z);
  if(gh>.2)return gh>96?'snow':climbing.steepAt(x,z)?'stone':gh<14?'grass':'dirt';
  if(bridgeAt(x,z))return 'wood';
  for(let i=0;i<CITY_SPOTS.length;i++){const c=CITY_SPOTS[i];if(Math.hypot(x-c.x,z-c.z)<16)return 'dirt';}
  const b=biomeAt(x,z);
  if(b)return b==='desert'?'sand':b;
  return Math.hypot(x,z)>57.8*S?'sand':'grass';
}
/* height of the water surface under a point (lake, river or the rolling sea) */
function feelWaterY(x,z){
  for(let i=0;i<LAKES.length;i++){const L=LAKES[i];if(Math.hypot(x-L.x,z-L.z)<L.r)return (L.waterY==null?.035:L.waterY)+.03;}
  if(onIslandLand(x,z))return .14;
  return -.48+Math.sin(x*.045+clock*1.1)*.22+Math.cos(z*.06+clock*1.4)*.18+Math.sin((x+z)*.11+clock*2)*.07;
}
/* 0..1 nearness to a sea shore / to a river or lake, for the ambient bed */
function feelShore(x,z){
  const d=Math.min(Math.abs(Math.hypot(x,z)-ISLAND_R),Math.abs(Math.hypot(x-DESERT.x,z-DESERT.z)-DESERT.r),
    Math.abs(Math.hypot(x-SAVAN.x,z-SAVAN.z)-SAVAN.r),Math.abs(Math.hypot(x-SNOWZ.x,z-SNOWZ.z)-SNOWZ.r));
  const k=clamp(1-d/90,0,1);return k*k;
}
function feelRiver(x,z){
  let d=1e9;
  for(let i=0;i<RIVERS.length;i++){const R=RIVERS[i];d=Math.min(d,segDist(R.pts,x,z)-R.w/2);}
  for(let i=0;i<LAKES.length;i++){const L=LAKES[i];d=Math.min(d,(Math.hypot(x-L.x,z-L.z)-L.r)*1.5+8);}
  const k=clamp(1-Math.max(0,d)/30,0,1);return k*k;
}
/* the first-person rigs hang from one group, so they sway and bob together */
const vmRoot=new THREE.Group();camera.add(vmRoot);
[hand,carry,fist,fistLeft,swordRoot,rodRoot,gunRoot].forEach(o=>vmRoot.add(o));
feel=createFeel({THREE,scene,camera,sfx,P,doc:document,maxHp:HEART_MAX,
  audio:()=>AC&&!document.hidden?{AC,master,muted,out:audioOut}:null,
  get cave(){return caveK;},ground:feelGround,waterY:feelWaterY,shore:feelShore,river:feelRiver,biome:biomeAt,
  get yaw(){return yaw;},get pitch(){return pitch;},get clock(){return clock;},get state(){return state;},
  get dayT(){return dayT;},get storm(){return stormIntensity;},get flash(){return stormFlash;},
  get tornadoes(){return tornadoes;},get bulls(){return bulls;},get pets(){return pets;}});
setBaseFov=feel.cam.setBaseFov;
feel.fx.setQuality(gfx.quality===0?.5:1);
gfx.onQuality(q=>feel.fx.setQuality(q===0?.5:1));


/* ---------- AI ---------- */
function updateCow(c,dt){
  const g=c.g;c.t+=dt;
  if(aiFrozen){animateEntity(c,dt,clock);return;}
  if(c.held){g.rotation.y=HELD_YAW;animateEntity(c,dt,clock);return;}
  if(!stepKnock(c,dt,c.t))cowBrain(c,dt);
  animateEntity(c,dt,clock);
}
/* storm: bunch up with your own kind, turn tail to the wind and wait. Returns the speed wanted. */
const STORM_DIR=2.2;
function huddle(c,list,W){
  const p=c.g.position;
  if(c.state!=='huddle'){c.state='huddle';c.st=0;}
  if(c.st<=0){c.st=rnd(2,4);const H=herdOf(c,list,W.herd||0);c.hx=H.x;c.hz=H.z;c.hn=H.n;}
  if(c.hn&&Math.hypot(c.hx-p.x,c.hz-p.z)>3+c.hn*.6){c.dir=Math.atan2(c.hx-p.x,c.hz-p.z);return W.walk*1.5;}
  c.dir=STORM_DIR;return 0;
}
/* cattle: graze in a loose herd that drifts one way, lie down to chew, sleep
   at night, bunch up in a storm, and only run when hurt or at a gunshot */
function cowBrain(c,dt){
  const P=foeOf(c),{mode:state,noise:plNoise}=P;
  const g=c.g,p=g.position,W=FLIGHT.cow,play=state==='play';
  c.st-=dt;
  const d=Math.hypot(P.x-p.x,P.z-p.z)||1;
  if(c.own==null){c.own=(Math.random()-.5)*.06;c.vt=8+Math.random()*W.every;}
  let sp=0,turnTo=null;
  if(startled(c,p)){
    if(c.state!=='flee'){spookHerd(c,cows,28);voices.say('moo',p.x,p.z,{pitch:1.18});}
    c.state='flee';c.st=rnd(3.5,5.5);c.awakeT=clock+40;
  }
  const storm=stormIntensity>.35;
  if(c.state==='flee'){
    if(c.fx==null){c.fx=P.x;c.fz=P.z;}
    c.dir=Math.atan2(p.x-c.fx,p.z-c.fz)+Math.sin(c.t*1.3)*.35;sp=W.run;
    if(c.st<=0){c.state='rest';c.st=rnd(2,4);}
  }else if(storm){
    sp=huddle(c,cows,W);if(!sp)turnTo=c.dir;
  }else if(asleepAt(W.hours,dayT,c.own)&&!(c.awakeT>clock)){
    c.state='sleep';
    /* blundering right up to a sleeping cow wakes it */
    if(play&&d<reactDistance(6.5,plNoise,true)){c.awakeT=clock+30;c.state='rest';c.st=rnd(3,5);voices.say('moo',p.x,p.z,{vol:.6});}
  }else{
    if(c.state!=='graze'&&c.state!=='walk'&&c.state!=='rest'&&c.state!=='lie'){c.state='rest';c.st=rnd(1.5,3);}
    if(c.st<=0){
      if(c.state==='walk'){const r=rand();c.state=r<W.graze?'graze':r<.88?'rest':'lie';c.st=c.state==='graze'?rnd(4,9):c.state==='lie'?rnd(14,30):rnd(2,4);}
      else{c.state='walk';c.st=rnd(2.5,6);c.dir=herdDir(c,cows,W.herd,W.spread);}
    }
    if(c.state==='walk')sp=W.walk;
    c.vt-=dt;
    if(c.vt<=0){c.vt=W.every*(.6+Math.random());if(play&&d<55)voices.say('moo',p.x,p.z,{vol:.7});}
  }
  if(c.home&&Math.hypot(c.home.x-p.x,c.home.z-p.z)>c.home.r)c.dir=Math.atan2(c.home.x-p.x,c.home.z-p.z);
  stride(c,sp>0?c.dir:turnTo!=null?g.rotation.y+clamp(angDiff(g.rotation.y,turnTo),-.5,.5):g.rotation.y,sp,dt,W.turn,W.acc);
  /* an animal that is standing still cannot walk into anything: skip the collision sweep */
  const ox=p.x,oz=p.z,hit=c.v>.02&&pushOut(p,1.0);if((!c.adminRoam&&bound(p,52*S))||hit)deflect(c,ox,oz);
}
function updateBull(f,dt){
  const P=foeOf(f),{mode:state,toast}=P;
  const g=f.g,p=g.position,u=g.userData;f.cd-=dt;f.t+=dt;
  if(aiFrozen){animateEntity(f,dt,clock);return;}
  if(f.held){u.eyeMat.emissiveIntensity=0;g.rotation.y=HELD_YAW;animateEntity(f,dt,clock);return;}
  if(!f.ridden&&stepKnock(f,dt,f.t)){animateEntity(f,dt,clock);return;}
  if(f.ridden){
    f.riderT+=dt;
    if(f.riderT>=10){buckOff(f);return;}
    if(!f.warned&&f.riderT>=8){f.warned=true;toast('The bull is getting angry...');voices.say('bellow',p.x,p.z);}
    f.boltT-=dt;
    if(f.boltT<=0){f.boltT=rnd(.35,1.0);f.dir+=(rand()<.5?-1:1)*rnd(.8,2.2);}
    const sp=11.5;
    p.x+=Math.sin(f.dir)*sp*dt;p.z+=Math.cos(f.dir)*sp*dt;
    if(pushOut(p,f.r)){f.dir+=rnd(1.8,3.6);f.boltT=.35;}
    if(!f.adminRoam)bound(p,53*S);
    g.rotation.y+=angDiff(g.rotation.y,f.dir)*Math.min(1,dt*8);
    g.position.y=Math.abs(Math.sin(f.t*11))*.2;
    u.eyeMat.emissiveIntensity=1.6;
    bullSweep(f);
    animateEntity(f,dt,clock);
    return;
  }
  const dx=P.x-p.x,dz=P.z-p.z,d=Math.hypot(dx,dz)||1;
  let mx=0,mz=0,sp=0,faceTo=null;
  if(f.state==='wander'){
    f.wt-=dt;
    if(f.wt<=0){
      f.wt=rnd(2,4);
      const who=nearestPerson(p,55);
      f.dir=who&&rand()<.65?Math.atan2(who.g.position.x-p.x,who.g.position.z-p.z):(rand()<.35?null:rnd(0,TAU));
    }
    if(f.dir!==null){sp=1.6;faceTo=f.dir;}
    if(f.cd<=0&&state==='play'){
      if(d<15){f.target=null;f.state='wind';f.st=1.3;toast('A bull is winding up, step aside');voices.say('snort',p.x,p.z,{vol:1.3});}
      else{
        const who=nearestPerson(p,16);
        if(who){f.target=who;f.state='wind';f.st=1.3;voices.say('snort',p.x,p.z);}
      }
    }
  }else if(f.state==='wind'){
    f.st-=dt;
    if(f.target&&(f.target.held||f.target.dead))f.target=null;
    const tx=f.target?f.target.g.position.x:P.x,tz=f.target?f.target.g.position.z:P.z;
    faceTo=Math.atan2(tx-p.x,tz-p.z);
    if(f.st<=0){
      const ax=tx-p.x,az=tz-p.z,ad=Math.hypot(ax,az)||1;
      f.state='charge';f.st=2.6;f.cx=ax/ad;f.cz=az/ad;f.hit=false;f.hitP=[];
      /* the charge is heard: a bellow, and everything nearby bolts */
      voices.say('bellow',p.x,p.z);scare(p.x,p.z,24);
    }
  }else if(f.state==='charge'){
    f.st-=dt;mx=f.cx;mz=f.cz;sp=14;faceTo=Math.atan2(mx,mz);
    if(!f.hit&&d<f.r+.8){f.hit=true;bonk(p.x,p.z,16,P);}
    bullSweep(f);
    if(f.st<=0){f.state='rest';f.st=2;f.cd=6;}
  }else{f.st-=dt;if(f.st<=0){f.state='wander';f.target=null;}}
  u.eyeMat.emissiveIntensity=f.state==='wind'||f.state==='charge'?1.6:0;
  /* a ton of bull does not start, stop or turn in an instant: it builds into the
     charge along the line it picked, and walks the way it faces otherwise */
  const charging=f.state==='charge';
  f.v=(f.v||0)+clamp(sp-(f.v||0),-26*dt,(charging?44:4)*dt);
  if(faceTo!==null){const tr=(charging?7:f.state==='wind'?3.4:1.8)*dt;g.rotation.y+=clamp(angDiff(g.rotation.y,faceTo),-tr,tr);}
  if(!charging){mx=Math.sin(g.rotation.y);mz=Math.cos(g.rotation.y);}
  p.x+=mx*f.v*dt;p.z+=mz*f.v*dt;
  if(pushOut(p,f.r)&&charging){f.state='rest';f.st=2.6;f.cd=6;f.v=0;burst(p.x+mx*1.5,2,p.z+mz*1.5,0xcdbb8a,10);}
  if(!f.adminRoam)bound(p,53*S);
  animateEntity(f,dt,clock);
}
function updateHopper(h,dt,t){
  const P=foeOf(h);
  h.ct-=dt;if(h.ct<=0){h.ct=h.held?rnd(.9,2.2):rnd(1.6,5.5);hopperChirp(h);}
  const g=h.g,u=g.userData,hl=u.hl,wings=u.wings;
  if(h.held){
    if(h.rub>0){h.rub-=dt;
      for(let i=0;i<hl.length;i++){hl[i].t.rotation.x=.75+Math.sin(t*50+i*Math.PI)*.22;hl[i].sh.rotation.x=-.5+Math.sin(t*50+i*Math.PI+1)*.18;}
      for(let i=0;i<wings.length;i++){wings[i].rotation.x=Math.sin(t*50+i)*.07;wings[i].rotation.z=0;}
    }else{
      for(let i=0;i<hl.length;i++){hl[i].t.rotation.x=1.1+Math.sin(t*5+i*2)*.12;hl[i].sh.rotation.x=-.85+Math.sin(t*5+i*2+1)*.1;}
      for(let i=0;i<wings.length;i++){wings[i].rotation.x=0;wings[i].rotation.z=0;}
    }
    g.rotation.y=HELD_YAW+Math.sin(t*3)*.15;return;
  }
  /* flung: whatever jump it was in or gathering for is off */
  if(stepKnock(h,dt,t)){h.state='wait';h.wait=Math.max(h.wait||0,.3);h.plan=false;return;}
  if(h.ph==null)h.ph=Math.random()*TAU;
  const p=g.position;
  let crouch=0,ext=0,pitch=0,flash=0;
  if(h.state==='wait'){
    h.wait-=dt;
    const dx=p.x-P.x,dz=p.z-P.z,dp=Math.hypot(dx,dz);
    /* a footstep close by: it goes now, and it goes far */
    const scared=dp<2.6;
    if(scared&&h.wait>.16){h.wait=.16;h.plan=false;}
    if(h.wait<.22){
      /* carried off by a car or a tornado since it chose: choose again */
      if(h.plan&&Math.hypot(h.ex-p.x,h.ez-p.z)>3.4)h.plan=false;
      if(!h.plan){
        /* pick the landing spot first, so it can turn and gather itself for it */
        let ex=p.x,ez=p.z,ok=false;
        for(let i=0;i<8&&!ok;i++){
          let a=rnd(0,TAU),dist=rnd(.9,2.0);
          if(scared){a=Math.atan2(dx,dz)+rnd(-.9,.9);dist=rnd(1.8,3.2);}
          ex=p.x+Math.sin(a)*dist;ez=p.z+Math.cos(a)*dist;
          ok=(h.adminRoam||Math.hypot(ex,ez)<55*S)&&!solids.some(s=>Math.hypot(s.x-ex,s.z-ez)<s.r+.3);
        }
        if(!ok){ex=p.x;ez=p.z;}
        h.ex=ex;h.ez=ez;h.long=scared&&ok;h.hd=ok?Math.atan2(ex-p.x,ez-p.z):g.rotation.y;h.plan=true;
      }
      crouch=1-Math.max(0,h.wait)/.22;
      g.rotation.y+=angDiff(g.rotation.y,h.hd)*Math.min(1,dt*16);
    }
    if(h.wait<=0){
      const d=Math.hypot(h.ex-p.x,h.ez-p.z);
      h.sx=p.x;h.sz=p.z;h.t=0;h.dur=.28+d*.085;h.hh=.28+d*.2;
      g.rotation.y=h.hd;h.state='hop';
    }
  }else{
    /* a real jump: the legs fire at once, the body rides a parabola nose-up
       and tips forward to meet the ground */
    h.t+=dt/h.dur;const k=Math.min(h.t,1),air=4*k*(1-k);
    p.x=h.sx+(h.ex-h.sx)*k;p.z=h.sz+(h.ez-h.sz)*k;p.y=air*(h.hh||.55);
    ext=Math.min(1,k*7)*(1-Math.max(0,(k-.55)/.45)*.75);
    pitch=(k-.4)*.95;
    flash=h.long?air:0;
    if(k>=1){h.state='wait';h.wait=h.long?rnd(.25,.9):rnd(.7,2.4);p.y=0;h.land=.2;h.plan=false;}
  }
  /* landing: the hind legs soak it up and the body dips */
  let squash=0;
  if(h.land>0){h.land-=dt;squash=Math.sin((1-Math.max(0,h.land)/.2)*Math.PI);}
  const rubbing=h.state==='wait'&&h.rub>0&&crouch===0;if(h.rub>0)h.rub-=dt;
  for(let i=0;i<hl.length;i++){
    const l=hl[i];
    if(rubbing){l.t.rotation.x=.75+Math.sin(t*50+i*Math.PI)*.22;l.sh.rotation.x=-1.0+Math.sin(t*50+i*Math.PI+1)*.18;}
    else{l.t.rotation.x=1.1+.32*crouch+.22*squash-.78*ext;l.sh.rotation.x=-.85-.22*crouch-.12*squash+.72*ext;}
  }
  /* long escape jumps flick the wings open; a chirp makes them shiver */
  for(let i=0;i<wings.length;i++){wings[i].rotation.x=rubbing?Math.sin(t*50+i)*.07:0;wings[i].rotation.z=(i?-1:1)*flash*.5;}
  /* at rest it is never quite still: the head tilts and twitches */
  if(u.head)u.head.rotation.y=h.state==='wait'?Math.sin(t*.7+h.ph)*.1+(Math.sin(t*2.3+h.ph)>.965?.22:0):0;
  g.rotation.x=pitch;
  g.scale.set(HS,HS*(1-.16*crouch-.2*squash),HS*(1+.012*Math.sin(t*2.4+h.ph)));
}

function updateCompass() {
  if (state !== 'play') return;
  const deg = (yaw * 180 / Math.PI) % 360;
  const normalizedYaw = (deg + 360) % 360;
  const heading = (360 - normalizedYaw) % 360;
  $('compassNeedle').style.transform = `rotate(${-normalizedYaw}deg)`;
  const directions = ['N','NE','E','SE','S','SW','W','NW'];
  const dir = directions[Math.round(heading / 45) % directions.length];
  $('compassDir').textContent = dir;
}

/* CPU time of the whole wildlife/people simulation block, for before/after checks */
let crMs=0,crN=0,crMax=0;
function creatureProbe(ms){crMs+=ms;crN++;if(ms>crMax)crMax=ms;}

/* ---------- AI sleep gate: skip far entities (hidden & out of reach) ---------- */
const GATE_R2=220*220;
function awake(e){
  if(e.held||e.ridden)return true;
  const p=e.g.position;
  const dx=p.x-P.x,dz=p.z-P.z;
  return dx*dx+dz*dz<GATE_R2||(netRole==='host'&&netNearRemote(p.x,p.z,GATE_R2));
}

/* what the lift prompt calls the thing under the crosshair */
function liftName(tgt){return tgt.player?bodyName(tgt):tgt.insect?insects.label(tgt):tgt.eel?'eel':tgt.fish?'fish':tgt.pet?tgt.kind:tgt.obj?tgt.kind:tgt.chest?'chest':tgt.meatItem?'meat':tgt.cow?'cow':tgt.bull?'bull':tgt.person?(tgt.kind==='human'?'human':tgt.role):tgt.bee?'bee':tgt.bird?'bird':tgt.ant?'ant':'grasshopper';}

/* Scenery and small wildlife every peer runs for itself: none of it is in the
   host's snapshots, so on a guest it would otherwise stand still. */
function guestLife(dt,t){
  creatureFrame(dt,t);
  for(let i=0;i<turbines.length;i++)turbines[i].rotor.rotation.z+=turbines[i].sp*dt;
  updateFish(dt,t);updateSeaLife(dt,t);updateCrabs(dt,t);updateFrogs(dt,t);
  updateFruits(t,dt);
  for(let i=0;i<birds.length;i++)if(awake(birds[i]))flyBird(birds[i],dt,t);
  for(let i=0;i<chests.length;i++)animateChest(chests[i],dt,t);
}

/* up a mountain or in a cave: nothing should be spawned beside the player */
function aloft(){return P.gy>5||P.inCave;}

/* ---------- main update ---------- */
function update(dt,t){
  sfx.setListener(P.x,P.z,yaw);
  climbing.sync(P);caveK=P.inCave?climbing.insideAt(P.x,P.z):0;if(caveSound)caveSound.set(caveK);
  updateSky(dt);
  updateWeather(dt);
  if(state==='play'){
    /* hunger drains all day; an empty belly starts eating your hearts */
    if(godMode){P.hunger=HUNGER_MAX;P.starve=0;P.hungerWarn=false;}
    else{
      P.hunger=Math.max(0,(P.hunger==null?HUNGER_MAX:P.hunger)-dt/HUNGER_DRAIN);
      P.hungerT=(P.hungerT||0)+dt;
      if(P.hungerT>=.3){P.hungerT=0;updateHunger();}
      if(P.hunger<=3&&!P.hungerWarn){P.hungerWarn=true;toast('You are getting hungry — hunt something to eat');}
      else if(P.hunger>3)P.hungerWarn=false;
      if(P.hunger<=0){P.starve=(P.starve||0)+dt;if(P.starve>=STARVE_TICK){P.starve=0;starve(1);}}
      else P.starve=0;
    }
    if(netRole!=='client'){
      /* only a few new animals appear at a time, always near the player */
      P.spawnT=(P.spawnT==null?4:P.spawnT)-dt;
      if(P.spawnT<=0){P.spawnT=rnd(4,8);if(!P.ocean&&!aloft())spawnRandomAnimal();}
      /* random humans wander the world too, and huge herds thin themselves out */
      P.humanT=(P.humanT==null?10:P.humanT)-dt;
      if(P.humanT<=0){P.humanT=rnd(12,24);if(wildHumanCount()<WILD_HUMAN_CAP&&!aloft())spawnRandomHuman();}
      P.smallT=(P.smallT==null?5:P.smallT)-dt;
      if(P.smallT<=0){P.smallT=rnd(5,9);if(!aloft())topUpSmall();}
      /* crocodiles surface along the river now and then */
      P.crocT=(P.crocT==null?rnd(7,14):P.crocT)-dt;
      if(P.crocT<=0){P.crocT=rnd(10,20);spawnRandomCrocodile();}
      P.crocCullT=(P.crocCullT==null?4:P.crocCullT)-dt;
      if(P.crocCullT<=0){P.crocCullT=4;cullFarCrocodiles();}
      /* far-away wildlife despawns quickly so distant places stay empty */
      P.farT=(P.farT==null?2:P.farT)-dt;
      if(P.farT<=0){P.farT=2;despawnFarWildlife();}
      P.cullT=(P.cullT==null?9:P.cullT)-dt;
      if(P.cullT<=0){P.cullT=8;overpopulationCull();}
      P.tornadoCool=Math.max(0,(P.tornadoCool||0)-dt);
    }
    const bNow=biomeAt(P.x,P.z);
    if(bNow!==P.biome){P.biome=bNow;if(bNow)toast(bNow==='desert'?'You enter the sun-baked desert':bNow==='snow'?'You enter the frozen snowfield':'You enter the golden savanna');}
    P.punchT=Math.max(0,(P.punchT||0)-dt);
    let ix=(keys.d||keys.arrowright?1:0)-(keys.a||keys.arrowleft?1:0)+joy.x;
    let iy=(keys.w||keys.arrowup?1:0)-(keys.s||keys.arrowdown?1:0)-joy.y;
    const il=Math.hypot(ix,iy);if(il>1){ix/=il;iy/=il;}
    const fx=-Math.sin(yaw),fz=-Math.cos(yaw),rx=Math.cos(yaw),rz=-Math.sin(yaw);
    const mx=fx*iy+rx*ix,mz=fz*iy+rz*ix,ml=Math.hypot(mx,mz);
    const flying=adminUnlocked&&adminFly&&!P.ride&&!P.car&&!P.heldBy;
    const px=P.x,pz=P.z;let inLake=false;
    for(let i=0;i<LAKES.length;i++){const L=LAKES[i];const dx=px-L.x,dz=pz-L.z;if(dx*dx+dz*dz<L.r*L.r){inLake=true;break;}}
    const onLand=onIslandLand(px,pz),inSea=!onLand&&!bridgeAt(px,pz);
    const inW=!flying&&(inLake||riverAt(px,pz)||inSea)&&!bridgeAt(px,pz);
    P.ocean=!flying&&inSea;
    /* out in open water the player sinks to the surface and swims */
    const wantSea=P.ocean?-.35:0;
    P.seaY=(P.seaY||0)+(wantSea-(P.seaY||0))*Math.min(1,dt*3);
    if(!flying&&inW!==P.inW){P.inW=inW;burst(P.x,.2,P.z,0xbfe6ff,14);toast(inW?'Splash! You are swimming':'Out of the water');}
    P.sw+=((inW?1:0)-P.sw)*Math.min(1,dt*6);
    if(P.tornado){
      /* the tornado owns movement until it finishes carrying the player */
      P.bump-=dt;P.fl=Math.max(0,P.fl-dt);P.kx=0;P.kz=0;
    }else if(P.heldBy){
      P.bump-=dt;
      /* flung or bitten: out of the arms, and off with the blow */
      if(P.fl>0){const kx=P.kx,kz=P.kz,jy=P.jy,jv=P.jv;breakFree();P.kx=kx;P.kz=kz;P.jy=jy;P.jv=jv;}
      else if(!followCarrier())selfFreed(null,'put');
      else if(keys[' '])slipAway();
      else if(morphKind)slipAway();
    }else if(P.lift){
      /* riding the tower lift: glide up or down to the selected floor */
      const L=P.lift;
      L.t+=dt;
      const k=Math.min(1,L.t/L.dur),e=k<.5?2*k*k:1-Math.pow(-2*k+2,2)/2;
      P.baseY=L.fromY+(L.toY-L.fromY)*e;
      P.x+=(L.T.pad.x-P.x)*Math.min(1,dt*9);
      P.z+=(L.T.pad.z-P.z)*Math.min(1,dt*9);
      P.jy=0;P.jv=0;P.kx=0;P.kz=0;
      P.fl=Math.max(0,P.fl-dt);P.bump-=dt;
      if(k>=1){
        P.baseY=L.toY;P.lift=null;
        liftDing(false);
        toast(L.next===0?'Ground floor — the lobby':('Floor '+L.next+' of '+(L.T.floors-1)));
      }
    }else if(P.ride){
      const a=P.ride,g=a.g;
      if(!a.bull){
        const ox=g.position.x,oz=g.position.z;
        const turn=(keys.d||keys.arrowright?1:0)-(keys.a||keys.arrowleft?1:0)+joy.x;
        const thr=(keys.w||keys.arrowup?1:0)-(keys.s||keys.arrowdown?1:0)-joy.y;
        if(Math.abs(turn)>.05)g.rotation.y-=turn*2.1*dt;
        let sp=0;
        if(thr>.05)sp=11*Math.min(1,thr);
        else if(thr<-.05)sp=-4.5*Math.min(1,-thr);
        a.rideSpd=sp;
        g.position.x+=Math.sin(g.rotation.y)*sp*dt;
        g.position.z+=Math.cos(g.rotation.y)*sp*dt;
        pushClimber(g.position,1.1);boundPet(g.position,a.kind||'horse',a);
        /* gentle slopes only, and never into the dark */
        if(!climbing.mount(g.position,ox,oz)){a.rideSpd=0;if(!(t-(a.shyT||-9)<4)){a.shyT=t;toast('The '+(a.kind==='camel'?'camel':'horse')+' will not go there — get off and walk');}}
        g.rotation.x+=(clamp(-Math.atan(climbing.gradeAlong(g.position.x,g.position.z,g.rotation.y)),-.5,.5)-g.rotation.x)*Math.min(1,dt*7);if(Math.abs(g.rotation.x)<.002)g.rotation.x=0;
        if(netRole==='client')g.position.y=climbing.heightAt(g.position.x,g.position.z);
        a.dir=g.rotation.y;
      }else a.rideSpd=11.5;
      P.x=g.position.x;P.z=g.position.z;P.jy=0;P.jv=0;P.kx=0;P.kz=0;climbing.place(P);
      P.walkT+=dt*4;P.bump-=dt;P.fl=Math.max(0,P.fl-dt);
    }else if(P.car){
      const car=P.car,cg=car.g;
      const turn=(keys.d||keys.arrowright?1:0)-(keys.a||keys.arrowleft?1:0)+joy.x;
      const thr=(keys.w||keys.arrowup?1:0)-(keys.s||keys.arrowdown?1:0)-joy.y;
      /* throttle, rolling drag, a hard brake and a faster Shift gear */
      if(keys[' '])car.speed*=Math.pow(.015,dt);
      else if(thr>.05)car.speed+=thr*16*(keys.shift?1.25:1)*dt;
      else if(thr<-.05)car.speed+=thr*10*dt;
      else car.speed*=Math.pow(.4,dt);
      car.speed=clamp(car.speed,-7.5,keys.shift?27:18);
      car.steer+=(clamp(turn,-1,1)-car.steer)*Math.min(1,dt*9);
      if(Math.abs(car.speed)>.25)cg.rotation.y-=car.steer*clamp(Math.abs(car.speed)/9,.18,1)*1.8*dt*(car.speed<0?-1:1);
      const h=cg.rotation.y;
      const nx=cg.position.x+Math.sin(h)*car.speed*dt,nz=cg.position.z+Math.cos(h)*car.speed*dt;
      /* no road leads up a mountain: feel for the slope at the end that goes first */
      const nose=1.9*Math.sign(car.speed||1),rocky=climbing.heightAt(nx+Math.sin(h)*nose,nz+Math.cos(h)*nose)>.3;
      if(!rocky&&driveableAt(nx,nz)){
        const np={x:nx,z:nz},hit=pushOut(np,1.25,true);
        if(hit)car.speed*=-.16;
        cg.position.x=np.x;cg.position.z=np.z;
      }else{
        car.speed*=-.08;
        if(t-car.warnT>2.5){car.warnT=t;toast(rocky?'Too steep for a car':'The car cannot go into the water');}
      }
      cg.position.y=bridgeAt(cg.position.x,cg.position.z)?0.07:(biomeAt(cg.position.x,cg.position.z)?0.075:0);
      car.wheels.forEach(w=>{w.rotation.x-=car.speed*dt/.38;});
      car.frontWheels.forEach(w=>{w.rotation.y=car.steer*.55;});
      /* the chase camera looks the way the car points, so the compass follows it */
      yaw=cg.rotation.y+Math.PI;
      P.x=cg.position.x;P.z=cg.position.z;P.jy=0;P.jv=0;P.kx=0;P.kz=0;climbing.place(P);
      P.bump-=dt;P.fl=Math.max(0,P.fl-dt);P.walkT+=dt*(1+Math.abs(car.speed)*.12);
      /* weight transfer, tyre dust, skids and the engine note */
      feel.drive(dt,car,thr,!!keys[' ']);
    }else if(flying){
      const f=fwdVec(),flySpd=keys.shift?20:11;
      P.x+=(f.x*iy+rx*ix)*flySpd*dt;
      P.z+=(f.z*iy+rz*ix)*flySpd*dt;
      let climb=f.y*iy*flySpd*dt;
      if(keys[' '])climb+=flySpd*.95*dt;
      if(keys.control||keys.c)climb-=flySpd*.95*dt;
      P.jy=clamp(P.jy+climb,0,220);climbing.hover(P);
      P.jv=0;P.kx=0;P.kz=0;
      P.fl=Math.max(0,P.fl-dt);P.bump-=dt;
      boundPlayer(P);
      P.walkT+=dt*ml*6;if(ml<.1)P.walkT*=.92;
    }else{
      /* on foot: lib/world/locomotion.js steers a real velocity (acceleration,
         friction, air control, coyote time, jump buffer) inside the same
         envelope as before: walk 5.8, sprint 9.5, jump 7 under gravity 20.
         It moves P.x/P.z/P.jy/P.jv, bleeds P.kx/P.kz and advances P.walkT. */
      const hv=(P.holding&&P.holding.heavy)||1;
      feel.walk(dt,ix,iy,yaw,!!keys.shift,!!keys[' ']&&!P.sliding,inW,hv,P.baseY>0.2,P.fl>0?.25:1);
      P.fl=Math.max(0,P.fl-dt);P.bump-=dt;
      const wx=P.x,wz=P.z;
      pushClimber(P,.5,true);pushFrom(P,.5,cows,1.15);pushFrom(P,.5,bulls,1.6);pushFrom(P,.5,props,.9);pushFrom(P,.5,persons,.55);pushFrom(P,.5,CARS,1.45);boundPlayer(P);towerClamp();
      /* slide along whatever pushed back, then footsteps, dust, jump and landing */
      const cl=climbing.step(P,px,pz,dt);
      feel.mover.grounded=P.jy<=0;if(cl.landed)feel.mover.landed=cl.landed;
      feel.walked(wx+cl.dx,wz+cl.dz,yaw);
      if(cl.drop>8){const harm=fallDamage(cl.drop);if(harm>0){toast('A hard landing — you fell '+Math.round(cl.drop)+' m');hurt(harm,'fall');}}
    }
    towerClamp();
    feel.frame(dt);
  }
  if(netRole==='host'&&state!=='menu')stepRemoteActors(dt);
  /* insects are local to every peer, so guests animate their own */
  insects.update(dt,t);
  /* particles move on every device, guests included */
  feel.fx.update(dt,camera);
  if(netRole!=='client'){
    const _cr0=performance.now();
    creatureFrame(dt,t);
    /* brains think the world is flat: under() and over() add the slope (lib/world/climb.js) */
    cows.forEach(c=>{if(!c.tornadoed&&awake(c)){climbing.under(c);updateCow(c,dt);if(climbing.over(c)&&c.state!=='flee')c.dir=c.g.rotation.y+Math.PI*(.6+Math.random()*.8);}});
    bulls.forEach(b=>{if(!b.tornadoed&&awake(b)){climbing.under(b);updateBull(b,dt);if(climbing.over(b)&&b.state!=='charge')b.dir=b.g.rotation.y+Math.PI*(.6+Math.random()*.8);}});
    hoppers.forEach(h=>{if(!h.tornadoed&&awake(h)){climbing.under(h);updateHopper(h,dt,t);climbing.over(h,true);}});
    clouds.forEach(c=>{c.position.x+=c.userData.v*dt;if(c.position.x>1500)c.position.x=-1500;});
    turbines.forEach(w=>{w.rotor.rotation.z+=w.sp*dt;});
    if(t-seaAnimAt>1/30){seaAnimAt=t;animateSea(t);}
    updateFish(dt,t);
    updateSeaLife(dt,t);
    updateCrabs(dt,t);
    updateFrogs(dt,t);
    pets.forEach(c=>{
      if(c.tornadoed||!awake(c))return;
      climbing.under(c);updatePet(c,dt,t);
      /* biome islands sit a hair above sea level: lift feet to the ground,
         never add the offset again frame after frame */
      if(!c.held&&c.gy&&c.g.position.y<c.gy)c.g.position.y=c.gy;
      if(climbing.over(c)&&!c.bmode)c.dir=c.g.rotation.y+Math.PI*(.6+Math.random()*.8);
    });
    meats.forEach(m=>{if(!m.held)m.g.rotation.y+=dt*.9;});
    updateFruits(t,dt);
    updateChests(dt,t);
    birds.forEach(b=>{if(awake(b))flyBird(b,dt,t)});
    persons.forEach(c=>{if(awake(c)){climbing.under(c);updatePerson(c,dt,t);if(climbing.over(c)){c.moving=false;c.st=.5+Math.random();}}});
    creatureProbe(performance.now()-_cr0);
    resolveCarMobs();
    updateTornado(dt);
  }else{guestLife(dt,t);updateTornado(dt);}
  updateFishing(dt,t);
  
  if(state==='play'){
    updateCompass();updateMaps(dt);
    const riding=!!P.ride,driving=!!P.car;
    const canAll=canLiftAll();
    const want=(!P.holding&&!riding&&!driving&&!P.heldBy);
    const rt=want?targetRide():null;
    const cr=want?targetCar():null;
    const tgt=want?targetHopper():null;
    const mt=want?targetMeat():null;
    const fr=want?targetFruit():null;
    const ch=want?targetChest():null;
    const ed=want?edibleNear():null;
    const gt=(guns.armed&&want)?gunRay(90,0):null;
    const bug=want&&!guns.armed&&!rod.equipped&&!ed?insectNear():null;
    const ft=P.holding?findFeedTarget(P.holding):null;
    $('cross').classList.toggle('on',!!rod.equipped||(!driving&&(!!tgt||!!ft||!!rt||!!cr||riding||!!mt||!!fr||!!ed||!!bug||!!gt||!!ch)));
    const out=[];
    if(P.heldBy)out.push('F Jump off','Carried by '+playerName(P.heldBy));
    else if(driving){
      out.push('F Get out');
      out.push(Math.round(Math.abs(P.car.speed)*3.6)+' km/h');
    }
    else if(riding){
      out.push(P.ride.bull?'F Dismount ('+Math.max(0,10-P.ride.riderT).toFixed(1)+'s)':'F Dismount');
    }
    else if(P.holding){
      out.push(ft?'F Feed '+ft.type:'F Let go');
    }
    else if(liftHere()){
      out.push('F Lift up');
      if(P.floor>0)out.push('G Lift down');
      out.push(P.floor>0?'Floor '+P.floor:'Ground floor');
    }
    else if(fr){out.push('F '+(foodToBag(fr)?'Pack ':'Eat ')+foodOf(foodKind(fr)).name.toLowerCase()+(fr.ripe>1?' ('+fr.ripe+')':''));if(!foodToBag(fr)&&bagHasRoom(bag))out.push('C Pack it');}
    else if(guns.armed&&mt||mt&&!canAll&&!ch&&!cr&&!rt){out.push('F '+(foodToBag(mt)?'Pack ':'Eat ')+(mt.fishItem?'fish':'meat'));if(!foodToBag(mt)&&bagHasRoom(bag))out.push('C Pack it');}
    else if(ch)out.push(canAll&&!guns.armed?'F Lift chest':'F Open chest');
    else if(canAll&&tgt){
      const nm=liftName(tgt);
      out.push('F Lift '+nm);
      if(rt)out.push('G Ride '+(rt.bull?'bull':rt.kind==='camel'?'camel':'horse'));
    }
    else if(cr)out.push('F Drive the '+cr.kind);
    else if(rt)out.push(rt.bull?'F Ride bull':rt.kind==='camel'?'F Ride camel':'F Ride horse');
    else if(mt)out.push(canAll?'F Lift meat':(mt.fishItem?'F Eat fish':'F Eat meat'));
    else if(!tgt&&personNear())out.push('F Talk');
    else if(tgt){
      const nm=liftName(tgt);
      const heavy=(tgt.obj||tgt.cow||tgt.bull||tgt.chest)&&!canAll;
      out.push('F Lift '+nm+(heavy?' (heavy)':''));
    }
    if(tgt&&tgt.person&&!tgt.player&&!cr&&!rt&&!mt&&!fr&&!ch)out.push('T Talk');
    if(guns.armed&&want)out.push(gt?'E Shoot '+gt.kind:'E Shoot');
    else if(ed&&!P.holding&&!riding&&!driving)out.push((P.sword?'E Slash ':'E Punch ')+(ed.cow?'cow':ed.bull?'bull':ed.hopper?'grasshopper':ed.kind));
    else if(bug&&!P.holding&&!riding&&!driving)out.push((P.sword?'E Slice ':'E Squash ')+insects.label(bug));
    if(rod.equipped&&want){
      if(rod.cast)out.push(rod.cast.state==='bite'?'E Reel in the fish!':'E Reel in');
      else out.push(nearCastingWater(22)?'E Cast line':'R Put the rod away');
    }
    const key=out.join('|');
    if($('prompt').dataset.k!==key){$('prompt').dataset.k=key;$('prompt').innerHTML=out.map(s=>{
      const h=s.replace(/[&<>]/g,c=>'&#'+c.charCodeAt(0)+';'); /* names of players and things */
      if(s.startsWith('F Feed '))return '<span data-a="feed">'+h+'</span>';
      if(s.startsWith('F Open chest')||s.startsWith('F Lift chest'))return '<span data-a="lift">'+h+'</span>';
      if(s.startsWith('G Ride '))return '<span data-a="rideg">'+h+'</span>';
      if(s==='C Pack it')return '<span data-a="pack">'+h+'</span>';
      if(s==='T Talk'||s==='F Talk')return '<span data-a="talk">'+h+'</span>';
      if(s.startsWith('F Lift ')||s==='F Jump off')return '<span data-a="lift">'+h+'</span>';
      if(s.startsWith('G Lift '))return '<span data-a="liftdown">'+h+'</span>';
      if(s.startsWith('F Drive ')||s.startsWith('F Get out')||s.startsWith('F Ride ')||s.startsWith('F Dismount'))return '<span data-a="ride">'+h+'</span>';
      if(s.startsWith('E Shoot'))return '<span data-a="shoot">'+h+'</span>';
      if(s.startsWith('E Punch ')||s.startsWith('E Slash ')||s.startsWith('E Squash ')||s.startsWith('E Slice '))return '<span data-a="punch">'+h+'</span>';
      if(s.startsWith('E Reel in')||s.startsWith('E Cast '))return '<span data-a="fish">'+h+'</span>';
      return '<span>'+h+'</span>';
    }).join('');}
  }
}
const HELD_EYE=2.95; /* over the carrier's head */
function updateThirdPersonCamera(dt){
  const base=morphModel?morphModel.position.y:P.heldBy?P.gy+1:avatar.position.y;
  const targetY=base+(morphCam?morphCam.h:1.28)+(P.ride?.15:0);
  const dist=P.ride?(P.ride.bull?7.4:6.3):morphCam?morphCam.d:4.6;
  /* a spring arm: the pivot trails the body and the arm eases between lengths,
     but its direction is the raw look, so aiming stays 1:1 */
  feel.cam.applyThird(dt||0,P.x,targetY,P.z,yaw,clamp(pitch,-1.15,.85),dist,P.gy>.2||P.inCave?-1e9:P.baseY+(P.seaY||0)+.4,clipCam);
  /* pressed against rock: do not look at the inside of your own head */
  if(clipLeft*dist<1)avatar.visible=false;
}
let clipLeft=1;
function clipCam(x,y,z,cam,dt){clipLeft=climbing.clip(x,y,z,cam,dt);}
function updateCarCamera(dt){
  const car=P.car;if(!car)return;
  /* a chase camera on springs: it swings in behind the car a beat late, falls
     back as the car pulls away and opens its field of view with speed */
  feel.cam.applyCar(dt||0,car.g.position.x,car.g.position.y,car.g.position.z,car.g.rotation.y,car.speed,27);
  /* the first-person rigs sit in front of the camera, so hide them in the car */
  hand.visible=false;carry.visible=false;fist.visible=false;fistLeft.visible=false;
  gunRoot.visible=false;swordRoot.visible=false;rodRoot.visible=false;
}
function updateCamera(dt){
  /* springs first: head bob on the step cycle, landing dip, sprint FOV, lean,
     kicks, shake and the view-model sway. Look input itself is never smoothed. */
  feel.viewUpdate(dt);
  if(state==='play'){
    if(P.heldBy&&!(P.fl>0))followCarrier(); /* after a blow the flight is about to begin: update() */
    updateAvatar(dt);
    updateMorph(dt);
    /* driving gets its own chase camera, so the car body never fills the view */
    if(P.car){updateCarCamera(dt);return;}
    const fp=!thirdPerson&&!morphModel;
    let cy=P.gy+P.baseY+P.jy+(P.seaY||0)+1.7-.95*P.sw;
    let roll=P.fl>0?Math.sin((1.2-P.fl)*10)*.6*(P.fl/1.2):0;
    if(P.heldBy)cy=P.gy+HELD_EYE;
    if(P.ride){
      cy+=P.ride.bull?2.5:P.ride.kind==='camel'?2.05:1.5;
      if(P.ride.bull){cy+=Math.sin(clock*17)*.08;roll+=Math.sin(clock*23)*.06;}
      else cy+=Math.sin(clock*7)*.03;
    }
    feel.cam.applyFirst(P.x,cy,P.z,pitch,yaw,roll);
    /* every first-person rig hangs from vmRoot: sway, stride bob, landing sink */
    feel.cam.applyViewModel(vmRoot);
    hand.visible=!!P.holding&&fp;
    carry.visible=fp;
    /* Both fists stay in view when empty; the left backs up the held-item hand. */
    /* the jab snaps out early in the swing and comes back slower */
    const pt=P.punchT||0,pk=pt>0?Math.sin(Math.pow(1-pt/.32,.62)*Math.PI):0;
    fist.visible=!P.heldBy&&!P.holding&&!P.ride&&!guns.armed&&!P.sword&&!rod.equipped&&fp;
    fist.position.set(.30-pk*.06,-.34+pk*.13,-.62-pk*.36);
    fist.rotation.set(-.12+pk*.42,.24-pk*.22,.06-pk*.12);
    fistLeft.visible=!P.heldBy&&!P.ride&&!guns.armed&&!rod.equipped&&fp;
    fistLeft.position.set(-.30+pk*.06,-.34+pk*.13,-.62-pk*.36);
    fistLeft.rotation.set(-.12+pk*.42,-(.24-pk*.22),-(.06-pk*.12));
    swordRoot.visible=!P.heldBy&&!!P.sword&&!P.holding&&!P.ride&&!guns.armed&&fp;
    /* the rod is the viewmodel whenever it is out and the hands are free */
    rodRoot.visible=!P.heldBy&&rod.equipped&&!P.holding&&!P.ride&&fp;
    if(swordRoot.visible){
      swordRoot.position.set(.30-pk*.05,-.36+pk*.16,-.55-pk*.3);
      swordRoot.rotation.set(-.18+pk*.55,.22-pk*.75,.1-pk*.25);
    }
    /* the gun viewmodel bobs, recoils and flashes when armed */
    guns.cool=Math.max(0,guns.cool-dt);
    if(guns.armed&&GUN_DEFS[guns.weapon].auto&&(keys['e']||fireHeld))shoot();
    guns.recoil=Math.max(0,guns.recoil-dt*7);
    guns.flash=Math.max(0,guns.flash-dt);
    const armedView=!P.heldBy&&guns.armed&&!P.holding&&!P.ride&&fp;
    gunRoot.visible=armedView;
    if(armedView){
      /* recoil rides a spring: it snaps back, overshoots a touch and settles */
      const rk=feel.cam.gunKick;
      gunRoot.position.set(.25-rk*.02,-.29+rk*.055,-.55+rk*.16);
      gunRoot.rotation.set(rk*.34,.28,.03+rk*.05);
      for(let i=0;i<gunModels.length;i++)gunModels[i].visible=i===guns.weapon;
      gunFlashes.forEach((f,i)=>{
        f.visible=guns.flash>0&&i===guns.weapon;
        if(f.visible){f.rotation.z+=dt*22;f.scale.setScalar(.7+(guns.flash/.07)*.8);}
      });
    }
    if(thirdPerson||morphModel)updateThirdPersonCamera(dt);
    updateMobBar();
  }else{
    yaw+=dt*.12;
    camera.position.set(Math.sin(yaw)*220,110,-4+Math.cos(yaw)*220);camera.lookAt(0,2,-4);
    hand.visible=false;fist.visible=false;fistLeft.visible=false;gunRoot.visible=false;swordRoot.visible=false;rodRoot.visible=false;
    carry.visible=false;avatar.visible=false;
    if(morphModel)morphModel.visible=false;
  }
}

/* ---------- admin panel ---------- */
let adminMsgT=0;
function adminMsg(t){
  const el=$('adminMsg');
  if(el){el.textContent=t;el.classList.add('on');clearTimeout(adminMsgT);adminMsgT=setTimeout(()=>el.classList.remove('on'),2600);}
  toast(t);
}
function adminUnlock(){
  if(adminUnlocked){grantGuns();return;}
  adminUnlocked=true;
  $('adminBtn').hidden=false;
  if(master&&muted){muted=false;master.gain.value=.6;}
  grantGuns(true);
  setLiftAll(true);
  setOneShot(true);
  toast('ADMIN unlocked — all weapons, lift everything and one-shot are ON!');
}
function setFly(on){
  if(on&&!adminUnlocked)return;
  adminFly=!!on;
  if(adminFly){P.baseY=0;P.floor=0;P.tower=-1;P.lift=null;}
  const b=$('abFly');
  if(b){b.textContent='Fly: '+(adminFly?'ON':'OFF');b.classList.toggle('on',adminFly);}
  const p=$('flyPill');if(p)p.hidden=!adminFly;
  if(adminFly){P.jv=0;P.kx=0;P.kz=0;adminMsg('Flight ON — look up and hold W to climb');}
  else adminMsg('Flight OFF — gravity takes over');
}
function setLiftAll(on){
  adminLift=!!on;
  const b=$('abLift');
  if(b){b.textContent='Lift Everything: '+(adminLift?'ON':'OFF');b.classList.toggle('on',adminLift);}
}
function setOneShot(on){
  adminOneShot=!!on;
  const b=$('abOneShot');
  if(b){b.textContent='One-Shot Kill: '+(adminOneShot?'ON':'OFF');b.classList.toggle('on',adminOneShot);}
}
/* F2 opens the code box until admin is unlocked. */
let cheatOpen=false;
function openCheatBox(){
  if(cheatOpen)return;
  cheatOpen=true;
  for(const k in keys)keys[k]=false;
  try{document.exitPointerLock();}catch(_){}
  $('cheatBox').hidden=false;
  $('cheatInput').value='';
  $('cheatMsg').textContent='';$('cheatMsg').classList.remove('on');
  setTimeout(()=>{try{$('cheatInput').focus();}catch(_){}},40);
}
function closeCheatBox(){
  if(!cheatOpen)return;
  cheatOpen=false;
  $('cheatBox').hidden=true;
  $('cheatInput').value='';
  try{$('cheatInput').blur();}catch(_){}
  if(state==='play')reqLock();
}
const CODE_HASHES=['50d74d3f80049bb5','513c12f97e66ac37','dbe87b4c1b780299'];
function codeHash(s){
  let a=0x811c9dc5,b=0x9e3779b9;
  const t=s+'q7Lm2Xr9Tz4Kp8Vw';
  for(let r=0;r<8192;r++){
    for(let i=0;i<t.length;i++){
      const c=t.charCodeAt(i)^(r&255);
      a=Math.imul(a^c,0x01000193)>>>0;
      b=Math.imul(b^c,0x85ebca6b)>>>0;
    }
    b=(b^(b>>>13))>>>0;a=(a+(b>>>7))>>>0;
  }
  return a.toString(16).padStart(8,'0')+b.toString(16).padStart(8,'0');
}
function submitCheat(){
  const v=($('cheatInput').value||'').trim().toLowerCase();
  if(CODE_HASHES.includes(codeHash(v))){
    adminUnlock();
    closeCheatBox();
    openAdmin();
  }else{
    const m=$('cheatMsg');
    m.textContent=v?'That code is not right.':'Type the code first.';
    m.classList.add('on');
    $('cheatInput').select();
  }
}

(function wireCheatBox(){
  const inp=$('cheatInput');
  if(inp)inp.addEventListener('keydown',e=>{
    e.stopPropagation();
    if(e.key==='Enter'){e.preventDefault();submitCheat();}
    else if(e.key==='Escape'){e.preventDefault();closeCheatBox();}
  });
  const go=$('cheatGo');if(go)go.addEventListener('click',submitCheat);
  const cancel=$('cheatCancel');if(cancel)cancel.addEventListener('click',closeCheatBox);
})();
function openAdmin(){
  if(!adminUnlocked)return;
  if(inventoryOpen)closeInventory();if(mapOpen)closeMap();
  if(state==='play')state='admin';
  $('adminPanel').hidden=false;
  $('mobhp').hidden=true;
  refreshMorphUi();
  try{document.exitPointerLock();}catch(_){}
  for(const k in keys)keys[k]=false;
}
function closeAdmin(){
  $('adminPanel').hidden=true;
  if(state==='admin'){state='play';reqLock();}
}
function adminTeleport(x,z,label){
  breakFree();
  if(P.car)exitCar(true);
  if(P.ride)dismountRide();
  P.x=x;P.z=z;P.jy=0;P.jv=0;P.kx=0;P.kz=0;P.fl=0;
  P.baseY=0;P.floor=0;P.tower=-1;P.lift=null;climbing.place(P);
  P.biome=biomeAt(x,z);
  burst(x,.9,z,0xffe08a,18);
  adminMsg('Teleported to '+label);
  closeAdmin();
}
/* where the crosshair meets the ground — used to place spawns and the tornado */
function aimSpawnPoint(maxD){
  maxD=maxD||200;
  const f=fwdVec(),eye=1.7+P.gy+(P.baseY||0)+(P.jy||0),rk=climbing.rock(P.x,eye,P.z,f.x,f.y,f.z,maxD);
  let x,z;
  if(rk<maxD){x=P.x+f.x*rk;z=P.z+f.z*rk;}
  else if(f.y<-.006){
    const t=Math.min(maxD,eye/Math.max(.006,-f.y));
    x=P.x+f.x*t;z=P.z+f.z*t;
  }else{
    const fl=Math.hypot(f.x,f.z)||1;
    x=P.x+f.x/fl*Math.min(18,maxD);z=P.z+f.z/fl*Math.min(18,maxD);
  }
  const d=Math.hypot(x,z);
  if(d>2520){x*=2520/d;z*=2520/d;}
  return {x,z};
}
function adminAllFood(){
  P.hunger=HUNGER_MAX;P.hungerWarn=false;P.starve=0;updateHunger();
  const base=aimSpawnPoint(80);
  for(let i=0;i<10;i++){
    const a=i*2.399963,r=.8+Math.sqrt(i)*1.05;
    dropMeat(base.x+Math.cos(a)*r,base.z+Math.sin(a)*r);
  }
  adminMsg('All food granted — hunger full and 10 meat dropped at your crosshair');
}
function adminKillAllAnimals(){
  if(P.ride)dismountRide();
  if(P.holding)release();
  let n=0;
  const wipe=(arr,color)=>{
    arr.slice().forEach(a=>{
      const p=a.g.position;
      burst(p.x,Math.max(.15,p.y),p.z,color,6);
      scene.remove(a.g);
      const i=arr.indexOf(a);if(i>=0)arr.splice(i,1);
      n++;
    });
  };
  cows.slice().forEach(a=>{killEdible(a,'cow',true);n++;});
  bulls.slice().forEach(a=>{killEdible(a,'bull',true);n++;});
  pets.slice().forEach(a=>{killEdible(a,a.kind,true);n++;});
  hoppers.slice().forEach(a=>{killEdible(a,'hopper',true);n++;});
  wipe(fishes,0xbfe6ff);wipe(bees,0xf2c230);wipe(butterflies,0xffb050);wipe(birds,0xf4efe6);wipe(ants,0x8a2a1a);
  tornadoes.forEach(T=>T.dropped.clear());
  adminMsg('Killed '+n+' animals — the pasture is clear');
}
function adminSpawnEverything(at){
  const base=at||aimSpawnPoint(200);
  const kinds=['cow','bull','hopper','fish','eel','bee','butterfly','bird','ant','cat','dog','horse','bear','deer','bunny','wolf','sheep','chicken','camel','cobra','snake','penguin','snowbear','lion','tiger','elephant','zebra','meerkat','locust','human','farmer','traveler','hunter','bale','rock','barrel','chest','meat','biggame'];
  insects.newKinds.forEach(k=>kinds.push(k));
  kinds.forEach((kind,i)=>{
    const a=i*2.39996323,r=1.2+Math.sqrt(i)*1.6;
    adminSpawn(kind,{x:base.x+Math.cos(a)*r,z:base.z+Math.sin(a)*r},true);
  });
  adminMsg('Spawned everything — '+kinds.length+' creatures and things around your crosshair');
}
function adminSpawn(kind,at,quiet){
  if(kind==='everything'){adminSpawnEverything(at);return;}
  /* the spawn lands under the crosshair */
  const base=at||aimSpawnPoint(200);
  const x=base.x,z=base.z;
  let a=null;
  if(kind==='cow'){spawnCow({x,z});a=cows[cows.length-1];}
  else if(kind==='bull'){spawnBull(false,{x,z});a=bulls[bulls.length-1];}
  else if(kind==='hopper'){spawnHopper({x,z});a=hoppers[hoppers.length-1];}
  else if(kind==='fish'){a=spawnFishAt(x,z);}
  else if(kind==='eel'){a=spawnEelAt(x,z);}
  else if(insects.has(kind)){a=insects.spawn(kind,x,z,{admin:true});}
  else if(kind==='bird'){spawnBird();a=birds[birds.length-1];}
  else if(kind==='human'||kind==='farmer'||kind==='traveler'||kind==='hunter'){spawnPerson({x,z,r:6,role:kind==='human'?'villager':kind});a=persons[persons.length-1];}
  else if(kind==='bale'||kind==='rock'||kind==='barrel'){spawnProp(kind,true);a=props[props.length-1];}
  else if(kind==='chest'){a=spawnChest(x,z);}
  else if(kind==='meat'){a=dropMeat(x,z);}
  else if(kind==='sword'){P.swords.add(P.swordIdx);P.sword=true;updateGearHud();if(!quiet)adminMsg('Sword granted — holster your guns to swing it');return;}
  else if(kind==='pistol'||kind==='shotgun'||kind==='rifle'||kind==='ak47'||kind==='biggame'){
    const ids=['pistol','shotgun','rifle','ak47','biggame'];
    const gi=ids.indexOf(kind);
    giveGun(gi,true);
    if(!quiet)adminMsg('Granted '+GUN_DEFS[gi].name+' and full ammo');
    return;
  }
  else{spawnPet(kind,undefined,{x,z});a=pets[pets.length-1];}
  if(a){
    a.adminRoam=true;
    if(a.pet)a.biome=null;
    a.adminSpawned=true;
    a.g.position.set(x,a.bee?rnd(1.2,2.4):a.butterfly?rnd(.8,2.2):a.fish?.15:0,z);
    a.g.rotation.y=Math.atan2(P.x-x,P.z-z);
    if(insects.has(kind))a.g.position.y+=climbing.groundAt(x,z,P.gy,P.inCave);else climbing.rest(a,.4,P.inCave);
    if(a.fish){a.land=true;a.L=null;a.jump=-1;}
    if(a.bird){a.state='ground';a.land=false;a.tx=x;a.tz=z;a.ty=0;a.eat=0;}
    if(a.ant){a.hill={x,z,fx:x+1,fz:z+1};a.out=false;a.carry=false;a.g.userData.crumb.visible=false;}
    if(a.person){a.knock=0;a.landed=false;a.y=0;a.st=0;a.moving=false;}
  }
  if(!quiet)adminMsg('Spawned '+kind+' at your crosshair');
}

/* ---------- weather tornado ---------- */
const tornadoes=[];
const TORNADO_LIFE=28,TORNADO_R=24,TORNADO_H=22;
function tornadoTex(){
  const cv=document.createElement('canvas');cv.width=128;cv.height=512;
  const ctx=cv.getContext('2d');
  /* a dark, mostly opaque base so the funnel reads as a solid storm column */
  ctx.fillStyle='rgba(38,41,45,.84)';ctx.fillRect(0,0,128,512);
  /* long vertical wisps of dark storm cloud (drawn three times so the
     texture tiles seamlessly around the funnel) */
  for(let i=0;i<180;i++){
    const x=rnd(0,128),w=rnd(1,8),y=rnd(-120,512),h=rnd(80,300);
    const tone=Math.round(rnd(26,112));
    const gr=ctx.createLinearGradient(0,y,0,y+h);
    gr.addColorStop(0,'rgba('+tone+','+tone+','+(tone+3)+',0)');
    gr.addColorStop(.5,'rgba('+tone+','+tone+','+(tone+3)+','+rnd(.3,.85).toFixed(2)+')');
    gr.addColorStop(1,'rgba('+tone+','+tone+','+(tone+3)+',0)');
    ctx.fillStyle=gr;
    for(const xx of [x-128,x,x+128])ctx.fillRect(xx,y,w,h);
  }
  /* faint horizontal bands give the funnel a churning, layered look */
  for(let i=0;i<30;i++){
    const y=rnd(0,512),h=rnd(2,12);
    ctx.fillStyle='rgba(14,15,17,'+rnd(.08,.2).toFixed(2)+')';
    ctx.fillRect(0,y,128,h);
  }
  const tex=new THREE.CanvasTexture(cv);
  tex.wrapS=tex.wrapT=THREE.RepeatWrapping;tex.repeat.set(2.4,1.3);
  return tex;
}
function tornadoDustTex(){
  const cv=document.createElement('canvas');cv.width=cv.height=128;
  const ctx=cv.getContext('2d');
  const gr=ctx.createRadialGradient(64,64,4,64,64,62);
  gr.addColorStop(0,'rgba(255,255,255,.85)');
  gr.addColorStop(.35,'rgba(255,255,255,.45)');
  gr.addColorStop(.75,'rgba(255,255,255,.12)');
  gr.addColorStop(1,'rgba(255,255,255,0)');
  ctx.fillStyle=gr;ctx.fillRect(0,0,128,128);
  /* granular noise so the base reads as dust, not a soft spotlight */
  for(let i=0;i<260;i++){
    const a=rnd(0,TAU),r=Math.sqrt(rand())*58,x=64+Math.cos(a)*r,y=64+Math.sin(a)*r;
    ctx.fillStyle='rgba(255,255,255,'+rnd(.05,.22).toFixed(2)+')';
    ctx.fillRect(x,y,rnd(1,3),rnd(1,3));
  }
  return new THREE.CanvasTexture(cv);
}
function tornadoFunnelGeometry(scale,lean){
  const pts=[],N=48;
  for(let i=0;i<=N;i++){
    const t=i/N;
    pts.push(new THREE.Vector2(Math.max(.04,(1.0+Math.pow(t,1.7)*9.0)*scale),t*TORNADO_H));
  }
  const geo=new THREE.LatheGeometry(pts,28);
  const pa=geo.attributes.position;
  for(let v=0;v<pa.count;v++){
    const x=pa.getX(v),y=pa.getY(v),z=pa.getZ(v);
    const a=Math.atan2(z,x);
    const k=1+Math.sin(y*2.2+a*3+Math.sin(y*.7)*2)*.045;
    pa.setX(v,x*k+Math.sin((y/TORNADO_H)*Math.PI*.9)*lean);
    pa.setZ(v,z*k);
  }
  geo.computeVertexNormals();
  return geo;
}
function buildTornado(){
  const g=new THREE.Group(),segs=[],inner=[],H=TORNADO_H;
  const tex=tornadoTex(),innerTex=tex.clone();innerTex.needsUpdate=true;
  tex.repeat.set(2.2,1.8);innerTex.repeat.set(1.7,2.2);
  const outer=new THREE.Mesh(tornadoFunnelGeometry(1,1.1),new THREE.MeshBasicMaterial({map:tex,color:0xffffff,transparent:true,opacity:.9,side:THREE.DoubleSide,depthWrite:false}));
  outer.userData={spin:.32,op:.9};
  g.add(outer);segs.push(outer);
  const innerMesh=new THREE.Mesh(tornadoFunnelGeometry(.66,.7),new THREE.MeshBasicMaterial({map:innerTex,color:0x303234,transparent:true,opacity:.55,side:THREE.DoubleSide,depthWrite:false}));
  innerMesh.userData={spin:-.5,op:.55};
  g.add(innerMesh);inner.push(innerMesh);
  /* heavy dark storm cloud riding on top of the funnel */
  const cloud=new THREE.Group(),cloudMats=[];
  const mkCloudMat=(color,op)=>{const m=new THREE.MeshBasicMaterial({color,transparent:true,opacity:op});m.userData.op=op;cloudMats.push(m);return m;};
  const cloudDark=mkCloudMat(0x34363a,.94),cloudMid=mkCloudMat(0x45484c,.92),cloudLight=mkCloudMat(0x5a5e62,.9);
  const shelf=new THREE.Mesh(new THREE.SphereGeometry(17,20,10,0,TAU,0,Math.PI*.62),cloudDark);
  shelf.scale.set(1,.55,1);shelf.position.y=1.5;cloud.add(shelf);
  const cloudBase=new THREE.Mesh(new THREE.CylinderGeometry(17.5,13.5,2.6,26),cloudMid);
  cloudBase.position.y=-1.8;cloud.add(cloudBase);
  for(let i=0;i<22;i++){
    const r=rnd(3.2,6.4),a=rnd(0,TAU),rad=Math.sqrt(rand())*13;
    const puff=new THREE.Mesh(new THREE.SphereGeometry(r,10,7),i%3?cloudMid:i%2?cloudDark:cloudLight);
    puff.position.set(Math.cos(a)*rad,rnd(-1.2,2.6),Math.sin(a)*rad);
    puff.scale.y=rnd(.5,.8);
    puff.rotation.y=rnd(0,TAU);
    cloud.add(puff);
  }
  const cloudY=H+3.4;
  cloud.position.y=cloudY;g.add(cloud);
  /* the dusty debris cloud boiling around the touchdown point */
  const dustMap=tornadoDustTex(),dustDiscs=[];
  const mkDust=(size,color,op,y)=>{
    const m=new THREE.Mesh(new THREE.PlaneGeometry(size,size),new THREE.MeshBasicMaterial({map:dustMap,color,transparent:true,opacity:op,side:THREE.DoubleSide,depthWrite:false}));
    m.rotation.x=-Math.PI/2;m.position.y=y;m.userData.op=op;
    g.add(m);dustDiscs.push(m);return m;
  };
  mkDust(42,0x9b8d76,.55,.16);
  mkDust(30,0x7a6f5c,.5,.24);
  /* billowing dust cloud boiling around the base */
  const dustCloud=new THREE.Group(),dustCloudMats=[];
  const mkDustMat=(color,op)=>{const m=new THREE.MeshBasicMaterial({color,transparent:true,opacity:op,depthWrite:false});m.userData.op=op;dustCloudMats.push(m);return m;};
  const dustLight=mkDustMat(0x8f816c,.24),dustDark=mkDustMat(0x6d6253,.28);
  for(let i=0;i<18;i++){
    const r=rnd(2.2,4.8),a=rnd(0,TAU),rad=rnd(1.2,8.5);
    const puff=new THREE.Mesh(new THREE.SphereGeometry(r,8,6),i%3?dustLight:dustDark);
    puff.position.set(Math.cos(a)*rad,rnd(.4,6.5),Math.sin(a)*rad);
    puff.scale.y=rnd(.45,.75);
    dustCloud.add(puff);
  }
  const haze=new THREE.Mesh(new THREE.SphereGeometry(7,12,8),mkDustMat(0x9a8b76,.16));
  haze.scale.set(1.35,.55,1.35);haze.position.y=1.4;dustCloud.add(haze);
  dustCloud.position.y=.2;
  g.add(dustCloud);
  const base=new THREE.Mesh(new THREE.TorusGeometry(3.9,1.1,6,26),new THREE.MeshBasicMaterial({color:0x8d816d,transparent:true,opacity:.5,depthWrite:false}));
  base.rotation.x=Math.PI/2;base.position.y=.5;g.add(base);
  const dust=new THREE.Mesh(new THREE.TorusGeometry(6.2,.7,5,28),new THREE.MeshBasicMaterial({color:0xa79a84,transparent:true,opacity:.32,depthWrite:false}));
  dust.rotation.x=Math.PI/2;dust.position.y=.7;g.add(dust);
  const debris=[],dmat=new THREE.MeshBasicMaterial({color:0x4c4640});
  for(let i=0;i<26;i++){
    const s=rnd(.12,.42);
    const m=new THREE.Mesh(new THREE.BoxGeometry(s,s*rnd(.5,1.7),s),dmat);
    const a=rnd(0,TAU),r=rnd(1.8,4.8),y=rnd(.2,H*.85);
    m.position.set(Math.cos(a)*r, y, Math.sin(a)*r);
    m.rotation.set(rnd(0,3),rnd(0,3),rnd(0,3));
    g.add(m);
    debris.push({m,a,r,y,sp:rnd(1.4,3.6),vy:rnd(2.2,4.5),rs:rnd(1,4)});
  }
  return {g,segs,inner,cloud,cloudMats,base,dust,dustDiscs,dustCloud,dustCloudMats,debris,H,cloudY,killY:H-1};
}
function setTornadoBtn(on){
  const b=$('abTornado');
  if(b){b.textContent=on?'Stop Tornado':'Start Tornado';b.classList.toggle('on',on);}
}
function spawnTornadoAt(x,z){
  const parts=buildTornado();
  parts.g.position.set(x,0,z);
  scene.add(parts.g);
  const T={...parts,nid:++tornadoSeq,x,z,vx:0,vz:0,age:0,t:0,hold:0,life:TORNADO_LIFE,dropped:new Set()};
  tornadoes.push(T);
  setTornadoBtn(true);
  return T;
}
function startTornado(){
  if(tornadoes.length){stopTornado();return;}
  if(!stormActive)startStorm(true);
  const aim=aimSpawnPoint(900);
  spawnTornadoAt(aim.x,aim.z);
  let two=false;
  if(rand()<.16){
    const a=rnd(0,TAU),d=rnd(70,130);
    spawnTornadoAt(aim.x+Math.cos(a)*d,aim.z+Math.sin(a)*d);
    two=true;
  }
  toast(two?'Two tornadoes touch down!':'A tornado touches down!');
  adminMsg(two?'Two tornadoes started — they lift animals and you':'A tornado started where you aimed — it will lift animals and you');
  closeAdmin();
}
/* natural weather: tornadoes only form while a storm is over the pasture, and
 * most storms never produce one */
function startTornadoEvent(single){
  if(!stormActive||tornadoes.length)return 0;
  const n=single?1:(rand()<.16?2:1);
  for(let i=0;i<n;i++){const sp=nearSpot(80,155,24,null,true);spawnTornadoAt(sp.x,sp.z);}
  toast(n>1?'Two tornadoes touch down!':'A tornado touches down!');
  return n;
}
function moveTornadoHere(){
  const aim=aimSpawnPoint(900);
  if(!tornadoes.length){
    if(!stormActive)startStorm(true);
    spawnTornadoAt(aim.x,aim.z);
    toast('A tornado touches down!');
  }else{
    const T=tornadoes[0];
    T.x=aim.x;T.z=aim.z;T.hold=6;
    T.g.position.set(aim.x,0,aim.z);
    adminMsg('Tornado moved to your crosshair');
  }
  closeAdmin();
}
function stopTornado(){
  if(!tornadoes.length)return;
  tornadoes.forEach(T=>{T.age=Math.max(T.age,T.life);});
  setTornadoBtn(false);
  toast(tornadoes.length>1?'The tornadoes break apart':'The tornado breaks apart');
}
function removeTornado(T){
  if(!T)return;
  if(P.tornado===T)releasePlayerTornado();
  dropGuests(T);
  scene.remove(T.g);
  T.g.traverse(o=>{if(o.geometry)o.geometry.dispose();if(o.material){if(o.material.map)o.material.map.dispose();o.material.dispose();}});
  T.dropped.forEach(a=>{if(a&&a.g){a.g.position.y=0;climbing.rest(a);a.tornadoed=false;}});
  T.dropped.clear();
  const i=tornadoes.indexOf(T);if(i>=0)tornadoes.splice(i,1);
  setTornadoBtn(tornadoes.length>0);
}
/* carried all the way into the storm cloud: the animal dies there */
function tornadoKill(T,a){
  const p=a.g.position;
  burst(p.x,p.y+.2,p.z,0xe8f1f4,10);
  netGone(a);
  scene.remove(a.g);
  let i=cows.indexOf(a);if(i>=0)cows.splice(i,1);
  i=pets.indexOf(a);if(i>=0)pets.splice(i,1);
  i=bulls.indexOf(a);if(i>=0)bulls.splice(i,1);
  i=hoppers.indexOf(a);if(i>=0)hoppers.splice(i,1);
  T.dropped.delete(a);
}
/* the player gets the same ride as the animals, but it ends at the top */
function startPlayerTornado(T){
  if(P.tornado||state!=='play')return;
  breakFree();
  if(P.car)exitCar(true);
  if(P.ride)dismountRide();
  if(P.holding)release();
  P.tornado=T;P.tornadoCool=0;
  P.lift=null;P.baseY=0;P.floor=0;P.tower=-1;P.topY=-1e3; /* put down by the wind is not a fall */
  P.jy=0;P.jv=0;P.kx=0;P.kz=0;P.fl=0;P.bump=0;
  const fl=$('flash');
  if(fl){fl.classList.add('on');setTimeout(()=>fl.classList.remove('on'),140);}
  toast('The tornado snatches you off the ground!');
}
function releasePlayerTornado(){
  if(!P.tornado)return;
  P.tornado=null;P.tornadoCool=4;
  P.jv=0;
}
function suckPlayer(T,dt){
  if(state!=='play'||P.hp<=0||P.heldBy)return;
  if(!P.tornado){
    if(netRole==='client')return; /* the host says when it has us */
    if((P.tornadoCool||0)>0||P.inCave)return;
    const dx0=P.x-T.x,dz0=P.z-T.z;
    if(Math.hypot(dx0,dz0)>TORNADO_R)return;
    startPlayerTornado(T);
    if(!P.tornado)return;
  }
  if(P.tornado!==T)return;
  const dx=P.x-T.x,dz=P.z-T.z,d=Math.hypot(dx,dz);
  const q=1-Math.min(d,TORNADO_R)/TORNADO_R;
  const nx=d>.001?dx/d:1,nz=d>.001?dz/d:0;
  const swirl=6+q*9,inward=2.5+q*4.5;
  P.x+=(-nz*swirl-nx*inward)*dt;
  P.z+=(nx*swirl-nz*inward)*dt;
  P.jy=Math.min(T.killY,P.jy+dt*(5+q*12));
  /* keep the ride inside the widening funnel instead of flinging off sideways */
  const rMax=4+P.jy*.32,rx=P.x-T.x,rz=P.z-T.z,rd=Math.hypot(rx,rz);
  if(rd>rMax){P.x=T.x+rx/rd*rMax;P.z=T.z+rz/rd*rMax;}
  yaw+=dt*(1.2+q*2.6);
  P.kx=0;P.kz=0;P.jv=0;P.fl=0;P.bump=0;
  if(P.jy>=T.killY-.001){
    P.jy=T.killY;
    if(netRole==='client')return; /* and when it is over */
    if(godMode){releasePlayerTornado();toast('Never Die shrugs off the tornado');}
    else die('tornado');
  }
}
function suckAnimals(T,dt){
  const tx=T.x,tz=T.z,R=TORNADO_R,caught=[];
  for(const arr of [cows,bulls,pets,hoppers])for(const a of arr){
    if(!a||!a.g||a.held||a.ridden)continue;
    const p=a.g.position,dx=p.x-tx,dz=p.z-tz;
    if(Math.hypot(dx,dz)<=R)caught.push(a);
  }
  for(const a of caught){
    const p=a.g.position,dx=p.x-tx,dz=p.z-tz,d=Math.hypot(dx,dz);
    const q=1-Math.min(d,R)/R,nx=d>.001?dx/d:1,nz=d>.001?dz/d:0;
    const swirl=7+q*11,inward=2.5+q*5;
    p.x+=(-nz*swirl-nx*inward)*dt;
    p.z+=(nx*swirl-nz*inward)*dt;
    p.y=Math.min(T.killY+(T.gy||0),p.y+dt*(4.5+q*16));
    a.g.rotation.y+=dt*swirl*.8;
    a.tornadoed=true;T.dropped.add(a);
    if(p.y>=T.killY+(T.gy||0))tornadoKill(T,a);
  }
}
function updateTornado(dt){
  for(let ti=tornadoes.length-1;ti>=0;ti--){
    const T=tornadoes[ti];
    T.age+=dt;T.t+=dt;
    const dying=T.age>T.life;
    const k=dying?clamp(1-(T.age-T.life)/1.8,0,1):1;
    T.x+=T.vx*dt;T.z+=T.vz*dt;
    const edge=Math.hypot(T.x,T.z);
    if(edge>2520){T.vx=-T.x/edge*5.5;T.vz=-T.z/edge*5.5;}
    const turn=Math.atan2(T.vx,T.vz)+Math.sin(T.age*.5)*.4*dt;
    T.hold=(T.hold||0)-dt;
    const spd=dying?2.2:(T.hold>0?0:5.5);
    T.vx=Math.sin(turn)*spd;T.vz=Math.cos(turn)*spd;
    T.gy=(T.gy||0)+(climbing.heightAt(T.x,T.z)-(T.gy||0))*Math.min(1,dt*1.5);
    T.g.position.set(T.x+Math.sin(T.age*1.7)*1.1,T.gy,T.z+Math.cos(T.age*1.3)*1.1);
    T.segs.forEach((m,i)=>{
      m.rotation.y+=dt*m.userData.spin*(1+Math.sin(T.age*.8+i)*.15);
      m.scale.set(1+Math.sin(T.age*2+i)*.03,1,1+Math.sin(T.age*2+i)*.03);
      m.material.opacity=m.userData.op*k;
    });
    if(T.inner)T.inner.forEach((m,i)=>{
      m.rotation.y+=dt*m.userData.spin*(1+Math.sin(T.age*.9+i)*.2);
      m.material.opacity=m.userData.op*k;
    });
    T.cloud.rotation.y+=dt*.28;
    T.cloud.position.y=T.cloudY+Math.sin(T.age*.8)*.55;
    T.cloudMats.forEach(m=>{m.opacity=m.userData.op*k;});
    T.base.material.opacity=.5*k;T.base.rotation.z+=dt*2.2;
    T.dust.material.opacity=.32*k;T.dust.rotation.z-=dt*3.4;T.dust.scale.setScalar(1+Math.sin(T.age*2.6)*.06);
    if(T.dustDiscs)T.dustDiscs.forEach((m,i)=>{
      m.rotation.z+=dt*(i?.35:-.22);
      m.material.opacity=m.userData.op*k;
      m.scale.setScalar(1+Math.sin(T.age*1.8+i*1.7)*.08);
    });
    if(T.dustCloud){
      T.dustCloud.rotation.y+=dt*.55;
      T.dustCloud.position.y=.2+Math.sin(T.age*1.3)*.18;
      T.dustCloudMats.forEach(m=>{m.opacity=m.userData.op*k;});
    }
    T.debris.forEach(d=>{
      d.a+=d.sp*dt;d.y+=d.vy*dt;
      if(d.y>20){d.y=.2;d.a=rnd(0,TAU);}
      d.r=1.4+d.y*.24;
      d.m.position.set(Math.cos(d.a)*d.r,d.y,Math.sin(d.a)*d.r);
      d.m.rotation.x+=d.rs*dt;d.m.rotation.z+=d.rs*.7*dt;
      d.m.visible=k>.25;
    });
    if(!dying){
      if(netRole!=='client')suckAnimals(T,dt);
      suckPlayer(T,dt);
      suckGuests(T,dt);
      T.dropped.forEach(a=>{
        if(!a||!a.g){T.dropped.delete(a);return;}
        if(a.held){a.tornadoed=false;T.dropped.delete(a);return;}
        const dx=a.g.position.x-T.g.position.x,dz=a.g.position.z-T.g.position.z;
        if(Math.hypot(dx,dz)>TORNADO_R*1.15){
          const gh=climbing.heightAt(a.g.position.x,a.g.position.z);a.g.position.y=Math.max(gh,a.g.position.y-dt*6);
          if(a.g.position.y<=gh+.001){a.g.position.y=0;climbing.rest(a);a.tornadoed=false;T.dropped.delete(a);}
        }
      });
    }else{
      if(P.tornado===T)releasePlayerTornado();
      dropGuests(T);
      T.dropped.forEach(a=>{
        if(!a||!a.g){T.dropped.delete(a);return;}
        if(a.held){a.tornadoed=false;T.dropped.delete(a);return;}
        const gh=climbing.heightAt(a.g.position.x,a.g.position.z);a.g.position.y=Math.max(gh,a.g.position.y-(8*k+1.6)*dt);
        if(a.g.position.y<=gh+.001){a.g.position.y=0;climbing.rest(a);a.tornadoed=false;T.dropped.delete(a);}
      });
    }
    if(T.age>T.life+1.9)removeTornado(T);
  }
}
(function wireAdmin(){
  const on=(id,fn)=>{const el=$(id);if(el)el.addEventListener('click',fn);};
  on('adminBtn',openAdmin);
  on('abClose',closeAdmin);
  on('abGuns',()=>{grantGuns();adminMsg('All weapons and ammo granted — sword included');});
  on('abAllFood',()=>adminAllFood());
  on('abHolster',()=>{if(guns.armed)holsterGuns();else grantGuns();adminMsg(guns.armed?'Guns drawn':'Guns holstered');});
  on('abHeal',()=>{P.hp=HEART_MAX;updateHearts();adminMsg('Hearts refilled');});
  on('abFeed',()=>{P.hunger=HUNGER_MAX;P.starve=0;P.hungerWarn=false;updateHunger();adminMsg('Hunger refilled');});
  on('abGod',()=>{
    godMode=!godMode;
    if(godMode){P.hp=HEART_MAX;P.hunger=HUNGER_MAX;P.starve=0;P.hungerWarn=false;updateHearts();updateHunger();}
    const b=$('abGod');
    b.textContent='Never Die: '+(godMode?'ON':'OFF');b.classList.toggle('on',godMode);
    adminMsg('Never Die '+(godMode?'ON':'OFF'));
  });
  on('abOneShot',()=>{setOneShot(!adminOneShot);adminMsg('One-shot kill '+(adminOneShot?'ON':'OFF'));});
  on('abKillAll',()=>adminKillAllAnimals());
  on('abInf',()=>{
    guns.infAmmo=!guns.infAmmo;const b=$('abInf');
    b.textContent='Infinite Ammo: '+(guns.infAmmo?'ON':'OFF');b.classList.toggle('on',guns.infAmmo);
    updateAmmoHud();adminMsg('Infinite ammo '+(guns.infAmmo?'ON':'OFF'));
  });
  on('abFly',()=>setFly(!adminFly));
  on('abLift',()=>{setLiftAll(!adminLift);adminMsg('Lift everything '+(adminLift?'ON':'OFF'));});
  on('abDay',()=>{dayT=.24;adminMsg('Morning light');});
  on('abNight',()=>{dayT=.62;adminMsg('Night falls');});
  on('abDesert',()=>adminTeleport(DESERT.x,DESERT.z,'the desert'));
  on('abSnow',()=>adminTeleport(SNOWZ.x,SNOWZ.z,'the snowfield'));
  on('abSavanna',()=>adminTeleport(SAVAN.x,SAVAN.z,'the savanna'));
  on('abHome',()=>adminTeleport(0,6,'home'));
  on('abSpawn',()=>adminSpawn($('abKind').value));
  on('abSpawnAll',()=>adminSpawnEverything());
  on('abMorphBtn',()=>applyMorph($('abMorphKind').value));
  on('abMorphRestore',()=>restoreMorph());
  on('abChest',()=>{spawnChestInFront();closeAdmin();});
  on('abTornado',()=>{if(tornadoes.length)stopTornado();else startTornado();});
  on('abTornadoHere',moveTornadoHere);
})();

/* ---------- invite panel ---------- */
(function wireInvite(){
  const on=(id,fn)=>{const el=$(id);if(el)el.addEventListener('click',fn);};
  on('inviteBtn',openInvite);
  on('inviteClose',closeInvite);
  on('inviteCopy',copyInvite);
  on('inviteShare',shareInvite);
  on('inviteCloseRoom',leaveCurrentRoom);
  const panel=$('invitePanel');
  if(panel)panel.addEventListener('click',e=>{if(e.target===panel)closeInvite();});
  const link=$('inviteLink');
  if(link)link.addEventListener('focus',()=>link.select());
})();

/* ---------- connection-lost overlay ---------- */
(function wireNetLost(){
  const retry=$('netRetryBtn'),leave=$('netLeaveBtn');
  if(retry)retry.addEventListener('click',()=>{
    if(netRole!=='client')return;
    netFatal=false;
    netReconnectAttempts=0;
    hideNetLost();
    void reconnectClient();
  });
  if(leave)leave.addEventListener('click',()=>{void leaveCurrentRoom();});
})();

/* ---------- input ---------- */
window.addEventListener('keydown',e=>{
  const k=e.key.toLowerCase();
  if(inventoryOpen){
    if(!e.repeat&&(k==='escape'||k==='tab')){e.preventDefault();closeInventory();}
    return;
  }
  if(mapOpen){
    if(!e.repeat&&(k==='escape'||k==='n')){e.preventDefault();closeMap();}
    else if(k==='+'||k==='=')zoomMap(-1);else if(k==='-')zoomMap(1);
    return;
  }
  if(inviteOpen){
    if(k==='escape'){e.preventDefault();closeInvite();}
    return;
  }
  if(k==='f2'){
    if(e.repeat||state==='dead')return;
    e.preventDefault();
    if(netRole==='client'){toast('Admin is disabled in multiplayer');return;}
    if(adminUnlocked){openAdmin();return;}
    if(cheatOpen)closeCheatBox();else openCheatBox();
    return;
  }
  if(cheatOpen)return;
  if(k==='f3'){
    if(e.repeat)return;
    e.preventDefault();
    toggleThirdPerson();
    return;
  }
  if(state==='dead'){
    if(k==='enter'||k===' '){e.preventDefault();if(!e.repeat)respawn();}
    return;
  }
  if(k==='tab'){
    if(state==='play'&&!e.repeat){e.preventDefault();openInventory();}
    return;
  }
  if(k===' '||k.startsWith('arrow'))e.preventDefault();
  if(e.repeat)return;
  keys[k]=true;
  if(state!=='play')return;
  if(k==='i'){openInvite();return;}
  if(k==='n'){openMap();return;}
  if(k==='h'){eatFromBag();return;}
  if(k==='c'){if(!adminFly)stashFood();return;} /* in flight it means down */
  if(k==='r'){toggleRod();return;}
  /* E is the horn while you are behind the wheel instead of a punch/shot */
  if(P.car&&k==='e'){initAudio();carHorn();return;}
  if(netRole==='client'){
    if(k==='f'){
      /* cars are driven locally, so do not send a chest-sized use command */
      if(P.car||targetCar()){useGrab();return;}
      guestUse();return;
    }
    if(k==='e'){
      if(rod.equipped){fishAction();return;}
      if(guns.armed)shoot();
      else punch();
      return;
    }
    if(k==='p')return;
  }
  if(k==='f')useGrab();
  if(k==='t'&&!P.holding)talkNear();
  if(k==='e'){if(rod.equipped)fishAction();else if(guns.armed)shoot();else punch();}
  if(k==='g'){if(liftHere())rideLift(-1);else if(canLiftAll()){const r=targetRide();if(r)mountRide(r);}}
  if(k==='1')selectGun(0);
  if(k==='2')selectGun(1);
  if(k==='3')selectGun(2);
  if(k==='4')selectGun(3);
  if(k==='5')selectGun(4);
  if(k==='6')selectGun(5);
  if(k==='7')selectGun(6);
  if(k==='8')selectGun(7);
  if(k==='x'||k==='0')emptyHands();
  if(k==='q')cycleSword();
  if(k==='p')openAdmin();
  if(k==='v')cycleGun();
  if(k==='b')setFly(!adminFly);
  if(k==='m'){muted=!muted;if(master)master.gain.value=muted?0:.6;toast(muted?'Sound off':'Sound on');}
});
window.addEventListener('keyup',e=>{keys[e.key.toLowerCase()]=false;});
window.addEventListener('blur',()=>{for(const k in keys)keys[k]=false;});

let isPointerLocked=false;
document.addEventListener('pointerlockchange', () => {
    isPointerLocked = document.pointerLockElement === canvas;
});

/* fingers need every button on the screen: the pointer is only locked for a mouse */
let lastPointer=window.matchMedia&&matchMedia('(pointer:coarse)').matches?'touch':'mouse';
window.addEventListener('pointerdown',e=>{
  lastPointer=e.pointerType;
  if(lastPointer==='touch'&&document.pointerLockElement)document.exitPointerLock(); /* a laptop with a touch screen */
},true);
function reqLock(){
  if(lastPointer==='touch')return;
  try{
      if(!isPointerLocked) {
        const r=canvas.requestPointerLock();
        if(r&&r.catch)r.catch(()=>{});
      }
  }catch(_){}
}
document.addEventListener('mousemove',e=>{
  if(isPointerLocked&&state==='play'){yaw-=e.movementX*.0023;pitch=clamp(pitch-e.movementY*.0023,-1.45,1.45);}
});
let drag=null;
canvas.addEventListener('pointerdown',e=>{
  if(state!=='play')return;
  if(e.pointerType==='mouse'){
    if(isPointerLocked){
      if(P.car){
        /* left click gets out, right click sounds the horn */
        if(e.button===2){initAudio();carHorn();}else useGrab();
        return;
      }
      if(e.button===2){
        fireHeld=true;
        if(netRole==='client'){
          if(rod.equipped){fishAction();}
          else if(guns.armed)shoot();
          else punch();
        }else if(rod.equipped)fishAction();
        else if(guns.armed)shoot();
        else punch();
      }
      else if(netRole==='client')guestUse();else useGrab();
      return;
    }
    reqLock();
    return;
  }
  if(drag)return;drag={id:e.pointerId,x:e.clientX,y:e.clientY,moved:0,t:performance.now(),mouse:e.pointerType==='mouse'};
  try{canvas.setPointerCapture(e.pointerId);}catch(_){}
});
canvas.addEventListener('pointermove',e=>{
  if(!drag||drag.id!==e.pointerId||state!=='play')return;
  const dx=e.clientX-drag.x,dy=e.clientY-drag.y;drag.x=e.clientX;drag.y=e.clientY;drag.moved+=Math.abs(dx)+Math.abs(dy);
  yaw-=dx*.005;pitch=clamp(pitch-dy*.004,-1.45,1.45);
});
canvas.addEventListener('pointerup',e=>{
  if(!drag||drag.id!==e.pointerId)return;
  if(drag.mouse&&drag.moved<8&&performance.now()-drag.t<300){if(netRole==='client')guestUse();else useGrab();}
  drag=null;
});
canvas.addEventListener('pointercancel',()=>{drag=null;});
canvas.addEventListener('contextmenu',e=>e.preventDefault());
window.addEventListener('mouseup',()=>{fireHeld=false;});
window.addEventListener('blur',()=>{fireHeld=false;});

if(window.matchMedia&&matchMedia('(pointer:coarse)').matches)document.body.classList.add('touch');
window.addEventListener('touchstart',()=>{document.body.classList.add('touch');resize();},{passive:true,once:true});
resize();
const stick=$('stick'),knob=$('knob');let stickId=null;
function stickMove(e){
  const r=stick.getBoundingClientRect(),cx=r.left+r.width/2,cy=r.top+r.height/2;
  let dx=e.clientX-cx,dy=e.clientY-cy;const m=Math.hypot(dx,dy),R=r.width*.39;if(m>R){dx=dx/m*R;dy=dy/m*R;}
  joy.x=dx/R;joy.y=dy/R;knob.style.transform='translate('+dx+'px,'+dy+'px)';
}
stick.addEventListener('pointerdown',e=>{e.preventDefault(); stickId=e.pointerId;try{stick.setPointerCapture(e.pointerId);}catch(_){}stickMove(e);});
stick.addEventListener('pointermove',e=>{if(e.pointerId===stickId)stickMove(e);});
function stickEnd(e){if(e.pointerId!==stickId)return;stickId=null;joy.x=joy.y=0;knob.style.transform='';}
stick.addEventListener('pointerup',stickEnd);stick.addEventListener('pointercancel',stickEnd);
$('btnGrab').addEventListener('pointerdown',e=>{
  e.preventDefault();
  adminTap('lift');
  if(netRole==='client'){
    if(P.car||targetCar()){useGrab();return;}
    guestUse();
  }else useGrab();
});
$('prompt').addEventListener('pointerdown',e=>{
  e.preventDefault();
  const a=e.target.dataset&&e.target.dataset.a;
  if(a==='talk'){talkNear();return;}
  if(a==='pack'){stashFood();return;}
  if(netRole==='client'){
    if(a==='ride'&&(P.car||targetCar())){useGrab();return;}
    if(a==='shoot')shoot();
    else if(a==='punch')punch();
    else sendUseCommand();
    return;
  }
  if(a==='ride')useGrab();
  else if(a==='rideg'){const r=targetRide();if(r)mountRide(r);}
  else if(a==='lift')useGrab();
  else if(a==='liftdown')rideLift(-1);
  else if(a==='chest')useGrab();
  else if(a==='use')useGrab();
  else if(a==='shoot')shoot();
  else if(a==='punch')punch();
  else if(a==='fish')fishAction();
  else if(a==='feed'&&P.holding){const t=findFeedTarget(P.holding);if(t)feedHeld(t);}
});
const bp=$('btnPunch');
if(bp)bp.addEventListener('pointerdown',e=>{
  e.preventDefault();
  if(P.car){initAudio();carHorn();return;}
  fireHeld=true;
  if(netRole==='client'){
    if(rod.equipped){fishAction();}
    else if(guns.armed)shoot();
    else punch();
  }else if(rod.equipped)fishAction();
  else if(guns.armed)shoot();
  else punch();
});
if(bp)['pointerup','pointercancel','pointerleave'].forEach(ev=>bp.addEventListener(ev,()=>{fireHeld=false;}));
const bj=$('btnJump');
bj.addEventListener('pointerdown',e=>{
  e.preventDefault();
  adminTap('jump');
  keys[' ']=true;
});
['pointerup','pointercancel','pointerleave'].forEach(ev=>bj.addEventListener(ev,()=>{keys[' ']=false;}));
/* phone shortcut: LIFT, JUMP, LIFT, JUMP opens the admin panel */
let adminTapSeq=0,adminTapAt=0;
function adminTap(step){
  const now=performance.now();
  if(now-adminTapAt>1600)adminTapSeq=0;
  adminTapAt=now;
  const pattern=['lift','jump','lift','jump'];
  if(step===pattern[adminTapSeq])adminTapSeq++;
  else adminTapSeq=step===pattern[0]?1:0;
  if(adminTapSeq<pattern.length)return;
  adminTapSeq=0;
  if(netRole==='client'){toast('Admin is disabled in multiplayer');return;}
  adminUnlock();
  openAdmin();
}

function beginPlay(){
  if(playStarted)return;
  playStarted=true;
  initAudio();
  $('menu').hidden=true;
  state='play';
  $('hud').hidden=false;
  const np=$('netPill'),nr=$('netRoom'),ib=$('inviteBtn');
  if(np)np.hidden=!boot;
  if(ib)ib.hidden=!boot;
  if(nr&&boot)nr.textContent=boot.room||'—';
  const g=$('btnGrab');if(g)g.textContent='LIFT';
  reqLock();
  if(netRole!=='solo')toast('Connected as '+(netSelfName||'player'));
}
$('play').addEventListener('click',beginPlay);
const respawnBtn=$('respawnBtn');
if(respawnBtn)respawnBtn.addEventListener('click',respawn);

/* ---------- baking: one draw call per joint instead of one per box ----------
   Every entity in these lists is baked the first time the loop sees it, before
   it is ever drawn (lib/fx/bake.js). Joints are whatever the model's
   userData or the entity object references; the rest of the model is merged.
   A list that is not named here is simply left as it was built. */
const baker=createBaker({THREE});
if(!PERF_OFF.grid)solidGrid=createSolidGrid(solids);
const _bakeKeep=[null],BAKE_OPTS={keep:_bakeKeep};
function bakeList(list){
  for(let i=0;i<list.length;i++){
    const e=list[i],g=e&&e.g;
    if(g&&!g._bakedRoot){_bakeKeep[0]=e;baker.bake(g,BAKE_OPTS);if(e.fruit&&e.nodes)detailGroup(g,e.nodes);}
  }
}
/* Small parts that are switched on and off one by one (the fruit on a bush)
   are hung in one group of their own, so the distance culler can drop them
   all at once without touching the flags the game itself sets on each. */
function detailGroup(g,nodes){
  if(PERF_OFF.lod||g._detail||!nodes.length)return;
  const d=new THREE.Group();d.name='detail';
  let size=0;
  g.updateMatrixWorld(true);
  for(let i=0;i<nodes.length;i++){
    const o=nodes[i]&&nodes[i].obj;
    if(!o||o.parent!==g)continue;
    _cullBox.setFromObject(o);
    if(!_cullBox.isEmpty())size=Math.max(size,_cullBox.max.x-_cullBox.min.x,_cullBox.max.y-_cullBox.min.y,_cullBox.max.z-_cullBox.min.z);
    d.add(o);
  }
  if(!d.children.length)return;
  g.add(d);g._detail=d;g._detailR=Math.max(LOD_MIN,size*LOD_PX);
}
/* an entity that is gone for good: release its GPU buffers now (the sweep in
   the loop catches the removals that do not come through here) */
function freeModel(g){if(!PERF_OFF.bake)baker.dispose(g);}
function bakeNewEntities(){
  if(PERF_OFF.bake)return;
  bakeList(cows);bakeList(bulls);bakeList(hoppers);bakeList(pets);bakeList(persons);
  bakeList(bees);bakeList(butterflies);bakeList(birds);bakeList(ants);
  bakeList(fishes);bakeList(seaFishes);bakeList(seaEels);bakeList(sharks);bakeList(whales);
  bakeList(crabs);bakeList(frogs);
  bakeList(props);bakeList(meats);bakeList(fruits);bakeList(chests);bakeList(CARS);
  _bakeKeep[0]=null;
}

/* Static scenery. A builder brackets what it adds to the scene with
   staticBegin()/staticEnd(); everything in between that carries no userData is
   gathered into ~128 m chunks, merged per material and frozen, so a whole
   village is a handful of draw calls and no per-frame matrix work. Anything
   inside that must keep moving has to be referenced from its top-level
   group's userData or from an entry of the `keep` array (turbine rotors). */
const STATIC_CELL=128;
let staticFrom=-1;
const staticPending=[];
function staticBegin(){staticFrom=scene.children.length;}
function staticEnd(keep){
  if(staticFrom<0||PERF_OFF.static){staticFrom=-1;return;}
  staticPending.push({list:scene.children.slice(staticFrom),keep});staticFrom=-1;
}
/* The merging itself waits until terra.bake() has read the floors and roads as
   separate meshes: merged, it could not tell them from walls, and grass would
   grow on them. */
function staticFlush(){staticPending.splice(0).forEach(p=>staticMerge(p.list,p.keep));}
function staticMerge(list,keep){
  const chunks=new Map(),opts={freeze:true,keep:keep?[keep]:null};
  for(let i=0;i<list.length;i++){
    const o=list[i];
    if(o.isInstancedMesh||!(o.isMesh||o.type==='Group'||o.type==='Object3D'))continue;
    let own=false;for(const _k in o.userData){own=true;break;}
    /* tagged objects (noCull landmarks, anything with part references) stay
       their own root; they are merged inside and frozen in place */
    if(own){if(o.children.length)baker.bake(o,opts);else matrixPass.freeze(o);continue;}
    const k=Math.floor(o.position.x/STATIC_CELL)+':'+Math.floor(o.position.z/STATIC_CELL);
    let c=chunks.get(k);
    if(!c){c=new THREE.Group();c.name='static-chunk';chunks.set(k,c);}
    c.add(o);
  }
  chunks.forEach(c=>{scene.add(c);baker.bake(c,opts);});
}

/* ---------- distance culling ----------
   Only world assets inside CULL_R of the player are rendered; the rest are
   hidden (their logic keeps running). A hysteresis band around the boundary
   stops flicker when walking near it. Set userData.noCull on a top-level
   object to keep it out of all of this. */
const KEEP=new Set([camera,hemiLight,sun,sun.target,sunVis,moonVis,starVis,
  grass,sand,foam,seabed,sea,avatar]);
const CULL_R=330,CULL_M=40;
/* Small things are dropped nearer than big ones: an object is hidden once it
   would cover about two pixels of an 800-pixel-tall view (distance = size *
   LOD_PX), never nearer than LOD_MIN, never farther than CULL_R. Shadows of
   small things go sooner still - under a third of a metre they are lost in
   the shadow map's blur anyway. lodK shrinks all of it on lower quality. */
const LOD_PX=230,LOD_MIN=30,SHADOW_TINY=.45,SHADOW_SMALL=1.2;
let lodK=1;
const _cullBox=new THREE.Box3();
/* per-object cull record, kept on the object (not in userData, which belongs
   to the game): the footprint relative to the object's own position, so it
   stays right for things that walk, and the current LOD decisions */
function cullInfo(o){
  const c={x0:0,x1:0,z0:0,z1:0,size:1e9,k:-1,in2:0,out2:0,vis:true,seen:false,sh:true,shR:1e9,off:null,det:true,warm:false};
  if(o.geometry||o.children.length){
    _cullBox.setFromObject(o);
    if(!_cullBox.isEmpty()){
      /* Measure the gap to the object's bounding box, not to its origin.
         Island groups are hundreds of metres wide: using the origin would
         hide the whole floor as soon as you walked away from its middle. */
      c.x0=_cullBox.min.x-o.position.x;c.x1=_cullBox.max.x-o.position.x;
      c.z0=_cullBox.min.z-o.position.z;c.z1=_cullBox.max.z-o.position.z;
      c.size=Math.max(c.x1-c.x0,c.z1-c.z0,_cullBox.max.y-_cullBox.min.y);
    }
  }
  /* the footprint alone, where other code looks it up (what is under a perching bird) */
  if(c.size<1e9)o.userData._cb={x0:c.x0,x1:c.x1,z0:c.z0,z1:c.z1};
  o._cull=c;return c;
}
function cullShadow(o,c,on){
  c.sh=on;
  if(on){
    if(c.off){for(let i=0;i<c.off.length;i++)c.off[i].castShadow=true;c.off.length=0;}
  }else{
    const off=c.off||(c.off=[]);
    o.traverse(m=>{if(m.isMesh&&m.castShadow){m.castShadow=false;off.push(m);}});
  }
}
function cullOne(o,px,pz,far){
  if(KEEP.has(o)||(o.isInstancedMesh&&!o._bounded)||o.userData.noCull)return;
  const c=o._cull||cullInfo(o);
  /* A host simulates for everyone, and a few rules read .visible (a bull
     only knocks over what can be seen): there the old fixed radius stays, so
     the simulation is the same whatever the host's own view is. */
  const host=netRole==='host'?32:0,key=lodK+far+host+cullView*100;
  if(c.k!==key){
    c.k=key;
    /* cells of instanced props carry their own range: trees stay until the
       fog has swallowed them, flowers only as far as they can be made out.
       `far` (the menu's view from above) lifts the caps: size alone decides. */
    const cap=far?1e6:cullView;
    let r=o._cullR?(o._cullR<INST_FAR?Math.max(INST_MIN,o._cullR*lodK):far?cap:o._cullR):
      PERF_OFF.lod||(host&&!far)?cap:Math.min(cap,Math.max(LOD_MIN,c.size*LOD_PX*lodK));
    /* from a mountain the fog opens up: past the usual radius only what would
       still cover about eight pixels is drawn */
    if(!far&&cullView>CULL_R)r=o._cullR?(o._cullR>=INST_FAR?Math.max(r,cullView):r):Math.min(r,Math.max(CULL_R,c.size*CULL_PER_M));
    const m=r>=CULL_R?CULL_M:Math.max(4,r*.12);
    c.in2=r*r;c.out2=(r+m)*(r+m);
    c.shR=PERF_OFF.lod||c.size>=SHADOW_SMALL?1e9:(c.size<SHADOW_TINY?9:28)*lodK;
  }
  const cx=o.position.x,cz=o.position.z;
  const x0=cx+c.x0,x1=cx+c.x1,z0=cz+c.z0,z1=cz+c.z1;
  const dx=px<x0?x0-px:px>x1?px-x1:0;
  const dz=pz<z0?z0-pz:pz>z1?pz-z1:0;
  const d2=dx*dx+dz*dz;
  if(!c.seen){c.seen=true;c.vis=d2<c.in2;o.visible=c.vis;}
  else if(c.vis){if(d2>c.out2){c.vis=false;o.visible=false;}}
  else if(d2<c.in2){c.vis=true;o.visible=true;}
  if(!c.vis)return;
  if(!c.warm){c.warm=true;warmQueue.push(o);}
  if(c.shR<1e8){
    const want=c.sh?d2<(c.shR+3)*(c.shR+3):d2<c.shR*c.shR;
    /* shade() may have switched shadows back on behind our back (put down) */
    if(want!==c.sh||(!want&&c.off&&c.off.length&&c.off[0].castShadow))cullShadow(o,c,want);
  }
  const det=o._detail;
  if(det){
    const r=o._detailR*lodK,want=c.det?d2<(r+4)*(r+4):d2<r*r;
    if(want!==c.det||det.visible!==want){c.det=want;det.visible=want;}
  }
}
/* Upload on approach, not on first sight. three.js sends a geometry to the
   GPU the first time it is drawn, so turning round used to upload everything
   that had come into range behind you in a single frame. Each object that
   enters the cull radius is instead drawn once with frustum culling off, a
   few objects per frame, which uploads it wherever the camera is looking. */
const WARM_PER_FRAME=8,warmQueue=[],warmHot=[];
const warmMesh=m=>{if(m.isMesh&&m.frustumCulled){m.frustumCulled=false;warmHot.push(m);}};
function warmStep(){
  for(let i=0;i<warmHot.length;i++)warmHot[i].frustumCulled=true;
  warmHot.length=0;
  if(PERF_OFF.warm){warmQueue.length=0;return;}
  let n=WARM_PER_FRAME;
  while(n>0&&warmQueue.length){
    const o=warmQueue.pop();
    /* hidden again or gone before its turn came: it queues afresh next time */
    if(!o.visible||!o.parent){if(o._cull)o._cull.warm=false;continue;}
    o.traverse(warmMesh);n--;
  }
}
/* Walks `budget` scene children per call (all of them when omitted), picking
   up where the last call stopped: the loop spreads one sweep over a fifth of
   a second instead of doing it in a single frame. In play everything is
   measured from the player. The menu's orbit view shows the whole island, so
   nothing is dropped for distance alone there - only what is too small to
   see from the camera, which is most of the draw calls. */
let cullMode=0,cullCursor=0;
/* how far things are kept: grows with height, in 40 m steps, as the fog does (updateSky) */
const CULL_PER_M=62;
let cullView=CULL_R;
function cullPass(budget){
  const menu=state==='menu';
  if(!menu&&state!=='play'&&state!=='admin')return;
  cullView=CULL_R+(menu?0:Math.floor(Math.max(0,scene.fog.far-380)*.92/40)*40);
  const kids=scene.children,n=kids.length;
  if(!n)return;
  let count=budget==null?n:Math.min(n,budget);
  const mode=menu?2:1;
  if(mode!==cullMode){cullMode=mode;cullCursor=0;count=n;for(let i=0;i<n;i++){const c=kids[i]._cull;if(c)c.seen=false;}}
  const px=menu?camera.position.x:P.x,pz=menu?camera.position.z:P.z,far=menu?16:0;
  if(cullCursor>=n)cullCursor=0;
  while(count-->0){
    cullOne(kids[cullCursor],px,pz,far);
    if(++cullCursor>=n)cullCursor=0;
  }
}

/* ---------- debug / perf probe ----------
   Read by tools/shot.mjs and the browser tests. Frame times are the raw gap
   between animation frames, before the simulation clamps dt. */
const PERF_N=240;
let perfPaused=false; /* __GH_DEBUG__.pause(): stop the simulation, keep rendering (pixel-exact comparisons) */
const perfBuf=new Float32Array(PERF_N);
/* Verification rig for the bake: every model the baker is let loose on, built
   once and shown either as built (a clone made before baking) or baked, on
   the same spot and in the same pose. tools/bakecheck.mjs screenshots both and
   counts the pixels that differ. */
let lineupSet=null;
function lineupBuild(){
  const items=[];
  const add=(name,g,ent)=>{if(g)items.push({name,g,ent:ent||null});};
  ['cat','dog','bunny','sheep','chicken','wolf','bear','deer','horse','camel','cobra','snake','crocodile','lizard',
   'penguin','snowbear','lion','tiger','elephant','zebra','meerkat','locust'].forEach(k=>add(k,buildPetMesh(k)));
  add('cow',buildCow());
  {const g=buildBull();g.userData.eyeMat=g.userData.eyeMat.clone();g.userData.eyeMat.emissiveIntensity=1.6;
    g.userData.head.children.forEach(ch=>{if(ch.userData&&ch.userData.eye)ch.material=g.userData.eyeMat;});add('bull',g);}
  add('hopper',buildHopper());
  ['villager','hunter','farmer'].forEach(r=>add(r,buildPerson(r)));
  add('bee',buildBee());add('butterfly',buildButterfly());add('bird',buildBird());add('ant',buildAnt());
  add('fish',buildFish());add('riverfish',buildRiverFish());add('eel',buildEel());
  add('seafish',buildSeaFish());add('shark',buildShark());add('whale',buildWhale());add('crab',buildCrab());add('frog',buildFrog());
  add('bale',buildBale());add('rock',buildRock());add('barrel',buildBarrel());add('meat',buildMeat());
  CAR_KINDS.forEach((k,i)=>{const g=buildCar(CAR_COLORS[i%CAR_COLORS.length],k);add('car-'+k,g,{wheels:g.userData.wheels,frontWheels:g.userData.frontWheels});});
  {const c=buildChest();add('chest',c.g,c);}
  Object.keys(FRUIT_DEFS).forEach(k=>add('fruit-'+k,buildFruitBush(k)));
  const box3=new THREE.Box3();
  items.forEach(it=>{
    const g=it.g,ud=g.userData;
    /* the joints, by their path from the root, so the clone can be posed alike */
    const refs=new Set(),seen=new Set();
    const scan=(v,d)=>{if(!v||typeof v!=='object'||seen.has(v))return;if(v.isObject3D){if(v!==g)refs.add(v);return;}
      if(v.isMaterial||d<=0)return;seen.add(v);if(Array.isArray(v))v.forEach(x=>scan(x,d-1));else if(Object.getPrototypeOf(v)===Object.prototype)for(const k in v)scan(v[k],d-1);};
    scan(ud,6);if(it.ent)scan(it.ent,3);
    const pathOf=o=>{const p=[];for(let n=o;n&&n!==g;n=n.parent)p.unshift(n.parent.children.indexOf(n));return p;};
    const paths=[...refs].filter(o=>{for(let n=o.parent;n;n=n.parent)if(n===g)return true;return false;}).map(o=>({o,path:pathOf(o)}));
    g.userData={};const raw=g.clone(true);g.userData=ud;
    it.joints=paths.map(q=>({baked:q.o,raw:q.path.reduce((n,i)=>n.children[i],raw)}));
    g.updateMatrixWorld(true);box3.setFromObject(g);
    it.size=box3.isEmpty()?1:Math.max(box3.max.x-box3.min.x,box3.max.y-box3.min.y,box3.max.z-box3.min.z);
    it.raw=raw;it.before=0;raw.traverse(o=>{if(o.isMesh)it.before++;});
    baker.bake(g,{keep:it.ent?[it.ent]:null,track:false});
    it.after=0;g.traverse(o=>{if(o.isMesh)it.after++;});
    raw.userData={noCull:true};g.userData.noCull=true;
    scene.add(raw);scene.add(g);
  });
  /* similar sizes share a page: a row of six, seen from a distance that fits them */
  items.sort((a,b)=>a.size-b.size);
  const pages=[];
  for(let i=0;i<items.length;){
    let n=1;while(n<6&&i+n<items.length&&items[i+n].size<items[i].size*2.6)n++;
    const row=items.slice(i,i+n);i+=n;
    const big=row[row.length-1].size,gap=Math.max(.5,big*1.15),dist=Math.max(1.6,big*2.3+gap*1.6);
    const px=40+pages.length*45,pz=-150;
    row.forEach((it,k)=>{
      const x=px+(k-(row.length-1)/2)*gap,z=pz-dist;
      [it.raw,it.g].forEach(o=>{o.position.set(x,o.position.y,z);o.rotation.y=.7;});
    });
    pages.push({x:px,z:pz,yaw:0,pitch:-.12,names:row.map(it=>it.name),meshes:row.map(it=>it.before+'>'+it.after)});
  }
  lineupSet={items,pages,posed:false};
}
function lineupShow(mode,pose){
  if(!lineupSet)lineupBuild();
  const L=lineupSet;
  if(!!pose!==L.posed){
    const k=pose?1:-1;L.posed=!!pose;
    L.items.forEach(it=>it.joints.forEach((j,i)=>{[j.baked,j.raw].forEach(o=>{o.rotation.x+=k*(.35+.07*(i%4));o.rotation.z+=k*(.18-.05*(i%3));});}));
  }
  L.items.forEach(it=>{it.raw.visible=mode==='raw'||mode==='both';it.g.visible=mode==='baked'||mode==='both';
    it.raw.position.x=it.g.position.x;if(mode==='both')it.raw.position.y=it.g.position.y+it.size*1.2;else it.raw.position.y=it.g.position.y;});
  return L.pages;
}
let perfI=0,perfCount=0;
function perfSample(ms){perfBuf[perfI]=ms;perfI=(perfI+1)%PERF_N;if(perfCount<PERF_N)perfCount++;}
/* CPU time per frame, split into simulation (update + camera + net), the
   renderer.render call, and the rest of the frame callback (culling). The
   frame time above is vsync-locked; these show the real headroom. */
const cpuUpd=new Float32Array(PERF_N),cpuRen=new Float32Array(PERF_N),cpuOth=new Float32Array(PERF_N);
let cpuI=0,cpuCount=0;
let perfRec=null; /* tools/perf.mjs records whole runs: [frame,update,render,other]* */
function cpuSample(u,r,o,f){
  cpuUpd[cpuI]=u;cpuRen[cpuI]=r;cpuOth[cpuI]=o;cpuI=(cpuI+1)%PERF_N;if(cpuCount<PERF_N)cpuCount++;
  if(perfRec)perfRec.push(f,u,r,o,renderer.info.memory.geometries,renderer.info.programs?renderer.info.programs.length:0);
}
function perfRecSummary(rec){
  const W=6,n=Math.floor(rec.length/W),col=k=>{const a=new Float32Array(n);for(let i=0;i<n;i++)a[i]=rec[i*W+k];return perfStat(a,n);};
  let o25=0,o33=0,o50=0,wi=0;
  for(let i=0;i<n;i++){const f=rec[i*W];if(f>25)o25++;if(f>33.4)o33++;if(f>50)o50++;if(f>rec[wi*W])wi=i;}
  /* the five frames with the most CPU work, and what was new in them */
  const idx=[];for(let i=1;i<n;i++)idx.push(i);
  idx.sort((a,b)=>(rec[b*W+1]+rec[b*W+2]+rec[b*W+3])-(rec[a*W+1]+rec[a*W+2]+rec[a*W+3]));
  const spikes=idx.slice(0,5).map(i=>({i,update:+rec[i*W+1].toFixed(2),render:+rec[i*W+2].toFixed(2),other:+rec[i*W+3].toFixed(2),
    newGeometries:rec[i*W+4]-rec[(i-1)*W+4],newPrograms:rec[i*W+5]-rec[(i-1)*W+5]}));
  return {frames:n,frame:col(0),update:col(1),render:col(2),other:col(3),hitches:{over25:o25,over33:o33,over50:o50},
    worst:n?{frame:+rec[wi*W].toFixed(2),update:+rec[wi*W+1].toFixed(2),render:+rec[wi*W+2].toFixed(2),other:+rec[wi*W+3].toFixed(2)}:null,spikes};
}
function perfStat(buf,n){
  if(!n)return {n:0};
  const a=Array.from(buf.subarray(0,n)).sort((x,y)=>x-y);
  let sum=0;for(let i=0;i<a.length;i++)sum+=a[i];
  return {n:a.length,avg:+(sum/a.length).toFixed(3),p50:+a[Math.floor(a.length*.5)].toFixed(3),
    p95:+a[Math.floor(a.length*.95)].toFixed(3),max:+a[a.length-1].toFixed(3)};
}
/* development only: it can grant admin powers, god mode and items */
if(typeof window!=='undefined'&&process.env.NODE_ENV!=='production'){
  window.__GH_DEBUG__={
    /* draw calls and GPU memory of the last rendered frame */
    get render(){
      const r=renderer.info;
      return {calls:r.render.calls,triangles:r.render.triangles,geometries:r.memory.geometries,
        textures:r.memory.textures,programs:r.programs?r.programs.length:0,
        pixelRatio:renderer.getPixelRatio(),sceneChildren:scene.children.length};
    },
    /* frame pacing over the last PERF_N frames, in milliseconds */
    get frame(){
      if(!perfCount)return {n:0};
      const a=Array.from(perfBuf.subarray(0,perfCount)).sort((x,y)=>x-y);
      let sum=0;for(let i=0;i<a.length;i++)sum+=a[i];
      const avg=sum/a.length;
      return {n:a.length,avg:+avg.toFixed(2),fps:+(1000/avg).toFixed(1),
        p50:+a[Math.floor(a.length*.5)].toFixed(2),p95:+a[Math.floor(a.length*.95)].toFixed(2),
        p99:+a[Math.min(a.length-1,Math.floor(a.length*.99))].toFixed(2),max:+a[a.length-1].toFixed(2)};
    },
    resetFrames(){perfI=0;perfCount=0;cpuI=0;cpuCount=0;crMs=0;crN=0;crMax=0;},
    /* CPU milliseconds per frame over the last PERF_N frames */
    get cpu(){return {update:perfStat(cpuUpd,cpuCount),render:perfStat(cpuRen,cpuCount),other:perfStat(cpuOth,cpuCount)};},
    /* record(true) starts logging every frame; record(false) stops and returns the summary */
    record(on){if(on){perfRec=[];return null;}const r=perfRec;perfRec=null;return r?perfRecSummary(r):null;},
    /* the mountains' plan, every blocker, and how the generated massifs came out */
    get mountains(){return {seed:worldSeed,mounts:MOUNTS,solids,river:HIGHLAND_RIVER&&HIGHLAND_RIVER.pts[0],land:mountainLand};},
    /* average / worst CPU ms per frame spent simulating and posing wildlife and people */
    get creatureCpu(){return {n:crN,avg:crN?+(crMs/crN).toFixed(3):0,max:+crMax.toFixed(3)};},
    get counts(){
      return {cows:cows.length,bulls:bulls.length,hoppers:hoppers.length,pets:pets.length,
        persons:persons.length,bees:bees.length,butterflies:butterflies.length,birds:birds.length,
        ants:ants.length,props:props.length,particles:feel?feel.fx.count:0,cars:CARS.length,insects:insects.counts()};
    },
    get state(){return {state,dayT:+dayT.toFixed(4),night:nightFlag,storm:+stormIntensity.toFixed(2),
      x:+P.x.toFixed(2),z:+P.z.toFixed(2),yaw:+yaw.toFixed(3),pitch:+pitch.toFixed(3),
      biome:biomeAt(P.x,P.z)||'home',hp:P.hp,found:found.size};},
    /* 0 = sunrise, .25 = noon, .5 = sunset, .75 = midnight */
    setDay(v){dayT=(((Number(v)||0)%1)+1)%1;},
    look(y,p){if(Number.isFinite(Number(y)))yaw=Number(y);if(Number.isFinite(Number(p)))pitch=clamp(Number(p),-1.5,1.5);},
    teleport(x,z){
      if(P.car)exitCar(true);
      if(P.ride)dismountRide();
      P.x=Number(x)||0;P.z=Number(z)||0;P.jy=0;P.jv=0;P.kx=0;P.kz=0;P.fl=0;
      P.baseY=0;P.floor=0;P.tower=-1;P.lift=null;P.biome=biomeAt(P.x,P.z);climbing.place(P);
      feel.teleported();
    },
    /* spawn n of an admin-spawnable kind in a fan in front of the player */
    spawn(kind,n){
      const f=fwdVec(),fl=Math.hypot(f.x,f.z)||1,count=Math.max(1,Math.min(40,Number(n)||1));
      for(let i=0;i<count;i++){
        const side=(i-(count-1)/2)*1.6,d=5+(i%3)*1.4;
        adminSpawn(kind,{x:P.x+f.x/fl*d-f.z/fl*side,z:P.z+f.z/fl*d+f.x/fl*side},true);
      }
      return count;
    },
    storm(on){if(on)startStorm(true);else endStorm(true);},
    /* --- creature probes --- */
    /* what every animal or person of a kind is doing right now ('*' for all) */
    creatures(kind){
      const out=[],add=(a,k)=>{if(kind&&kind!=='*'&&kind!==k)return;const q=a.g.position,m=a.mo;
        out.push({kind:k,id:a.id,state:a.state||'',bmode:a.bmode||null,x:+q.x.toFixed(2),y:+q.y.toFixed(2),z:+q.z.toFixed(2),
          yaw:+a.g.rotation.y.toFixed(2),d:+Math.hypot(q.x-P.x,q.z-P.z).toFixed(1),spd:m?+m.spd.toFixed(2):null,
          rigY:m&&m.rig?+m.rig.position.y.toFixed(3):null,legs:m&&m.legs?m.legs.map(l=>+l.rotation.x.toFixed(2)):null,
          head:a.g.userData.head?[+a.g.userData.head.rotation.x.toFixed(2),+a.g.userData.head.rotation.y.toFixed(2)]:null,vis:a.g.visible});};
      cows.forEach(a=>add(a,'cow'));bulls.forEach(a=>add(a,'bull'));pets.forEach(a=>add(a,a.kind));persons.forEach(a=>add(a,'person'));
      return out;
    },
    /* stop every brain (cows, bulls, pets, people); animateEntity keeps running */
    freezeAI(on){aiFrozen=on!==false;return aiFrozen;},
    /* with the brains frozen, push a kind along by hand: only position, heading and state change */
    setState(kind,st){let n=0;const f=(a,k)=>{if(kind==='*'||kind===k){a.state=st;a.st=999;n++;}};
      cows.forEach(a=>f(a,'cow'));bulls.forEach(a=>f(a,'bull'));pets.forEach(a=>f(a,a.kind));persons.forEach(a=>f(a,'person'));return n;},
    /* line a kind up in front of the player: dist ahead, spaced gap apart, turned by face radians from facing the player */
    arrange(kind,dist,gap,face){
      const f=fwdVec(),fl=Math.hypot(f.x,f.z)||1,fx=f.x/fl,fz=f.z/fl,list=[];
      const add=(a,k)=>{if(kind===k&&!a.held)list.push(a);};
      cows.forEach(a=>add(a,'cow'));bulls.forEach(a=>add(a,'bull'));pets.forEach(a=>add(a,a.kind));persons.forEach(a=>add(a,'person'));
      list.forEach((a,i)=>{const side=(i-(list.length-1)/2)*(gap||3),x=P.x+fx*(dist||7)-fz*side,z=P.z+fz*(dist||7)+fx*side;
        a.g.position.x=x;a.g.position.z=z;a.g.rotation.y=Math.atan2(P.x-x,P.z-z)+(Number(face)||0);a.dir=a.g.rotation.y;a.v=0;motion.reset(a);});
      return list.length;
    },
    scare(r){scare(P.x,P.z,Number(r)||40);},
    /* walk the player to a point at a given speed, as if the keys were held */
    walkTo(x,z,sp){dbgWalk=x==null?null:{x:Number(x)||0,z:Number(z)||0,sp:Number(sp)||5.8};},
    /* birds, frogs and fish have their own lists and their own states */
    birds(){return birds.map(b=>({state:b.state,land:b.land||false,ty:+(b.ty||0).toFixed(1),y:+b.g.position.y.toFixed(2),d:+Math.hypot(b.g.position.x-P.x,b.g.position.z-P.z).toFixed(1),
      bank:+(b.bank||0).toFixed(2),v:+(b.v||0).toFixed(1),x:+b.g.position.x.toFixed(1),z:+b.g.position.z.toFixed(1)}));},
    frogs(r){return frogs.map(f=>({mode:f.mode||'',d:+Math.hypot(f.cx-P.x,f.cz-P.z).toFixed(1),x:+f.cx.toFixed(1),z:+f.cz.toFixed(1),vis:f.g.visible}))
      .filter(f=>f.d<(Number(r)||60)).sort((a,b)=>a.d-b.d);},
    fish(r){return fishes.map(f=>({eel:!!f.eel,dart:+(f.dart||0).toFixed(2),mate:!!f.mate,d:+Math.hypot(f.g.position.x-P.x,f.g.position.z-P.z).toFixed(1),
      x:+f.g.position.x.toFixed(1),z:+f.g.position.z.toFixed(1)})).filter(f=>f.d<(Number(r)||60)).sort((a,b)=>a.d-b.d);},
    /* the solid things within r of the player and how tall the perch ray found them */
    perches(r){const out=[];for(const s of solids){if(s.water||!s.r||s.r>5)continue;const d=Math.hypot(s.x-P.x,s.z-P.z);if(d>(Number(r)||40))continue;
      perchAt=-9;out.push({x:+s.x.toFixed(1),z:+s.z.toFixed(1),r:+s.r.toFixed(2),d:+d.toFixed(1),h:+perchHeight(s).toFixed(2)});}return out.sort((a,b)=>a.d-b.d);},
    rayDown(x,z){_pO.set(x,48,z);_pRay.set(_pO,_pD);_pRay.far=60;_pRay.camera=camera;_pHits.length=0;_pRay.intersectObjects(perchCandidates(x,z),true,_pHits);
      return _pHits.slice(0,8).map(h=>({y:+h.point.y.toFixed(2),type:h.object.type,inst:h.object.isInstancedMesh?h.instanceId:undefined,tr:!!(h.object.material&&h.object.material.transparent),vis:h.object.visible}));},
    crabs(r){return crabs.map(c=>({up:+(c.up||0).toFixed(2),moving:!!c.moving,d:+Math.hypot(c.g.position.x-P.x,c.g.position.z-P.z).toFixed(1),
      x:+c.g.position.x.toFixed(1),z:+c.g.position.z.toFixed(1)})).filter(c=>c.d<(Number(r)||60)).sort((a,b)=>a.d-b.d);},
    /* take every animal or person of a kind out of the world ('*' for all) */
    remove(kind){
      let n=0;dbgFollow=null;
      const cut=(list,key)=>{for(let i=list.length-1;i>=0;i--){const a=list[i],k=key||a.kind;if(kind!=='*'&&kind!==k)continue;
        if(a===P.ride)dismountRide();netGone(a);if(a.id)entitiesById.delete(a.id);scene.remove(a.g);list.splice(i,1);n++;}};
      cut(cows,'cow');cut(bulls,'bull');cut(pets,null);cut(persons,'person');return n;
    },
    /* tracking shot: keep the player at a fixed offset from the first animal of a kind */
    follow(kind,ox,oz){
      let a=null;const f=(e,k)=>{if(!a&&k===kind)a=e;};
      cows.forEach(e=>f(e,'cow'));bulls.forEach(e=>f(e,'bull'));pets.forEach(e=>f(e,e.kind));persons.forEach(e=>f(e,'person'));
      dbgFollow=a?{a,ox:Number(ox)||0,oz:Number(oz)||0}:null;return !!a;
    },
    /* narrow the lens for close-ups (default 70) */
    fov(v){camera.fov=Number(v)||70;camera.updateProjectionMatrix();},
    get motion(){return {posed:motion.stats.posed,far:motion.stats.far,skipped:motion.stats.skipped};},
    get voices(){return voices.stats;},
    get plSpd(){return +plSpd.toFixed(2);},
    /* the insect module, and lift/drop so a screenshot can hold one up close */
    insects,get hoppers(){return hoppers;},
    liftNearest(kind){const e=insects.nearest(kind);if(!e||P.holding)return false;lift(e);return true;},
    drop(){if(P.holding)release();},
    /* object census: how much the renderer has to walk every frame */
    get census(){
      let objs=0,meshes=0,auto=0,visTop=0,visObjs=0,casters=0;
      const walk=(o,vis)=>{objs++;if(o.isMesh){meshes++;if(vis&&o.castShadow)casters++;}if(o.matrixAutoUpdate)auto++;if(vis)visObjs++;
        for(let i=0;i<o.children.length;i++)walk(o.children[i],vis&&o.children[i].visible);};
      for(let i=0;i<scene.children.length;i++){const o=scene.children[i];if(o.visible)visTop++;walk(o,o.visible);}
      return {top:scene.children.length,visTop,objs,visObjs,meshes,autoUpdate:auto,shadowCasters:casters,solids:solids.length};
    },
    get bake(){return Object.assign({tracked:baker.tracked,materials:baker.materials},baker.stats);},
    /* quality governor: level 0-2, render scale, smoothed frame/CPU ms */
    get quality(){return {level:quality.level,scale:quality.scale,rung:quality.rung,auto:quality.auto,steps:quality.steps,last:quality.last,
      frameMs:+quality.frameMs.toFixed(2),cpuMs:+quality.cpuMs.toFixed(2),pixelRatio:renderer.getPixelRatio(),lodK,shadowEvery};},
    setQuality(level,scale){quality.set(level,scale);},
    autoQuality(on){quality.auto=on!==false;},
    get spawnCost(){return {n:spawnCost.n,avg:spawnCost.n?+(spawnCost.sum/spawnCost.n).toFixed(3):0,max:+spawnCost.max.toFixed(3),queued:ambientDue};},
    hud(on){if(on===false)perfHud.hide();else perfHud.show();},
    /* drive the things that reuse the creature models: act('lift','cow'), 'drop', act('ride','horse'), 'dismount', act('morph','lion'), 'unmorph' */
    act(what,kind){
      const near=(list,ok)=>{let b=null,bd=1e9;for(const e of list){if(!e||!e.g||e.held||(ok&&!ok(e)))continue;const d=Math.hypot(e.g.position.x-P.x,e.g.position.z-P.z);if(d<bd){bd=d;b=e;}}return b;};
      if(what==='lift'){
        const e=near([].concat(cows,bulls,hoppers,pets,persons,props,chests,bees,birds,ants),e=>!kind||e.kind===kind||e[kind]===true);
        if(!e)return false;if(P.holding)release();lift(e);return e.kind||kind||true;
      }
      if(what==='drop'){if(!P.holding)return false;release();return true;}
      if(what==='ride'){const e=kind==='bull'?near(bulls):near(pets,e=>e.kind===(kind||'horse'));if(!e)return false;mountRide(e);return true;}
      if(what==='dismount'){if(P.ride)dismountRide();return true;}
      if(what==='morph'){adminUnlocked=true;applyMorph(kind||'elephant');return !!morphModel;}
      if(what==='unmorph'){removeMorphModel();return true;}
      return null;
    },
    /* stop the simulation (not the rendering), so two screenshots show the same instant */
    pause(on){perfPaused=on!==false;},
    /* bake verification: mode 'raw' | 'baked' | 'both' | 'off'; pose turns every joint */
    lineup(mode,pose){return lineupShow(mode,pose);},
    _dev:{scene,solids,THREE,renderer,baker,get quality(){return quality;},get matrixPass(){return matrixPass;},
      get solidGrid(){return solidGrid;},set solidGrid(v){solidGrid=v;}},
    god(on){godMode=on!==false;},
    /* camera + body probe for the game-feel checks */
    cam(){return {x:camera.position.x,y:camera.position.y,z:camera.position.z,fov:camera.fov,pitch:camera.rotation.x,yaw:camera.rotation.y,roll:camera.rotation.z,jy:P.jy,jv:P.jv,walkT:P.walkT,px:P.x,pz:P.z};},
    /* locomotion, springs and particle pools; the final audio mix over `ms` */
    get feel(){return feel.probe();},
    get fx(){return feel.fx;},
    get feelApi(){return feel;},
    audio(ms){return feel.audioProbe(ms);},
    ground(x,z){return feelGround(x==null?P.x:x,z==null?P.z:z);},
    setHp(v){P.hp=clamp(Number(v)||0,0,HEART_MAX);updateHearts();},
    /* landmarks for scripted checks, and a seat in the nearest car */
    get places(){return {lake:LAKES[0]&&{x:LAKES[0].x,z:LAKES[0].z,r:LAKES[0].r},river:RIVERS[0]&&{x:RIVERS[0].pts[1][0],z:RIVERS[0].pts[1][1],w:RIVERS[0].w},
      bridge:BRIDGES[0]&&{x:BRIDGES[0].x,z:BRIDGES[0].z,yaw:BRIDGES[0].yaw},city:CITY_SPOTS[0]&&{x:CITY_SPOTS[0].x,z:CITY_SPOTS[0].z},
      tower:TOWERS[0]&&{x:TOWERS[0].pad.x,z:TOWERS[0].pad.z,yaw:TOWERS[0].yaw},beach:{x:0,z:62*S},sea:{x:0,z:ISLAND_R+40},desert:{x:DESERT.x,z:DESERT.z+120},snow:{x:SNOWZ.x,z:SNOWZ.z+120},savanna:{x:SAVAN.x,z:SAVAN.z+120}};},
    drive(kind,vx,vz,st){if(kind!==undefined){dbgDrive=kind?{kind,vx:Number(vx)||0,vz:Number(vz)||0,state:st==null?null:st}:null;return null;}
      let b=null,bd=1e9;CARS.forEach(c=>{const d=Math.hypot(c.g.position.x-P.x,c.g.position.z-P.z);if(d<bd){bd=d;b=c;}});if(b)enterCar(b);
      return b?{x:b.g.position.x,z:b.g.position.z,r:b.g.rotation.y,roll:b.g.rotation.z,pitch:b.g.rotation.x,speed:b.speed}:null;},
    /* put the car you are in somewhere, facing yaw */
    carTo(x,z,r){const c=P.car;if(!c)return false;c.g.position.x=x;c.g.position.z=z;c.g.rotation.y=r;c.speed=0;return true;},
    get car(){const c=P.car;return c?{x:c.g.position.x,z:c.g.position.z,r:c.g.rotation.y,roll:c.g.rotation.z,pitch:c.g.rotation.x,speed:c.speed}:null;},
    tornado(x,z){if(x==null){tornadoes.slice().forEach(removeTornado);return 0;}spawnTornadoAt(Number(x)||0,Number(z)||0);return tornadoes.length;},
    /* which movement mode the player is in; admin flight; the nearest animal */
    get modes(){return {ride:P.ride?(P.ride.bull?'bull':P.ride.kind):null,car:!!P.car,lift:!!P.lift,floor:P.floor||0,inW:!!P.inW,baseY:P.baseY||0,punchT:P.punchT||0,fly:adminFly};},
    fly(on){adminUnlocked=true;setFly(on);},
    stand(x,z){P.x=x;P.z=z;climbing.place(P);feel.teleported();},
    nearest(kind){let b=null,bd=1e9;(kind==='cow'?cows:kind==='bull'?bulls:pets).forEach(a=>{if(a.dead||(a.kind&&a.kind!==kind))return;const d=Math.hypot(a.g.position.x-P.x,a.g.position.z-P.z);if(d<bd){bd=d;b=a;}});return b?{x:b.g.position.x,z:b.g.position.z}:null;},
    /* first-person rig offsets, and gear for the view-model checks */
    get vm(){return {x:vmRoot.position.x,y:vmRoot.position.y,rx:vmRoot.rotation.x,ry:vmRoot.rotation.y,rz:vmRoot.rotation.z};},
    gear(what){if(what==='gun')giveGun(0,true);else if(what==='sword')giveSword(0,true);else if(what==='rod'){giveRod(true);if(!rod.equipped)toggleRod();}
      else if(what==='none'){guns.armed=false;P.sword=false;if(rod.equipped)stowRod(true);}},
    hurt(n){const g=godMode;godMode=false;hurt(Number(n)||1);godMode=g;},
    /* player-body probes: scripted hands, tools, carries, mounts and poses */
    player:{
      get avatar(){return avatar;},get vm(){return vm;},get body(){return playerBody;},
      get holding(){const h=P.holding;return h?{kind:h.kind||null,mode:h.viewMode,box:h.viewBox}:null;},
      look(patch){if(patch)applyPlayerLook(patch);},
      third(on){if(!!on!==thirdPerson)toggleThirdPerson();},
      sword(i){guns.armed=false;giveSword(i==null?4:i,true);updateAmmoHud();},
      gun(i){giveGun(i|0,true);guns.armed=true;guns.weapon=i|0;updateAmmoHud();},
      fire(){guns.infAmmo=true;guns.cool=0;shoot();},
      bare(){guns.armed=false;P.sword=false;if(rod.equipped)stowRod(true);if(P.holding)release();updateAmmoHud();},
      rod(on){rod.owned=true;if((on!==false)!==rod.equipped)toggleRod();},
      /* lift the nearest creature or thing of a kind ('chicken', 'cow', 'hopper', 'chest', 'bee', ...) */
      lift(kind){
        if(P.holding)release();
        let best=null,bd=1e9;
        const scan=(list,ok)=>list.forEach(e=>{if(!e||!e.g||e.held||(ok&&!ok(e)))return;const d=Math.hypot(e.g.position.x-P.x,e.g.position.z-P.z);if(d<bd){bd=d;best=e;}});
        if(kind==='cow')scan(cows);else if(kind==='bull')scan(bulls);else if(kind==='hopper')scan(hoppers);
        else if(kind==='chest')scan(chests);else if(kind==='bee')scan(bees);else if(kind==='bird')scan(birds);
        else if(kind==='ant')scan(ants);else if(kind==='prop')scan(props);else if(kind==='person')scan(persons);
        else scan(pets,e=>e.kind===kind);
        if(best)lift(best);
        return best?{kind,mode:best.viewMode,box:best.viewBox}:null;
      },
      drop(){if(P.holding)release();},
      /* mount the nearest horse, camel or bull */
      ride(kind){
        let best=null,bd=1e9;
        (kind==='bull'?bulls:pets).forEach(e=>{if(kind!=='bull'&&e.kind!==(kind||'horse'))return;const d=Math.hypot(e.g.position.x-P.x,e.g.position.z-P.z);if(d<bd){bd=d;best=e;}});
        if(best)mountRide(best);return !!best;
      },
      drive(){let best=null,bd=1e9;CARS.forEach(c=>{const d=Math.hypot(c.g.position.x-P.x,c.g.position.z-P.z);if(d<bd){bd=d;best=c;}});if(best)enterCar(best);return best?best.kind:null;},
      /* hold the punch or slash at a point of its swing (0..1), null to let go */
      punchAt(v){bodyDebug.punch=v==null?null:clamp(Number(v)||0,0,1);},
      /* force pose inputs on the local avatar (merged over the real ones), null to clear */
      pose(o){bodyDebug.pose=o||null;},
      /* take an animal's shape as the admin panel does, null to restore; admin rights stay as they were */
      morph(kind){const was=adminUnlocked;adminUnlocked=true;if(kind)applyMorph(kind);else restoreMorph();adminUnlocked=was;return {morphed:!!morphModel,avatar:avatar.visible};},
      /* a stand-in remote player posed with exactly the fields the network gives */
      remote(o,x,z,look){
        if(!bodyDebug.remote){bodyDebug.remote=buildPlayerAvatar(look);scene.add(bodyDebug.remote);}
        const g=bodyDebug.remote,f=fwdVec(),fl=Math.hypot(f.x,f.z)||1;
        g.position.set(P.x+f.x/fl*(z==null?4:z)-f.z/fl*(x||0),0,P.z+f.z/fl*(z==null?4:z)+f.x/fl*(x||0));
        if(waterSurfaceAt(g.position.x,g.position.z)!=null)g.position.y=-.95; /* as the network height would be */
        g.rotation.y=yaw;bodyDebug.remotePose=o||{};
      },
    },
    /* the live lists themselves, and the simulation run n steps ahead without waiting for frames */
    get raw(){return {cows,bulls,pets,persons,birds,fishes,crabs,solids,P,S,remotes:netRemotes,command:handleRemoteCommand,feed:feedHeld,feedTarget:findFeedTarget,target:targetHopper,lift,bullSweep,scare};},
    step(n,dt){const h=Number(dt)||1/60;for(let i=0;i<n;i++){clock+=h;update(h,clock);}return clock;},
  };
}

/* ---------- quality governor and perf overlay ----------
   quality (lib/fx/quality.js) watches the frame time and steps a render scale
   and a detail level (2 high, 1 medium, 0 low) down when frames are missed
   and back up when there is headroom. Everything that reacts to it does so
   through quality.onChange. ?q=0|1|2 pins a level, ?scale=.7 a render scale. */
const PIXEL_RATIO_CAP=1.5;
/* the one place the render resolution is set */
function applyRenderScale(scale){
  const pr=Math.max(.5,Math.min(window.devicePixelRatio||1,PIXEL_RATIO_CAP)*(scale||1));
  if(Math.abs(renderer.getPixelRatio()-pr)>.004)gfx.setPixelRatio(pr);
  return pr;
}
function applyQuality(q){
  gfx.setQuality(Math.min(q.level,GFX_MAX));
  applyRenderScale(q.scale);
  lodK=q.level>=2?1:q.level===1?.75:.55;
  shadowEvery=q.level>=2?1:q.level===1?2:3;
  renderer.shadowMap.needsUpdate=true; /* a tier change may have thrown the old map away */
}
function glRendererName(){
  try{
    const gl=renderer.getContext(),ext=gl.getExtension('WEBGL_debug_renderer_info');
    return String((ext&&gl.getParameter(ext.UNMASKED_RENDERER_WEBGL))||gl.getParameter(gl.RENDERER)||'');
  }catch(_){return '';}
}
const quality=createQuality({start:PERF_OFF.quality?0:guessStartRung({
  renderer:glRendererName(),cores:navigator.hardwareConcurrency,memory:navigator.deviceMemory,
  touch:!!(window.matchMedia&&matchMedia('(pointer:coarse)').matches)})});
if(PERF_OFF.quality)quality.auto=false;
try{
  const qs=new URLSearchParams(window.location.search);
  if(qs.has('q')||qs.has('scale'))quality.set(qs.has('q')?Number(qs.get('q'))||0:quality.level,qs.has('scale')?Number(qs.get('scale'))||1:undefined);
}catch(_){}
/* applied at the top of the next frame, never between a frame's drawing and its
   display: resizing the canvas clears it, which showed as one black frame */
let qualityDirty=false;
quality.onChange(()=>{qualityDirty=true;});
const perfAvg=(buf,n)=>{let t=0;for(let i=0;i<n;i++)t+=buf[i];return n?t/n:0;};
const perfHud=createPerfHud({read(){
  const r=renderer.info;
  return {frame:perfStat(perfBuf,perfCount),
    cpu:{update:perfAvg(cpuUpd,cpuCount),render:perfAvg(cpuRen,cpuCount),other:perfAvg(cpuOth,cpuCount)},
    calls:r.render.calls,triangles:r.render.triangles,geometries:r.memory.geometries,textures:r.memory.textures,
    programs:r.programs?r.programs.length:0,level:quality.level,scale:quality.scale,pixelRatio:renderer.getPixelRatio(),auto:quality.auto,
    extra:'scene '+scene.children.length+' roots  '+matrixPass.visited+' live  baked '+baker.tracked};
}});
window.addEventListener('keydown',e=>{if(e.key==='F8'&&!e.repeat){e.preventDefault();perfHud.toggle();}});

/* ---------- loop ---------- */
/* world matrices are refreshed by our own pass, which skips hidden objects */
const matrixPass=createMatrixPass({THREE,scene});
let last=performance.now(),sweepAt=0,cullAt=-9;
/* Shadow map upkeep: nothing is drawn into it while no light casts one (the
   sun is dark all night), and on lower quality it is refreshed every 2nd or
   3rd frame. The map and its matrix go stale together, so what is on screen
   stays consistent in between. */
let shadowEvery=1,shadowTick=0,shadowLights=[sun],shadowScanAt=-9;
function shadowUpkeep(){
  const sm=renderer.shadowMap;
  if(PERF_OFF.shadow){sm.autoUpdate=true;return;}
  if(clock-shadowScanAt>2){
    shadowScanAt=clock;shadowLights.length=0;
    scene.traverse(o=>{if(o.isLight&&o.castShadow)shadowLights.push(o);});
  }
  sm.autoUpdate=false;
  let lit=false;
  for(let i=0;i<shadowLights.length;i++){const l=shadowLights[i];if(l.visible&&l.castShadow&&l.intensity>.004){lit=true;break;}}
  if(lit&&(++shadowTick)%shadowEvery===0)sm.needsUpdate=true;
}
/* Compile every shader behind the loading screen. renderer.compile covers the
   materials in the scene; the shadow pass builds its depth shaders on first
   use, one per face-culling mode, so a throwaway caster of each kind is drawn
   once into the shadow map as well. Without this the first butterfly to cast
   a shadow costs a 20 ms frame. */
function warmShaders(){
  /* No bolt is in the scene yet, so compile() would miss its material and the
     first strike would build the shader mid-storm (20 ms): a hidden mesh that
     wears it has it built now. */
  const pin=new THREE.Mesh(new THREE.PlaneGeometry(.01,.01),boltMat);
  pin.visible=false;pin.userData.noCull=true;pin.name='shader-pin';scene.add(pin);
  renderer.compile(scene,camera);
  const geo=new THREE.BoxGeometry(.01,.01,.01),tmp=[];
  [THREE.FrontSide,THREE.DoubleSide,THREE.BackSide].forEach(side=>{
    const m=new THREE.Mesh(geo,new THREE.MeshStandardMaterial({side,flatShading:true}));
    m.castShadow=true;m.frustumCulled=false;m.position.copy(sun.target.position);scene.add(m);tmp.push(m);
    const im=new THREE.InstancedMesh(geo,m.material,1);
    im.castShadow=true;im.frustumCulled=false;im.position.copy(sun.target.position);scene.add(im);tmp.push(im);
  });
  const was=renderer.shadowMap.autoUpdate;
  renderer.shadowMap.autoUpdate=true;renderer.shadowMap.needsUpdate=true;
  /* draw the menu's opening view once, still behind the loading screen: its
     geometry is uploaded here instead of in the first frame the player sees */
  camera.position.set(Math.sin(yaw)*220,110,-4+Math.cos(yaw)*220);camera.lookAt(0,2,-4);
  cullPass();
  matrixPass.update();
  gfx.render();
  renderer.shadowMap.autoUpdate=was;
  tmp.forEach(m=>{scene.remove(m);m.material.dispose();});
  geo.dispose();
}
function loop(now){
  requestAnimationFrame(loop);
  const frameMs=now-last;
  perfSample(frameMs);
  const dt=Math.min((now-last)/1000,.05);last=now;clock+=dt;
  const cpu0=performance.now();let cpu1=cpu0,cpu2=cpu0;
  try{
    if (state === 'menu') {
        yaw+=dt*.12;
        camera.position.set(Math.sin(yaw)*220,110,-4+Math.cos(yaw)*220);camera.lookAt(0,2,-4);
        try{renderAvatarPreview(dt);}catch(err){console.error('[loop] avatar preview error',err);}
    }
    
    if(net&&netConnected){
      try{net.ping();}catch(_){}
    }
    /* Keep the host simulation and snapshots alive while the admin panel or
       death screen is open, otherwise every client freezes with the host. */
    if (state !== 'menu') {
        if(!perfPaused){
        try{update(dt,clock);}catch(err){console.error('[loop] update error',err);}
        try{drainAmbientSpawns();}catch(err){console.error('[loop] spawn error',err);}
        }
        try{updateCamera(dt);}catch(err){console.error('[loop] updateCamera error',err);}
        try{sendLocalInput(dt);}catch(err){console.error('[loop] sendLocalInput error',err);}
        if(netRole==='host'){
          netSnapT-=dt;
          if(netSnapT<=0){netSnapT=.066;try{sendSnapshot();}catch(err){console.error('[loop] sendSnapshot error',err);}}
        }
        try{updateRemoteAvatars(dt);}catch(err){console.error('[loop] updateRemoteAvatars error',err);}
        try{updateNetEntities(dt);}catch(err){console.error('[loop] updateNetEntities error',err);}
        try{updateNetStatus();}catch(_){}
        if(state==='play'){
          const b=$('btnGrab');if(b){const want=P.car?'GET OUT':P.ride||P.heldBy?'OFF':P.holding?'LET GO':'LIFT';if(b.textContent!==want)b.textContent=want;}
        }
    }
    cpu1=performance.now();
    if(qualityDirty){qualityDirty=false;applyQuality(quality);}
    bakeNewEntities();
    if(PERF_OFF.matrix)scene.autoUpdate=true;else matrixPass.update();
    shadowUpkeep();
    warmStep();
    gfx.render();
    cpu2=performance.now();
    /* a full sweep of the scene every 0.2 s, a slice of it each frame */
    try{
      if(!PERF_OFF.slice)cullPass(Math.ceil(scene.children.length*Math.min(1,dt/.2)));
      else if(clock-cullAt>.2){cullAt=clock;cullPass();}
    }catch(err){console.error('[loop] cull error',err);}
    /* free the buffers of baked models that have left the scene */
    if(clock-sweepAt>1){sweepAt=clock;baker.sweep(clock);}
  }catch(err){
    console.error('[loop] critical render frame error',err);
  }
  const cpu3=performance.now();
  cpuSample(cpu1-cpu0,cpu2-cpu1,cpu3-cpu2,frameMs);
  quality.sample(frameMs,cpu3-cpu0);
  perfHud.update(now);
}

$('menu').hidden = true;
$('loadingMenu').hidden = false;
initWorldAsync(() => {
    netWorldChecksum = worldChecksum(solids, chests, HOMES);
    /* fish and birds live on every device; the same seed gives them the same names */
    fishes.forEach((f,i)=>{f.id='fish_'+i;entitiesById.set(f.id,f);});
    birds.forEach((b,i)=>{b.id='bird_'+i;entitiesById.set(b.id,b);});
    if (typeof window !== 'undefined') {
      window.__GH_WORLD__ = {
        seed: worldSeed,
        checksum: netWorldChecksum,
        role: boot ? boot.role : 'solo',
        bridges: BRIDGES.length,
        biomeCities: BIOME_CITIES.length,
        cars: CARS.length,
        cities: HOMES.filter((h) => h.role === 'villager').length,
        life: {
          seaFish: seaFishes.length,
          seaEels: seaEels.length,
          sharks: sharks.length,
          whales: whales.length,
          crabs: crabs.length,
          starfish: starfish.length,
          lakeFish: fishes.filter((f) => !f.river && !f.eel).length,
          riverFish: fishes.filter((f) => f.river && !f.eel).length,
          eels: fishes.filter((f) => f.eel).length,
          frogs: frogs.length,
        },
      };
      console.info('[world] seed=' + worldSeed + ' checksum=' + netWorldChecksum);
    }
    /* bake the starting wildlife and compile every shader behind the loading
       screen, so neither costs a frame once the game is running */
    try{bakeNewEntities();if(!PERF_OFF.compile)warmShaders();}catch(err){console.warn('[perf] warm-up failed',err);}
    applyQuality(quality);quality.settle(3);
    try{if(new URLSearchParams(window.location.search).get('perf')==='1')perfHud.show();}catch(_){}
    $('loadingMenu').hidden = true;
    $('menu').hidden = false;
    last=performance.now(); /* the first frame is not as long as the world took to build */
    requestAnimationFrame(loop);
    if (boot) {
      const st = $('mpStatus');
      if (st) st.textContent = boot.role === 'host' ? 'Starting host room ' + boot.room + '…' : 'Connecting to room ' + boot.room + '…';
      beginMultiplayer(boot);
    }
});
}
