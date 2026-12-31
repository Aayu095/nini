// The autonomous postman. She lives on the server, not in a browser tab:
// a scheduler wakes her, she checks whose midnight is coming, prepares the
// postcard, and only ever sends through a connected channel after approval.
// Honesty rules: late is labelled late, missed keeps a ghost stamp, a held
// card is never marked sent, and the same person+midnight never sends twice.
import { isValidTimeZone, nextOccasionMidnight, formatInZone, offsetMinutes, offsetLabel, latenessMs } from './time.mjs';
import { uid, backoffMs } from './util.mjs';
import { personalizationFor, personalizeGreeting } from './memory.mjs';
import { cleanText, isEmail, isPhone } from './security.mjs';

export { uid };
export const CHANNELS = ['email', 'whatsapp', 'telegram', 'link'];
export const OCCASIONS = ['new-year', 'birthday', 'anniversary', 'festival', 'big-day', 'just-because'];
export const JOB_STATES = ['scheduled', 'prepared', 'awaiting_approval', 'awaiting_connection',
  'awaiting_opt_in', 'queued', 'sent', 'delivered', 'failed', 'dead_letter', 'missed'];
const TERMINAL = ['sent', 'delivered', 'missed', 'dead_letter'];

export function validatePerson(input = {}) {
  const errors = [];
  const name = cleanText(input.name, 60);
  if (!name) errors.push('name is required');
  const timezone = String(input.timezone || '').trim();
  if (!isValidTimeZone(timezone)) errors.push('pick a real timezone');
  const occasionDate = String(input.occasionDate || '01-01').trim();
  if (!/^(\d{2}-\d{2}|\d{4}-\d{2}-\d{2})$/.test(occasionDate)) errors.push('occasion date must be MM-DD or YYYY-MM-DD');
  else {
    const [, m, d] = /(\d{2})-(\d{2})$/.exec(occasionDate);
    if (+m < 1 || +m > 12 || +d < 1 || +d > 31) errors.push('occasion date is not a real month/day');
  }
  const channel = CHANNELS.includes(input.channel) ? input.channel : 'link';
  const contact = cleanText(input.contact, 120);
  if (channel === 'email' && contact && !isEmail(contact)) errors.push('contact must be a valid email for email channel');
  if (channel === 'whatsapp' && contact && !isPhone(contact)) errors.push('contact must be a phone number for WhatsApp');
  if (channel === 'telegram' && contact && !/^-?\d+$/.test(contact)) errors.push('telegram contact must be a numeric chat id');
  return {
    errors,
    person: {
      id: input.id || uid('person'),
      name,
      city: cleanText(input.city, 60),
      timezone,
      relationship: cleanText(input.relationship, 40),
      occasion: OCCASIONS.includes(input.occasion) ? input.occasion : 'new-year',
      occasionDate,
      memory: cleanText(input.memory, 500),
      channel, contact,
      optIn: Boolean(input.optIn),
      optInAt: input.optIn ? (input.optInAt || new Date().toISOString()) : null,
      autoApprove: Boolean(input.autoApprove),
      demo: false, // real-only product: seeded/example people are never created
      createdAt: input.createdAt || new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    },
  };
}

export function nextDeliveryFor(person, from = new Date()) {
  const at = nextOccasionMidnight(person.timezone, person.occasionDate, from);
  return {
    at: at.toISOString(), inMs: at.getTime() - from.getTime(),
    localLabel: formatInZone(person.timezone, at),
    offset: offsetLabel(offsetMinutes(person.timezone, at)),
  };
}

export function greetingFor(person, transcript = '') {
  const first = person.name.split(' ')[0];
  const base = {
    'new-year': `Happy New Year, ${first} — your midnight, witnessed and stamped.`,
    birthday: `Happy birthday, ${first} — first wish of your day, delivered at your midnight.`,
    anniversary: `Happy anniversary, ${first} — thinking of you at the very start of your day.`,
    festival: `Warm wishes, ${first} — delivered the moment your festival day began.`,
    'big-day': `Today is yours, ${first}. Go gently, go bravely.`,
    'just-because': `No reason, ${first}. Just your midnight, and me thinking of you.`,
  }[person.occasion] || `Thinking of you, ${first}.`;
  const said = String(transcript || '').trim();
  if (!said) return base;
  // The owner's own words lead. If they already greet this person (the
  // usual voice-note case), do not append a second template greeting.
  const greets = /happy new year|naya saal|happy birthday|happy anniversary|warm wishes|manuia/i.test(said)
    || said.toLowerCase().includes(first.toLowerCase());
  return greets ? said : `${said} — ${base}`;
}

// Dedupe identity: one delivery per person per occasion-midnight, forever.
export const dedupeKey = (person, dueAt) => `${person.id}:${person.occasion}:${dueAt}`;

export function buildQueue(db, now = new Date()) {
  const graceMs = (db.settings?.graceHours ?? 12) * 3600 * 1000;
  const existing = new Map();
  for (const q of db.queue) existing.set(q.dedupeKey || `${q.personId}:${q.dueAt}`, q);
  const jobs = [];
  for (const person of db.people) {
    // Look back through the grace window so a midnight that just passed
    // (server asleep, restart) still becomes a job instead of skipping a year.
    // Look back up to 8 days so a long sleep still yields the missed job
    // (ghost stamp), but only for people who existed before that midnight:
    // someone added after New Year does not inherit a missed stamp.
    let next = nextDeliveryFor(person, new Date(now.getTime() - 8 * 86400000));
    if (new Date(next.at) < new Date(now.getTime() - graceMs) &&
        person.createdAt && new Date(person.createdAt) > new Date(next.at)) {
      next = nextDeliveryFor(person, now);
    }
    const key = dedupeKey(person, next.at);
    const found = existing.get(key) || db.queue.find(q => q.personId === person.id && !TERMINAL.includes(q.status));
    if (found) { found.dedupeKey ||= key; jobs.push(found); continue; }
    jobs.push({
      id: uid('job'), personId: person.id, dueAt: next.at, dedupeKey: key,
      status: 'scheduled', cardId: null, approved: false, attempts: 0,
      nextAttemptAt: null, lastError: null, createdAt: now.toISOString(),
    });
  }
  // Keep terminal history (ledger-adjacent), drop stale non-terminal dupes.
  const terminal = db.queue.filter(q => TERMINAL.includes(q.status) && !jobs.includes(q));
  db.queue = [...jobs, ...terminal].sort((a, b) => a.dueAt.localeCompare(b.dueAt));
  return db.queue;
}

export function logActivity(db, kind, text, now = new Date()) {
  db.activity.unshift({ id: uid('act'), kind, text, at: now.toISOString() });
  db.activity = db.activity.slice(0, 200);
}

export function diaryAdd(db, kind, text, now = new Date()) {
  db.diary ||= [];
  const row = { id: uid('diary'), kind, text, at: now.toISOString() };
  db.diary.unshift(row);
  db.diary = db.diary.slice(0, 365);
  return row;
}

export function ledgerAdd(db, entry, now = new Date()) {
  db.ledger ||= [];
  const row = { id: uid('led'), at: now.toISOString(), ...entry };
  db.ledger.unshift(row);
  db.ledger = db.ledger.slice(0, 1000);
  return row;
}

// Deterministic early-stamp refusal: eggnog may ask, code always says no
// before the person's actual local midnight. Returns true if refused.
export function tryEarlyDelivery(db, job, now = new Date()) {
  if (new Date(job.dueAt).getTime() <= now.getTime()) return false;
  db.state.refusals = (db.state.refusals || 0) + 1;
  logActivity(db, 'refused', 'She tried to stamp a midnight early. The clock hand locks. “Nice try. Midnight is midnight.”', now);
  return true;
}

function stampPassport(db, person, job, now, { ghost = false, late = false } = {}) {
  const crooked = Boolean(db.state.wild) && !ghost;
  const stamp = {
    stop: job.id, place: person.city || person.timezone, tz: person.timezone,
    person: person.name, personId: person.id, at: now.toISOString(), dueAt: job.dueAt,
    crooked, ghost, late, stain: Boolean(db.state.stain),
    drink: db.state.wild ? 'eggnog' : 'cocoa',
  };
  db.state.stamps ||= [];
  if (!db.state.stamps.some(s => s.stop === job.id)) db.state.stamps.push(stamp);
  if (crooked) db.state.wild = false; // one crooked stamp, then she sobers
  return stamp;
}

// One scheduler heartbeat. Pure given (db, now, deps) so it is testable.
// deps: { channelReady(channel)->Promise<bool>|bool,
//         send(job, person, card)->Promise<{status,...}>,
//         archive(card)->Promise, recall(person)->Promise,
//         signCard(card)->url }
export async function schedulerTick(db, now = new Date(), deps = {}) {
  const events = [];
  const settings = db.settings || {};
  const prepMs = (settings.prepHours ?? 26) * 3600 * 1000;
  const graceMs = (settings.graceHours ?? 12) * 3600 * 1000;
  const maxAttempts = settings.maxAttempts ?? 5;
  const cocoaCost = settings.cocoaPerWake ?? 20;
  buildQueue(db, now);

  for (const job of db.queue) {
    if (TERMINAL.includes(job.status)) continue;
    const person = db.people.find(p => p.id === job.personId);
    if (!person) { job.status = 'dead_letter'; job.lastError = 'person deleted'; continue; }
    const dueIn = new Date(job.dueAt).getTime() - now.getTime();
    const lateMs = latenessMs(job.dueAt, now);

    // Missed beyond grace and never approved: honest ghost stamp.
    if (dueIn < -graceMs && job.status !== 'awaiting_approval') {
      job.status = 'missed';
      const stamp = stampPassport(db, person, job, now, { ghost: true, late: true });
      const card = db.cards.find(c => c.id === job.cardId);
      if (card) { card.status = 'missed'; card.stamp = { ...card.stamp, ghost: true }; }
      ledgerAdd(db, { jobId: job.id, personId: person.id, channel: person.channel, status: 'missed', lateMs }, now);
      logActivity(db, 'missed', `Missed ${person.name}'s midnight — ghost stamp kept, no pretending.`, now);
      events.push({ type: 'missed', jobId: job.id, stamp });
      continue;
    }

    // If the brain failed during an earlier preparation, think again
    // while there is still time before midnight instead of sending a template.
    if (job.cardId && dueIn > 30 * 60000) {
      const old = db.cards.find(c => c.id === job.cardId);
      if (old && old.brain && old.brain.status === 'ERROR') { job.cardId = null; job.status = 'scheduled'; }
    }
    // Prepare ahead of midnight so delivery at 00:00 is instant.
    if (!job.cardId && dueIn <= prepMs) {
      const pers = personalizationFor(db, person);
      let memory = pers.notes[0] || person.memory;
      let memorySource = 'local';
      if (deps.recall) {
        try {
          const r = await deps.recall(person);
          if (r?.status === 'ok' && r.memory) { memory = r.memory; memorySource = 'pinecone'; }
        } catch { /* memory drawer stays local, honestly */ }
      }
      const transcript = db.voice?.transcript || db.state?.transcript || '';
      let greeting = personalizeGreeting(greetingFor(person, transcript), person, pers);
      let brain = { status: 'not-run' };
      if (deps.think) {
        try {
          brain = await deps.think({ name: person.name, city: person.city, occasion: person.occasion,
            memories: [memory, ...(pers.notes || [])].filter(Boolean), transcript, language: pers.language });
          if (brain?.status === 'ok' && brain.wish) greeting = brain.wish;
        } catch (e) { brain = { status: 'ERROR', error: String(e.message || e) }; }
      }
      const card = {
        id: uid('card'), personId: person.id, jobId: job.id, dedupeKey: job.dedupeKey,
        to: person.name, city: person.city, timezone: person.timezone,
        occasion: person.occasion, dueAt: job.dueAt,
        greeting, brain,
        memory, memorySource, personalization: { language: pers.language, keepShort: pers.keepShort, tradition: pers.tradition },
        stamp: { place: person.city || person.timezone, at: job.dueAt, crooked: false, ghost: false, late: false },
        status: 'prepared', createdAt: now.toISOString(),
        expiresAt: new Date(now.getTime() + (settings.cardExpiryDays ?? 30) * 86400000).toISOString(),
      };
      db.cards.unshift(card);
      job.cardId = card.id;
      job.status = 'prepared';
      logActivity(db, 'prepared', `Postcard prepared for ${person.name} (${person.city || person.timezone}) — memory checked (${memorySource}), stamp inked.`, now);
      events.push({ type: 'prepared', jobId: job.id, cardId: card.id });
      diaryAdd(db, 'prepared', `Prepared ${person.name}'s postcard for ${person.city || person.timezone}; memory source: ${memorySource}.`, now);
      if (deps.prepareVoice) {
        try { await deps.prepareVoice(card, person); }
        catch (e) { card.voiceStatus = 'ERROR'; card.voiceError = String(e.message || e); }
      }
      if (deps.archive) { try { await deps.archive(card); } catch (e) { job.archiveError = String(e.message || e); } }
    }

    if (!job.cardId || dueIn > 0) continue;
    const card = db.cards.find(c => c.id === job.cardId);

    // Eggnog asks early only before midnight; at/after, normal rules.
    // Holds, in order: opt-in, connection, approval, cocoa, retry timing.
    if (person.channel === 'whatsapp' && !person.optIn) {
      if (job.status !== 'awaiting_opt_in') {
        job.status = 'awaiting_opt_in';
        logActivity(db, 'held', `Held ${person.name}'s card: WhatsApp needs their opt-in first.`, now);
        events.push({ type: 'held', jobId: job.id, reason: 'whatsapp-opt-in' });
      }
      continue;
    }
    const ready = deps.channelReady ? await deps.channelReady(person.channel) : false;
    if (!ready) {
      if (job.status !== 'awaiting_connection') {
        job.status = 'awaiting_connection';
        logActivity(db, 'held', `${person.name}'s midnight arrived; ${person.channel} is not connected yet, so the card waits — nothing was faked.`, now);
        events.push({ type: 'held', jobId: job.id, reason: 'channel-not-connected' });
      }
      continue;
    }
    if ((settings.requireApproval ?? true) && !person.autoApprove && !job.approved) {
      if (job.status !== 'awaiting_approval') {
        job.status = 'awaiting_approval';
        logActivity(db, 'held', `${person.name}'s postcard is ready and waiting for your approval to send.`, now);
        events.push({ type: 'held', jobId: job.id, reason: 'approval' });
      }
      continue;
    }
    if (job.nextAttemptAt && new Date(job.nextAttemptAt) > now) continue; // backing off

    // Cocoa is the wake budget: empty mug at midnight = missed, ghost stamp.
    if ((db.state.cocoa ?? 0) < cocoaCost) {
      job.status = 'missed';
      db.state.postman = 'refused';
      const stamp = stampPassport(db, person, job, now, { ghost: true, late: lateMs > 0 });
      if (card) { card.status = 'missed'; card.stamp = { ...card.stamp, ghost: true }; }
      ledgerAdd(db, { jobId: job.id, personId: person.id, channel: person.channel, status: 'missed', reason: 'cocoa-empty', lateMs }, now);
      logActivity(db, 'missed', `Mug empty at ${person.name}'s midnight. She could not wake — ghost stamp kept.`, now);
      events.push({ type: 'missed', jobId: job.id, reason: 'cocoa-empty', stamp });
      continue;
    }

    if (!deps.send) continue;
    // Voice is core, not decoration: a card prepared before Deepgram was
    // connected (or whose TTS failed) gets its voice before sending.
    if (deps.prepareVoice && card && !card.audioId) {
      try { await deps.prepareVoice(card, person); }
      catch (e) { card.voiceStatus = 'ERROR'; card.voiceError = String(e.message || e); }
    }
    job.status = 'queued';
    job.attempts = (job.attempts || 0) + 1;
    let result;
    try { result = await deps.send(job, person, card); }
    catch (e) { result = { status: 'ERROR', error: String(e.message || e), retryable: e.retryable !== false }; }

    if (result?.status === 'ok') {
      db.state.cocoa -= cocoaCost;
      const late = lateMs > 5 * 60000;
      const stamp = stampPassport(db, person, job, now, { late });
      job.status = 'sent'; job.sentAt = now.toISOString(); job.late = late; job.nextAttemptAt = null;
      if (card) {
        card.status = 'sent'; card.sentAt = now.toISOString(); card.late = late;
        card.stamp = { ...card.stamp, at: now.toISOString(), crooked: stamp.crooked, late };
        card.delivery = { channel: person.channel, providerId: result.id || result.messageId || null };
      }
      ledgerAdd(db, { jobId: job.id, cardId: card?.id, personId: person.id, channel: person.channel,
        status: 'sent', attempts: job.attempts, late, lateMs,
        providerId: result.id || result.messageId || null, threadId: result.threadId || null,
        audioId: card?.audioId || null }, now);
      diaryAdd(db, 'sent', `Stamped and sent ${person.name}'s midnight postcard via ${person.channel}${late ? ' (late, labelled late)' : ''}.`, now);
      logActivity(db, 'sent', `Delivered to ${person.name} via ${person.channel}${late ? ' (late — labelled late, never faked on-time)' : ' at their local midnight'}.`, now);
      events.push({ type: 'sent', jobId: job.id, late });
      if (deps.archive && card) { try { await deps.archive(card); } catch { /* local mirror already saved */ } }
    } else if (result?.status === 'NOT_CONFIGURED' || result?.status === 'NO_EMAIL' || result?.status === 'NO_CHAT_ID' || result?.status === 'NO_NUMBER') {
      job.status = 'awaiting_connection';
      job.attempts -= 1; // not a real attempt; configuration is missing
      job.lastError = result.status;
      events.push({ type: 'held', jobId: job.id, reason: result.status });
    } else if (job.attempts >= maxAttempts || result?.retryable === false) {
      job.status = 'dead_letter';
      job.lastError = result?.error || result?.status || 'send-failed';
      if (card) card.status = 'failed';
      ledgerAdd(db, { jobId: job.id, cardId: card?.id, personId: person.id, channel: person.channel,
        status: 'dead_letter', attempts: job.attempts, error: job.lastError }, now);
      logActivity(db, 'failed', `Delivery to ${person.name} failed ${job.attempts} times and was dead-lettered: ${job.lastError}`, now);
      events.push({ type: 'dead_letter', jobId: job.id });
    } else {
      job.status = 'failed';
      job.lastError = result?.error || result?.status || 'send-failed';
      job.nextAttemptAt = new Date(now.getTime() + backoffMs(job.attempts)).toISOString();
      ledgerAdd(db, { jobId: job.id, cardId: card?.id, personId: person.id, channel: person.channel,
        status: 'failed', attempts: job.attempts, error: job.lastError, nextAttemptAt: job.nextAttemptAt }, now);
      events.push({ type: 'retry-scheduled', jobId: job.id, nextAttemptAt: job.nextAttemptAt });
    }
  }
  const prevTick = db.agent?.lastTickAt ? new Date(db.agent.lastTickAt) : null;
  if (prevTick && now - prevTick > 10 * 60000) {
    db.agent.lastCatchUp = { sleptFrom: prevTick.toISOString(), wokeAt: now.toISOString(),
      sleptMs: now - prevTick, events: events.length };
    if (events.length) logActivity(db, 'catch-up', `Woke after sleeping ${Math.round((now - prevTick) / 60000)} minutes — caught up honestly, late labelled late.`, now);
  }
  db.agent = { ...(db.agent || {}), lastTickAt: now.toISOString(), ticks: (db.agent?.ticks || 0) + 1 };
  return events;
}

export function seedPeople() {
  const seed = [
    { name: 'Mere', city: 'Kiritimati', timezone: 'Pacific/Kiritimati', relationship: 'friend', occasionDate: '01-01', memory: 'Loved the Hindi voice note last year. Do not repeat the English joke.', channel: 'link', demo: true },
    { name: 'Mummy', city: 'Meerut', timezone: 'Asia/Kolkata', relationship: 'mother', occasionDate: '01-01', memory: 'Half-hour midnight. She will be awake for aarti; keep it short, warm, in Hindi first.', channel: 'link', demo: true },
    { name: 'Sina', city: 'Apia', timezone: 'Pacific/Apia', relationship: 'friend', occasionDate: '01-01', memory: 'Collects crooked stamps. A perfect stamp would disappoint her.', channel: 'link', demo: true },
    { name: 'Tavita', city: 'Pago Pago', timezone: 'Pacific/Pago_Pago', relationship: 'friend', occasionDate: '01-01', memory: 'Neighbour of Samoa, a whole day behind. Do not wish him early — he is still in yesterday.', channel: 'link', demo: true },
  ];
  return seed.map(s => validatePerson(s).person);
}
