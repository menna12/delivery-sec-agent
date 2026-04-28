import * as vscode from 'vscode';
import { resolvePortalPath, runScript, getEnhancedEnv } from '../util/scripts';
import { spawn } from 'node:child_process';
import { log } from '../util/logger';

interface RunEslintInput {
  fix?: boolean;
  dryRun?: boolean;
}

const MAX_FINDINGS_RETURNED = 200;
const TIMEOUT_MS = 480_000;
const ESLINT_CACHE_LOCATION = '.eslintcache.delivery-sec';

type EslintMode = 'check' | 'preview' | 'apply';

/**
 * Runs ESLint over the portal source tree using the project's own eslint
 * config. Three modes:
 *
 *   check (fix=false, default): runs `npx eslint . --format=json`.
 *                                Returns structured findings, never mutates.
 *   preview (fix=true, dryRun=true): runs `--fix-dry-run --format=json`.
 *                                    Returns the SAME structured output but
 *                                    each message includes `output` (post-fix
 *                                    text) so the user can preview the change.
 *   apply (fix=true, dryRun=false): runs with --fix. Mutates files.
 *                                   Confirmed via prepareInvocation.
 */
export class RunEslintTool implements vscode.LanguageModelTool<RunEslintInput> {
  async invoke(
    options: vscode.LanguageModelToolInvocationOptions<RunEslintInput>,
    token: vscode.CancellationToken,
  ): Promise<vscode.LanguageModelToolResult> {
    void token;
    const fix = options.input?.fix ?? false;
    const dryRun = options.input?.dryRun ?? true;
    const portal = resolvePortalPath();

    if (!portal) {
      return errResult('No portal workspace found. Set deliverySecAgent.portalPath.');
    }

    const mode: EslintMode = !fix ? 'check' : dryRun ? 'preview' : 'apply';
    log(`runEslint: mode=${mode}, cwd=${portal}`);

    if (mode === 'apply') {
      const result = await runScript(portal, 'node_modules/.bin/eslint', [
        '.',
        '--ext',
        '.ts,.js,.html',
        '--fix',
        '--cache',
        `--cache-location=${ESLINT_CACHE_LOCATION}`,
      ], { timeoutMs: TIMEOUT_MS });

      const remaining = await runEslintJson(portal, false);

      return new vscode.LanguageModelToolResult([
        new vscode.LanguageModelTextPart(
          JSON.stringify({
            mode: 'apply',
            exitCode: result.code,
            elapsedMs: result.elapsedMs,
            stdout: truncate(result.stdout, 4000),
            stderr: truncate(result.stderr, 2000),
            meaning: result.code === 0 ? 'all fixable issues resolved' : 'some issues remain',
            remainingAfterFix: (remaining as { summary?: unknown }).summary ?? null,
          }, null, 2),
        ),
      ]);
    }

    const result = await runEslintJson(portal, mode === 'preview');
    return new vscode.LanguageModelToolResult([
      new vscode.LanguageModelTextPart(JSON.stringify(result, null, 2)),
    ]);
  }

  async prepareInvocation(
    options: vscode.LanguageModelToolInvocationPrepareOptions<RunEslintInput>,
    _token: vscode.CancellationToken,
  ): Promise<vscode.PreparedToolInvocation> {
    const fix = options.input?.fix ?? false;
    const dryRun = options.input?.dryRun ?? true;
    const mode: EslintMode = !fix ? 'check' : dryRun ? 'preview' : 'apply';

    if (mode === 'check') {
      return {
        invocationMessage:
          'Running ESLint check (first run: 2-4 min on a fresh portal; subsequent runs: 10-30 s thanks to --cache)…',
      };
    }
    if (mode === 'preview') {
      return {
        invocationMessage:
          'Previewing ESLint --fix, no writes (first run: 2-4 min; cached afterwards)…',
      };
    }

    return {
      invocationMessage:
        'Running ESLint with --fix (mutates files; first run 2-4 min, cached afterwards)…',
      confirmationMessages: {
        title: 'Auto-fix ESLint issues?',
        message: new vscode.MarkdownString(
          `This will run **ESLint with --fix** in the portal workspace, which **modifies source files** on disk.\n\n` +
            `Auto-fixable rules (formatting, simple style, import order, etc.) get corrected automatically. Manual-only rules are reported but not changed.\n\n` +
            `Review the diff in git afterwards before committing.`,
        ),
      },
    };
  }
}

interface EslintMessage {
  ruleId?: string | null;
  severity?: number;
  message?: string;
  line?: number;
  column?: number;
  fix?: unknown;
}

interface EslintFile {
  filePath?: string;
  messages?: EslintMessage[];
  errorCount?: number;
  warningCount?: number;
  fixableErrorCount?: number;
  fixableWarningCount?: number;
  output?: string;
}

async function runEslintJson(cwd: string, dryRunFix = false): Promise<unknown> {
  return new Promise((resolve) => {
    const start = Date.now();
    const args = [
      'eslint',
      '.',
      '--ext',
      '.ts,.js,.html',
      '--format=json',
      '--cache',
      `--cache-location=${ESLINT_CACHE_LOCATION}`,
    ];
    if (dryRunFix) args.push('--fix-dry-run');
    const child = spawn('npx', args, { cwd, env: getEnhancedEnv() });

    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => (stdout += d.toString()));
    child.stderr.on('data', (d) => (stderr += d.toString()));

    const timeout = setTimeout(() => {
      child.kill('SIGTERM');
    }, TIMEOUT_MS);

    child.on('close', (code) => {
      clearTimeout(timeout);
      const elapsedMs = Date.now() - start;

      let parsed: EslintFile[] = [];
      try {
        parsed = JSON.parse(stdout) as EslintFile[];
      } catch (err) {
        resolve({
          mode: 'check',
          exitCode: code,
          elapsedMs,
          parseError: err instanceof Error ? err.message : String(err),
          stdoutHead: stdout.slice(0, 2000),
          stderr: stderr.slice(0, 2000),
        });
        return;
      }

      const allFindings: Array<{
        file: string;
        line: number;
        column: number;
        ruleId: string;
        severity: 'error' | 'warning';
        message: string;
        fixable: boolean;
      }> = [];

      let totalErrors = 0;
      let totalWarnings = 0;
      let totalFixableErrors = 0;
      let totalFixableWarnings = 0;
      const filesThatWouldChange: string[] = [];

      for (const f of parsed) {
        totalErrors += f.errorCount ?? 0;
        totalWarnings += f.warningCount ?? 0;
        totalFixableErrors += f.fixableErrorCount ?? 0;
        totalFixableWarnings += f.fixableWarningCount ?? 0;

        if (dryRunFix && f.output && f.filePath) {
          filesThatWouldChange.push(f.filePath.replace(cwd + '/', ''));
        }

        for (const m of f.messages ?? []) {
          if (allFindings.length >= MAX_FINDINGS_RETURNED) break;
          allFindings.push({
            file: f.filePath?.replace(cwd + '/', '') ?? '?',
            line: m.line ?? 0,
            column: m.column ?? 0,
            ruleId: m.ruleId ?? '(parser)',
            severity: m.severity === 2 ? 'error' : 'warning',
            message: (m.message ?? '').slice(0, 400),
            fixable: m.fix != null,
          });
        }
        if (allFindings.length >= MAX_FINDINGS_RETURNED) break;
      }

      resolve({
        mode: dryRunFix ? 'preview' : 'check',
        exitCode: code,
        elapsedMs,
        summary: {
          filesScanned: parsed.length,
          totalErrors,
          totalWarnings,
          totalFixableErrors,
          totalFixableWarnings,
          filesThatWouldChange: dryRunFix ? filesThatWouldChange.length : null,
        },
        findings: allFindings,
        filesThatWouldChange: dryRunFix ? filesThatWouldChange.slice(0, 100) : undefined,
        truncated: allFindings.length >= MAX_FINDINGS_RETURNED,
      });
    });
  });
}

function truncate(s: string, n: number): string {
  return s.length <= n ? s : `${s.slice(0, n)}\n… [truncated, ${s.length - n} more chars]`;
}

function errResult(msg: string): vscode.LanguageModelToolResult {
  return new vscode.LanguageModelToolResult([
    new vscode.LanguageModelTextPart(JSON.stringify({ error: msg }, null, 2)),
  ]);
}
