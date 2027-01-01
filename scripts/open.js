// Opens the dashboard in this computer's own browser:  npm run dashboard
import { settings } from '../src/settings.js';
import { show } from '../src/machine.js';

show(`http://127.0.0.1:${settings.ports.dashboard}/`);
