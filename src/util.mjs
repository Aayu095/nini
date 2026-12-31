import { randomBytes } from 'node:crypto';
let seq = 0;
export const uid = (p = 'id') =>
  `${p}_${Date.now().toString(36)}${(seq++).toString(36)}${randomBytes(4).toString('hex')}`;
export const sleep = ms => new Promise(r => setTimeout(r, ms));
export function backoffMs(attempt, base = 30000, cap = 3600000) {
  return Math.min(cap, base * 2 ** Math.max(0, attempt - 1)) + Math.floor(Math.random() * 5000);
}
