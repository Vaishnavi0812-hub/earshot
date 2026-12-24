# Earshot: Research, Strategy and Product Decision

_Working document for the 2026–27 Twilio Voice AI Hackathon. Last updated 2026-12-24._

---

## 1. The hackathon (verified from the official rules and resources pages)

Sources: [Official rules](https://twilio.devpost.com/rules) · [Resources](https://twilio.devpost.com/resources)

| Item | Verified detail |
|---|---|
| Dates | Submissions Dec 1, 2026 – **Jan 25, 2027**. Judging Feb 4–16. Winners Feb 19, 2027 |
| What to build | A **real-time, interactive Voice AI agent** using **Conversation Relay, Agent Connect, Media Streams or Elastic SIP Trunking** |
| Track 1 | *The Voice AI Agent*: a voice-first agent or automated hotline that **gets something done** (dispatcher, booking, workflow automation) |
| Track 2 | *The Voice-First NPC*: a persona or character brought to life over a real-time call |
| Testability | Must **provide a phone number to dial, or trigger an outbound call to a judge's number** |
| Submission | Public repo with OSI license, text description, YouTube video under 3 minutes, the phone number used, optional architecture diagram |
| Stage 1 judging | Pass/fail: does it fit the theme and actually apply the required APIs? |
| Stage 2 judging | **Five equally weighted criteria** (below) |
| Prizes | Per track: 1st $7,500, 2nd $3,000. Six honorable mentions at $1,500. One prize per project |
| Twilio access | Trial accounts **do not include Conversation Relay**. Request the $25 promo code (form closes Jan 22, 2027 12:00 PT; no fulfilment Dec 23 – Jan 4), then upgrade |

### Judging criteria (exact intent)
1. **Technological Implementation**: quality of the Conversation Relay, Agent Connect or Media Streams integration; real-time speech, **interruptions, latency**; a non-trivial working codebase; effective AI integration.
2. **Design**: does the call *feel natural*? Clear turn-taking, a fitting voice, **graceful error handling**, not a proof of concept.
3. **Potential Impact**: a real problem for a **specific audience**, or a memorable experience people want to call back. The demo must show it delivering.
4. **Innovation**: must go **beyond a standard support bot** and stand apart from existing voice agents.
5. **Presentation**: the video shows a live call working end to end and explains who it is for and how Twilio powers it.

Ties are broken by criterion order, so **Technological Implementation is the tie-breaker**.

### Judges (listed on the hackathon site; the rules note the panel may change)
- **Michael Carpenter**, Senior Director of Product, Voice (Twilio)
- **Anni Chen**, Developer Evangelist (Twilio)
- **Rishab Kumar**, Developer Evangelist (Twilio); author of several official Agent Connect and Gemini starter samples

What follows from this panel (inference from roles, not private knowledge):
- A **Voice product leader** values projects that exercise *Voice platform* depth (Conferences, call control, trust signals, multi-leg orchestration) rather than "an LLM on a phone line".
- **Developer evangelists** write the official tutorials. Anything that recreates a published tutorial (receptionist, booking bot, **human-to-human translator**) will read as unoriginal to them.

### Historical context
The rules page refers to the current edition only. Earlier Twilio competitions (Twilio x DEV 2020, Twilio Challenge 2024 on DEV, CodeTV Web Dev Challenge "phone hotline" 2025) used different rules and judging. This edition has **no announced previous winners**. We use public in-progress entries as competitive intelligence instead.

## 2. Twilio platform research (what matters for this build)

| Product | What it gives us | Used? |
|---|---|---|
| **Conversation Relay** (`<Connect><ConversationRelay>`) | Managed STT, TTS, interruption handling, turn detection, DTMF and multilingual over a JSON WebSocket. Messages: `setup`, `prompt` (with `last`, partial prompts), `interrupt` (with `utteranceUntilInterrupt`), `dtmf`, `info`, `error`; we send `text` (streamed tokens), `play`, `sendDigits`, `language`, `config`, `end` | **Core** |
| **Programmable Voice: Conference** | Multi-party calls; a participant can be a **coach** (`coaching` + `callSidToCoach`) heard by **only one** participant; participants can be held, muted or removed | **Core** (live protection) |
| **Calls REST API** | Outbound calls with inline TwiML, status callbacks, live call updates | Core |
| **STIR/SHAKEN** (`StirVerstat` webhook param) | Carrier attestation of whether caller ID is authentic | Risk signal |
| **Lookup v2** (`line_type_intelligence`, `caller_name`) | Line type (VoIP, mobile, landline, toll-free) and CNAM | Risk signal |
| **Programmable Messaging** | SMS alerts to family and caregivers | Core |
| **Verify** | OTP to prove consent before a practice call goes to a number | Safety |
| Agent Connect, Media Streams, SIP | Alternative agent hosting and raw audio paths | Not needed |

Key Conversation Relay facts that shape the design:
- Streamed `text` tokens start TTS early, which lowers latency. `interruptible` and `preemptible` can be set **per message**.
- `partialPrompts` delivers the caller's words *while they are still speaking*. We use this to stop a senior **mid-sentence** before they read out a card number.
- `config` messages switch voice and language mid-call, so one session can host **two distinct characters**.
- `applicationReconnect`, `<Failover>` and error codes 64101–64114 are needed for graceful degradation.
- Default per-language voices exist for 35 locales (ElevenLabs and Deepgram by default), so we never hard-code a voice ID that might not exist.

## 3. Competitive landscape (public entries for this hackathon, as of Dec 24)

Public repositories tagged for this hackathon include receptionists (small store, mobile mechanic), class registration, emergency dispatch, an on-call incident caller, a "hold for you" agent, a hackathon mentor router and Track-2 NPC scaffolds. **The receptionist, booking and dispatch space is saturated.** Human-to-human translation is an official Twilio tutorial. We avoid all of these.

## 4. Problem discovery

Areas explored: healthcare access, language access, accessibility, home-care workforce compliance (EVV), disaster lines, legal aid, agriculture, small business, fraud.

The strongest problem found is **phone scams targeting older adults**.
- Adults 60+ reported about **$7.7B** in losses to the FBI in 2025, up roughly 59% year over year. **Government-impersonation** scams nearly doubled, and phishing and spoofing complaints from people 60+ more than doubled. ([AARP summary of FBI/IC3 2025](https://www.aarp.org/money/scams-fraud/fbi-ftc-report-2025-losses.html), [IC3 2025 report](https://ppc.land/content/files/2026/07/2025_IC3Report.pdf))
- The **phone call is the attack surface**: urgency, authority, secrecy and unusual payment requests happen *live*, where no email filter or bank app can intervene.
- Existing defenses fall short:
  - **Carrier spam labels** judge the *number*, not the *conversation*, and spoofed or "verified" numbers pass.
  - **Pixel Scam Detection** is on-device, Pixel-only, off by default, and limited to beeps and notifications ([Google support](https://support.google.com/phoneapp/answer/15654065?hl=en)). It offers no spoken guidance, no family loop, and nothing for landlines or iPhones.
  - **Scam-baiter bots** waste scammers' time but do not protect the victim during a call.
- Older adults disproportionately rely on **landlines** and basic phones, where only a *network-side* solution can help. That is exactly where Twilio sits.

## 5. Ideas generated and scored

Scores are 1–5 per criterion, weighted equally to match the official rubric. "Twilio depth" feeds Technological Implementation, and "Demo" feeds Presentation.

| # | Concept | Tech impl. | Design | Impact | Innovation | Presentation | **Total** |
|---|---|---|---|---|---|---|---|
| 1 | **Earshot**: in-call scam guardian and scam fire drills for seniors | 5 | 4 | 5 | 5 | 5 | **24** |
| 2 | Two-party AI phone interpreter (healthcare) | 4 | 4 | 5 | 2 (official tutorial exists) | 4 | 19 |
| 3 | Home-care aide voice EVV and visit notes (multilingual) | 3 | 4 | 4 | 4 | 3 | 18 |
| 4 | Duplex-style errand caller (navigates IVRs, waits on hold) | 4 | 3 | 3 | 2 (crowded: "hold for you" exists) | 4 | 16 |
| 5 | Multiplayer phone murder-mystery game master (Track 2) | 4 | 4 | 2 | 4 | 4 | 18 |
| 6 | Deaf/HoH AI relay: user types, agent speaks to a business | 4 | 3 | 4 | 3 | 3 | 17 |
| 7 | Disaster-line triage with SMS follow-up | 3 | 3 | 4 | 2 | 3 | 15 |
| 8 | Voice-first job interview and negotiation coach | 2 | 4 | 3 | 2 | 3 | 14 |
| 9 | Medication-adherence check-in caller for elders | 3 | 3 | 4 | 2 | 3 | 15 |
| 10 | Historical-figure interview line (Track 2) | 2 | 4 | 2 | 2 | 4 | 14 |
| 11 | Help-desk "vishing" simulation for enterprises | 3 | 3 | 3 | 4 | 3 | 16 |

## 6. Decision: Earshot

> **Earshot: a guardian on every call.**
> An AI that stays within earshot of an older adult's phone calls. When a caller claims to be someone ("Grandma, it's Jake", "this is your bank's fraud department"), Earshot **verifies the claim out of band while the call continues**. It reaches the real Jake on his own phone, or points to the institution's official line, then **privately whispers the result** to the protected person. The scammer cannot hear it. Earshot also scores scam tactics turn by turn, stops a person mid-sentence before they read out card digits, alerts family by SMS, and runs **consented scam fire drills** so people can practise before it is real.
>
> **Principle: verify, don't classify.** See [RESEARCH.md](RESEARCH.md) for the literature review behind this choice. Real-time classifiers already exist but suffer false positives, and voice-clone detection fails over phone lines. No system we found automates out-of-band verification during a live call.

### Why it wins against the alternatives
- **Innovation:** No mainstream product *speaks* to the victim privately during a live scam call. Earshot uses Twilio Conference **coaching** so the scammer cannot hear the guardian. That moment is unique and memorable.
- **Technological Implementation:** It is far beyond a phone chatbot: multi-leg call orchestration, Conversation Relay with partial prompts for **mid-sentence disclosure interception**, interruption-aware dual-persona voice switching, real-time risk scoring (deterministic plus LLM), and trust signals (STIR/SHAKEN, Lookup).
- **Impact:** It serves a specific, high-loss, growing problem with a clear audience (older adults and their adult children), and it works on **any phone, including landlines**.
- **Demo and testability:** A judge enters their number, answers a call from an AI "IRS agent", and hears the guardian step in. It needs one phone and takes under two minutes.
- **Twilio alignment:** It showcases Voice depth (Conference, coaching, call control, trust and identity) plus Messaging and Verify. That makes it a strong reference architecture for "AI that protects calls", a natural fit for Twilio's trust and anti-fraud direction.
- **Commercial:** B2C family subscription; B2B2C through banks and insurers (fraud reimbursement costs), carriers, senior-living operators and Area Agencies on Aging.
- **Hard to replicate:** Correct coach-leg orchestration, latency-aware interception and persona switching take real engineering time.

### Track
**Track 1: The Voice AI Agent.** The agent *gets something done*: it screens, intervenes, alerts, blocks and reports. The scammer personas add Track-2-grade character craft to the demo.

## 7. Product definition

- **Mission:** Make the phone safe again for the people scammers target most.
- **Audience:** Older adults (the protected person) and their adult children or caregivers (the account owner). Later: banks, carriers and senior-living operators.
- **Value proposition:** Real-time, spoken, private protection during the call, not a warning after the money is gone.

### Core experiences
1. **Live Guardian (protected line).** Calls to the protected number pass through Earshot:
   - *Pre-call trust check*: trusted contacts connect directly. Unknown callers are scored using STIR/SHAKEN attestation, Lookup line type and the block list.
   - *Guardian joins as a coach*: it hears the conversation, scores risk turn by turn, and **whispers** to the protected person only.
   - *Out-of-band verification (OOBV)*: when the caller claims an identity, the guardian extracts the claim and checks it in parallel. **Family claims**: an automated voice call to the real person's saved number ("Are you on the phone with Margaret right now?"), with an SMS YES/NO fallback. If no one can be reached, it suggests the family safe word. **Institution claims**: it gives the official number from a vetted directory and offers to connect to it. The verdict is whispered: *"I just reached the real Jake. He's at home and he is not calling you."*
   - *Escalation*: on high risk it SMS-alerts the family contact with the caller, tactics and a live-call link. It can put the caller on hold for a private "time-out".
   - *After the call*: a summary, risk timeline and one-tap block.
2. **Scam Fire Drill (practice call).** The family member (or senior) enrolls a verified number, picks a scenario (government agent, grandchild in trouble, bank fraud department, tech support, prize winner), and Earshot calls:
   - an **AI scammer persona** applies realistic pressure, reacting to what the person says;
   - the **guardian voice** intervenes when the person is at risk, and stops them **mid-sentence** if they begin to say card or SSN digits;
   - if the scenario impersonates family, the guardian runs a **real out-of-band verification call** to the enrolled family number, when one is provided;
   - saying "**Guardian**" or pressing **0** summons the guardian at any time;
   - the call ends with a debrief and a **resilience score** shown on the dashboard.
3. **Family dashboard.** Live call view (two-voice transcript, live risk gauge, detected tactics), call history, drill results, trusted contacts and settings.

### Safety and ethics by design
- Practice calls go **only to verified numbers** (Verify OTP), open with a one-line disclosure, and **never collect real secrets**. Digits spoken are redacted before storage and never sent to the LLM.
- The scammer persona has hard limits: no real organisation impersonation by name, and no real payment instructions.
- Admin actions require an access token. There are rate limits and country allow-lists ([Twilio anti-fraud guidance](https://www.twilio.com/docs/usage/anti-fraud-developer-guide)).

### Success metrics
Drill resilience score improvement over time, live-call interventions, time-to-intervention after the first high-risk tactic, family alert latency, and false-positive rate on trusted calls.
