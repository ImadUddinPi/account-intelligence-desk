// Back up the databases and written copy now:  npm run backup   (the conductor also does it nightly after 02:00)
import { backup } from '../src/backup.js';
console.log(backup());
