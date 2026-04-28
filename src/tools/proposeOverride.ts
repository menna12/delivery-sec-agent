import * as vscode from 'vscode';
import { resolvePortalPath, runScript } from '../util/scripts';
import { log } from '../util/logger';

interface ProposeOverrideInput {
  dryRun?: boolean;
}

/**
 * Wraps the portal's `scripts/security/auto-fix.mjs` to compute safe
 * overrides for transitive vulnerabilities.
 *
 * Safety contract:
 *   - dryRun defaults to true. The script exits without modifying package.json.
 *   - dryRun=false actually writes the overrides. The agent's system prompt
 *     forbids calling this without explicit user consent. The extension also
 *     shows a confirmation UI via prepareInvocation so the user must click
 *     through.
 *
 * The auto-fix script's stdout is line-oriented text with a tabular plan.
 * We capture it wholesale and return it alongside an exit-code + elapsed time
 * so the LLM can parse it and present it to the user.
 */
export class ProposeOverrideTool implements vscode.LanguageModelTool<ProposeOverrideInput> {
  async invoke(
    options: vscode.LanguageModelToolInvocationOptions<ProposeOverrideInput>,
    token: vscode.CancellationToken,
  ): Promise<vscode.LanguageModelToolResult> {
    void token;
    const dryRun = options.input?.dryRun ?? true;
    const portal = resolvePortalPath();

    if (!portal) {
      return errResult('No portal workspace found. Set deliverySecAgent.portalPath.');
    }

    const args = ['--level=high'];
    if (dryRun) args.push('--dry-run');
    else args.push('--yes');

    log(`proposeOverride: dryRun=${dryRun}, cwd=${portal}`);

    const result = await runScript(portal, 'scripts/security/auto-fix.mjs', args, {
      timeoutMs: 180_000,
    });

    const payload = {
      dryRun,
      exitCode: result.code,
      elapsedMs: result.elapsedMs,
      stdout: result.stdout,
      stderr: result.stderr,
      meaning: interpretExitCode(result.code),
      portalPath: portal,
    };

    return new vscode.LanguageModelToolResult([
      new vscode.LanguageModelTextPart(JSON.stringify(payload, null, 2)),
    ]);
  }

  async prepareInvocation(
    options: vscode.LanguageModelToolInvocationPrepareOptions<ProposeOverrideInput>,
    _token: vscode.CancellationToken,
  ): Promise<vscode.PreparedToolInvocation> {
    const dryRun = options.input?.dryRun ?? true;
    if (dryRun) {
      return {
        invocationMessage: 'Computing fix plan (dry run)…',
      };
    }
    return {
      invocationMessage: 'Applying overrides to package.json…',
      confirmationMessages: {
        title: 'Apply package.json overrides?',
        message: new vscode.MarkdownString(
          `This will **write to \`package.json\` and run \`npm install\`** in the portal workspace.\n\n` +
            `The changes will show up in git status afterwards — you can review and commit them yourself.\n\n` +
            `Only proceed if you've reviewed the dry-run plan above.`,
        ),
      },
    };
  }
}

function interpretExitCode(code: number): string {
  if (code === 0) return 'all vulnerabilities at threshold resolved';
  if (code === 1) return 'user aborted or unrecoverable error';
  if (code === 2) return 'partial fix — some vulns still need manual attention';
  return `unknown exit code: ${code}`;
}

function errResult(msg: string): vscode.LanguageModelToolResult {
  return new vscode.LanguageModelToolResult([
    new vscode.LanguageModelTextPart(JSON.stringify({ error: msg }, null, 2)),
  ]);
}
