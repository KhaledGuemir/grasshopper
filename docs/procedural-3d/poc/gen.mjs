import { genbench } from './lib/genbench.js';
console.log(JSON.stringify(genbench({ reps: 15 }), null, 1));
