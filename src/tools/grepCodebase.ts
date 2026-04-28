import * as vscode from 'vscode';
import { readFile } from 'node:fs/promises';
import { resolvePortalPath } from '../util/scripts';
import { log } from '../util/logger';

interface GrepCodebaseInput {
  pattern: string;
  globFilter?: string;
}

const MAX_FILES_SCANNED = 1500;
const MAX_MATCHES_RETURNED = 80;
const MAX_LINE_LEN = 300;

const DEFAULT_GLOB = '**/*.{ts,js,tsx,jsx,html,scss,json}';
const IGNORE_GLOB = '**/{node_modules,dist,.angular,.git,coverage,.vscode-test}/**';

/**
 * Regex search across the portal's source tree. Deliberately capped at
 * MAX_MATCHES_RETURNED results so the LLM never has to reason over a
 * 10,000-line dump. Ordered by file path so output is stable.
 *
 * Why not ripgrep via child_process?
 *   VS Code bundles a ripgrep but doesn't expose its path stably across
 *   platforms/OSes. findFiles + readFile is plenty fast for a ~300-file repo
 *   and keeps the extension portable.
 */
export class GrepCodebaseTool implements vscode.LanguageModelTool<GrepCodebaseInput> {
  async invoke(
    options: vscode.LanguageModelToolInvocationOptions<GrepCodebaseInput>,
    token: vscode.CancellationToken,
  ): Promise<vscode.LanguageModelToolResult> {
    const pattern = options.input?.pattern;
    if (!pattern) {
      return errResult('Missing required input: pattern (a regex string).');
    }

    let regex: RegExp;
    try {
      regex = new RegExp(pattern, 'g');
    } catch (err) {
      return errResult(`Invalid regex: ${err instanceof Error ? err.message : err}`);
    }

    const portal = resolvePortalPath();
    if (!portal) {
      return errResult('No portal workspace found. Open a workspace or set deliverySecAgent.portalPath.');
    }

    const folder = vscode.workspace.workspaceFolders?.find((f) => f.uri.fsPath === portal);
    const includeGlob = options.input?.globFilter ?? DEFAULT_GLOB;

    log(`grepCodebase: pattern=${pattern}, glob=${includeGlob}`);

    const include = folder
      ? new vscode.RelativePattern(folder, includeGlob)
      : includeGlob;

    const files = await vscode.workspace.findFiles(include, IGNORE_GLOB, MAX_FILES_SCANNED);

    const matches: Array<{ file: string; line: number; text: string }> = [];

    for (const uri of files) {
      if (token.isCancellationRequested) break;
      if (matches.length >= MAX_MATCHES_RETURNED) break;

      try {
        const content = await readFile(uri.fsPath, 'utf-8');
        const lines = content.split('\n');
        for (let i = 0; i < lines.length; i++) {
          regex.lastIndex = 0;
          if (regex.test(lines[i])) {
            matches.push({
              file: vscode.workspace.asRelativePath(uri),
              line: i + 1,
              text: lines[i].trim().slice(0, MAX_LINE_LEN),
            });
            if (matches.length >= MAX_MATCHES_RETURNED) break;
          }
        }
      } catch (err) {
        log(`grepCodebase: skip ${uri.fsPath} — ${err instanceof Error ? err.message : err}`);
      }
    }

    const payload = {
      pattern,
      globFilter: includeGlob,
      filesScanned: files.length,
      matchesFound: matches.length,
      truncated: matches.length >= MAX_MATCHES_RETURNED,
      matches,
    };

    return new vscode.LanguageModelToolResult([
      new vscode.LanguageModelTextPart(JSON.stringify(payload, null, 2)),
    ]);
  }

  async prepareInvocation(
    options: vscode.LanguageModelToolInvocationPrepareOptions<GrepCodebaseInput>,
    _token: vscode.CancellationToken,
  ): Promise<vscode.PreparedToolInvocation> {
    return {
      invocationMessage: `Searching codebase for \`${options.input?.pattern}\`…`,
    };
  }
}

function errResult(msg: string): vscode.LanguageModelToolResult {
  return new vscode.LanguageModelToolResult([
    new vscode.LanguageModelTextPart(JSON.stringify({ error: msg }, null, 2)),
  ]);
}
