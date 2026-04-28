import * as vscode from 'vscode';
import { dispatch } from './commands';
import { log, logError } from '../util/logger';

/**
 * Registers `@delivery-sec` as a first-class Copilot Chat participant. The
 * participant is the entry point for every user turn — VS Code routes the
 * user's message here whenever they @-mention us in the chat.
 */
export function registerParticipant(context: vscode.ExtensionContext): void {
  const handler: vscode.ChatRequestHandler = async (request, _chatContext, stream, token) => {
    log(`request: command='${request.command ?? '(none)'}', prompt='${request.prompt}'`);

    try {
      await dispatch(request, stream, token);
    } catch (err) {
      logError('participant handler', err);
      stream.markdown(
        `\n\n**Unhandled agent error:** ${err instanceof Error ? err.message : String(err)}\n\n` +
          `Open the **Delivery Sec Agent** output channel for a full stack trace.`,
      );
    }
  };

  const participant = vscode.chat.createChatParticipant('vodafone-storm.delivery-sec', handler);
  participant.iconPath = new vscode.ThemeIcon('shield');

  context.subscriptions.push(participant);
  log('chat participant registered: @delivery-sec');
}
