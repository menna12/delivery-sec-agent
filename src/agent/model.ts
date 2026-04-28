import * as vscode from 'vscode';
import { log } from '../util/logger';

export interface ModelSelection {
  model: vscode.LanguageModelChat;
  family: string;
  rank: number;
  reason: string;
  usedFallback: boolean;
}

/**
 * Selects the best Copilot chat model the user has access to.
 *
 * Strategy:
 *   1. Enumerate ALL Copilot models the extension can see (one API call).
 *   2. Score each model by family / id name with a deterministic ranking.
 *      Higher score = more capable. Sonnet 4.5 = 100; Haiku = 10.
 *   3. If the user has set a preferredModelFamily, boost any model that
 *      matches it.
 *   4. Pick the highest-scoring model. Tie-break by lexical order.
 *
 * This avoids the older bug where:
 *   - selectChatModels({ family: 'claude-sonnet-4.5' }) returned [] because
 *     Copilot uses a slightly different family string,
 *   - we then fell back to selectChatModels({ vendor: 'copilot' }) which
 *     returned [...all models...] in cost-asc order, picking Claude Haiku
 *     (cheap but too cautious for tool use).
 *
 * Now we ALWAYS see all models and pick the best one ourselves.
 */
export async function pickModel(): Promise<ModelSelection | undefined> {
  const cfg = vscode.workspace.getConfiguration('deliverySecAgent');
  const preferred = (cfg.get<string>('preferredModelFamily') ?? '').trim().toLowerCase();

  let models: vscode.LanguageModelChat[] = [];
  try {
    models = await vscode.lm.selectChatModels({ vendor: 'copilot' });
  } catch (err) {
    log(`pickModel: vscode.lm.selectChatModels threw: ${err instanceof Error ? err.message : err}`);
    return undefined;
  }

  if (models.length === 0) {
    log('pickModel: no Copilot chat models available at all.');
    return undefined;
  }

  log(
    `pickModel: ${models.length} Copilot model(s) discovered: ` +
      models.map((m) => `[${m.family}/${m.id}]`).join(' '),
  );

  const scored = models.map((m) => {
    let score = scoreModel(m);
    let reasonExtra = '';
    if (preferred && (m.family.toLowerCase().includes(preferred) || m.id.toLowerCase().includes(preferred))) {
      score += 50;
      reasonExtra = ` (+50 user preferredModelFamily="${preferred}")`;
    }
    return { model: m, score, reasonExtra };
  });

  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return a.model.family.localeCompare(b.model.family);
  });

  const winner = scored[0];
  const reason = `${describeScore(winner.score)}${winner.reasonExtra}`;

  log(
    `pickModel: ranking → ` +
      scored.map((s) => `${s.model.family}=${s.score}`).join(', '),
  );
  log(`pickModel: PICKED ${winner.model.family}/${winner.model.id} (score=${winner.score}, ${reason})`);

  const isFallback = winner.score < 70;

  return {
    model: winner.model,
    family: winner.model.family,
    rank: winner.score,
    reason,
    usedFallback: isFallback,
  };
}

/**
 * Per-model score. Higher = better fit for our agent's tool-use workload.
 *
 * Tool-use needs reasoning + JSON-schema-following + multi-turn coherence.
 * Sonnet / GPT-5 / Gemini Pro all do this well. Haiku / 4o-mini / lite
 * variants tend to refuse tools or fabricate "I can't do that" responses.
 *
 * If you see weird tool-refusal behaviour, look at the picked family in the
 * Output channel and adjust this table.
 */
function scoreModel(m: vscode.LanguageModelChat): number {
  const f = m.family.toLowerCase();
  const id = m.id.toLowerCase();
  const blob = `${f} ${id}`;

  if (/sonnet.*4\.?5|claude-?4\.?5|sonnet-?4-?5/.test(blob)) return 100;
  if (/sonnet.*4(?![\.\d])|claude-?4(?!\.\d)|sonnet-?4/.test(blob)) return 95;
  if (/gpt-?5(?!.*mini)/.test(blob)) return 90;
  if (/sonnet.*3\.?7|claude-?3\.?7/.test(blob)) return 85;
  if (/sonnet.*3\.?5|claude-?3\.?5/.test(blob)) return 80;
  if (/o3(?!.*mini)/.test(blob)) return 78;
  if (/gpt-?5.*mini/.test(blob)) return 72;
  if (/gpt-?4\.?1/.test(blob)) return 70;
  if (/gpt-?4o(?!.*mini)/.test(blob)) return 65;
  if (/gemini.*2\.?5.*pro/.test(blob)) return 62;
  if (/gemini.*pro/.test(blob)) return 58;
  if (/o1(?!.*mini)/.test(blob)) return 55;
  if (/gpt-?4(?!\.|o)/.test(blob)) return 50;
  if (/gemini/.test(blob)) return 45;
  if (/o1.*mini|o3.*mini/.test(blob)) return 30;
  if (/gpt-?4o.*mini|gpt-?3\.?5/.test(blob)) return 20;
  if (/haiku/.test(blob)) return 10;
  return 25;
}

function describeScore(score: number): string {
  if (score >= 95) return 'best-tier reasoning + tool-use model';
  if (score >= 80) return 'strong reasoning + tool-use model';
  if (score >= 60) return 'capable model';
  if (score >= 30) return 'usable model';
  return 'fallback model — may refuse tool use';
}

export function noModelHint(): string {
  return [
    '**No Copilot chat model is available.** This usually means one of:',
    '',
    '1. GitHub Copilot is not signed in (check the status bar).',
    "2. Your org's Copilot Enterprise tenant has the **Language Model API** switch disabled — ",
    '   ask your IT admin to enable it in the Copilot admin settings.',
    "3. You haven't accepted the Copilot chat model terms yet — open the Copilot Chat panel once and retry.",
    '',
    'See the [extension README](command:deliverySecAgent.showOutput) for troubleshooting.',
  ].join('\n');
}
