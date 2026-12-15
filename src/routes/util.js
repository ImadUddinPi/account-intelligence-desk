// Helpers shared by the route modules.
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { root } from '../settings.js';
import { codeStamp } from '../stamp.js';

export const fresh = (rel) => import(pathToFileURL(path.join(root, 'src', rel)).href + `?t=${codeStamp()}`);
export const readBody = (req) =>
  new Promise((ok) => {
    let d = '';
    req.on('data', (c) => (d += c));
    req.on('end', () => {
      try {
        ok(d ? JSON.parse(d) : {});
      } catch {
        ok({});
      }
    });
  });
// the control plane's queue and the now/hold/resume helpers (one queue connection per bridge process)
export const queueMod = () => import(pathToFileURL(path.join(root, 'src', 'control', 'queue.js')).href);
export const nowMod = () => import(pathToFileURL(path.join(root, 'scripts', 'now.js')).href + `?t=${codeStamp()}`);
