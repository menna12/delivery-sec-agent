import * as vscode from 'vscode';
import { spawn } from 'node:child_process';
import { resolvePortalPath, getEnhancedEnv } from '../util/scripts';
import { log } from '../util/logger';

interface RunTestsInput {
  // intentionally empty for now — could add specPath in Phase 3.1
}

const TIMEOUT_MS = 600_000;
const MAX_FAILURES_RETURNED = 30;

/**
 * Runs `npm run ntest` — Angular's `ng test --no-watch
 * --browsers ChromeHeadlessNoSandbox`. This is the same suite Jenkins runs.
 *
 * Output is plain text from Karma + Jasmine. We parse out FAILED specs and
 * their associated stack traces with a focused regex so the LLM gets
 * structured findings instead of a 50-page log.
 *
 * Slow tool: 3-6 minutes for the full EUUM portal suite. Timeout set to 10
 * minutes to be safe.
 */
export class RunTestsTool implements vscode.LanguageModelTool<RunTestsInput> {
  async invoke(
    _options: vscode.LanguageModelToolInvocationOptions<RunTestsInput>,
    token: vscode.CancellationToken,
  ): Promise<vscode.LanguageModelToolResult> {
    void token;
    const portal = resolvePortalPath();
    if (!portal) {
      return errResult('No portal workspace found. Set deliverySecAgent.portalPath.');
    }

    log(`runTests: starting npm run ntest in ${portal}`);

    const result = await runNgTest(portal);
    return new vscode.LanguageModelToolResult([
      new vscode.LanguageModelTextPart(JSON.stringify(result, null, 2)),
    ]);
  }

  async prepareInvocation(
    _options: vscode.LanguageModelToolInvocationPrepareOptions<RunTestsInput>,
    _token: vscode.CancellationToken,
  ): Promise<vscode.PreparedToolInvocation> {
    return {
      invocationMessage:
        'Running unit tests (Karma + headless Chrome). Expect 3-6 min — no cache available; tests must run end-to-end. Grab a coffee.',
    };
  }
}

interface TestFailure {
  spec: string;
  message: string;
  location?: string;
}

async function runNgTest(cwd: string): Promise<unknown> {
  return new Promise((resolve) => {
    const start = Date.now();
    const child = spawn('npm', ['run', 'ntest'], { cwd, env: getEnhancedEnv() });

    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => (stdout += d.toString()));
    child.stderr.on('data', (d) => (stderr += d.toString()));

    const timeout = setTimeout(() => child.kill('SIGTERM'), TIMEOUT_MS);

    child.on('close', (code) => {
      clearTimeout(timeout);
      const combined = `${stdout}\n${stderr}`;

      const failures = parseKarmaFailures(combined);
      const summary = parseKarmaSummary(combined);

      resolve({
        exitCode: code,
        elapsedMs: Date.now() - start,
        summary,
        failureCount: failures.length,
        failures: failures.slice(0, MAX_FAILURES_RETURNED),
        truncated: failures.length > MAX_FAILURES_RETURNED,
        outputTail: combined.slice(-3000),
      });
    });
  });
}

/**
 * Karma + Jasmine prints failures in a fairly stable shape, e.g.:
 *
 *   HeadlessChrome 120.0.0 (Mac OS 10.15.7) MyComponent should do X FAILED
 *           Error: Expected 'foo' to be 'bar'.
 *               at <Jasmine>
 *               at UserContext.<anonymous> (src/app/my.component.spec.ts:42:16)
 *
 * We capture the spec path/line, the spec name, and the first 1-3 lines of
 * the message. We deliberately drop the long stack trail because it's mostly
 * noise from Jasmine internals.
 */
function parseKarmaFailures(text: string): TestFailure[] {
  const out: TestFailure[] = [];
  const lines = text.split('\n');

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const failedMatch = line.match(/^.*?\)\s+(.+?)\s+FAILED\s*$/);
    if (!failedMatch) continue;

    const spec = failedMatch[1].trim();

    let message = '';
    for (let j = i + 1; j < Math.min(i + 8, lines.length); j++) {
      const next = lines[j].trim();
      if (!next) continue;
      if (next.startsWith('at ')) break;
      if (next.match(/^.*?\)\s+.+\s+(FAILED|PASSED|SKIPPED)\s*$/)) break;
      if (message.length < 500) {
        message += (message ? ' ' : '') + next;
      } else {
        break;
      }
    }

    let location: string | undefined;
    for (let j = i + 1; j < Math.min(i + 30, lines.length); j++) {
      const m = lines[j].match(/at\s+\S+\s+\(([^)]+\.spec\.ts:\d+:\d+)\)/);
      if (m) {
        location = m[1];
        break;
      }
    }

    out.push({ spec, message, location });
  }

  return out;
}

function parseKarmaSummary(text: string): unknown {
  const m = text.match(/Executed\s+(\d+)\s+of\s+(\d+).*?\((\d+)\s+FAILED\)/i);
  if (m) {
    return {
      executed: parseInt(m[1], 10),
      total: parseInt(m[2], 10),
      failed: parseInt(m[3], 10),
    };
  }
  const passed = text.match(/Executed\s+(\d+)\s+of\s+(\d+)\s+SUCCESS/i);
  if (passed) {
    return {
      executed: parseInt(passed[1], 10),
      total: parseInt(passed[2], 10),
      failed: 0,
    };
  }
  return null;
}

function errResult(msg: string): vscode.LanguageModelToolResult {
  return new vscode.LanguageModelToolResult([
    new vscode.LanguageModelTextPart(JSON.stringify({ error: msg }, null, 2)),
  ]);
}
