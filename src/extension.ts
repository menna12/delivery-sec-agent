import * as vscode from 'vscode';
import { registerParticipant } from './agent/participant';
import { registerAllTools } from './tools/register';
import { initLogger, log, showChannel } from './util/logger';

/**
 * Extension entry. Ordering matters:
 *
 *   1. Init logger first so later failures are captured.
 *   2. Register tools BEFORE the chat participant — the participant's
 *      orchestrator enumerates registered tools at request time, not at
 *      activation time, so strictly speaking order doesn't matter, but we
 *      keep it here for readability.
 *   3. Register the participant last so its icon/commands show up cleanly.
 */
export function activate(context: vscode.ExtensionContext): void {
  initLogger(context);
  log('delivery-sec-agent activating…');

  try {
    registerAllTools(context);
    registerParticipant(context);

    context.subscriptions.push(
      vscode.commands.registerCommand('deliverySecAgent.showOutput', () => showChannel()),
    );

    log('delivery-sec-agent activated successfully.');
  } catch (err) {
    log(`activation failed: ${err instanceof Error ? err.stack ?? err.message : String(err)}`);
    throw err;
  }
}

export function deactivate(): void {
  log('delivery-sec-agent deactivating.');
}
