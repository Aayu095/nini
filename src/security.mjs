// Auth, rate limiting, signed card tokens, input hygiene.
// Owner routes mutate real people/deliveries: they need the owner token.
// Public scope is read-only plus an isolated demo state anyone may poke.
import { createHmac, timingSafeEqual, randomBytes } from 'node:crypto';

export function constantTimeEqual(a, b) {
  const ba = Buffer.from(String(a ?? '')), bb = Buffer.from(String(b ?? ''));
  if (ba.length !== bb.length || ba.length === 0) return false;
  return timingSafeEqual(ba, bb);
}

export function ownerAuthorized(req, env = process.env) {
  const expected = env.OWNER_TOKEN;
  if (!expected) return { ok: false, configured: false };
  const header = req.headers?.authorization || '';
  const bearer = header.startsWith('Bearer ') ? header.slice(7) : '';
  const presented = bearer || req.headers?.['x-owner-token'] || '';
  return { ok: constantTimeEqual(presented, expected), configured: true };
}

// Fixed-window limiter keyed by IP+bucket. In-memory is fine for one Sprite.
export class RateLimiter {
  constructor({ windowMs = 60000, max = 120 } = {}) { this.windowMs = windowMs; this.max = max; this.hits = new Map(); }
  check(key, now = Date.now()) {
    const slot = Math.floor(now / this.windowMs);
    const k = `${key}:${slot}`;
    const n = (this.hits.get(k) || 0) + 1;
    this.hits.set(k, n);
    if (this.hits.size > 10000) for (const key2 of this.hits.keys()) if (!key2.endsWith(`:${slot}`)) this.hits.delete(key2);
    return { allowed: n <= this.max, remaining: Math.max(0, this.max - n), retryAfterMs: this.windowMs - (now % this.windowMs) };
  }
}

// Rate-limit identity. X-Forwarded-For is client-controlled, so it is
// honoured only when the direct peer is a loopback/private proxy (the
// Sprite front door), and then the LAST entry is used: that is the one
// the trusted proxy appended, earlier entries may be spoofed.
function isPrivatePeer(addr) {
  const a = String(addr || '').replace(/^::ffff:/, '');
  return a === '::1' || a.startsWith('127.') || a.startsWith('10.') ||
    a.startsWith('192.168.') || /^172\.(1[6-9]|2\d|3[01])\./.test(a) ||
    a.startsWith('169.254.') || a.startsWith('fe80:') || a.startsWith('fc') || a.startsWith('fd');
}
export function clientKey(req) {
  const remote = req.socket?.remoteAddress || '';
  if (isPrivatePeer(remote)) {
    const fwd = req.headers?.['x-forwarded-for'];
    const parts = (Array.isArray(fwd) ? fwd.join(',') : String(fwd || ''))
      .split(',').map(x => x.trim()).filter(Boolean);
    if (parts.length) return parts.at(-1);
  }
  return remote || 'unknown';
}

// Signed, expiring card links: /card/<id>?t=<exp>.<hmac>. No login needed,
// but links cannot be forged or enumerated into other people's postcards.
export function signCardToken(cardId, secret, expiresAtMs) {
  const payload = `${cardId}.${expiresAtMs}`;
  const sig = createHmac('sha256', secret).update(payload).digest('base64url');
  return `${expiresAtMs}.${sig}`;
}
export function verifyCardToken(cardId, token, secret, now = Date.now()) {
  if (!token || !secret) return { ok: false, reason: 'missing' };
  const [expStr, sig] = String(token).split('.');
  const exp = Number(expStr);
  if (!Number.isFinite(exp) || !sig) return { ok: false, reason: 'malformed' };
  if (exp < now) return { ok: false, reason: 'expired' };
  const expected = createHmac('sha256', secret).update(`${cardId}.${exp}`).digest('base64url');
  return constantTimeEqual(sig, expected) ? { ok: true } : { ok: false, reason: 'bad-signature' };
}

export function newSecret(bytes = 32) { return randomBytes(bytes).toString('base64url'); }

// Strip control chars / angle brackets from user text that ends up in
// emails, greetings and logs. Length caps live at the field level.
export function cleanText(value, max = 500) {
  return String(value ?? '').replace(/[<>\u0000-\u001f\u007f]/g, '').trim().slice(0, max);
}
export const isEmail = s => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(String(s || ''));
export const isPhone = s => /^\+?[0-9\s-]{7,20}$/.test(String(s || ''));
