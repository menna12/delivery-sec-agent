import * as vscode from 'vscode';
import {
  AUDIT_SYSTEM,
  EXPLAIN_SYSTEM,
  FIX_SYSTEM,
  FROM_JENKINS_SYSTEM,
  LINT_SYSTEM,
  LINT_FIX_SYSTEM,
  LINT_DRY_SYSTEM,
  LINT_SUGGEST_SYSTEM,
  PRETTIER_SYSTEM,
  PRETTIER_FIX_SYSTEM,
  PRETTIER_DRY_SYSTEM,
  TEST_SYSTEM,
} from './prompts';
import { orchestrate } from './orchestrator';

/**
 * Maps `request.command` to the right system prompt and seed user prompt,
 * then delegates to the shared orchestrator. Keeping the routing here (and
 * the prompt text in prompts.ts) makes it trivial to add new commands in
 * Phase 2 — add one case, one prompt, done.
 */
export async function dispatch(
  request: vscode.ChatRequest,
  stream: vscode.ChatResponseStream,
  token: vscode.CancellationToken,
): Promise<void> {
  const cmd = request.command;
  const userText = request.prompt?.trim() ?? '';

  switch (cmd) {
    case 'audit':
      return orchestrate({
        systemPrompt: AUDIT_SYSTEM,
        userPrompt: userText || 'Run the audit and triage every gated finding.',
        request,
        stream,
        token,
      });

    case 'explain':
      if (!userText) {
        stream.markdown(
          'Usage: `@delivery-sec /explain <package-name-or-CVE-id>`\n\n' +
            'Examples:\n' +
            '- `@delivery-sec /explain lodash-es`\n' +
            '- `@delivery-sec /explain GHSA-8xfc-gm6g-vgpv`',
        );
        return;
      }
      return orchestrate({
        systemPrompt: EXPLAIN_SYSTEM,
        userPrompt: `Deep-dive on: ${userText}`,
        request,
        stream,
        token,
      });

    case 'fix':
      return orchestrate({
        systemPrompt: FIX_SYSTEM,
        userPrompt:
          userText || 'Compute safe overrides for every transitive vulnerability and draft a PR.',
        request,
        stream,
        token,
      });

    case 'from-jenkins':
      if (!userText) {
        stream.markdown(
          'Usage: `@delivery-sec /from-jenkins <path-to-zip-or-folder-or-json>`\n\n' +
            'Example:\n' +
            '- `@delivery-sec /from-jenkins ~/Downloads/NPM_20Audit_20Security_20Report.zip`\n\n' +
            'Paste or drag the path to the Jenkins audit report. I will triage it and propose fixes.',
        );
        return;
      }
      return orchestrate({
        systemPrompt: FROM_JENKINS_SYSTEM,
        userPrompt: `Triage the Jenkins report at: ${userText}`,
        request,
        stream,
        token,
      });

    case 'lint':
      return orchestrate({
        systemPrompt: LINT_SYSTEM,
        userPrompt:
          userText ||
          'Run ESLint, group findings by rule, show me what to fix and what is auto-fixable.',
        request,
        stream,
        token,
      });

    case 'prettier':
      return orchestrate({
        systemPrompt: PRETTIER_SYSTEM,
        userPrompt:
          userText ||
          'Run Prettier check, list mis-formatted files, and offer to auto-format.',
        request,
        stream,
        token,
      });

    case 'test':
      return orchestrate({
        systemPrompt: TEST_SYSTEM,
        userPrompt:
          userText ||
          'Run the unit tests and triage any failures. Warn me up-front this takes 3-6 minutes.',
        request,
        stream,
        token,
      });

    case 'lint-fix':
      return orchestrate({
        systemPrompt: LINT_FIX_SYSTEM,
        userPrompt:
          userText ||
          'Apply ESLint --fix directly. Show me the confirmation, then report what was fixed.',
        request,
        stream,
        token,
      });

    case 'lint-dry':
      return orchestrate({
        systemPrompt: LINT_DRY_SYSTEM,
        userPrompt:
          userText ||
          'Preview what ESLint --fix would change without writing anything.',
        request,
        stream,
        token,
      });

    case 'prettier-fix':
      return orchestrate({
        systemPrompt: PRETTIER_FIX_SYSTEM,
        userPrompt:
          userText ||
          'Apply Prettier --write directly. Confirm and report what was reformatted.',
        request,
        stream,
        token,
      });

    case 'prettier-dry':
      return orchestrate({
        systemPrompt: PRETTIER_DRY_SYSTEM,
        userPrompt:
          userText ||
          'Preview which files Prettier would reformat without writing anything.',
        request,
        stream,
        token,
      });

    case 'lint-suggest':
      return orchestrate({
        systemPrompt: LINT_SUGGEST_SYSTEM,
        userPrompt:
          userText ||
          'Find every lint issue, propose a fix for each, and let me pick which to apply.',
        request,
        stream,
        token,
      });

    default:
      return handleFreeForm(request, stream, token);
  }
}

/**
 * No slash command = free-form chat. The agent behaves like an on-call
 * security reviewer that can still reach for any tool. We instruct it to
 * first run audit if no context is provided, so the user always gets a
 * grounded answer.
 */
async function handleFreeForm(
  request: vscode.ChatRequest,
  stream: vscode.ChatResponseStream,
  token: vscode.CancellationToken,
): Promise<void> {
  if (!request.prompt?.trim()) {
    stream.markdown(
      `Hi — I'm **@delivery-sec** v0.4.0, your squad's AI delivery agent.\n\n` +
        `**Security:**\n` +
        `- **\`/audit\`** — run \`npm audit\` and triage every gated finding\n` +
        `- **\`/explain <pkg-or-cve>\`** — deep-dive on one vulnerability with codebase impact\n` +
        `- **\`/fix\`** — compute safe overrides and draft a PR-ready commit\n` +
        `- **\`/from-jenkins <path>\`** — triage a Jenkins audit report ZIP\n\n` +
        `**Lint &amp; format (triage mode — chatty):**\n` +
        `- **\`/lint\`** — run ESLint, group issues by rule, discuss what to do\n` +
        `- **\`/prettier\`** — check formatting, discuss what to format\n\n` +
        `**Lint &amp; format (one-shot mode — fast):**\n` +
        `- **\`/lint-dry\`** — preview what \`eslint --fix\` WOULD change\n` +
        `- **\`/lint-fix\`** — apply \`eslint --fix\` directly (with confirmation)\n` +
        `- **\`/prettier-dry\`** — preview which files Prettier would reformat\n` +
        `- **\`/prettier-fix\`** — apply \`prettier --write\` directly (with confirmation)\n\n` +
        `**Lint (per-finding interactive mode — NEW in v0.4.0):**\n` +
        `- **\`/lint-suggest\`** — propose a fix for EACH finding, you reply \`apply 1,3,5\` or \`apply all\` to apply just the ones you want. Strict safety: each fix is verified against current file content before writing.\n\n` +
        `**Tests:**\n` +
        `- **\`/test\`** — run unit tests and triage failures (~3-6 min)\n\n` +
        `Or just ask me a question — I'll call the right tools to answer it.`,
    );
    return;
  }

  const FREE_FORM_SYSTEM = [
    AUDIT_SYSTEM.split('\n')[0],
    '',
    'The user has asked a free-form question. Answer it.',
    'Always call tools for facts; never invent CVE details, file paths, or package versions.',
    'If the question is about the current state of the portal, start with runAudit.',
  ].join('\n');

  return orchestrate({
    systemPrompt: FREE_FORM_SYSTEM,
    userPrompt: request.prompt,
    request,
    stream,
    token,
  });
}
