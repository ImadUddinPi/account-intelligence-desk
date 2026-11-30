// the accounts database handle for the edge collectors (one connection, shared with accounts/store.js)
import { db } from './store.js';
export const as_db = () => db;
