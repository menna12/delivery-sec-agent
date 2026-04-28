import * as vscode from 'vscode';
import { spawn } from 'node:child_process';
import { resolvePortalPath, getEnhancedEnv } from '../util/scripts';
import { log } from '../util/logger';

interface RunPrettierInput {
  write?: boolean;
}

const TIMEOUT_MS = 240_000;
const PRETTIER_GLOBS = ['**/*.{ts,js,scss,css,html,md,json}'];
const PRETTIER_CACHE_LOCATION = '.prettiercache.delivery-sec';

/**
 * Runs Prettier in --check mode (read-only) by default, or --write to actually
 * apply formatting. Output is parsed line-by-line: prettier prints the relative
 * paths of mis-formatted files, one per line, on stderr in --check mode.
 *
 * write=true requires user confirmation via prepareInvocation, since it mutates
 * source files on disk.
 */
export class RunPrettierTool implements vscode.LanguageModelTool<RunPrettierInput> {
  async invoke(
    options: vscode.LanguageModelToolInvocationOptions<RunPrettierInput>,
    token: vscode.CancellationToken,
  ): Promise<vscode.LanguageModelToolResult> {
    void token;
    const write = options.input?.write ?? false;
    const portal = resolvePortalPath();

    if (!portal) {
      return errResult('No portal workspace found. Set deliverySecAgent.portalPath.');
    }

    log(`runPrettier: write=${write}, cwd=${portal}`);

    const result = await runPrettier(portal, write);
    return new vscode.LanguageModelToolResult([
      new vscode.LanguageModelTextPart(JSON.stringify(result, null, 2)),
    ]);
  }

  async prepareInvocation(
    options: vscode.LanguageModelToolInvocationPrepareOptions<RunPrettierInput>,
    _token: vscode.CancellationToken,
  ): Promise<vscode.PreparedToolInvocation> {
    const write = options.input?.write ?? false;
    if (!write) {
      return {
        invocationMessage:
          'Running Prettier check (first run: 30-90 s; cached after)…',
      };
    }
    return {
      invocationMessage:
        'Running Prettier --write, mutates files (first run: 30-90 s; cached after)…',
      confirmationMessages: {
        title: 'Auto-format with Prettier?',
        message: new vscode.MarkdownString(
          `This will run **Prettier --write** across the portal source tree, which **modifies source files** on disk to match the project's formatting rules.\n\n` +
            `Pure formatting changes only — no logic changes. Review with \`git diff\` afterwards.`,
        ),
      },
    };
  }
}

async function runPrettier(cwd: string, write: boolean): Promise<unknown> {
  return new Promise((resolve) => {
    const start = Date.now();
    const args = [
      'prettier',
      write ? '--write' : '--check',
      '--cache',
      `--cache-location=${PRETTIER_CACHE_LOCATION}`,
      '--cache-strategy=metadata',
      ...PRETTIER_GLOBS,
    ];
    const child = spawn('npx', args, { cwd, env: getEnhancedEnv() });

    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => (stdout += d.toString()));
    child.stderr.on('data', (d) => (stderr += d.toString()));

    const timeout = setTimeout(() => child.kill('SIGTERM'), TIMEOUT_MS);

    child.on('close', (code) => {
      clearTimeout(timeout);

      const combined = `${stdout}\n${stderr}`;
      const misformattedFiles = extractMisformattedFiles(combined);

      resolve({
        mode: write ? 'write' : 'check',
        exitCode: code,
        elapsedMs: Date.now() - start,
        misformattedCount: misformattedFiles.length,
        misformattedFiles: misformattedFiles.slice(0, 100),
        truncated: misformattedFiles.length > 100,
        meaning:
          code === 0
            ? write
              ? 'all files formatted successfully'
              : 'all files already pass prettier check'
            : write
              ? 'wrote some files but encountered errors (see stderr)'
              : `${misformattedFiles.length} file(s) need formatting`,
      });
    });
  });
}

/**
 * Prettier prints lines like "[warn] src/app/foo.ts" or just "src/app/foo.ts"
 * in --check mode for files that don't match the formatting. We extract these
 * conservatively to avoid false positives.
 */
function extractMisformattedFiles(text: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();

  for (const rawLine of text.split('\n')) {
    const line = rawLine.trim();
    if (!line) continue;
    if (line.startsWith('Checking formatting')) continue;
    if (line.startsWith('All matched files use Prettier')) continue;
    if (line.startsWith('Code style issues')) continue;
    if (line.startsWith('[error]')) continue;
    if (line.startsWith('[warn]')) {
      const path = line.replace(/^\[warn\]\s*/, '').trim();
      if (path && !seen.has(path)) {
        seen.add(path);
        out.push(path);
      }
      continue;
    }
    if (/\.(ts|js|scss|css|html|md|json)$/.test(line) && !line.includes(' ')) {
      if (!seen.has(line)) {
        seen.add(line);
        out.push(line);
      }
    }
  }

  return out;
}

function errResult(msg: string): vscode.LanguageModelToolResult {
  return new vscode.LanguageModelToolResult([
    new vscode.LanguageModelTextPart(JSON.stringify({ error: msg }, null, 2)),
  ]);
}
