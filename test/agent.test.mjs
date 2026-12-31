import { test } from 'node:test'; import assert from 'node:assert';
import { nextLocalMidnight, nextOccasionMidnight, midnightTimeline, MIDNIGHT_OFFSETS, isValidTimeZone } from '../src/time.mjs';
import { validatePerson, buildQueue, schedulerTick, seedPeople } from '../src/agent.mjs';
import { initialState } from '../src/state.mjs';

test('india half-hour midnight is exact', () => {
  const m = nextLocalMidnight('Asia/Kolkata', new Date('2026-12-26T12:00:00Z'));
  assert.equal(m.toISOString(), '2026-12-26T18:30:00.000Z'); // 00:00 IST next day
});
test('occasion midnight lands at start of local day, toronto new year', () => {
  const m = nextOccasionMidnight('America/Toronto', '01-01', new Date('2026-12-26T12:00:00Z'));
  assert.equal(m.toISOString(), '2027-01-01T05:00:00.000Z');
});
test('samoa pair are a day apart at new year', () => {
  const from = new Date('2026-12-30T00:00:00Z');
  const apia = nextOccasionMidnight('Pacific/Apia', '01-01', from);
  const pago = nextOccasionMidnight('Pacific/Pago_Pago', '01-01', from);
  assert.equal((pago - apia) / 3600000, 24);
});
test('37 offsets, kiribati first baker last', () => {
  assert.equal(MIDNIGHT_OFFSETS.length, 37);
  assert.equal(MIDNIGHT_OFFSETS[0].minutes, 840);
  assert.equal(MIDNIGHT_OFFSETS.at(-1).minutes, -720);
  const tl = midnightTimeline(new Date('2026-12-31T09:00:00Z'));
  assert.equal(tl.length, 37);
  assert.ok(tl.every((x, i) => i === 0 || x.inMs >= tl[i - 1].inMs));
});
test('timezone validation rejects junk', () => {
  assert.equal(isValidTimeZone('Asia/Kolkata'), true);
  assert.equal(isValidTimeZone('Mars/Olympus'), false);
  assert.ok(validatePerson({ name: 'X', timezone: 'nope' }).errors.length);
});
function freshDb() { return { state: initialState(), people: seedPeople(), queue: [], cards: [], activity: [] }; }
test('queue builds one job per person with real due times', () => {
  const db = freshDb();
  buildQueue(db, new Date('2026-12-26T12:00:00Z'));
  assert.equal(db.queue.length, 4);
  assert.ok(db.queue.every(q => q.status === 'scheduled' && q.dueAt.endsWith('Z')));
});
test('scheduler prepares card ahead, holds send without connection', async () => {
  const db = freshDb();
  db.people = [validatePerson({ name: 'Aunty', city: 'Toronto', timezone: 'America/Toronto', occasionDate: '01-01', channel: 'email', contact: 'a@example.com' }).person];
  // 2 hours before Toronto midnight: prepare.
  let events = await schedulerTick(db, new Date('2027-01-01T03:00:00Z'), { channelReady: () => false });
  assert.equal(events[0].type, 'prepared');
  assert.equal(db.cards.length, 1);
  // At midnight, email not connected: held, never marked sent.
  events = await schedulerTick(db, new Date('2027-01-01T05:01:00Z'), { channelReady: () => false });
  assert.equal(db.queue[0].status, 'awaiting_connection');
  assert.notEqual(db.cards[0].status, 'sent');
});
test('scheduler sends only with approval + connected channel', async () => {
  const db = freshDb();
  db.people = [validatePerson({ name: 'Aunty', city: 'Toronto', timezone: 'America/Toronto', occasionDate: '01-01', channel: 'telegram', contact: '123' }).person];
  const deps = { channelReady: () => true, send: async () => ({ status: 'ok' }) };
  await schedulerTick(db, new Date('2027-01-01T05:01:00Z'), deps);
  assert.equal(db.queue[0].status, 'awaiting_approval'); // no auto-approve
  db.queue[0].approved = true;
  await schedulerTick(db, new Date('2027-01-01T05:02:00Z'), deps);
  assert.equal(db.queue[0].status, 'sent');
});
test('whatsapp without opt-in is held', async () => {
  const db = freshDb();
  db.people = [validatePerson({ name: 'Bhai', city: 'Meerut', timezone: 'Asia/Kolkata', occasionDate: '01-01', channel: 'whatsapp', contact: '+910000000000', autoApprove: true }).person];
  await schedulerTick(db, new Date('2026-12-31T18:31:00Z'), { channelReady: () => true, send: async () => ({ status: 'ok' }) });
  assert.equal(db.queue[0].status, 'awaiting_opt_in');
});
