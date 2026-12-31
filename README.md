<div align="center">

<img src="assets/nini-pixel.png" width="220" alt="Pixel Nini, the tiny midnight postman" />

# Nini

### She wishes your loved ones at their midnight, in your place.

**Live:** https://37-midnights-cau7r.sprites.app  
**Try her for real:** https://37-midnights-cau7r.sprites.app/#/try-her-for-real/people

`Hack-mas` · `Fly Sprite` · `personal agent` · `the sweater is loud, her heart is quiet`

</div>

---

## The problem, in one line

My friends live in different countries, and we forget each other's dates. I built Nini so nobody's big day starts forgotten.

## What Nini does

1. You tell her who you love, their city, their big day, and one small personal memory.
2. She sleeps on her Fly Sprite.
3. Before their local midnight, she wakes, recalls the memory from Pinecone, and her brain chooses the best detail and writes the wish herself.
4. Deepgram gives the wish a voice.
5. You approve. She never sends early.
6. At exactly 00:00 in their timezone, she delivers by email or signed postcard link.
7. Box archives her stamp. Her ledger and passport show only what truly happened.

## She is an agent, not a template

```text
personal memory → brain thinks → chooses detail + tone → writes wish
→ explains why → voice → approval + timing rules → midnight delivery → stamp
```

- **Brain:** Cloudflare Workers AI chooses what will make that person feel remembered and writes a personal wish, with her reason shown.
- **Memory:** Pinecone stores and recalls one small thing per person.
- **Voice:** Deepgram speaks the wish. Synthetic voice, honestly labelled.
- **Envelope:** AgentMail delivers the email and signed postcard.
- **Passport:** Box archives her stamp with a real file id.
- **Rules:** approval, cocoa budget, retry, late labelling, ghost stamp if missed. Eggnog makes her want to deliver early; code refuses. Midnight is midnight.

## Try her in 60 seconds

Open the live link, scroll to the proof paper, teach her one small memory about yourself. Watch Pinecone recall it, her brain write from it, Deepgram speak it, and Box file her stamp. Nothing is emailed to anyone in the proof.

Then open **Try her for real** for the actual product: people, wish cards, schedule, approval, delivery, ledger.

## Honest limits

- Witnessed midnights count only real deliveries. Empty means empty.
- Voice is synthetic, not a clone.
- WhatsApp and Telegram are not connected, so she does not pretend they work.
- If her cocoa mug is empty at midnight, she can miss and keeps a ghost stamp.

## Run locally

```bash
npm test
node server.mjs
```

Frontend:

```bash
cd web && npm install && npm run build
```

Connectors live on the Sprite through the Fly gateway. Credentials never enter this repo.

## Built for Hack-mas

Personal agent on a Fly Sprite, built during Hack-mas. Lanes: Ugliest Sweater, Box, Pinecone, Deepgram.

<div align="center">

**The sweater is loud. Her heart is quiet.**

</div>
