import * as vscode from 'vscode';
import { getAgentTools } from '../tools/register';
import { pickModel, noModelHint } from './model';
import { log, logError } from '../util/logger';

export interface OrchestrateOptions {
  systemPrompt: string;
  userPrompt: string;
  request: vscode.ChatRequest;
  stream: vscode.ChatResponseStream;
  token: vscode.CancellationToken;
}

/**
 * Runs one user turn of the agent: pick a model, set up tools, stream the
 * reply, and loop through any tool calls the model emits — all the way
 * until the model stops asking for more tools or we hit the iteration cap.
 *
 * The loop is deliberately bounded (configurable, default 8) so a
 * hallucinating model can't spin forever and burn tokens.
 */
export async function orchestrate(opts: OrchestrateOptions): Promise<void> {
  const { systemPrompt, userPrompt, request, stream, token } = opts;

  const selection = await pickModel();
  if (!selection) {
    stream.markdown(noModelHint());
    return;
  }

  if (selection.usedFallback) {
    stream.markdown(
      `_(Using fallback model: \`${selection.family}\` — top-tier model not available. ${selection.reason})_\n\n`,
    );
  }

  const { model } = selection;
  const tools = getAgentTools();

  const cfg = vscode.workspace.getConfiguration('deliverySecAgent');
  const maxIter = Math.max(1, Math.min(20, cfg.get<number>('maxToolIterations') ?? 8));

  const messages: vscode.LanguageModelChatMessage[] = [
    vscode.LanguageModelChatMessage.User(`<system>\n${systemPrompt}\n</system>`),
    vscode.LanguageModelChatMessage.User(userPrompt),
  ];

  log(`orchestrate start: model=${selection.family}, tools=${tools.length}, maxIter=${maxIter}`);

  for (let iter = 0; iter < maxIter; iter++) {
    if (token.isCancellationRequested) {
      stream.markdown('\n\n_Cancelled._');
      return;
    }

    let response: vscode.LanguageModelChatResponse;
    try {
      response = await model.sendRequest(
        messages,
        {
          tools,
          toolMode: vscode.LanguageModelChatToolMode.Auto,
        },
        token,
      );
    } catch (err) {
      logError('model.sendRequest', err);
      stream.markdown(
        `\n\n**Model error:** ${err instanceof Error ? err.message : String(err)}\n\n` +
          `Check the **Delivery Sec Agent** output channel for details.`,
      );
      return;
    }

    const toolCalls: vscode.LanguageModelToolCallPart[] = [];
    const assistantParts: Array<vscode.LanguageModelTextPart | vscode.LanguageModelToolCallPart> = [];

    try {
      for await (const part of response.stream) {
        if (part instanceof vscode.LanguageModelTextPart) {
          stream.markdown(part.value);
          assistantParts.push(part);
        } else if (part instanceof vscode.LanguageModelToolCallPart) {
          toolCalls.push(part);
          assistantParts.push(part);
        }
      }
    } catch (err) {
      logError('stream iteration', err);
      stream.markdown(`\n\n**Stream error:** ${err instanceof Error ? err.message : String(err)}`);
      return;
    }

    if (toolCalls.length === 0) {
      log(`orchestrate end: no more tool calls after iter ${iter}`);
      return;
    }

    messages.push(vscode.LanguageModelChatMessage.Assistant(assistantParts));

    if (token.isCancellationRequested) return;

    const summary = toolCalls.map((c) => humaniseToolName(c.name)).join(', ');
    stream.progress(
      toolCalls.length === 1
        ? `Calling \`${summary}\`…`
        : `Calling ${toolCalls.length} tools in parallel: \`${summary}\`…`,
    );
    toolCalls.forEach((call) =>
      log(`tool call: ${call.name} input=${JSON.stringify(call.input)}`),
    );

    const toolResults = await Promise.all(
      toolCalls.map(async (call) => {
        try {
          const result = await vscode.lm.invokeTool(
            call.name,
            {
              input: call.input,
              toolInvocationToken: request.toolInvocationToken,
            },
            token,
          );
          return {
            callId: call.callId,
            content: result.content,
          };
        } catch (err) {
          logError(`invokeTool ${call.name}`, err);
          return {
            callId: call.callId,
            content: [
              new vscode.LanguageModelTextPart(
                JSON.stringify({ error: err instanceof Error ? err.message : String(err) }),
              ),
            ],
          };
        }
      }),
    );

    for (const tr of toolResults) {
      messages.push(
        vscode.LanguageModelChatMessage.User([
          new vscode.LanguageModelToolResultPart(tr.callId, tr.content),
        ]),
      );
    }
  }

  stream.markdown(
    `\n\n_(Max tool iterations (\`${maxIter}\`) reached. Ask a follow-up if more work is needed.)_`,
  );
}

function humaniseToolName(name: string): string {
  return name.replace(/^delivery-sec_/, '');
}
