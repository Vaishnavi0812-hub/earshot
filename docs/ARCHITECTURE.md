# Earshot Architecture

## System overview

```mermaid
flowchart LR
  subgraph PSTN["Phone network"]
    Caller(["Unknown caller"])
    Senior(["Protected person"])
    Family(["Real family member"])
  end

  subgraph Twilio
    Num["Earshot number<br/>Voice webhook + SMS"]
    Conf["Conference<br/>caller + protected + coach"]
    CR1["Conversation Relay<br/>guardian coach leg"]
    CR2["Conversation Relay<br/>verification call"]
    CR3["Conversation Relay<br/>practice call"]
    Lookup["Lookup v2<br/>line type"]
    Verify["Verify<br/>consent OTP"]
    SMS["Messaging"]
  end

  subgraph Server["Earshot server (Node.js, Fastify)"]
    WH["Webhooks<br/>signature-validated"]
    Relay["/relay WebSocket<br/>session router"]
    Brain["Guardian brain<br/>rules + model analysis<br/>policy + OOB verification"]
    Drill["Drill session<br/>persona + guardian"]
    Live["Live guardian session"]
    Ver["Verifier session"]
    DB[("SQLite")]
    API["REST + live WebSocket"]
  end

  LLM["Language model<br/>Gemini (free tier) or Anthropic<br/>streaming + structured output"]
  Web["Family dashboard<br/>React"]

  Caller --> Num --> WH
  WH -- "TwiML: park caller" --> Conf
  Conf -- "ring" --> Senior
  Conf -- "coach leg (only the protected<br/>person hears it)" --> CR1
  CR1 <--> Relay
  Relay --> Live --> Brain
  Brain -- "identity claim" --> CR2 --> Family
  Brain -- "SMS YES/NO" --> SMS --> Family
  Family -- "reply" --> SMS --> WH
  CR2 <--> Relay --> Ver
  WH --> Lookup
  CR3 <--> Relay --> Drill --> Brain
  Brain <--> LLM
  Drill <--> LLM
  Brain --> DB
  API --> DB
  Web <--> API
  API --> Verify
```

## Key flows

### Practice call (scam fire drill)
1. The family member signs in and verifies the target number. **Twilio Verify** sends an OTP, which records consent.
2. `POST /api/drills` places a call. Its TwiML is `<Connect><ConversationRelay>` with two `<Language>` entries (the guardian and persona voices), `partialPrompts`, DTMF and speaker events. The guardian's disclosure plays as the `welcomeGreeting`.
3. `/relay` receives `setup`, and the **DrillSession** speaks the persona's opening.
4. On each turn:
   - **Partial prompts** go through `detectDisclosure`. If card or SSN digits start, the guardian speaks at once (`interruptible:false`), and the persona's `preemptible` speech is cut.
   - **Final prompts** update the transcript (redacted). The persona streams its reply token by token. If no first token arrives within `LLM_FIRST_TOKEN_TIMEOUT_MS`, a scripted line plays instead.
   - The **guardian brain** names high-weight tactics instantly (rules). It runs model analysis asynchronously, which returns risk, stage, identity claim and a whisper.
   - An **identity claim** triggers out-of-band verification (below).
   - Saying **"Guardian"** or pressing **0** opens a private consultation.
5. The call ends when the persona gives up, the person complies, the person hangs up, or the time limit is reached. The guardian debriefs, then a resilience score and a model-written summary are stored. If the person hung up, the debrief goes by SMS.

### Practice line (dial-in, for anyone)
1. Anyone who rings the Earshot number hears a keypad menu (`<Gather>`): 1 grandchild in trouble, 2 tax agency, 3 bank fraud, 4 tech support, 5 a genuine call. This happens when `INBOUND_MODE=demo`, or in `auto` mode while no protected person is set up or when the protected person rings in themselves.
2. `/twilio/voice/practice-choice` creates a drill and returns Conversation Relay TwiML, so the call runs the same DrillSession as above.
3. Nothing outbound is placed for verification. An announced stand-in ("Jake", who exists only for practice) answers the check after a few seconds and says it wasn't him. The whispers say plainly that this is the practice version.

### Second-opinion line (press 6)
1. Anyone who rings the Earshot number can press 6 and describe a call that worried them. `/twilio/voice/practice-choice` returns Conversation Relay TwiML with role `advice`.
2. The **AdviceSession** runs rules on each description (tactics, a claimed identity, whether money already went) and, in parallel, a model assessment that returns risk, tactics, the claimed identity and any harm done. A short spoken acknowledgement covers the model's thinking time; a streamed reply names the warning signs in plain words.
3. **Family claim**: Earshot offers to check and, on "yes" (or keypad 1), runs the same out-of-band verification as a live call, worded for a call that already ended ("Was that you who just called Margaret?"). **Institution claim**: it gives an official channel. If money already went, it gives recovery steps (freeze the gift card, call the bank).
4. Only the protected person, calling from their saved phone, reaches the family's real contacts. Everyone else, including judges and the public `/try` page, gets an announced stand-in.

### Public try-it page (`/try`)
1. `GET /api/demo` is public. It lists scenarios and, when the practice line is live, its number.
2. `/ws/demo` runs a text and voice simulator in the browser: browser speech recognition and synthesis, with the same guardian brain and persona as a phone drill.
3. The visitor answers the verification check as the stand-in. Demo calls use a fixed demo household, are rate limited per IP and globally (`PUBLIC_DEMO_PER_HOUR`), are capped at 4 minutes, never appear in the family's call history, and are deleted after 24 hours.

### Live protection
1. An inbound call reaches the Earshot number:
   - **blocked** numbers are rejected;
   - **trusted contacts** are dialled straight through;
   - everyone else is assessed (STIR/SHAKEN `StirVerstat` plus Lookup v2 line type) and parked in a Conference after a short protection notice.
2. The protected person is rung into the Conference. Once they answer, Earshot adds a **coach participant** (`coaching=true`, `callSidToCoach` set to the protected leg). That leg dials the guardian number, whose webhook returns `<Connect><ConversationRelay>` (role `guardian`).
3. The coach leg hears the mixed conversation. Its speech reaches **only the protected person**.
4. On wake word or high risk, the caller is put **on hold** (Participants API) for a private time-out. Saying "hang up" **removes the caller**. At risk 80 or above, family contacts receive an SMS alert.

### Out-of-band verification ("verify, don't classify")
1. A family identity claim is matched to a saved contact, by name or relationship.
2. In parallel, Earshot places a **voice call** (Conversation Relay, role `verifier`, answering-machine detection) and sends an **SMS** to the number the family saved. It never uses anything the caller supplied.
3. The first answer wins: spoken yes or no, DTMF 1 or 2, or an SMS reply. A timeout counts as unreachable.
4. The verdict is whispered to the protected person: *confirmed* lowers risk and stays out of the way; *denied* raises risk to 97 and triggers a time-out; *unreachable* falls back to the family safe word or "call them yourself".
5. Institution claims are answered with an **official callback channel** (directory plus the household's saved bank number), never a number from the caller.

## Reliability and safety
- **Signature validation** on every webhook and on the Relay WebSocket upgrade (`X-Twilio-Signature`).
- **`applicationReconnect`**: sessions are keyed by CallSid and survive socket drops. Outbound messages are buffered while detached, and a 6-second grace period applies before a session is treated as over.
- **Model providers**: `server/src/llm.ts` puts the Gemini API and the Anthropic Messages API behind one interface (streamed speech plus schema-checked structured output), chosen by `LLM_PROVIDER`. A 429 from either starts a one-minute cool-down in which every call goes straight to the fallbacks, so free-tier limits cost a minute of scripted lines rather than dead air.
- **Graceful degradation**: model unavailable, slow, rate limited or declined leads to scripted persona lines and template guardian lines. A missing contact or missing telephony gives honest guidance rather than a pretend check.
- **Privacy**: every transcript fragment passes `redact()` (spoken or written digit runs of 4 or more) **before** storage, the dashboard feed or any model call. Safe words are never returned by the API.
- **Disclosure interception**: lead-ins ("my card number is") and offers ("should I read you the code?") both trigger a stop before any digits are spoken.
- **Safe startup**: with `PUBLIC_BASE_URL` set or `NODE_ENV=production`, the server refuses to start without an `ACCESS_CODE` of at least 8 characters and a `SESSION_SECRET` of at least 32 characters, and refuses to skip Twilio signature checks.
- **Browser hardening**: Content-Security-Policy (self-only scripts, no framing), Permissions-Policy (microphone for this site only), nosniff, a strict referrer policy, and immutable caching only for hashed assets.
- **Abuse controls**: an access-code session with a signed httpOnly cookie, login and drill rate limits, a destination country allow-list, OTP consent before any practice call, and a disclosure at the start of every practice call.

## Running it
- `npm run setup` installs both packages; `npm run build` builds the web app and the server; `npm start` serves everything from one port.
- `npm run dev:server` and `npm run dev:web` run with reload during development; `npm test` runs the server test suite.
- **Render (free plan)**: `render.yaml` is a Blueprint for one Docker web service. The public address comes from Render (`RENDER_EXTERNAL_URL`), `SESSION_SECRET` is generated, and secrets are entered in the Render dashboard. Free services sleep after 15 minutes without traffic, so an uptime monitor pinging `/api/health` keeps the number answering. The free disk is wiped on restart: `EARSHOT_SEED` (copied from the Family page) restores the household and contacts at startup.
- The `Dockerfile` builds a production image that runs as a non-root user, keeps the database on a `/data` volume and checks `/api/health`.
