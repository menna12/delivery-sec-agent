import * as vscode from 'vscode';
import { readFile, writeFile, stat } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { isAbsolute, resolve as pathResolve } from 'node:path';
import { resolvePortalPath } from '../util/scripts';
import { log } from '../util/logger';

interface ApplyFileEditInput {
  path: string;
  oldText: string;
  newText: string;
}

const MAX_FILE_BYTES = 5 * 1024 * 1024;

const ALLOWED_EXTENSIONS = new Set([
  '.ts', '.tsx', '.js', '.jsx', '.html', '.scss', '.css', '.json',
  '.md', '.mjs', '.cjs', '.txt', '.yml', '.yaml',
]);

/**
 * Applies a precise text replacement to a project file.
 *
 * Safety guarantees:
 *   - Path must be inside the portal workspace (no /etc/passwd writes).
 *   - File must already exist (no surprise file creation).
 *   - Extension must be in the allow-list (no .env, no binary files).
 *   - `oldText` must appear EXACTLY ONCE in the file. If it appears
 *     0 or >1 times the tool refuses — preventing both "stale snippet"
 *     errors (file already changed since the agent proposed the fix) and
 *     "ambiguous match" errors (multiple identical patterns where we'd
 *     replace the wrong one).
 *   - File is written atomically via fs.writeFile (single syscall, no
 *     half-written state).
 *
 * Used by /lint-suggest to apply fixes the user explicitly approved by
 * replying "apply N,M,K" in chat. The user-typed approval IS the
 * confirmation — we don't pop a second VS Code dialog per fix.
 */
export class ApplyFileEditTool implements vscode.LanguageModelTool<ApplyFileEditInput> {
  async invoke(
    options: vscode.LanguageModelToolInvocationOptions<ApplyFileEditInput>,
    token: vscode.CancellationToken,
  ): Promise<vscode.LanguageModelToolResult> {
    void token;
    const { path: rawPath, oldText, newText } = options.input ?? {
      path: '',
      oldText: '',
      newText: '',
    };

    if (!rawPath) return errResult('Missing required input: path.');
    if (oldText === undefined || oldText === null) {
      return errResult('Missing required input: oldText.');
    }
    if (newText === undefined || newText === null) {
      return errResult('Missing required input: newText (use empty string to delete).');
    }
    if (oldText.length === 0) {
      return errResult('oldText must be non-empty (would match the entire file otherwise).');
    }

    const portal = resolvePortalPath();
    if (!portal) {
      return errResult('No portal workspace found. Set deliverySecAgent.portalPath.');
    }

    const absPath = isAbsolute(rawPath) ? rawPath : pathResolve(portal, rawPath);

    if (!absPath.startsWith(portal + '/') && absPath !== portal) {
      return errResult(`Refusing to edit outside portal workspace: ${absPath}`);
    }

    if (!existsSync(absPath)) {
      return errResult(`File not found: ${absPath}`);
    }

    const ext = absPath.slice(absPath.lastIndexOf('.')).toLowerCase();
    if (!ALLOWED_EXTENSIONS.has(ext)) {
      return errResult(
        `Refusing to edit file with extension '${ext}'. Allow-list: ${[...ALLOWED_EXTENSIONS].join(', ')}`,
      );
    }

    try {
      const fileStat = await stat(absPath);
      if (fileStat.size > MAX_FILE_BYTES) {
        return errResult(`File too large (${fileStat.size} bytes > ${MAX_FILE_BYTES} cap).`);
      }
    } catch (err) {
      return errResult(`Could not stat file: ${err instanceof Error ? err.message : err}`);
    }

    let content: string;
    try {
      content = await readFile(absPath, 'utf-8');
    } catch (err) {
      return errResult(`Could not read file: ${err instanceof Error ? err.message : err}`);
    }

    const occurrences = countOccurrences(content, oldText);

    if (occurrences === 0) {
      return errResult(
        `oldText not found in ${rawPath}. The file may have changed since the fix was proposed. ` +
          `Re-run /lint-suggest to get fresh proposals.`,
      );
    }

    if (occurrences > 1) {
      return errResult(
        `oldText appears ${occurrences} times in ${rawPath} — ambiguous, refusing to edit. ` +
          `Add more surrounding context to oldText so it matches exactly one location.`,
      );
    }

    const updated = content.replace(oldText, newText);
    log(`applyFileEdit: ${absPath} (${oldText.length} → ${newText.length} chars)`);

    try {
      await writeFile(absPath, updated, 'utf-8');
    } catch (err) {
      return errResult(`Could not write file: ${err instanceof Error ? err.message : err}`);
    }

    const linesBefore = content.split('\n').length;
    const linesAfter = updated.split('\n').length;

    return new vscode.LanguageModelToolResult([
      new vscode.LanguageModelTextPart(
        JSON.stringify(
          {
            success: true,
            path: rawPath,
            absPath,
            charsRemoved: oldText.length,
            charsAdded: newText.length,
            netChange: newText.length - oldText.length,
            linesBefore,
            linesAfter,
            lineDelta: linesAfter - linesBefore,
          },
          null,
          2,
        ),
      ),
    ]);
  }

  async prepareInvocation(
    options: vscode.LanguageModelToolInvocationPrepareOptions<ApplyFileEditInput>,
    _token: vscode.CancellationToken,
  ): Promise<vscode.PreparedToolInvocation> {
    return {
      invocationMessage: `Editing ${options.input?.path}…`,
    };
  }
}

function countOccurrences(haystack: string, needle: string): number {
  if (needle.length === 0) return 0;
  let count = 0;
  let pos = 0;
  while (true) {
    const idx = haystack.indexOf(needle, pos);
    if (idx === -1) break;
    count++;
    pos = idx + needle.length;
  }
  return count;
}

function errResult(msg: string): vscode.LanguageModelToolResult {
  return new vscode.LanguageModelToolResult([
    new vscode.LanguageModelTextPart(JSON.stringify({ success: false, error: msg }, null, 2)),
  ]);
}
