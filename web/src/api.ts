// Real backend wiring only. No seeded people, no simulated deliveries:
// every number shown comes from the Sprite backend, or is an honest empty state.
const BASE = (import.meta.env.VITE_API_BASE as string | undefined)?.replace(/\/$/, '') || '';

export type PostmanState = 'asleep' | 'sleepy' | 'awake' | 'wild' | 'refused';
export interface Stamp { stop?: string; place?: string; tz?: string; person?: string; crooked?: boolean; ghost?: boolean; late?: boolean; at?: string }
export interface Person {
  id: string; name: string; city?: string; timezone: string; occasion: string; occasionDate?: string;
  channel?: string; contact?: string; memory?: string; relationship?: string; optIn?: boolean; autoApprove?: boolean;
  next?: { at: string; localLabel: string; offset: string }; canDelete?: boolean;
}
export interface QueueJob { id: string; personId: string; dueAt: string; status: string; cardId?: string | null; approved?: boolean; attempts?: number; lastError?: string | null }
export interface Card { id: string; personId?: string; to: string; city?: string; timezone?: string; occasion?: string; dueAt?: string; greeting: string; status: string; url?: string; audioId?: string; memory?: string; memorySource?: string; stamp?: Stamp }
export interface LedgerRow { id?: string; at?: string; channel?: string; status?: string; personId?: string; cardId?: string; manual?: boolean; reason?: string }
export interface Bootstrap {
  name: string; serverTime: string; scope: string;
  state: { postman: string; cocoa: number; marshmallows?: number; wild?: boolean; stain?: boolean; stamps?: Stamp[]; log?: string[] };
  connectors: Record<string, { status: string; via?: string | null }>;
  channels?: Record<string, { connected: boolean; label: string }>;
  people: Person[]; peopleCount: number;
  nextWake: { at: string; localLabel: string; offset: string } | null;
  passport: { witnessed: number; ghosts: number; stain: boolean };
  queue?: QueueJob[]; cards?: Card[]; ledger?: LedgerRow[];
  activity?: { at?: string; kind?: string; text?: string }[];
  diary?: { at?: string; kind?: string; text?: string }[];
  settings?: { requireApproval?: boolean };
  voice?: { transcript: string; recordings: number; audios: number };
  agent?: { lastTickAt?: string | null; ticks?: number };
}

async function req<T>(path: string, init?: RequestInit): Promise<T> {
  const r = await fetch(`${BASE}${path}`, {
    ...init, credentials: 'same-origin',
    signal: init?.signal || AbortSignal.timeout(15000),
    headers: { 'Content-Type': 'application/json', 'X-Nini-Dashboard': '1', ...(init?.headers || {}) },
  });
  const j = await r.json().catch(() => null) as ({ error?: { message?: string } } & T) | null;
  if (!r.ok) throw new Error(j?.error?.message || `${r.status} ${path}`);
  return j as T;
}

export interface ProofConfig { cities: { id: string; city: string; timezone: string }[]; memories: { id: string; label: string }[]; limits: { sessionPerHour: number; globalPerDay: number }; runsLeftThisHour: number }
export interface ProofResult {
  runId: string; at: string;
  person: { name: string; city: string; timezone: string };
  memory: { label: string; storedText: string };
  greetings: { before: string; after: string | null };
  pinecone: { status: string; namespace: string; recalledText: string | null; score?: number | null; error?: string };
  deepgram: { status: string; bytes?: number; text?: string; audioUrl: string | null; error?: string };
  brain?: { status: string; chosenDetail?: string; tone?: string; reason?: string; model?: string };
  box: { status: string; fileName?: string; fileId?: string; version?: string | null; bytes?: number; error?: string };
  runsLeftThisHour: number;
}

export const api = {
  bootstrap: () => req<Bootstrap>('/api/bootstrap'),
  passport: () => req<{ witnessed: number; ghosts: number; stain: boolean }>('/api/passport'),
  timezones: () => req<{ timezones: string[] }>('/api/timezones'),
  proofConfig: () => req<ProofConfig>('/api/proof/config'),
  proofRun: (body: { name: string; cityId: string; memoryId: string; customMemory?: string }) =>
    req<ProofResult>('/api/proof/run', { method: 'POST', body: JSON.stringify(body) }),
  proofForget: () => req<{ status: string; deleted?: number }>('/api/proof/memory', { method: 'DELETE' }),
  card: (id: string, t: string | null) =>
    req<{ card: { to: string; city?: string; greeting: string; status: string; stamp?: Stamp; late?: boolean }; audioUrl: string | null; voice: string; localLabel?: string }>(
      `/api/cards/${encodeURIComponent(id)}${t ? `?t=${encodeURIComponent(t)}` : ''}`),
};

/** Dashboard API — open, no lock, no token prompt. The server issues an
 *  HttpOnly session cookie automatically on bootstrap; mutations carry
 *  the dashboard header (CSRF defence) and are capped server-side. */
export const dashboardApi = {
  bootstrap: () => req<Bootstrap>('/api/owner/bootstrap'),
  addPerson: (body: Record<string, unknown>) => req<Bootstrap & { person: Person; pinecone?: { status: string } }>('/api/people', { method: 'POST', body: JSON.stringify(body) }),
  deletePerson: (id: string) => req<Bootstrap>(`/api/people/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  prepareCard: (personId: string, transcript: string) =>
    req<{ card: Card; url: string; audioUrl: string | null; voice: { status: string; error?: string } }>('/api/cards', { method: 'POST', body: JSON.stringify({ personId, transcript, voice: true }) }),
  queueAction: (id: string, action: 'approve' | 'retry') =>
    req<Bootstrap & { events?: unknown[] }>(`/api/queue/${encodeURIComponent(id)}/${action}`, { method: 'POST', body: '{}' }),
  sendEmail: (personId: string, cardId: string) =>
    req<{ status: string; id?: string; error?: string; provider?: string }>('/api/deliver/email', { method: 'POST', body: JSON.stringify({ personId, cardId, approved: true }) }),
  memory: (personId: string, text?: string) =>
    req<{ status?: string; local?: string; memory?: unknown; source?: string; pinecone?: { status: string }; active?: { text: string }[] }>('/api/memory', { method: 'POST', body: JSON.stringify(text ? { personId, text } : { personId }) }),
  tts: (text: string) => req<{ status: string; audioUrl?: string; error?: string }>('/api/voice/tts', { method: 'POST', body: JSON.stringify({ text }) }),
  stt: async (audio: Blob) => {
    const r = await fetch(`${BASE}/api/voice/stt`, { method: 'POST', credentials: 'same-origin',
      headers: { 'Content-Type': audio.type || 'audio/webm', 'X-Nini-Dashboard': '1' }, body: audio });
    const j = await r.json().catch(() => null);
    if (!r.ok) throw new Error(j?.error?.message || `${r.status} stt`);
    return j as { status: string; transcript?: string; error?: string };
  },
  inbox: () => req<{ status: string; count?: number; error?: string }>('/api/inbox/messages?limit=10'),
  archiveList: () => req<{ localCount?: number; box?: { status?: string; count?: number } }>('/api/archive'),
  archiveSave: () => req<{ box?: { location?: string; status?: string } }>('/api/archive/save', { method: 'POST', body: '{}' }),
  cocoaFull: () => req<{ state: Bootstrap['state'] }>('/api/agent/cocoa', { method: 'POST', body: JSON.stringify({ amount: 'full' }) }),
  tick: () => req<Bootstrap & { events?: { type: string }[] }>('/api/agent/tick', { method: 'POST', body: '{}' }),
};
