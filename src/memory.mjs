// Person memory: what Nini remembers changes what she says.
// Local logic (dedupe, contradiction, do-not-repeat, personalization) is
// fully testable offline; Pinecone, when connected, is the semantic store
// behind the same interface. The in-memory vector stub below exists ONLY
// for tests and is never presented as Pinecone.
import { uid } from './util.mjs';

const norm = s => String(s || '').toLowerCase().replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter(Boolean);
export function similarity(a, b) {
  const A = new Set(norm(a)), B = new Set(norm(b));
  if (!A.size || !B.size) return 0;
  let hit = 0; for (const w of A) if (B.has(w)) hit++;
  return hit / Math.max(A.size, B.size);
}

const NEGATIONS = ['do not', "don't", 'never', 'no longer', 'not anymore', 'avoid'];
const TOPICS = ['hindi', 'english', 'joke', 'aarti', 'cocoa', 'coffee', 'tea', 'chai', 'stamp', 'voice note', 'short', 'long', 'formal', 'casual', 'morning', 'evening', 'music', 'book', 'garden', 'rain', 'snow', 'family', 'work', 'exam', 'birthday'];
function topicOf(text) { const t = String(text).toLowerCase(); return TOPICS.find(x => t.includes(x)) || null; }
function isNegated(text) { const t = String(text).toLowerCase(); return NEGATIONS.some(n => t.includes(n)); }

// Add a memory note for a person. Exact/near duplicates merge; a negated
// note on the same topic supersedes the older positive one (contradiction),
// keeping history instead of silently overwriting.
export function addMemory(db, personId, text, now = new Date()) {
  const clean = String(text || '').trim().slice(0, 500);
  if (!clean) return { status: 'empty' };
  db.memories ||= [];
  const mine = db.memories.filter(m => m.personId === personId && !m.supersededBy);
  const dup = mine.find(m => similarity(m.text, clean) >= 0.85);
  if (dup) { dup.reinforced = (dup.reinforced || 1) + 1; dup.updatedAt = now.toISOString(); return { status: 'duplicate-merged', memory: dup }; }
  const entry = { id: uid('mem'), personId, text: clean, topic: topicOf(clean), negated: isNegated(clean),
    createdAt: now.toISOString(), updatedAt: now.toISOString(), reinforced: 1, supersededBy: null, source: 'local' };
  const conflicts = mine.filter(m => m.topic && m.topic === entry.topic && m.negated !== entry.negated);
  for (const c of conflicts) c.supersededBy = entry.id;
  db.memories.push(entry);
  return { status: conflicts.length ? 'contradiction-superseded' : 'added', memory: entry, superseded: conflicts.map(c => c.id) };
}

export function activeMemories(db, personId) {
  return (db.memories || []).filter(m => m.personId === personId && !m.supersededBy);
}

// Inputs that visibly change the greeting: language hint, tradition,
// length, do-not-repeat list, past greetings to avoid repeating.
export function personalizationFor(db, person) {
  const notes = activeMemories(db, person.id).map(m => m.text);
  if (person.memory) notes.unshift(person.memory);
  const joined = notes.join(' ').toLowerCase();
  const pastGreetings = (db.cards || []).filter(c => c.personId === person.id && c.greeting).map(c => c.greeting);
  const latestPositive = [...activeMemories(db, person.id)].reverse().find(m => !m.negated);
  return {
    notes,
    memoryLine: latestPositive ? latestPositive.text : null,
    language: joined.includes('hindi') ? 'hindi-first' : null,
    keepShort: /\bshort\b/.test(joined),
    tradition: joined.includes('aarti') ? 'aarti' : null,
    doNotRepeat: notes.filter(n => isNegated(n)),
    pastGreetings,
    repeatRisk: pastGreetings.length > 0,
  };
}

export function personalizeGreeting(base, person, pers) {
  let g = base;
  if (pers.language === 'hindi-first' && person.occasion === 'new-year' && !/naya saal/i.test(g)) {
    g = g.replace(/^Happy New Year, [^—]+— /, `Naya saal mubarak, ${person.name.split(' ')[0]} — `);
    if (!g.startsWith('Naya saal')) g = `Naya saal mubarak, ${person.name.split(' ')[0]}. ${g}`;
  }
  if (pers.tradition === 'aarti') g += ' Aarti ke baad, aaram se padhna.';
  // A taught fact must visibly change the next postcard, not merely sit in
  // a database. Quote the remembered detail in the postman's own framing,
  // unless it is a do-not-repeat instruction (those shape, never appear).
  if (pers.memoryLine && !g.toLowerCase().includes(pers.memoryLine.toLowerCase().slice(0, 24))) {
    const detail = pers.memoryLine.replace(/\s+/g, ' ').trim().replace(/\.$/, '');
    g += ` She remembered: ${detail}.`;
  }
  if (pers.keepShort && g.length > 220) g = g.slice(0, 217).trimEnd() + '…';
  // Never send the identical greeting twice to the same person.
  if (pers.pastGreetings.includes(g)) g += ' (Is saal kuch naya: he remembered, and changed his words.)';
  return g;
}

// TEST-ONLY stub with the Pinecone adapter's shape. Token-overlap scoring
// stands in for vectors so recall logic can be tested without credentials.
export class InMemoryVectorStub {
  constructor() { this.namespaces = new Map(); this.isStub = true; }
  async upsert(namespace, records) {
    const ns = this.namespaces.get(namespace) || new Map();
    for (const r of records) ns.set(r.id, r);
    this.namespaces.set(namespace, ns);
    return { status: 'ok', stub: true, upserted: records.length };
  }
  async query(namespace, text, topK = 3) {
    const ns = this.namespaces.get(namespace) || new Map();
    const matches = [...ns.values()]
      .map(r => ({ id: r.id, score: similarity(r.text, text), metadata: r.metadata || { text: r.text } }))
      .filter(m => m.score > 0).sort((a, b) => b.score - a.score).slice(0, topK);
    return { status: 'ok', stub: true, matches };
  }
}
