// Durable store: atomic writes, backup recovery, schema migration.
// The agent's whole memory lives in one JSON document on her own disk.
// A crash mid-write must never lose people, queue, or the delivery ledger.
import { readFile, writeFile, rename, copyFile, mkdir, open } from 'node:fs/promises';
import { dirname } from 'node:path';
import { initialState } from './state.mjs';

export const SCHEMA_VERSION = 2;

export function emptyDb(seedPeopleFn = () => []) {
  return {
    version: SCHEMA_VERSION,
    state: initialState(),
    demoState: initialState(),
    people: seedPeopleFn(),
    queue: [], cards: [], ledger: [], activity: [], memories: [], diary: [],
    voice: { transcript: '', recordings: [], audios: [] },
    archive: { local: [], box: { fileId: null, versions: [] } },
    settings: { requireApproval: true, graceHours: 12, prepHours: 26, cardExpiryDays: 30, cocoaPerWake: 20, maxAttempts: 5 },
    idempotency: {},
    agent: { ticks: 0, lastTickAt: null, startedAt: null, lastCatchUp: null },
  };
}

// v1 (no version field) -> v2. Lossless: everything v1 had is carried over.
export function migrate(raw, seedPeopleFn = () => []) {
  const base = emptyDb(seedPeopleFn);
  if (!raw || typeof raw !== 'object') return { db: base, migratedFrom: null };
  const from = raw.version || 1;
  const db = {
    ...base, ...raw,
    version: SCHEMA_VERSION,
    state: { ...initialState(), ...(raw.state || {}) },
    demoState: { ...initialState(), ...(raw.demoState || {}) },
    voice: { ...base.voice, ...(raw.voice || {}), transcript: raw.voice?.transcript ?? raw.state?.transcript ?? '' },
    archive: { local: raw.archive?.local || [], box: { fileId: raw.archive?.box?.fileId ?? null, versions: raw.archive?.box?.versions || [] } },
    settings: { ...base.settings, ...(raw.settings || {}) },
    agent: { ...base.agent, ...(raw.agent || {}) },
    idempotency: raw.idempotency || {},
    ledger: raw.ledger || [],
    memories: raw.memories || [],
    diary: raw.diary || [],
  };
  if (!Array.isArray(db.people)) db.people = seedPeopleFn();
  for (const k of ['queue', 'cards', 'activity']) if (!Array.isArray(db[k])) db[k] = [];
  return { db, migratedFrom: from === SCHEMA_VERSION ? null : from };
}

export class Store {
  constructor(path = 'data/db.json', { seedPeopleFn } = {}) {
    this.path = path;
    this.seedPeopleFn = seedPeopleFn;
    this.db = null;
    this.recovered = null; // 'backup' | 'quarantine' | null
    this._queue = Promise.resolve();
    this._dirty = false;
  }

  async load() {
    await mkdir(dirname(this.path), { recursive: true });
    let raw = null;
    try {
      raw = JSON.parse(await readFile(this.path, 'utf8'));
    } catch (e) {
      if (e.code !== 'ENOENT') {
        // Corrupt main file: quarantine it, fall back to backup.
        const stamp = new Date().toISOString().replace(/[:.]/g, '-');
        await rename(this.path, `${this.path}.corrupt-${stamp}`).catch(() => {});
        this.recovered = 'quarantine';
        try { raw = JSON.parse(await readFile(`${this.path}.bak`, 'utf8')); this.recovered = 'backup'; }
        catch { raw = null; }
      }
    }
    const { db, migratedFrom } = migrate(raw, this.seedPeopleFn);
    this.db = db;
    this.migratedFrom = migratedFrom;
    if (migratedFrom || this.recovered || !raw) await this.saveNow();
    return db;
  }

  // Serialized atomic save: write temp, fsync, rename over, keep .bak.
  saveNow() {
    const snapshot = JSON.stringify(this.db, null, 2);
    this._queue = this._queue.then(async () => {
      const tmp = `${this.path}.tmp-${process.pid}`;
      const fh = await open(tmp, 'w');
      try { await fh.writeFile(snapshot); await fh.sync(); } finally { await fh.close(); }
      await copyFile(this.path, `${this.path}.bak`).catch(() => {});
      await rename(tmp, this.path);
      this._dirty = false;
    }).catch(err => { this.lastError = String(err.message || err); });
    return this._queue;
  }

  // Debounced save for hot paths; flush() before shutdown / response-critical writes.
  save() {
    this._dirty = true;
    clearTimeout(this._timer);
    this._timer = setTimeout(() => this.saveNow(), 120);
  }
  async flush() { clearTimeout(this._timer); if (this._dirty || true) await this.saveNow(); }

  health() {
    return { path: this.path, version: this.db?.version, recovered: this.recovered, migratedFrom: this.migratedFrom, lastError: this.lastError || null,
      counts: this.db ? { people: this.db.people.length, queue: this.db.queue.length, cards: this.db.cards.length, ledger: this.db.ledger.length } : null };
  }
}

// Idempotency: same key + same route within TTL returns the stored response
// instead of re-executing (double-tap approve, retried webhook, etc.).
export function idempotencyGet(db, key, now = Date.now()) {
  if (!key) return null;
  const hit = db.idempotency[key];
  if (!hit) return null;
  if (now - hit.at > 24 * 3600 * 1000) { delete db.idempotency[key]; return null; }
  return hit;
}
export function idempotencyPut(db, key, status, body, now = Date.now()) {
  if (!key) return;
  db.idempotency[key] = { at: now, status, body };
  const keys = Object.keys(db.idempotency);
  if (keys.length > 500) for (const k of keys.slice(0, keys.length - 500)) delete db.idempotency[k];
}
