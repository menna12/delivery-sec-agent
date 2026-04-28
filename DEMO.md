# Demo Script — PI 32 Training Day

> 5-minute live demo. If time allows, extend with roadmap Q&A.

## Stage prep (day-of, 30 min before)

1. **Laptop**: connected to projector, battery > 70%, caffeine > 0.
2. **Open tabs**:
   - `demo/index.html` (already open in a browser full-screen, on tab 1)
   - VS Code with the EUUM portal + this extension's debug host (tab 2)
   - `~/Desktop/runbook.pdf` or the printed pain-metric slide (backup)
3. **Warm up Copilot Chat**: run `@delivery-sec /audit` once in the dev host so the first-call latency doesn't kill the demo rhythm.
4. **Screenshot of the model picker**: saved as `slide-01-model-picker.png` — prove Vodafone already has this.
5. **Pre-load the Jenkins report ZIP** at `~/Downloads/NPM_20Audit_20Security_20Report.zip` — you'll need it for the `/from-jenkins` segment.

## The 5-minute narrative

### Minute 0:00-0:45 — The pain

*(Start on demo/index.html, scroll to BEFORE/AFTER section)*

> "As a Storm developer, every time Jenkins' security stage fails, I lose about an hour. Not coding — reading Jenkins artifacts, guessing CVE severities on npmjs.com, editing package.json by hand, waiting 10 minutes for Jenkins to re-run. The team does this 2-3 times a month per dev. That's six hours a month, per person, gone."

> "In Q1, we shipped local scripts that mirror Jenkins's gate exactly — same JSON, same decisions. That cut the detection time to five seconds. But the developer still has to read every advisory, decide each fix, and write the PR."

*(Point at the BEFORE timeline animating in.)*

> "Today I'm showing what happens when we put AI on top of that deterministic base."

### Minute 0:45-1:30 — The solution concept

*(Scroll to Architecture section)*

> "`@delivery-sec` is a Copilot Chat participant. It lives inside VS Code. It uses the Copilot Enterprise models our team already has — Claude Sonnet 4.5, GPT-5, Gemini 2.5 Pro — through the VS Code Language Model API. No new approvals. No new infrastructure. No new credentials."

*(Hover over the architecture boxes.)*

> "The agent calls five tools: run the audit, fetch CVE details, grep the codebase, propose overrides, parse Jenkins reports. Those are just functions — four of them wrap the Q1 scripts we already trust."

### Minute 1:30-3:30 — Live demo

*(Switch to VS Code dev host. Copilot Chat open on the right.)*

> "Let's watch it work on the real portal."

**Demo step 1** — run `@delivery-sec /audit`

- Show the status messages: "Running npm audit…", "Fetching advisory GHSA-…", "Searching codebase…"
- When the final report renders, **pause and point out**:
  - The risk ranking (not just severity)
  - The "Do we use the vulnerable API?" row — this is what a human would spend 10 minutes finding out
  - The proposed override
  - The next-step recommendation

> "In under 30 seconds, I have the same information that used to take an hour."

**Demo step 2** — run `@delivery-sec /explain lodash-es`

> "If I want a deep-dive, one command."

- Point out:
  - Developer-readable CVE description (not the advisory jargon)
  - Clear "patch-only, safe" breaking-change estimate
  - Exact package.json diff

**Demo step 3** — run `@delivery-sec /fix`

- Show the drafted commit message + PR body
- Point out: "This is ready for `gh pr create` — no rewriting needed."

**Demo step 4 (optional if time)** — drag the Jenkins ZIP into chat with `/from-jenkins`

> "And if Jenkins has already failed, I drop the report ZIP and get the same triage — no more manual ZIP archaeology."

### Minute 3:30-4:15 — Impact

*(Switch back to demo/index.html — Impact section)*

> "One developer, one hour a triage, three triages a month. Across eight Storm devs, that's a day and a half every month — roughly 18 full developer-days a year — recovered."

> "And this isn't hypothetical. The deterministic core already ran in Q1. The AI layer works on top of it. The only thing still to scale is adoption."

### Minute 4:15-5:00 — Roadmap and close

*(Scroll to Roadmap section)*

> "Security is Phase 1 because it has a clean JSON input and a clean JSON output. But the same agent — same chat participant, same model, same orchestrator — extends to every pipeline failure: lint, build, unit tests. Each phase adds a parser and a system prompt. No rewrite."

> "Long-term, this stops being a Storm tool and becomes a squad-wide delivery agent. Wolverine, Hulk, Thor — same pipeline, same pain, same agent."

> "Questions?"

## Fallback if the live demo fails

The HTML demo is the backup. Every live command has a scripted equivalent in `demo/index.html`:

- Click `/audit` button — shows the full audit dialogue
- Click `/explain lodash-es` — shows the deep-dive
- Click `/fix` — shows the commit + PR draft
- Click `/from-jenkins` — shows the Jenkins triage

Say: "My dev host is having a moment — let me show you the same flow on the simulator."  No one will know unless you tell them.

## Q&A cheat sheet

| Question | Answer |
|---|---|
| "Why not just use Dependabot / Renovate?" | They auto-PR upgrades based on version ranges. They do not reason about whether *your code* uses the vulnerable API, they don't triage by codebase impact, and they don't explain CVEs. This agent does both — and reuses our squad's existing auto-fix logic as the deterministic core. |
| "What happens if Copilot is down?" | The deterministic Q1 scripts still work as a CLI fallback (`npm run audit:ci` / `audit:fix`). The agent adds explanation + AI triage on top; the base security coverage is unaffected. |
| "How much does it cost?" | Zero new cost. Uses the Copilot Enterprise subscription Vodafone already pays for. Each tool call is one model request — typical audit triage runs 5-8 calls (≈ 20-30k tokens). Even at retail pricing this is cents per run; through Copilot it's bundled. |
| "Is Vodafone-sensitive data leaving our perimeter?" | No. The agent runs inside VS Code's Copilot API, which already has Vodafone's compliance boundary approved. Only `package.json`, `npm audit` output, and CVE IDs (public) leave the workstation — same data that npm audit already sends. No source code, no customer data. |
| "Why Claude Sonnet 4.5 over GPT-5?" | Default only. Configurable per-setting. Sonnet 4.5 benchmarks best on technical reasoning + long-context triage as of March 2026. The agent works with any Copilot-provided model. |
| "How do you know the AI isn't making up CVEs?" | Every CVE ID in the output came from `runAudit` (npm's own audit database) or `fetchCve` (GitHub Security Advisories). The system prompt explicitly forbids inventing findings. If the model fabricates, the user sees it — the tool output is in the chat log, and it won't match. |
| "What's the plan after June?" | Roadmap is Phase 2 (lint + build) → Phase 3 (tests) → Phase 4 (cross-squad). Each phase is ≈ 2-3 weeks of solo work; fit them between real delivery like we did this one. |
| "Can another squad adopt it?" | Yes — the extension is one folder, one `npm install`, one F5. The only portal-specific assumption is `scripts/security/*.mjs`. Other squads have equivalent scripts; we'd add a setting to point to theirs. |

## Post-demo follow-ups

- Post the demo recording to the Storm squad's Teams channel.
- File a ticket to formally request `vscode.lm` API approval at the org level (if not already approved for hackathon-only).
- Open a shared-DevOps lib PR proposing adoption as a cross-squad tool (Phase 4 kickoff).
- Capture feedback in `docs/post-demo-feedback.md` — structure: question → answer → action.
