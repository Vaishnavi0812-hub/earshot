# Literature Review: Real-Time Protection Against Phone Scams

_Purpose: ground Earshot's design in published evidence and find a contribution that does not exist yet. Compiled 2026-12-24._

---

## 1. Real-time scam detection exists. What to do *after* detection does not.

| Work | What it does | Limitation relevant to us |
|---|---|---|
| Shen et al., *"It Warned Me Just at the Right Moment": LLM-based Real-time Detection of Phone Scams*, [arXiv:2502.03964](https://arxiv.org/abs/2502.03964) (2025) | Turn-by-turn LLM fraud assessment during a call. On detection it shows a "visual or audio notification" so the user can hang up | Real-time detection "struggles with false positives". Adding an UNCERTAIN class trades recall for precision. **"Effective user notification strategies… not covered in this paper"** is left as future work, along with privacy |
| Shen et al., *Combating Phone Scams with LLM-based Detection: Where Do We Stand?*, [arXiv:2409.11643](https://arxiv.org/abs/2409.11643) | Position paper | Biased datasets, low recall, hallucinations |
| Singh et al., *Advanced Real-Time Fraud Detection Using RAG-Based LLMs*, [arXiv:2501.15290](https://arxiv.org/abs/2501.15290) | Live transcription plus RAG to flag requests for private information | Evaluated on 100 synthetic calls; detection only |
| *Incremental Risk Assessment of Progressive Elder Financial Scams*, [arXiv:2609.00005](https://arxiv.org/abs/2609.00005) | Cumulative turn-based risk re-estimation; risk grows across trust-building, then urgency, then the request | Detection and recommendation text only |
| *ScriptMind*, [arXiv:2601.13581](https://arxiv.org/abs/2601.13581) | Crime-script inference. Continuous LLM warnings sustained user suspicion in simulated scam calls | Korean dataset; warnings are app-side |
| *COUNTER-SCAM* (IJCAI 2026), [arXiv:2606.01475](https://arxiv.org/abs/2606.01475) | Multi-agent pipeline from detection to investigation, for agencies | Institutional workflow, not victim-side in-call help |
| *A Corpus of Real Scam- and Spam-Call Conversations from an Active Voice-Agent Honeypot*, [arXiv:2609.29528](https://arxiv.org/abs/2609.29528) | 10,015 real scam and spam calls captured by an LLM voice agent | **Detectors trained on synthetic dialogue lose precision on real traffic.** Pure classification is fragile |
| *MASK*, [arXiv:2510.18493](https://arxiv.org/abs/2510.18493) | Privacy-preserving sanitization before LLM scam detection | Sensitive data must be redacted before it reaches an LLM |
| Google Pixel Scam Detection ([support](https://support.google.com/phoneapp/answer/15654065?hl=en)) | On-device pattern detection with beeps and notifications | Pixel only, off by default, not on landlines, no guidance beyond the alert |

**Takeaway 1.** Classification-and-alert is well explored, and its weak point is **uncertainty and false positives**: a wrong alarm interrupts a real call from a grandchild. Nothing in this body of work *resolves* the uncertainty.

## 2. Voices can no longer be trusted, and detectors cannot fix that over the phone

- Voice-enabled AI agents can autonomously carry out common scams in real time ([arXiv:2410.15650](https://arxiv.org/abs/2410.15650)).
- Audio deepfake detectors lose substantial accuracy after real call transmission. **Narrowband telephone codecs are the most harmful single channel** ([RealComm](https://www.researchgate.net/publication/416430505_RealComm_Benchmarking_and_Adapting_Audio_Deepfake_Detection_over_Real_Communication_Channels); [channel-robust detection study](https://www.researchsquare.com/article/rs-11544834/v1); [codec vulnerability](https://arxiv.org/abs/2610.07216)). Speech watermarks also fail across mobile telephony paths ([arXiv:2612.29798](https://arxiv.org/abs/2612.29798)).
- The FBI (Dec 2024 PSA) and the FTC both advise **verifying through a separate channel** (call the person back on a known number) or using a family safe word, rather than trusting the voice.

**Takeaway 2.** "Is this voice real?" is the wrong question on a phone line. **"Is this claim true?"** can be answered reliably *out of band*.

## 3. What older adults actually rely on

- A focus-group study with 37 adults aged 70–94 found older adults **rely on trusted relationships** to detect scams. One participant's tactic was *"ask the caller who else in the family knows about this, and then call them myself"* (LaRubbio et al., [*Intergenerational Support for Deepfake Scams Targeting Older Adults*, SOUPS 2025 / arXiv:2508.11579](https://arxiv.org/abs/2508.11579)).
- Participatory design with older adults on deepfake-scam safeguards (*Hear Us, then Protect Us*, [CHI 2025](https://dl.acm.org/doi/10.1145/3706598.3714423)) emphasises trust, interpretability and **warning fatigue**.
- *Bridging the Protection Gap* ([arXiv:2409.18249](https://arxiv.org/abs/2409.18249)) recommends a **reliable support network** that gives elevated support against AI-enhanced scams.

**Takeaway 3.** The protective behavior already exists (verify with family), but it needs the person to step away from a high-pressure call, which is exactly what scammers prevent.

## 4. Spoken, contextual warnings work

- Sharevski et al., *(Blind) Users Really Do Heed Aural Telephone Scam Warnings*, IEEE S&P 2025 ([arXiv:2412.04014](https://arxiv.org/abs/2412.04014)): cold-called 72 participants with no warning, a short **aural** warning or a **contextual** aural warning. Only 2 of 72 participants complied with the scam. Both blind and sighted participants rated **contextual** spoken warnings as powerful usable-security cues, especially combined with STIR/SHAKEN indicators.

**Takeaway 4.** Warnings should be **spoken and contextual** ("this caller is asking for gift cards; real agencies never do"), not a beep.

## 5. Why victims comply, and how to interrupt it

- High-arousal emotions (fear, excitement) increase fraud susceptibility in lab studies with adults aged 65–85 (Kircanski et al., Stanford Center on Longevity; [summary](https://news.stanford.edu/stories/2016/05/financial-fraud-targeting-older-adults-often-involves-appeals-emotions-like-anger-excitement); [systematic review](https://pmc.ncbi.nlm.nih.gov/articles/PMC9484557/)). Arousal consumes cognitive resources and pushes immediate action. The evidence on age-specific vulnerability is mixed.
- Lower cognitive and financial-literacy scores correlate with scam vulnerability ([PMC7743261](https://www.ncbi.nlm.nih.gov/pmc/articles/PMC7743261/); [PMC8721598](https://www.ncbi.nlm.nih.gov/pmc/articles/PMC8721598/)).

**Takeaway 5.** Interventions should **lower arousal and break urgency** (a calm voice, a pause, a time-out) instead of adding alarm.

## 6. Practice works, but fades

- Forewarning reduced fraud susceptibility in a field experiment with previous victims who received real telemarketing-fraud pitches (Scheibe et al., 2014, [*Forewarning Reduces Fraud Susceptibility in Vulnerable Consumers*](https://research.rug.nl/en/publications/forewarning-reduces-fraud-susceptibility-in-vulnerable-consumers/)).
- Inoculation training improves discrimination of imposter scams, but **the effect diminishes over time** ([Who Can You Trust?](https://www.researchgate.net/publication/366552193_Who_Can_You_Trust_Assessing_Vulnerability_to_Digital_Imposter_Scams)). A fraud-awareness mail campaign significantly reduced revictimization among older victims ([PMC11689558](https://www.ncbi.nlm.nih.gov/pmc/articles/PMC11689558/)).

**Takeaway 6.** Protection should include **repeated, realistic practice** (booster drills), not one-off education.

---

## 7. The gap and Earshot's contribution

Across this literature and current products, we found **no system that, during a live call:**

1. **resolves an identity claim out of band**, contacting the claimed family member (or pointing to the institution's official channel) *in parallel* while the conversation continues; and
2. delivers **private, spoken, contextual guidance** that only the protected person hears, so the scammer cannot hear it or counter-script it.

> Searches for automated in-call out-of-band verification returned only *manual* advice ("hang up and call them yourself") and enterprise payment-approval workflows. This is our best-effort search, not proof of absence.

**Earshot's core idea is "verify, don't classify."**

| Research problem | Earshot's design response |
|---|---|
| False positives and uncertainty in real-time classifiers (Shen 2025; honeypot corpus) | Treat an identity claim as a hypothesis and **verify it**. Confirmation clears a legitimate caller instead of interrupting them |
| Voice-clone detection fails on telephony (RealComm et al.) | Never judge the voice. **Ask the real person** on their own number, by voice call with an SMS fallback |
| Older adults rely on family verification but can't leave the call (SOUPS 2025) | **Automates "call them myself"** in parallel; family can also answer by SMS |
| Spoken, contextual warnings are heeded (S&P 2025) | Guardian speaks **contextual** guidance, privately, through a Twilio Conference **coach** leg |
| Arousal drives compliance (Kircanski 2018) | Calm de-escalation script, a **time-out** that holds the caller, and a ready-made exit line |
| Privacy of LLM call analysis (MASK; Shen future work) | Digits redacted **before** any LLM call or storage; transcripts kept only as summaries by default |
| Inoculation fades (Scheibe 2014; imposter study) | **Scam fire drills**: consented practice calls with AI scammer personas, a debrief and a resilience score over time |
