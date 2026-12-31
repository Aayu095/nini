// Connector adapters. Credential boundary is sacred:
// - On a Sprite, connectors are DISCOVERED via `sprite-env connectors list`
//   which returns gateway_base_url per connected provider. Credentials stay
//   outside the Sprite; this code only ever calls the gateway.
// - Locally, direct API keys from env are accepted for testing.
// - With neither, every adapter returns NOT_CONFIGURED. Nothing is faked.
// Env overrides (SPRITES_*_GATEWAY_URL) win over discovery, for pinning.
import { execFile } from 'node:child_process';

export class ConnectorError extends Error {
  constructor(service, status, detail) {
    super(`${service} ${status}: ${detail}`);
    this.service = service; this.status = status; this.detail = detail;
    this.retryable = status === 429 || status >= 500 || status === 408;
  }
}

const PROVIDERS = {
  deepgram: ['deepgram'], pinecone: ['pinecone'], box: ['box'],
  email: ['resend', 'agentmail'], telegram: ['telegram'],
  whatsapp: ['bird'], brain: ['cloudflare_workers_ai'],
};

export function createConnectors({ env = process.env, fetchImpl = fetch, discover = discoverGateways } = {}) {
  let gatewayCache = { at: 0, map: {} };
  let gatewayFlight = null;
  async function gateways() {
    // Cache hits for a minute; cache misses only briefly so a connector
    // connected in the dashboard shows up within seconds, not a minute.
    // Concurrent callers share ONE discovery flight: bootstrap asks for
    // status several times at once, and spawning sprite-env per caller
    // made the first dashboard click hang on the loading card.
    const ttl = Object.keys(gatewayCache.map).length ? 60000 : 5000;
    if (Date.now() - gatewayCache.at < ttl) return gatewayCache.map;
    if (!gatewayFlight) {
      gatewayFlight = (async () => {
        let map = {};
        try { map = await discover(env); } catch { map = {}; }
        gatewayCache = { at: Date.now(), map };
        return map;
      })().finally(() => { gatewayFlight = null; });
    }
    // Stale-while-revalidate: once discovery has run (warmed at boot),
    // bootstrap never waits on sprite-env again; the refresh lands in
    // the background and the next call sees it.
    if (gatewayCache.at) return gatewayCache.map;
    return gatewayFlight;
  }
  const cfg = () => ({
    deepgram: { key: env.DEEPGRAM_API_KEY, gateway: env.SPRITES_DEEPGRAM_GATEWAY_URL, model: env.DEEPGRAM_TTS_MODEL || 'aura-2-thalia-en', sttModel: env.DEEPGRAM_STT_MODEL || 'nova-3' },
    pinecone: { key: env.PINECONE_API_KEY, host: env.PINECONE_INDEX_HOST, gateway: env.SPRITES_PINECONE_GATEWAY_URL, mode: env.PINECONE_MODE || 'integrated', embedModel: env.PINECONE_EMBED_MODEL || 'multilingual-e5-large', index: env.PINECONE_INDEX || '37-midnights-memory' },
    box: { token: env.BOX_ACCESS_TOKEN, folder: env.BOX_FOLDER_ID || '0', gateway: env.SPRITES_BOX_GATEWAY_URL },
    email: { resendKey: env.RESEND_API_KEY, agentmailKey: env.AGENTMAIL_API_KEY, inbox: env.AGENTMAIL_INBOX_ID, from: env.MAIL_FROM, gateway: env.SPRITES_EMAIL_GATEWAY_URL },
    telegram: { token: env.TELEGRAM_BOT_TOKEN, gateway: env.SPRITES_TELEGRAM_GATEWAY_URL },
    brain: { key: env.CLOUDFLARE_API_TOKEN, accountId: env.CLOUDFLARE_ACCOUNT_ID, gateway: env.SPRITES_BRAIN_GATEWAY_URL, model: env.NINI_BRAIN_MODEL || '@cf/meta/llama-3.1-8b-instruct-fast' },
    whatsapp: { key: env.BIRD_API_KEY, gateway: env.SPRITES_BIRD_GATEWAY_URL, workspace: env.BIRD_WORKSPACE_ID, channelId: env.BIRD_WHATSAPP_CHANNEL_ID, templateId: env.BIRD_WHATSAPP_TEMPLATE_ID },
  });
  async function base(service, directBase) {
    const c = cfg()[service];
    if (c.gateway) return { base: c.gateway.replace(/\/$/, ''), via: 'gateway-env', provider: PROVIDERS[service][0], c };
    const map = await gateways();
    for (const p of PROVIDERS[service]) if (map[p]) return { base: map[p].replace(/\/$/, ''), via: 'sprites-gateway', provider: p, c };
    const hasKey = c.key || c.token || c.resendKey || c.agentmailKey;
    if (hasKey && directBase) return { base: directBase, via: 'direct-key', provider: c.agentmailKey && !c.resendKey ? 'agentmail' : PROVIDERS[service][0], c };
    return { base: null, via: null, provider: null, c };
  }
  async function call(service, url, opts = {}) {
    let r;
    try { r = await fetchImpl(url, { ...opts, signal: opts.signal || AbortSignal.timeout(30000) }); }
    catch (e) { throw new ConnectorError(service, 0, `network: ${e.message}`); }
    const text = await r.text().catch(() => '');
    if (!r.ok) throw new ConnectorError(service, r.status, text.slice(0, 300));
    try { return JSON.parse(text); } catch { return text; }
  }

  async function status() {
    const map = await gateways().catch(() => ({}));
    const out = {};
    for (const s of Object.keys(PROVIDERS)) {
      const { base: b, via } = await base(s, 'https://direct');
      out[s] = b ? { status: 'configured', via } : { status: 'NOT_CONFIGURED', via: null };
    }
    out._discovered = Object.keys(map);
    return out;
  }

  // --- Deepgram: prerecorded STT + HTTP TTS (no realtime claim) -----------
  function chunkText(text, max = 1800) { // TTS request char limit safety
    const chunks = []; let cur = '';
    for (const sentence of String(text).split(/(?<=[.!?।])\s+/)) {
      if ((cur + ' ' + sentence).trim().length > max && cur) { chunks.push(cur.trim()); cur = sentence; }
      else cur = `${cur} ${sentence}`;
      while (cur.length > max) { chunks.push(cur.slice(0, max)); cur = cur.slice(max); }
    }
    if (cur.trim()) chunks.push(cur.trim());
    return chunks.length ? chunks : [''];
  }
  async function deepgramTTS(text) {
    const { base: b, c } = await base('deepgram', 'https://api.deepgram.com');
    if (!b) return { status: 'NOT_CONFIGURED', service: 'deepgram' };
    const parts = [];
    for (const chunk of chunkText(text)) {
      let r;
      try {
        r = await fetchImpl(`${b}/v1/speak?model=${encodeURIComponent(c.model)}`, {
          method: 'POST', signal: AbortSignal.timeout(60000),
          headers: { 'Content-Type': 'application/json', ...(c.key && b.includes('deepgram.com') ? { Authorization: `Token ${c.key}` } : {}) },
          body: JSON.stringify({ text: chunk }),
        });
      } catch (e) { throw new ConnectorError('deepgram', 0, e.message); }
      if (!r.ok) throw new ConnectorError('deepgram', r.status, (await r.text().catch(() => '')).slice(0, 300));
      parts.push(Buffer.from(await r.arrayBuffer()));
    }
    return { status: 'ok', audio: Buffer.concat(parts), contentType: 'audio/mpeg', chunks: parts.length };
  }
  async function deepgramSTT(audioBuffer, contentType = 'audio/webm') {
    const { base: b, c } = await base('deepgram', 'https://api.deepgram.com');
    if (!b) return { status: 'NOT_CONFIGURED', service: 'deepgram' };
    if (!audioBuffer?.length) return { status: 'EMPTY_AUDIO', service: 'deepgram' };
    const j = await call('deepgram', `${b}/v1/listen?model=${encodeURIComponent(c.sttModel)}&smart_format=true&punctuate=true`, {
      method: 'POST',
      headers: { 'Content-Type': contentType || 'audio/webm', ...(c.key && b.includes('deepgram.com') ? { Authorization: `Token ${c.key}` } : {}) },
      body: audioBuffer,
    });
    const alt = j?.results?.channels?.[0]?.alternatives?.[0] || {};
    return { status: 'ok', transcript: alt.transcript || '', confidence: alt.confidence ?? null,
      duration: j?.metadata?.duration ?? null };
  }

  // --- Pinecone: person-memory namespaces ----------------------------------
  // Gateway reality (verified live 2026-12-27): the Sprites gateway proxies
  // api.pinecone.io; control plane (/indexes, /embed) works, data plane works
  // as /indexes/{name}/vectors/* and /indexes/{name}/query, but the records
  // API path does not resolve upstream. So via gateway we embed through the
  // gateway and upsert/query vectors; direct index-host mode uses records.
  const pineHeaders = c => ({ 'Content-Type': 'application/json',
    ...(c.key ? { 'Api-Key': c.key } : {}), 'X-Pinecone-API-Version': '2025-01' });
  async function pineconeControl() {
    const c = cfg().pinecone;
    const gw = await base('pinecone', null);
    if (gw.base) return { base: gw.base, via: gw.via, c };
    if (c.key) return { base: 'https://api.pinecone.io', via: 'direct-key', c };
    return { base: null, via: null, c };
  }
  async function pineconeEnsureIndex() {
    const { base: b, c } = await pineconeControl();
    if (!b) return { status: 'NOT_CONFIGURED', service: 'pinecone' };
    const list = await call('pinecone', `${b}/indexes`, { headers: pineHeaders(c) });
    let idx = (list.indexes || []).find(i => i.name === c.index);
    let created = false;
    if (!idx) {
      idx = await call('pinecone', `${b}/indexes/create-for-model`, {
        method: 'POST', headers: pineHeaders(c),
        body: JSON.stringify({ name: c.index, cloud: 'aws', region: 'us-east-1',
          embed: { model: c.embedModel, field_map: { text: 'text' } },
          deletion_protection: 'disabled' }) });
      created = true;
    }
    for (let i = 0; i < 12 && !idx?.status?.ready; i++) {
      await new Promise(r => setTimeout(r, 5000));
      idx = await call('pinecone', `${b}/indexes/${c.index}`, { headers: pineHeaders(c) });
    }
    return { status: idx?.status?.ready ? 'ok' : 'INITIALIZING', index: c.index,
      host: idx?.host || null, created, ready: Boolean(idx?.status?.ready) };
  }
  async function pineconeEmbed(texts, inputType = 'passage') {
    const { base: b, c } = await pineconeControl();
    const j = await call('pinecone', `${b}/embed`, {
      method: 'POST', headers: pineHeaders(c),
      body: JSON.stringify({ model: c.embedModel, parameters: { input_type: inputType, truncate: 'END' }, inputs: texts.map(text => ({ text })) }) });
    return (j.data || []).map(d => d.values);
  }
  async function pineconeUpsert(personId, records, namespace = null) {
    const c = cfg().pinecone;
    const gw = await base('pinecone', null);
    const ns = (namespace || `person-${personId}`).toLowerCase().slice(0, 64);
    if (gw.base) {
      const ensured = await pineconeEnsureIndex();
      if (ensured.status !== 'ok') return { status: ensured.status, service: 'pinecone', index: c.index };
      const vectors = await pineconeEmbed(records.map(r => r.text));
      const j = await call('pinecone', `${gw.base}/indexes/${c.index}/vectors/upsert`, {
        method: 'POST', headers: pineHeaders(c),
        body: JSON.stringify({ namespace: ns, vectors: records.map((r, i) => ({ id: r.id, values: vectors[i], metadata: { text: r.text, ...(r.metadata || {}) } })) }) });
      return { status: 'ok', namespace: ns, index: c.index, result: j };
    }
    if (!c.host || !c.key) return { status: 'NOT_CONFIGURED', service: 'pinecone' };
    const b = `https://${c.host.replace(/^https?:\/\//, '')}`;
    const ndjson = records.map(r => JSON.stringify({ _id: r.id, text: r.text, ...(r.metadata || {}) })).join('\n');
    const j = await call('pinecone', `${b}/records/namespaces/${ns}/upsert`, {
      method: 'POST', headers: { ...pineHeaders(c), 'Content-Type': 'application/x-ndjson' }, body: ndjson });
    return { status: 'ok', namespace: ns, index: c.index, result: j };
  }
  async function pineconeRecall(personId, text, topK = 3, namespace = null) {
    const c = cfg().pinecone;
    const gw = await base('pinecone', null);
    const ns = (namespace || `person-${personId}`).toLowerCase().slice(0, 64);
    if (gw.base) {
      const [vector] = await pineconeEmbed([text], 'query');
      const j = await call('pinecone', `${gw.base}/indexes/${c.index}/query`, {
        method: 'POST', headers: pineHeaders(c),
        body: JSON.stringify({ namespace: ns, topK, includeMetadata: true, vector }) });
      return { status: 'ok', namespace: ns, index: c.index, matches: j.matches || [] };
    }
    if (!c.host || !c.key) return { status: 'NOT_CONFIGURED', service: 'pinecone' };
    const b = `https://${c.host.replace(/^https?:\/\//, '')}`;
    const j = await call('pinecone', `${b}/records/namespaces/${ns}/search`, {
      method: 'POST', headers: pineHeaders(c),
      body: JSON.stringify({ query: { top_k: topK, inputs: { text } }, fields: ['text'] }) });
    const hits = j?.result?.hits || [];
    return { status: 'ok', namespace: ns, index: c.index, matches: hits.map(h => ({ id: h._id, score: h._score, metadata: h.fields || {} })) };
  }

  async function pineconeDelete(personId, ids, namespace = null) {
    const c = cfg().pinecone;
    const gw = await base('pinecone', null);
    const ns = (namespace || `person-${personId}`).toLowerCase().slice(0, 64);
    const cleanIds = [...new Set((ids || []).filter(Boolean))];
    if (!cleanIds.length) return { status: 'ok', namespace: ns, deleted: 0 };
    if (gw.base) {
      const j = await call('pinecone', `${gw.base}/indexes/${c.index}/vectors/delete`, {
        method: 'POST', headers: pineHeaders(c),
        body: JSON.stringify({ namespace: ns, ids: cleanIds }) });
      return { status: 'ok', namespace: ns, index: c.index, deleted: cleanIds.length, result: j };
    }
    if (!c.host || !c.key) return { status: 'NOT_CONFIGURED', service: 'pinecone' };
    const b = `https://${c.host.replace(/^https?:\/\//, '')}`;
    const j = await call('pinecone', `${b}/vectors/delete`, {
      method: 'POST', headers: pineHeaders(c),
      body: JSON.stringify({ namespace: ns, ids: cleanIds }) });
    return { status: 'ok', namespace: ns, index: c.index, deleted: cleanIds.length, result: j };
  }

  // --- Box: passport archive with real versioning --------------------------
  // Gateway reality (usage_snippet, verified 2026-12-27): via Sprites gateway
  // upload is POST {gateway}/upload/files/content (replace:
  // /upload/files/FILE_ID/content), API is {gateway}/2.0/... . Direct Box:
  // upload.box.com/api/2.0/files/content, api.box.com/2.0/...
  function boxPaths(b, via) {
    if (via && via.includes('gateway')) return { upload: `${b}/upload`, api: `${b}/2.0` };
    return { upload: 'https://upload.box.com/api/2.0', api: 'https://api.box.com/2.0' };
  }
  async function boxUpload(name, content, contentType, existingFileId = null) {
    const { base: b, via, c } = await base('box', 'https://upload.box.com/api/2.0');
    if (!b) return { status: 'NOT_CONFIGURED', service: 'box', localOnly: true };
    const form = new FormData();
    if (!existingFileId) form.append('attributes', JSON.stringify({ name, parent: { id: c.folder } }));
    form.append('file', new Blob([content], { type: contentType }), name);
    const { upload } = boxPaths(b, via);
    const url = existingFileId ? `${upload}/files/${existingFileId}/content` : `${upload}/files/content`;
    const j = await call('box', url, { method: 'POST',
      headers: c.token && b.includes('box.com') ? { Authorization: `Bearer ${c.token}` } : {}, body: form });
    const entry = j?.entries?.[0] || j;
    return { status: 'ok', fileId: entry?.id || existingFileId, version: entry?.file_version?.id || null, raw: entry };
  }
  async function boxList(folderId) {
    const { base: b, via, c } = await base('box', 'https://api.box.com/2.0');
    if (!b) return { status: 'NOT_CONFIGURED', service: 'box' };
    const { api } = boxPaths(b, via);
    const j = await call('box', `${api}/folders/${folderId || c.folder}/items?fields=id,name,size,modified_at,file_version`,
      { headers: c.token && b.includes('box.com') ? { Authorization: `Bearer ${c.token}` } : {} });
    return { status: 'ok', entries: j.entries || [] };
  }
  async function boxDownload(fileId) {
    const { base: b, via, c } = await base('box', 'https://api.box.com/2.0');
    if (!b) return { status: 'NOT_CONFIGURED', service: 'box' };
    const { api: apiBase } = boxPaths(b, via);
    let r;
    try {
      r = await fetchImpl(`${apiBase}/files/${fileId}/content`, {
        headers: c.token && b.includes('box.com') ? { Authorization: `Bearer ${c.token}` } : {},
        signal: AbortSignal.timeout(60000) });
    } catch (e) { throw new ConnectorError('box', 0, e.message); }
    if (!r.ok) throw new ConnectorError('box', r.status, (await r.text().catch(() => '')).slice(0, 300));
    return { status: 'ok', content: Buffer.from(await r.arrayBuffer()) };
  }

  // --- Delivery channels ----------------------------------------------------
  let agentmailInboxCache = null;
  async function emailSetup() {
    const c = cfg().email;
    const { base: b, provider } = await base('email', c.resendKey ? 'https://api.resend.com' : c.agentmailKey ? 'https://api.agentmail.to' : null);
    if (!b) return { status: 'NOT_CONFIGURED', service: 'email' };
    if (provider === 'agentmail') {
      if (c.inbox) return { status: 'ok', provider, inbox: c.inbox, from: c.inbox };
      if (!agentmailInboxCache) {
        const me = await call('email', `${b}/v0/auth/me`, {
          headers: c.agentmailKey && b.includes('agentmail.to') ? { Authorization: `Bearer ${c.agentmailKey}` } : {} });
        agentmailInboxCache = me.inbox_id || me.scope_id || null;
      }
      if (!agentmailInboxCache) return { status: 'NOT_CONFIGURED', service: 'email', reason: 'no inbox in key scope' };
      return { status: 'ok', provider, inbox: agentmailInboxCache, from: agentmailInboxCache };
    }
    return { status: 'ok', provider: provider || 'resend', from: c.from || null };
  }
  async function sendEmail({ to, subject, html, text }) {
    const c = cfg().email;
    const { base: b, provider } = await base('email', c.resendKey ? 'https://api.resend.com' : c.agentmailKey ? 'https://api.agentmail.to' : null);
    if (!b) return { status: 'NOT_CONFIGURED', service: 'email' };
    if (provider === 'agentmail') {
      const setup = await emailSetup();
      if (setup.status !== 'ok') return setup;
      const j = await call('email', `${b}/v0/inboxes/${encodeURIComponent(setup.inbox)}/messages/send`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(c.agentmailKey && b.includes('agentmail.to') ? { Authorization: `Bearer ${c.agentmailKey}` } : {}) },
        body: JSON.stringify({ to: [to], subject, html, text }) });
      return { status: 'ok', provider: 'agentmail', inbox: setup.inbox, from: setup.from,
        id: j?.message_id || j?.id || null, threadId: j?.thread_id || null, result: j };
    }
    const j = await call('email', `${b}/emails`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(c.resendKey && b.includes('resend.com') ? { Authorization: `Bearer ${c.resendKey}` } : {}) },
      body: JSON.stringify({ from: c.from || 'postman@37midnights.example', to: [to], subject, html, text }) });
    return { status: 'ok', provider: 'resend', id: j?.id || null, result: j };
  }
  async function emailInboxMessages({ limit = 20, labels } = {}) {
    const c = cfg().email;
    const { base: b, provider } = await base('email', c.agentmailKey ? 'https://api.agentmail.to' : null);
    if (!b || provider !== 'agentmail') return { status: 'NOT_CONFIGURED', service: 'email', reason: 'AgentMail inbox required for inbound mail' };
    const setup = await emailSetup();
    if (setup.status !== 'ok') return setup;
    const q = new URLSearchParams({ limit: String(Math.min(Math.max(Number(limit) || 20, 1), 100)) });
    if (labels) q.set('labels', Array.isArray(labels) ? labels.join(',') : String(labels));
    const j = await call('email', `${b}/v0/inboxes/${encodeURIComponent(setup.inbox)}/messages?${q}`, {
      headers: c.agentmailKey && b.includes('agentmail.to') ? { Authorization: `Bearer ${c.agentmailKey}` } : {} });
    const messages = j.messages || j.data || j.items || (Array.isArray(j) ? j : []);
    return { status: 'ok', provider: 'agentmail', inbox: setup.inbox, count: messages.length,
      messages, nextPageToken: j.next_page_token || j.nextPageToken || null };
  }
  async function emailMessage(messageId) {
    const c = cfg().email;
    const { base: b, provider } = await base('email', c.agentmailKey ? 'https://api.agentmail.to' : null);
    if (!b || provider !== 'agentmail') return { status: 'NOT_CONFIGURED', service: 'email', reason: 'AgentMail inbox required for inbound mail' };
    if (!messageId) return { status: 'NO_MESSAGE_ID', service: 'email' };
    const setup = await emailSetup();
    if (setup.status !== 'ok') return setup;
    const j = await call('email', `${b}/v0/inboxes/${encodeURIComponent(setup.inbox)}/messages/${encodeURIComponent(messageId)}`, {
      headers: c.agentmailKey && b.includes('agentmail.to') ? { Authorization: `Bearer ${c.agentmailKey}` } : {} });
    return { status: 'ok', provider: 'agentmail', inbox: setup.inbox, message: j };
  }
  async function sendTelegram({ chatId, text }) {
    const { base: b, c } = await base('telegram', c0(env));
    function c0(e) { return e.TELEGRAM_BOT_TOKEN ? `https://api.telegram.org/bot${e.TELEGRAM_BOT_TOKEN}` : null; }
    if (!b) return { status: 'NOT_CONFIGURED', service: 'telegram' };
    if (!chatId) return { status: 'NO_CHAT_ID', service: 'telegram' };
    const j = await call('telegram', `${b}/sendMessage`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: chatId, text }) });
    return { status: j?.ok === false ? 'ERROR' : 'ok', messageId: j?.result?.message_id ?? null, result: j };
  }
  async function sendWhatsApp({ to, text, templateId }) {
    const { base: b, c } = await base('whatsapp', 'https://api.bird.com');
    if (!b) return { status: 'NOT_CONFIGURED', service: 'whatsapp' };
    if (!to) return { status: 'NO_NUMBER', service: 'whatsapp' };
    if (!c.workspace || !c.channelId) return { status: 'NOT_CONFIGURED', service: 'whatsapp', reason: 'BIRD_WORKSPACE_ID / BIRD_WHATSAPP_CHANNEL_ID missing' };
    const tpl = templateId || c.templateId;
    const body = tpl
      ? { receiver: { contacts: [{ identifierValue: to }] }, template: { projectId: tpl } }
      : { receiver: { contacts: [{ identifierValue: to }] }, body: { type: 'text', text: { text } } };
    const j = await call('whatsapp', `${b}/workspaces/${c.workspace}/channels/${c.channelId}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(c.key && b.includes('bird.com') ? { Authorization: `AccessKey ${c.key}` } : {}) },
      body: JSON.stringify(body) });
    return { status: 'ok', template: Boolean(tpl), result: j };
  }

  // --- Brain: Cloudflare Workers AI (free allocation model only) --------
  // Nini thinks from personal memory: chooses the best detail and tone,
  // writes the wish in the owner's place, and explains her choice.
  // Rules outside this function still guard approval/timing/delivery.
  async function brainThinkWish(input = {}, attempt = 0) {
    const { name, city, occasion, memories = [], transcript = '', language = '' } = input;
    const { base: b, c } = await base('brain', c_direct());
    function c_direct() { const a = cfg().brain; return a.key && a.accountId ? 'https://api.cloudflare.com/client/v4' : null; }
    if (!b || !c.accountId) return { status: 'NOT_CONFIGURED', service: 'brain' };
    const memoryText = (Array.isArray(memories) ? memories : [memories]).filter(Boolean).join('\n- ');
    const prompt = `You are Nini, a tiny midnight postman writing a wish in your owner's place for ${name || 'a loved one'}${city ? ` in ${city}` : ''}. Occasion: ${occasion || 'their big day'}.
Personal memories the owner taught you:
- ${memoryText || 'none taught yet'}
${transcript ? `Owner's own words to honour: ${transcript}` : ''}
Think first: which ONE memory detail will make this person feel truly remembered at the first minute of their day, and what tone fits them (calm, joyful, tender, playful)? Do not dump every memory. Do not invent facts not given. Write a beautiful, personal wish of 2-3 short sentences${language ? ` in ${language}` : ''}, warm and human, never generic, never mention AI, templates, or midnight delivery mechanics.
Return ONLY JSON: {"wish":"...","chosenDetail":"the detail you chose","tone":"one word","reason":"one short sentence why this detail and tone fit this person"}`;
    const j = await call('brain', `${b}/accounts/${c.accountId}/ai/run/${c.model}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', ...(c.key && b.includes('cloudflare.com') ? { Authorization: `Bearer ${c.key}` } : {}) },
      body: JSON.stringify({ max_tokens: 400, temperature: 0.7, messages: [{ role: 'user', content: prompt }] }),
    });
    const content = j?.result?.choices?.[0]?.message?.content || j?.result?.response || '';
    const m = String(content).match(/\{[\s\S]*\}/);
    if (!m) return attempt < 1 ? brainThinkWish(input, attempt + 1) : { status: 'ERROR', service: 'brain', error: 'brain returned no JSON' };
    let out; try { out = JSON.parse(m[0]); } catch { return { status: 'ERROR', service: 'brain', error: 'brain JSON unparseable' }; }
    if (!out.wish || String(out.wish).length < 20) return { status: 'ERROR', service: 'brain', error: 'brain wish too short' };
    return { status: 'ok', wish: String(out.wish).slice(0, 600), chosenDetail: String(out.chosenDetail || '').slice(0, 200),
      tone: String(out.tone || '').slice(0, 40), reason: String(out.reason || '').slice(0, 300),
      model: c.model, neurons: j?.result?.usage?.neurons ?? null };
  }


  async function channelStatus(knownStatus = null) {
    const s = knownStatus || await status();
    const mk = (key, label, needs, note) => ({ connected: s[key].status === 'configured', via: s[key].via, label, needs, note });
    return {
      email: mk('email', 'Email', 'Resend or AgentMail connector + verified from-address (MAIL_FROM).', 'Email is the envelope; the signed postcard link inside is the greeting.'),
      whatsapp: mk('whatsapp', 'WhatsApp', 'Bird connector + BIRD_WORKSPACE_ID + BIRD_WHATSAPP_CHANNEL_ID.', 'Opt-in only. Outside the 24h window, pre-approved templates only.'),
      telegram: mk('telegram', 'Telegram', 'Bot token via connector or TELEGRAM_BOT_TOKEN; each person presses Start once.', 'Sends link + greeting to anyone who started the bot.'),
      link: { connected: true, via: 'self', label: 'Postcard link', needs: 'Nothing.', note: 'Signed, expiring link; share intents open the app, owner presses send.' },
    };
  }

  return { status, channelStatus, deepgramTTS, deepgramSTT, chunkText,
    pineconeUpsert, pineconeRecall, pineconeDelete, pineconeEnsureIndex, emailSetup, emailInboxMessages, emailMessage, boxUpload, boxList, boxDownload,
    sendEmail, sendTelegram, sendWhatsApp, brainThinkWish, _cfg: cfg };
}

// Parse `sprite-env connectors list` output. It prints JSON by default
// (there is no --json flag; passing one errors). Shape:
// { available: [catalog...], connections: [{ provider, gateway_base_url,
//   id, access_policy, ... }], feedback, restricted }
// Only `connections` are actually connected; `available` is the catalog
// and must never count as configured.
export function parseConnectorDiscovery(stdout) {
  const text = String(stdout || '');
  const start = text.indexOf('{');
  if (start < 0) return {};
  let j;
  try { j = JSON.parse(text.slice(start)); } catch { return {}; }
  const map = {};
  for (const conn of j.connections || j.connected || []) {
    const provider = String(conn?.provider || '').toLowerCase();
    const gateway = conn?.gateway_base_url || conn?.gatewayBaseUrl || conn?.base_url;
    if (provider && gateway) map[provider] = String(gateway).replace(/\/$/, '');
  }
  return map;
}

// Discover connected Sprites connectors and their gateway base URLs.
// Returns { provider: gateway_base_url }. Empty off-Sprite.
export function discoverGateways(env = process.env) {
  if (!env.SPRITE_NAME && !env.SPRITES_DISCOVERY) return Promise.resolve({});
  return new Promise(resolve => {
    // Catalog output is ~100KB and growing; default maxBuffer would kill it.
    execFile('sprite-env', ['connectors', 'list'], { timeout: 8000, maxBuffer: 8 * 1024 * 1024 },
      (err, stdout) => resolve(err ? {} : parseConnectorDiscovery(stdout)));
  });
}

export function shareLinks(cardUrl, text) {
  const u = encodeURIComponent(cardUrl), t = encodeURIComponent(text);
  return {
    whatsapp: `https://wa.me/?text=${t}%20${u}`,
    telegram: `https://t.me/share/url?url=${u}&text=${t}`,
    x: `https://twitter.com/intent/tweet?text=${t}&url=${u}`,
    instagram: null, // no web share intent exists; copy-link is the honest route
  };
}

// Default instance + backwards-compatible named exports.
export const connectors = createConnectors();
export async function connectorStatus() {
  const s = await connectors.status();
  return Object.fromEntries(Object.entries(s).filter(([k]) => !k.startsWith('_'))
    .map(([k, v]) => [k, v.status === 'configured' ? 'configured' : 'NOT_CONFIGURED']));
}
export const channelStatus = () => connectors.channelStatus();
export async function channelReady(channel) {
  if (channel === 'link') return true;
  const s = await connectors.status();
  return s[channel]?.status === 'configured';
}
export const deepgramTTS = t => connectors.deepgramTTS(t);
export const deepgramSTT = (b, ct) => connectors.deepgramSTT(b, ct);
export const pineconeRecall = (p, t) => connectors.pineconeRecall(p, t);
export const pineconeUpsert = (p, r) => connectors.pineconeUpsert(p, r);
export const boxSavePassport = async passport => {
  const payload = passport?.card ? passport : { passport };
  return connectors.boxUpload('37-midnights-passport.json', JSON.stringify(payload, null, 2), 'application/json');
};
export const sendEmail = a => connectors.sendEmail(a);
export const sendTelegram = a => connectors.sendTelegram(a);
export const sendWhatsApp = a => connectors.sendWhatsApp(a);
