import * as vscode from 'vscode';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { resolve as pathResolve } from 'node:path';
import { resolvePortalPath, runScript } from '../util/scripts';
import { log } from '../util/logger';

interface ParseJenkinsInput {
  path: string;
}

/**
 * Wraps the portal's `scripts/security/parse-jenkins-report.mjs` so the agent
 * can ingest a Jenkins ZIP / folder / audit-report.json and get back the
 * same structured advice a developer would get from running the script
 * directly.
 *
 * We expand ~ and relative paths since users often paste "~/Downloads/..." or
 * drag-and-drop produces relative URIs.
 */
export class ParseJenkinsReportTool implements vscode.LanguageModelTool<ParseJenkinsInput> {
  async invoke(
    options: vscode.LanguageModelToolInvocationOptions<ParseJenkinsInput>,
    token: vscode.CancellationToken,
  ): Promise<vscode.LanguageModelToolResult> {
    void token;
    const raw = options.input?.path?.trim();
    if (!raw) {
      return errResult('Missing required input: path (absolute path to the Jenkins report ZIP, folder, or JSON).');
    }

    const absPath = expandPath(raw);
    if (!existsSync(absPath)) {
      return errResult(`Path not found: ${absPath}. Drop the file into ~/Downloads and try again with the absolute path.`);
    }

    const portal = resolvePortalPath();
    if (!portal) {
      return errResult('No portal workspace found. Set deliverySecAgent.portalPath.');
    }

    log(`parseJenkinsReport: path=${absPath}, cwd=${portal}`);

    const result = await runScript(portal, 'scripts/security/parse-jenkins-report.mjs', [absPath], {
      timeoutMs: 60_000,
    });

    const payload = {
      reportPath: absPath,
      exitCode: result.code,
      elapsedMs: result.elapsedMs,
      stdout: result.stdout,
      stderr: result.stderr,
      portalPath: portal,
    };

    return new vscode.LanguageModelToolResult([
      new vscode.LanguageModelTextPart(JSON.stringify(payload, null, 2)),
    ]);
  }

  async prepareInvocation(
    options: vscode.LanguageModelToolInvocationPrepareOptions<ParseJenkinsInput>,
    _token: vscode.CancellationToken,
  ): Promise<vscode.PreparedToolInvocation> {
    return {
      invocationMessage: `Parsing Jenkins report: ${options.input?.path}`,
    };
  }
}

function expandPath(p: string): string {
  if (p.startsWith('~')) return pathResolve(homedir(), p.slice(p.startsWith('~/') ? 2 : 1));
  return pathResolve(p);
}

function errResult(msg: string): vscode.LanguageModelToolResult {
  return new vscode.LanguageModelToolResult([
    new vscode.LanguageModelTextPart(JSON.stringify({ error: msg }, null, 2)),
  ]);
}
