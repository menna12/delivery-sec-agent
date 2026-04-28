import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import * as vscode from 'vscode';
import { log, logError } from './logger';

/**
 * Common Node.js binary locations on macOS / Linux. Prepended to PATH so that
 * spawn('node', ...) etc. resolves even when VS Code was launched from the
 * Dock or Spotlight (which inherit a minimal PATH that excludes /opt/homebrew
 * and the user's nvm install).
 */
const COMMON_BIN_DIRS = [
  '/opt/homebrew/bin',
  '/usr/local/bin',
  '/opt/homebrew/sbin',
  '/usr/local/sbin',
  '/usr/bin',
  '/bin',
  '/usr/sbin',
  '/sbin',
];

let cachedEnv: NodeJS.ProcessEnv | undefined;

/**
 * Returns a process.env-like object whose PATH includes every plausible
 * location for `node` / `npm` / `npx`:
 *
 *   1. The current process.env.PATH (whatever VS Code passed us)
 *   2. The user's interactive shell PATH (queried via `<shell> -ilc 'echo $PATH'`)
 *      — this picks up nvm, asdf, fnm, volta, mise, custom rc setups, etc.
 *   3. Common system bin directories (Homebrew, /usr/local, /usr/bin)
 *   4. nvm-managed node versions (if NVM_DIR is set)
 *
 * Result is cached process-wide because shell-spawn is slow (~50-200 ms).
 *
 * Why this is needed:
 *   When VS Code is launched from the Dock, its launchd plist gives it a
 *   minimal PATH like `/usr/bin:/bin:/usr/sbin:/sbin` that omits Homebrew and
 *   nvm. Any spawn('node', ...) then fails with `spawn node ENOENT`. This
 *   helper makes the agent work regardless of how VS Code was started.
 */
export function getEnhancedEnv(): NodeJS.ProcessEnv {
  if (cachedEnv) return cachedEnv;

  const dirs = new Set<string>();
  const addDir = (d: string | undefined) => {
    if (d && existsSync(d)) dirs.add(d);
  };

  for (const segment of (process.env.PATH ?? '').split(':')) addDir(segment);

  const shellPath = querySystemShellPath();
  if (shellPath) {
    for (const segment of shellPath.split(':')) addDir(segment);
  }

  for (const d of COMMON_BIN_DIRS) addDir(d);

  if (process.env.NVM_DIR) {
    try {
      const versionsDir = join(process.env.NVM_DIR, 'versions', 'node');
      if (existsSync(versionsDir)) {
        const versions = readdirSync(versionsDir).sort().reverse();
        for (const v of versions) addDir(join(versionsDir, v, 'bin'));
      }
    } catch {
      // ignore — best effort
    }
  }

  const augmentedPath = [...dirs].join(':');
  cachedEnv = { ...process.env, PATH: augmentedPath };

  log(`enhanced PATH (${dirs.size} dirs): ${augmentedPath.slice(0, 400)}${augmentedPath.length > 400 ? '…' : ''}`);

  return cachedEnv;
}

function querySystemShellPath(): string | null {
  const shell = vscode.env.shell || process.env.SHELL || '/bin/zsh';
  try {
    const result = spawnSync(shell, ['-ilc', 'echo $PATH'], {
      encoding: 'utf-8',
      timeout: 5000,
    });
    if (result.status === 0) {
      const lines = result.stdout.trim().split('\n');
      return lines[lines.length - 1].trim() || null;
    }
  } catch (err) {
    log(`querySystemShellPath failed: ${err instanceof Error ? err.message : err}`);
  }
  return null;
}

/**
 * Resolves the path to the portal (or any repo whose scripts/security/ folder
 * we should run the tools against). Priority order:
 *
 *   1. User setting `deliverySecAgent.portalPath` if it points at a valid repo
 *   2. The first workspace folder whose `scripts/security/audit.mjs` exists
 *   3. Fall back to the first workspace folder (tools will fail gracefully)
 */
export function resolvePortalPath(): string | undefined {
  const cfg = vscode.workspace.getConfiguration('deliverySecAgent');
  const explicit = cfg.get<string>('portalPath')?.trim();
  if (explicit && existsSync(join(explicit, 'scripts', 'security', 'audit.mjs'))) {
    return explicit;
  }

  const folders = vscode.workspace.workspaceFolders ?? [];
  for (const f of folders) {
    const p = f.uri.fsPath;
    if (existsSync(join(p, 'scripts', 'security', 'audit.mjs'))) {
      return p;
    }
  }

  return folders[0]?.uri.fsPath;
}

export interface RunScriptResult {
  code: number;
  stdout: string;
  stderr: string;
  elapsedMs: number;
}

/**
 * Runs one of the portal's security scripts (or any node script) in a child
 * process. Never throws — returns a structured result the agent can reason about.
 *
 * Matches the shell behaviour of `node <script> <args>` exactly so the output
 * format is identical to what the existing npm scripts produce.
 */
export function runScript(
  cwd: string,
  scriptRelativePath: string,
  args: string[] = [],
  options: { timeoutMs?: number; input?: string } = {},
): Promise<RunScriptResult> {
  return new Promise((resolve) => {
    const start = Date.now();
    const scriptPath = join(cwd, scriptRelativePath);

    if (!existsSync(scriptPath)) {
      resolve({
        code: -1,
        stdout: '',
        stderr: `Script not found at ${scriptPath}. Check the portalPath setting.`,
        elapsedMs: 0,
      });
      return;
    }

    const child = spawn('node', [scriptPath, ...args], {
      cwd,
      env: getEnhancedEnv(),
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => (stdout += d.toString()));
    child.stderr.on('data', (d) => (stderr += d.toString()));

    const timeout = setTimeout(() => {
      child.kill('SIGTERM');
      log(`Script ${scriptRelativePath} timed out after ${options.timeoutMs}ms`);
    }, options.timeoutMs ?? 120_000);

    child.on('error', (err) => {
      clearTimeout(timeout);
      logError('runScript spawn', err);
      resolve({
        code: -1,
        stdout,
        stderr: stderr + (err instanceof Error ? err.message : String(err)),
        elapsedMs: Date.now() - start,
      });
    });

    child.on('close', (code) => {
      clearTimeout(timeout);
      resolve({
        code: code ?? 0,
        stdout,
        stderr,
        elapsedMs: Date.now() - start,
      });
    });

    if (options.input) {
      child.stdin.write(options.input);
      child.stdin.end();
    }
  });
}

export async function runNpm(cwd: string, args: string[]): Promise<RunScriptResult> {
  return new Promise((resolve) => {
    const start = Date.now();
    const child = spawn('npm', args, { cwd, env: getEnhancedEnv() });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => (stdout += d.toString()));
    child.stderr.on('data', (d) => (stderr += d.toString()));
    child.on('error', (err) =>
      resolve({
        code: -1,
        stdout,
        stderr: stderr + (err instanceof Error ? err.message : String(err)),
        elapsedMs: Date.now() - start,
      }),
    );
    child.on('close', (code) =>
      resolve({
        code: code ?? 0,
        stdout,
        stderr,
        elapsedMs: Date.now() - start,
      }),
    );
  });
}
