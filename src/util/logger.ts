import * as vscode from 'vscode';

let channel: vscode.OutputChannel | undefined;

export function initLogger(context: vscode.ExtensionContext): vscode.OutputChannel {
  channel = vscode.window.createOutputChannel('Delivery Sec Agent');
  context.subscriptions.push(channel);
  return channel;
}

export function log(...args: unknown[]): void {
  if (!channel) return;
  const line = args
    .map((a) => (typeof a === 'string' ? a : JSON.stringify(a, null, 2)))
    .join(' ');
  channel.appendLine(`[${new Date().toISOString()}] ${line}`);
}

export function logError(prefix: string, err: unknown): void {
  const msg = err instanceof Error ? `${err.message}\n${err.stack}` : String(err);
  log(`[error] ${prefix}: ${msg}`);
}

export function showChannel(): void {
  channel?.show(true);
}
