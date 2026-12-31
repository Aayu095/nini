// Passport archive: local mirror always works; Box, when connected, holds
// versioned copies (stain/crooked/ghost persist in every version).
// Local-only state is labelled as such — never presented as Box.
import { writeFile, readFile, mkdir, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { uid } from './util.mjs';

export function passportSnapshot(db) {
  return {
    exportedAt: new Date().toISOString(),
    postman: { cocoa: db.state.cocoa, stain: db.state.stain, refusals: db.state.refusals },
    stamps: db.state.stamps || [],
    cards: (db.cards || []).map(c => ({ id: c.id, to: c.to, city: c.city, timezone: c.timezone,
      occasion: c.occasion, dueAt: c.dueAt, greeting: c.greeting, status: c.status,
      stamp: c.stamp, late: Boolean(c.late) })),
    ledger: (db.ledger || []).slice(0, 200),
  };
}

export class Archive {
  constructor(dir = 'data/archive', connectors = null) { this.dir = dir; this.connectors = connectors; }

  async saveLocal(db, kind = 'passport') {
    await mkdir(this.dir, { recursive: true });
    const snapshot = passportSnapshot(db);
    const name = `${kind}-${new Date().toISOString().replace(/[:.]/g, '-')}.json`;
    await writeFile(join(this.dir, name), JSON.stringify(snapshot, null, 2));
    await writeFile(join(this.dir, 'latest.json'), JSON.stringify(snapshot, null, 2));
    const entry = { id: uid('arc'), kind, file: name, at: snapshot.exportedAt,
      stamps: snapshot.stamps.length, location: 'local' };
    db.archive.local.unshift(entry);
    db.archive.local = db.archive.local.slice(0, 100);
    return entry;
  }

  // Save locally first (always succeeds), then Box version if connected.
  async save(db, kind = 'passport') {
    const local = await this.saveLocal(db, kind);
    let box = { status: 'NOT_CONFIGURED', location: 'local-only' };
    if (this.connectors) {
      try {
        const snapshot = passportSnapshot(db);
        const r = await this.connectors.boxUpload('37-midnights-passport.json',
          JSON.stringify(snapshot, null, 2), 'application/json', db.archive.box.fileId);
        if (r.status === 'ok') {
          db.archive.box.fileId = r.fileId;
          db.archive.box.versions.unshift({ version: r.version, at: new Date().toISOString(), stamps: snapshot.stamps.length });
          db.archive.box.versions = db.archive.box.versions.slice(0, 100);
          box = { status: 'ok', location: 'box', fileId: r.fileId, version: r.version };
        } else box = { status: r.status, location: 'local-only' };
      } catch (e) {
        box = { status: 'ERROR', location: 'local-only', error: String(e.message || e) };
      }
    }
    return { local, box };
  }

  async list(db) {
    let files = [];
    try { files = (await readdir(this.dir)).filter(f => f.endsWith('.json')); } catch { /* none yet */ }
    let boxEntries = null;
    if (this.connectors) {
      try { const r = await this.connectors.boxList(); if (r.status === 'ok') boxEntries = r.entries; } catch { /* labelled below */ }
    }
    return {
      local: db.archive.local, localFiles: files,
      box: { fileId: db.archive.box.fileId, versions: db.archive.box.versions, entries: boxEntries,
        configured: Boolean(db.archive.box.fileId || boxEntries) },
    };
  }

  async restoreLocal(db, file = 'latest.json') {
    const safe = String(file).replace(/[^a-zA-Z0-9._-]/g, '');
    const snapshot = JSON.parse(await readFile(join(this.dir, safe), 'utf8'));
    if (Array.isArray(snapshot.stamps)) db.state.stamps = snapshot.stamps;
    if (snapshot.postman) { db.state.stain = Boolean(snapshot.postman.stain); }
    return { restoredFrom: safe, stamps: snapshot.stamps?.length || 0 };
  }
}
