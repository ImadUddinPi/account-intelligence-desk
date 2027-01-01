import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import path from 'node:path';

export const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const settings = JSON.parse(readFileSync(path.join(root, 'config', 'settings.json'), 'utf8'));

/** %NAME% as Windows writes it, and ~/ for the home folder */
export const expandEnv = (s) => s.replace(/%([^%]+)%/g, (_, k) => process.env[k] ?? '').replace(/^~(?=[\\/]|$)/, os.homedir());
