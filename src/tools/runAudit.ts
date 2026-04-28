import * as vscode from 'vscode';
import { resolvePortalPath, runScript } from '../util/scripts';
import { log } from '../util/logger';

interface RunAuditInput {
  level?: 'low' | 'moderate' | 'high' | 'critical';
}

/**
 * Wraps the portal's `scripts/security/audit.mjs` with `--json` so the LLM
 * receives structured data instead of human-formatted console text. The
 * underlying script is the SAME one that Jenkins mirrors — so any finding
 * this tool reports would also fail Jenkins.
 */
export class RunAuditTool implements vscode.LanguageModelTool<RunAuditInput> {
  async invoke(
    options: vscode.LanguageModelToolInvocationOptions<RunAuditInput>,
    token: vscode.CancellationToken,
  ): Promise<vscode.LanguageModelToolResult> {
    void token;
    const level = options.input?.level ?? 'high';
    const portal = resolvePortalPath();

    if (!portal) {
      return errResult(
        'No portal workspace found. Open the EUUM portal folder in VS Code, or set deliverySecAgent.portalPath in settings.',
      );
    }

    log(`runAudit: level=${level}, cwd=${portal}`);

    const result = await runScript(
      portal,
      'scripts/security/audit.mjs',
      ['--json', `--level=${level}`],
      { timeoutMs: 90_000 },
    );

    if (result.code < 0) {
      return errResult(`runAudit failed to spawn: ${result.stderr}`);
    }

    let auditJson: unknown;
    try {
      auditJson = JSON.parse(result.stdout);
    } catch (err) {
      return errResult(
        `Could not parse audit JSON. stderr was:\n${result.stderr}\nstdout head:\n${result.stdout.slice(0, 500)}`,
      );
    }

    const payload = {
      gateLevel: level,
      exitCode: result.code,
      summary: (auditJson as { metadata?: { vulnerabilities?: Record<string, number> } })
        ?.metadata?.vulnerabilities ?? null,
      vulnerabilities: (auditJson as { vulnerabilities?: Record<string, unknown> })
        ?.vulnerabilities ?? {},
      elapsedMs: result.elapsedMs,
      portalPath: portal,
    };

    return new vscode.LanguageModelToolResult([
      new vscode.LanguageModelTextPart(JSON.stringify(payload, null, 2)),
    ]);
  }

  async prepareInvocation(
    _options: vscode.LanguageModelToolInvocationPrepareOptions<RunAuditInput>,
    _token: vscode.CancellationToken,
  ): Promise<vscode.PreparedToolInvocation> {
    return {
      invocationMessage: 'Running `npm audit` against the portal…',
    };
  }
}

function errResult(msg: string): vscode.LanguageModelToolResult {
  return new vscode.LanguageModelToolResult([
    new vscode.LanguageModelTextPart(JSON.stringify({ error: msg }, null, 2)),
  ]);
}
