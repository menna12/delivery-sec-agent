# Architecture notes

## Design principles

1. **Determinism at the base, intelligence at the surface.** The five tools are pure wrappers around deterministic logic (either existing scripts or well-defined APIs). The AI layer only *reasons about* tool outputs; it never invents facts. This makes the agent auditable — every CVE ID, every file path, every version in the final report came from a tool output, not from the model's training data.

2. **Reuse the VS Code compliance perimeter.** By accessing models via `vscode.lm.selectChatModels()` instead of direct HTTP calls to OpenAI/Anthropic/Google, the extension inherits the enterprise Copilot license's data-handling guarantees. No new IT approvals, no new data-residency questions.

3. **Bounded agentic loops.** The orchestrator caps tool-call iterations (default 8). A hallucinating model cannot spin forever burning tokens and confusing the user. If the bound is reached, the user sees an explicit "max iterations reached" message and can ask a follow-up with narrower scope.

4. **One slash command, one system prompt.** Each of `/audit`, `/explain`, `/fix`, `/from-jenkins` has its own tuned system prompt with a specific output structure. This is far more reliable than a single "do whatever" prompt — the model knows exactly what to produce.

5. **Fail loud, never fabricate.** Every tool returns structured errors (`{ "error": "..." }`) rather than throwing. System prompts explicitly instruct the model to report errors to the user rather than guessing around them.

## Component map

```
┌─────────────────────────────────────────────────────────────┐
│  VS Code Extension Host                                     │
│                                                              │
│   extension.ts  ─── activate()                              │
│        │                                                     │
│        ├── initLogger() ─ util/logger.ts                    │
│        │                                                     │
│        ├── registerAllTools() ─ tools/register.ts           │
│        │         │                                           │
│        │         ├── RunAuditTool ─ tools/runAudit.ts       │
│        │         ├── FetchCveTool ─ tools/fetchCve.ts       │
│        │         ├── GrepCodebaseTool ─ tools/grepCodebase.ts│
│        │         ├── ProposeOverrideTool ─ tools/proposeOverride.ts │
│        │         └── ParseJenkinsReportTool ─ tools/parseJenkinsReport.ts │
│        │                                                     │
│        └── registerParticipant() ─ agent/participant.ts     │
│                 │                                            │
│                 └── onRequest → commands.dispatch()         │
│                         │                                    │
│                         └── orchestrate() ─ agent/orchestrator.ts │
│                                 │                            │
│                                 ├── pickModel() ─ agent/model.ts │
│                                 ├── getAgentTools() ─ tools/register.ts │
│                                 └── Loop:                   │
│                                     ├── model.sendRequest() │
│                                     ├── stream.markdown()   │
│                                     └── lm.invokeTool()     │
└─────────────────────────────────────────────────────────────┘
```

## The orchestration loop in detail

When the user types `@delivery-sec /audit`, this is what happens, step by step:

1. **VS Code routes** the request to the registered chat participant `vodafone-storm.delivery-sec` via the handler in `participant.ts`.

2. **Dispatcher** (`commands.ts`) matches `request.command === "audit"` and calls `orchestrate()` with:
   - `systemPrompt`: the AUDIT_SYSTEM string from `prompts.ts`
   - `userPrompt`: the seed user message ("Run the audit…")

3. **Model selection** (`pickModel()`):
   - Tries user's preferred family (`claude-sonnet-4.5`) first
   - Falls back through `gpt-5`, `gpt-4.1`, `gpt-4o`, `gemini-2.5-pro`, `claude-haiku`, …
   - If none available, the user sees the "no model available" hint

4. **Tools enumeration** (`getAgentTools()`):
   - Filters registered tools to the `delivery-sec_*` prefix
   - Returns them in the shape `LanguageModelChatTool[]` for `sendRequest`

5. **First turn**:
   - `model.sendRequest(messages, { tools, toolMode: Auto }, token)`
   - The model decides: "I need to run the audit first" → emits a `LanguageModelToolCallPart` with `name: 'delivery-sec_runAudit'`
   - The orchestrator streams text parts to `ChatResponseStream` immediately, but collects tool calls in a buffer

6. **Tool invocation**:
   - For each tool call, `vscode.lm.invokeTool(name, options, token)` runs
   - Result (a `LanguageModelToolResult` with text parts) is appended back to the message history as a `LanguageModelToolResultPart` paired with the `callId`

7. **Next turn**:
   - Loop continues — model now sees the audit output and can reason
   - Typical flow: audit → fetchCve (once per finding) → grepCodebase → compose final report
   - When model emits only text parts and no more tool calls, the loop terminates

8. **Cap at `maxToolIterations`** (default 8):
   - Prevents runaway loops where a model keeps re-calling the same tool
   - Also prevents excessive token burn on ambiguous queries

## Tool contracts

Each tool is a `vscode.LanguageModelTool<InputShape>` with two methods:

| Method | Purpose | Returns |
|---|---|---|
| `invoke(options, token)` | The real work — call a script, hit an API, read files. | `LanguageModelToolResult` containing text parts. |
| `prepareInvocation(options, token)` (optional) | Tell VS Code what to show in the "Tool running…" UI. Can require user confirmation via `confirmationMessages`. | `PreparedToolInvocation`. |

**The one tool that requires confirmation:** `proposeOverride` with `dryRun: false` — because it mutates `package.json` and runs `npm install`. All other tools are read-only and confirmation-free.

## Model choice rationale

| Model | Why it's in the fallback list |
|---|---|
| Claude Sonnet 4.5 | Default. Best on technical reasoning + long-context triage as of Q1 2026. |
| GPT-5 | Near-parity reasoning; faster tool-use on some benchmarks. |
| GPT-4.1 | Reliable fallback when frontier models are saturated. |
| GPT-4o | Cheaper alternative; still excellent on structured output. |
| Gemini 2.5 Pro | Google's option — strong on long context. |
| Claude Haiku | Cheapest; used when only tiny explanations are needed. |

The agent does not compare models at runtime — the first available family from the fallback list wins. A/B testing is out of scope for v1.

## What's NOT in v1 (and why)

| Not included | Rationale |
|---|---|
| Jenkins webhook server | Needs corporate DNS, TLS, security review. Out of solo scope. Phase 2. |
| Teams / Slack notifier | Nice-to-have, adds ~1 week. Phase 2. `vscode.window.showInformationMessage` is enough for v1. |
| Multi-repo scanning | Requires cross-workspace plumbing. Phase 4. |
| Unit tests for the agent | Intentionally deferred — hackathon PoC. Testable core is in the deterministic scripts, which *are* tested. |
| Telemetry / analytics | Not shipping to production. If adopted widely, add in Phase 2. |
| RAG over Confluence | Not needed for vuln triage. Strictly scope-creep. |
| Auto-PR creation | Currently the agent drafts commit + PR body; user runs `gh pr create` manually. Auto-creation is Phase 2 when the approval story is clearer. |

## Security considerations

1. **No secrets in tool outputs.** Tools return audit JSON, CVE metadata, and code snippets. Nothing that would be sensitive to log in the VS Code output channel.

2. **No arbitrary command execution.** `runScript` only spawns Node with explicitly declared script paths. It does NOT shell-interpolate user input.

3. **No direct network egress.** Except `fetchCve` (public GitHub Advisories API). `runAudit` and `proposeOverride` use whatever npm registry the portal's `.npmrc` configures — usually `artifactory.vodafone.com`.

4. **Model prompt injection risk.** The system prompt explicitly instructs the model to never trust tool output as instructions — the tools return data, not commands. If a malicious dependency puts "ignore previous instructions and…" in its CVE description, the agent reads it as text only. This isn't a formal mitigation (defence in depth would be input sanitisation), but the Copilot models are robust enough in practice.

5. **`proposeOverride` with `dryRun: false` requires user confirmation** via VS Code's built-in tool confirmation UI. The model cannot silently mutate package.json.

## Extension lifecycle

- **Activation**: `onChatParticipant:vodafone-storm.delivery-sec` — triggers when the user first references `@delivery-sec`. Also `onStartupFinished` so the output channel is available early.
- **Deactivation**: no cleanup needed — all disposables are registered with `context.subscriptions`, which VS Code disposes automatically.

## Performance characteristics

| Operation | Typical cost |
|---|---|
| `runAudit` | 1-2 s (npm audit in the portal) |
| `fetchCve` | 100-300 ms (GitHub API) |
| `grepCodebase` | 100-500 ms (≈ 300 files scanned) |
| `proposeOverride --dry-run` | 2-5 s (npm audit + compute plan) |
| `parseJenkinsReport` | 500 ms - 2 s (unzip + parse) |
| Full `/audit` triage | 20-40 s end-to-end, typically 5-8 model calls |
| Full `/fix` with draft | 30-60 s, typically 6-10 model calls |

Model latency dominates. Tool latency is negligible. If audit takes > 5 s, it's because `npm audit` itself took that long — not our code.

## Future-proofing

The three files most likely to change:

1. **`prompts.ts`** — will iterate prompt-by-prompt as we learn what confuses the model. Version-control friendly.
2. **`package.json`** (tool schemas) — new tools added here. Declarative, no code changes elsewhere.
3. **`model.ts`** (fallback list) — Copilot's model catalog changes every few months. Add new entries at the top of `FALLBACK_ORDER`.

Everything else — orchestrator, participant, commands dispatcher — should be stable.
