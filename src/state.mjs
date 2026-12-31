// Nini core state machine — deterministic rules, no LLM in the loop
// for the things that must never be wrong: midnight is midnight.
export const STOPS = [
  { id:'kiribati', place:'Kiritimati, Kiribati', tz:'UTC+14', person:'Mere', memory:'Mere loved the Hindi voice note last year. Do not repeat the English joke.', greeting:'Happy New Year, Mere — first midnight on Earth, and you are first in my heart too.' },
  { id:'india', place:'Meerut, India', tz:'UTC+5:30', person:'Mummy', memory:'Half-hour midnight. She will be awake for aarti; keep it short, warm, in Hindi first.', greeting:'Naya saal mubarak, Mummy. Aadhi raat, aadha ghanta — poora pyaar.' },
  { id:'samoa', place:'Apia, Samoa', tz:'UTC+13', person:'Sina', memory:'Sina collects crooked stamps. A perfect stamp would disappoint her.', greeting:'Manuia le Tausaga Fou, Sina — delivered at your midnight, not mine.' },
  { id:'american-samoa', place:'Pago Pago, American Samoa', tz:'UTC−11', person:'Tavita', memory:'Neighbour of Samoa, a whole day behind. Do not wish him early — he is still in yesterday.', greeting:'Happy New Year, Tavita — your midnight, finally. Yesterday held on as long as it could.' },
];
export function initialState(){return{postman:'asleep',cocoa:35,marshmallows:2,wild:false,stopIndex:-1,stamps:[],transcript:'',deliveries:[],refusals:0,stain:false,log:['The postman sleeps between midnights.']}}
export function poke(s){ if(s.cocoa<=0){s.postman='refused';s.log.push('Mug empty. She falls back asleep and refuses the next midnight.');return s} s.postman=s.wild?'wild':(s.cocoa<30?'sleepy':'awake'); s.log.push('Poke! Scarf falls, sweater lights flicker, snow puffs off her hat.'); return s}
export function pourCocoa(s,amount=40){ const before=s.cocoa; s.cocoa=Math.min(100,s.cocoa+amount); if(before+amount>100){s.stain=true;s.log.push('Overfill! A cocoa stain blooms on the passport edge — it stays in every Box version.')} else s.log.push('Cocoa poured. Steam curls; a patch of snow melts beside the mug.'); if(s.postman==='refused')s.postman='sleepy'; return s}
export function marshmallow(s){ if(s.marshmallows>0){s.marshmallows--;s.cocoa=Math.min(100,s.cocoa+15);s.log.push('Marshmallow bribe accepted. One extra wake, earned.')} return s}
export function eggnog(s){ s.wild=true; s.postman='wild'; s.log.push('Cork pops. She stands far too straight. The sweater lights go chaotic.'); return s}
export function tryEarlyStamp(s){ if(s.wild){s.refusals++;s.log.push('She tries to stamp the next midnight early. The clock hand locks. “Nice try. Midnight is midnight.”')} return s}
export function crank(s){ // advance to next midnight; consumes cocoa; refuses when empty
  if(s.stopIndex>=STOPS.length-1){s.log.push('All demo midnights witnessed. Cocoa, then sleep.');return s}
  if(s.cocoa<20){s.postman='refused';s.stamps.push({stop:STOPS[s.stopIndex+1].id,ghost:true});s.stopIndex++;s.log.push(`Missed ${STOPS[s.stopIndex].place}: no cocoa, no wake. A pale ghost stamp stays forever.`);return s}
  s.cocoa-=20; s.stopIndex++; const stop=STOPS[s.stopIndex];
  const crooked=s.wild; s.stamps.push({stop:stop.id,place:stop.place,tz:stop.tz,person:stop.person,crooked,drink:s.wild?'eggnog':'cocoa'});
  s.postman=s.wild?'wild':'awake'; s.wild=false;
  s.log.push(`Midnight: ${stop.place} (${stop.tz}). Memory drawer pops: “${stop.memory}” Stamp lands ${crooked?'crooked':'neat'}.`);
  return s}
export function sleep(s){s.postman='asleep';s.log.push('Back to sleep on the passport. The Sprite sleeps too — that is the point.');return s}
export function deliver(s,channel='email-link'){ const stop=STOPS[Math.max(0,s.stopIndex)]; s.deliveries.push({to:stop.person,channel,at:new Date().toISOString(),greeting:stop.greeting}); s.log.push(`Postcard slides into the mailbox. Flag up: ${channel} receipt for ${stop.person}.`); return s}
