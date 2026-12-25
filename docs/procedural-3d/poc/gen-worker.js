import { genbench } from './lib/genbench.js';
onmessage = (e) => postMessage(genbench(e.data));
