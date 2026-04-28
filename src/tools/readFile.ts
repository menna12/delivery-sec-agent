import * as vscode from 'vscode';
import { readFile, stat } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { isAbsolute, resolve as pathResolve } from 'node:path';
import { resolvePortalPath } from '../util/scripts';
import { log } from '../util/logger';

interface ReadFileInput {
  path: string;
}

const MAX_BYTES = 200 * 1024;
const ALLOWED_EXTENSIONS = new Set([
  '.ts', '.tsx', '.js', '.jsx', '.html', '.scss', '.css', '.json',
  '.md', '.mjs', '.cjs', '.svg', '.txt', '.yml', '.yaml',
]);

/**
 * Reads a project file by path. Used by /test to load the failing spec + the
 * component-under-test, by /explain to read changelogs, etc.
 *
 * Safety:
 *   - Capped at 200 KB (prevents the LLM choking on huge generated files).
 *   - Extension allowlist (no binaries, no .env, no .key, etc.).
 *   - Path is normalised through the portal root if relative.
 *
 * Note this is intentionally *narrower* than VS Code's general file API —
 * this tool is only for reading source files relevant to triage.
 */
export class ReadFileTool implements vscode.LanguageModelTool<ReadFileInput> {
  async invoke(
    options: vscode.LanguageModelToolInvocationOptions<ReadFileInput>,
    token: vscode.CancellationToken,
  ): Promise<vscode.LanguageModelToolResult> {
    void token;
    const raw = options.input?.path?.trim();
    if (!raw) {
      return errResult('Missing required input: path.');
    }

    const portal = resolvePortalPath();
    const absPath = isAbsolute(raw) ? raw : pathResolve(portal ?? process.cwd(), raw);

    if (!existsSync(absPath)) {
      return errResult(`File not found: ${absPath}`);
    }

    const ext = absPath.slice(absPath.lastIndexOf('.')).toLowerCase();
    if (!ALLOWED_EXTENSIONS.has(ext)) {
      return errResult(
        `File extension '${ext}' is not in the allowlist. ` +
          `Only source / config files are readable: ${[...ALLOWED_EXTENSIONS].join(', ')}`,
      );
    }

    log(`readFile: ${absPath}`);

    try {
      const fileStat = await stat(absPath);
      if (fileStat.size > MAX_BYTES) {
        const partial = await readFile(absPath, 'utf-8');
        return new vscode.LanguageModelToolResult([
          new vscode.LanguageModelTextPart(
            JSON.stringify(
              {
                path: absPath,
                size: fileStat.size,
                truncated: true,
                content: `${partial.slice(0, MAX_BYTES)}\n\n… [truncated at ${MAX_BYTES} bytes; ${fileStat.size - MAX_BYTES} more bytes in file]`,
              },
              null,
              2,
            ),
          ),
        ]);
      }

      const content = await readFile(absPath, 'utf-8');
      return new vscode.LanguageModelToolResult([
        new vscode.LanguageModelTextPart(
          JSON.stringify({ path: absPath, size: fileStat.size, content }, null, 2),
        ),
      ]);
    } catch (err) {
      return errResult(`readFile failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  async prepareInvocation(
    options: vscode.LanguageModelToolInvocationPrepareOptions<ReadFileInput>,
    _token: vscode.CancellationToken,
  ): Promise<vscode.PreparedToolInvocation> {
    return {
      invocationMessage: `Reading ${options.input?.path}…`,
    };
  }
}

function errResult(msg: string): vscode.LanguageModelToolResult {
  return new vscode.LanguageModelToolResult([
    new vscode.LanguageModelTextPart(JSON.stringify({ error: msg }, null, 2)),
  ]);
}
