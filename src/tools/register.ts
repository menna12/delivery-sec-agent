import * as vscode from 'vscode';
import { RunAuditTool } from './runAudit';
import { FetchCveTool } from './fetchCve';
import { GrepCodebaseTool } from './grepCodebase';
import { ProposeOverrideTool } from './proposeOverride';
import { ParseJenkinsReportTool } from './parseJenkinsReport';
import { RunEslintTool } from './runEslint';
import { RunPrettierTool } from './runPrettier';
import { RunTestsTool } from './runTests';
import { ReadFileTool } from './readFile';
import { ApplyFileEditTool } from './applyFileEdit';

/**
 * Every tool is registered under the id declared in package.json
 * (prefix: `delivery-sec_`) so the chat participant can enumerate and pass
 * them to the language model via `{ tools: [...] }`.
 */
export function registerAllTools(context: vscode.ExtensionContext): void {
  context.subscriptions.push(
    // Phase 1 — Security
    vscode.lm.registerTool('delivery-sec_runAudit', new RunAuditTool()),
    vscode.lm.registerTool('delivery-sec_fetchCve', new FetchCveTool()),
    vscode.lm.registerTool('delivery-sec_grepCodebase', new GrepCodebaseTool()),
    vscode.lm.registerTool('delivery-sec_proposeOverride', new ProposeOverrideTool()),
    vscode.lm.registerTool('delivery-sec_parseJenkinsReport', new ParseJenkinsReportTool()),
    // Phase 2 — Lint, Format
    vscode.lm.registerTool('delivery-sec_runEslint', new RunEslintTool()),
    vscode.lm.registerTool('delivery-sec_runPrettier', new RunPrettierTool()),
    // Phase 3 — Tests
    vscode.lm.registerTool('delivery-sec_runTests', new RunTestsTool()),
    vscode.lm.registerTool('delivery-sec_readFile', new ReadFileTool()),
    // Phase 3.5 — Per-finding fix application
    vscode.lm.registerTool('delivery-sec_applyFileEdit', new ApplyFileEditTool()),
  );
}

/**
 * Returns the tool descriptors in the shape the language model expects when
 * you pass them via `model.sendRequest(messages, { tools: [...] }, token)`.
 *
 * We filter strictly on our prefix so the agent never accidentally calls a
 * tool registered by another extension — important for reproducibility.
 */
export function getAgentTools(): vscode.LanguageModelChatTool[] {
  return vscode.lm.tools
    .filter((t) => t.name.startsWith('delivery-sec_'))
    .map((t) => ({
      name: t.name,
      description: t.description,
      inputSchema: t.inputSchema,
    }));
}
