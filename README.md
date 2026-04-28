# @delivery-sec — AI Security Delivery Agent

> **Vodafone DE Enterprise · PI 32 Hackathon · Storm squad**
>
> *From Manual to Intelligent Delivery — an AI agent that triages npm vulnerabilities, predicts breaking-change risk, and drafts PR-ready fixes, all inside the Copilot Chat you already use.*

## What this is

A VS Code extension that registers a Copilot Chat participant named `@delivery-sec`. It takes the deterministic security tooling the team already shipped (`scripts/security/*.mjs` in the `vfde-ent-euum-portal` repo) and wraps it with an AI reasoning layer so the developer gets triaged, explained, prioritized fixes instead of raw audit output.

**Seven slash commands as of v0.2.0** — covering security (Phase 1), lint &amp; format (Phase 2), and unit tests (Phase 3):

### Security

| Command | What it does |
|---|---|
| `@delivery-sec /audit` | Runs `npm audit` and triages every gated finding: CVE summary, codebase usage check, fix proposal. |
| `@delivery-sec /explain <pkg-or-CVE>` | Deep-dive on one vulnerability — impact, actual usage in your code, breaking-change risk. |
| `@delivery-sec /fix` | Computes safe overrides, drafts commit message + PR body with reasoning. |
| `@delivery-sec /from-jenkins <zip>` | Triages a failed-build Jenkins audit report ZIP and proposes exact fixes. |

### Lint &amp; format — triage mode (chatty)

| Command | What it does |
|---|---|
| `@delivery-sec /lint` | Runs ESLint, groups findings by ruleId, discusses what to fix vs leave. Reply `apply` to run with `--fix`. |
| `@delivery-sec /prettier` | Runs `prettier --check`, lists mis-formatted files, discusses scope. Reply `apply` to run with `--write`. |

### Lint &amp; format — one-shot mode (fast, terse)

| Command | What it does |
|---|---|
| `@delivery-sec /lint-dry` | Runs `eslint --fix-dry-run` — shows exactly which files would change, without writing. **Read-only.** |
| `@delivery-sec /lint-fix` | Runs `eslint --fix` directly. VS Code shows a confirmation dialog before any file is modified. Reports what was fixed and what remains. |
| `@delivery-sec /prettier-dry` | Runs `prettier --check` with terse output — no chatty discussion. **Read-only.** |
| `@delivery-sec /prettier-fix` | Runs `prettier --write` directly with confirmation dialog. Reports number of files reformatted. |

### Lint — interactive per-finding mode (NEW in v0.4.0)

| Command | What it does |
|---|---|
| `@delivery-sec /lint-suggest` | For every lint finding (top 20 by priority), proposes a specific code change as a numbered diff. You reply `apply 1,3,5` or `apply 1-10` or `apply all` — the agent applies just the ones you picked. Each fix is verified against the current file content before writing (refuses to edit if `oldText` doesn't match exactly once — no risk of corruption). |

### Tests

| Command | What it does |
|---|---|
| `@delivery-sec /test` | Runs `npm run ntest` (Karma + Jasmine, headless). For each FAILED spec, reads the spec + component-under-test and proposes a hypothesis + suggested fix. **Never auto-modifies test files** — output is for human review. Slow: 3-6 min per full run. |

## How it works

```
 Developer types @delivery-sec /audit in Copilot Chat
                         │
                         ▼
       ┌───────────────────────────────┐
       │  Chat participant + orchestrator   │
       │  (src/agent/*)                     │
       └───────────────┬───────────────┘
                       │ selectChatModels(vendor='copilot')
                       ▼
       ┌───────────────────────────────┐
       │   Claude Sonnet 4.5 (default)  │
       │   — reasons about findings,    │
       │     calls tools as needed,     │
       │     writes the final report    │
       └───────────────┬───────────────┘
                       │ tool calls
     ┌─────────────────┼─────────────────┐
     ▼                 ▼                 ▼
 runAudit           fetchCve        grepCodebase
 (npm audit)        (GitHub         (workspace
                    Advisories)      regex search)
     │                 
     ▼                 
 proposeOverride  parseJenkinsReport
 (auto-fix.mjs)   (parse-jenkins-report.mjs)
```

**Key design decision:** the tools wrap existing scripts (`audit.mjs`, `auto-fix.mjs`, `parse-jenkins-report.mjs`) rather than reimplementing them. This keeps the deterministic core — which was validated against real Jenkins runs in Q1 — as the source of truth. The AI adds *explanation, prioritization, and communication*, not detection.

## Prerequisites

| Requirement | Why |
|---|---|
| VS Code ≥ 1.95 | Language Model API + Chat Participant API GA |
| GitHub Copilot (Individual, Business, or Enterprise) | Provides the chat models via `vscode.lm` |
| Node.js ≥ 20 | For compiling the extension |
| Access to `vfde-ent-euum-portal` on disk | The tools run the portal's security scripts |

> **Vodafone-specific caveat:** The `vscode.lm` API can be disabled at the tenant level by Copilot Enterprise admins. If the extension reports `No Copilot chat model is available`, ask IT to enable the Language Model API switch in Copilot admin settings.

## Quick start

```bash
cd ~/Downloads/delivery-sec-agent
npm install
npm run compile
```

Then:

1. Open this folder (`delivery-sec-agent`) in VS Code.
2. Press `F5` (or Run → "Run Extension with EUUM Portal loaded" from the Run menu).
3. A new **Extension Development Host** window opens with the portal already loaded.
4. Open the Copilot Chat side panel.
5. Type `@delivery-sec` — you should see the agent in the autocomplete.
6. Try `@delivery-sec /audit`.

## Configuration

Settings (search "Delivery Sec Agent" in VS Code Settings):

| Setting | Default | Purpose |
|---|---|---|
| `deliverySecAgent.portalPath` | `""` | Absolute path to the portal. Leave blank to use the current workspace. |
| `deliverySecAgent.preferredModelFamily` | `claude-sonnet-4.5` | Preferred Copilot model. Falls back through the list if unavailable. |
| `deliverySecAgent.maxToolIterations` | `8` | Max tool-call iterations per request. Guards against hallucinated loops. |

## Project layout

```
delivery-sec-agent/
├── package.json                 Extension manifest + chat participant + tool declarations
├── tsconfig.json
├── src/
│   ├── extension.ts             Entry point — activate() wires everything up
│   ├── agent/
│   │   ├── participant.ts       Registers @delivery-sec with VS Code
│   │   ├── commands.ts          Dispatches slash commands → prompts
│   │   ├── orchestrator.ts      Tool-calling loop (bounded at maxIter)
│   │   ├── prompts.ts           One system prompt per slash command
│   │   └── model.ts             Picks a Copilot model with fallback chain
│   ├── tools/
│   │   ├── register.ts          Registers all tools with vscode.lm
│   │   ├── runAudit.ts          Wraps audit.mjs --json
│   │   ├── fetchCve.ts          GitHub Security Advisories API
│   │   ├── grepCodebase.ts      findFiles + regex across src/**
│   │   ├── proposeOverride.ts   Wraps auto-fix.mjs (dry-run by default)
│   │   └── parseJenkinsReport.ts  Wraps parse-jenkins-report.mjs
│   └── util/
│       ├── logger.ts            Output channel
│       └── scripts.ts           Child-process helper + portal path resolver
├── demo/
│   └── index.html               Interactive HTML demo (open in any browser)
├── docs/
│   └── architecture.md          Detailed design notes
├── DEMO.md                      Presentation script for PI 32 training day
└── README.md                    This file
```

## Development workflow

| Task | Command |
|---|---|
| Install deps | `npm install` |
| Type-check only | `npx tsc --noEmit` |
| Compile to `dist/` | `npm run compile` |
| Watch mode | `npm run watch` |
| Launch in Extension Dev Host | Press F5 in VS Code |

## Extending the agent (Phase 2+)

Adding a new slash command is a 3-step pattern:

1. **Declare** it in `package.json` → `contributes.chatParticipants[0].commands[]`
2. **Write the system prompt** in `src/agent/prompts.ts`
3. **Add a case** in `src/agent/commands.ts`'s `dispatch()` switch

Adding a new tool is also 3 steps:

1. **Declare** it in `package.json` → `contributes.languageModelTools[]`
2. **Implement** the `vscode.LanguageModelTool<InputShape>` class in `src/tools/`
3. **Register** it in `src/tools/register.ts`

See `docs/architecture.md` for the deeper design rationale.

## Troubleshooting

| Symptom | Fix |
|---|---|
| `No Copilot chat model is available` | Sign in to Copilot from the status bar; or ask IT to enable Language Model API in Copilot Enterprise admin settings. |
| `runAudit failed: Script not found` | Set `deliverySecAgent.portalPath` to your EUUM portal's absolute path. |
| Agent keeps calling the same tool in a loop | Normal — iteration cap stops at 8. Lower `maxToolIterations` in settings if you want a shorter leash. |
| `fetchCve returned 403` | Unauthenticated GitHub advisory API rate limit (60/hr). Wait, or add a token (Phase 2). |
| Chat participant doesn't appear in autocomplete | Ensure the extension is activated: check the Extension Host's Output → "Delivery Sec Agent" channel. |

## Roadmap

- **Phase 1 (this hackathon, June 2026):** Security.
- **Phase 2 (PI 33):** Lint (`/lint`) + Build (`/build`) — same agent, new tools.
- **Phase 3 (PI 34):** Unit tests (`/test`) — diff-aware Karma failure triage.
- **Phase 4 (PI 35):** Cross-squad — apply to Wolverine, Hulk, Thor repos.

## Credits

- Built on the Q1 security initiative (`scripts/security/{audit,auto-fix,parse-jenkins-report}.mjs`) validated end-to-end against real Jenkins runs.
- Uses the VS Code [Chat Participant API](https://code.visualstudio.com/api/extension-guides/chat) and [Language Model Tools API](https://code.visualstudio.com/api/extension-guides/language-model-tools).
- Models provided by [GitHub Copilot Enterprise](https://github.com/features/copilot) — no new API keys required.
