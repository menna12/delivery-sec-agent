import * as vscode from 'vscode';
import { log } from '../util/logger';

interface FetchCveInput {
  id: string;
}

/**
 * Fetches a security advisory from GitHub's public advisories API.
 *
 * Two shapes supported:
 *   - GHSA-xxxx-xxxx-xxxx  → direct lookup (/advisories/{id})
 *   - CVE-YYYY-NNNNN       → search (/advisories?cve_id={id}) and take the first match
 *
 * Uses the unauthenticated endpoint for now (60 req/hr, plenty for a hackathon
 * demo). If rate-limited, the LLM gets a structured error and can fall back
 * to reasoning from the audit output alone.
 */
export class FetchCveTool implements vscode.LanguageModelTool<FetchCveInput> {
  async invoke(
    options: vscode.LanguageModelToolInvocationOptions<FetchCveInput>,
    token: vscode.CancellationToken,
  ): Promise<vscode.LanguageModelToolResult> {
    const id = options.input?.id?.trim();
    if (!id) {
      return errResult('Missing required input: id (GHSA-* or CVE-*)');
    }

    const isGhsa = /^GHSA-[a-z0-9]{4}-[a-z0-9]{4}-[a-z0-9]{4}$/i.test(id);
    const isCve = /^CVE-\d{4}-\d+$/i.test(id);

    if (!isGhsa && !isCve) {
      return errResult(`Unrecognised advisory ID shape: ${id}. Expected GHSA-xxxx-xxxx-xxxx or CVE-YYYY-NNNNN.`);
    }

    const url = isGhsa
      ? `https://api.github.com/advisories/${encodeURIComponent(id)}`
      : `https://api.github.com/advisories?cve_id=${encodeURIComponent(id)}&per_page=1`;

    log(`fetchCve: GET ${url}`);

    try {
      const res = await fetch(url, {
        headers: {
          'Accept': 'application/vnd.github+json',
          'X-GitHub-Api-Version': '2022-11-28',
          'User-Agent': 'delivery-sec-agent-hackathon-poc',
        },
        signal: toAbortSignal(token),
      });

      if (!res.ok) {
        return errResult(
          `GitHub advisory API returned ${res.status} ${res.statusText}. ` +
          `If rate-limited, retry in a few minutes or reason from the audit output alone.`,
        );
      }

      const body = (await res.json()) as unknown;
      const advisory = isCve && Array.isArray(body) ? body[0] : body;

      if (!advisory || typeof advisory !== 'object') {
        return errResult(`No advisory found for ${id}.`);
      }

      const summary = extractSummary(advisory as GhsaAdvisory);
      return new vscode.LanguageModelToolResult([
        new vscode.LanguageModelTextPart(JSON.stringify(summary, null, 2)),
      ]);
    } catch (err) {
      return errResult(`fetchCve failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  async prepareInvocation(
    options: vscode.LanguageModelToolInvocationPrepareOptions<FetchCveInput>,
    _token: vscode.CancellationToken,
  ): Promise<vscode.PreparedToolInvocation> {
    return {
      invocationMessage: `Fetching advisory ${options.input?.id}…`,
    };
  }
}

interface GhsaAdvisory {
  ghsa_id?: string;
  cve_id?: string | null;
  url?: string;
  html_url?: string;
  summary?: string;
  description?: string;
  severity?: string;
  cvss?: { score?: number; vector_string?: string };
  cwes?: Array<{ cwe_id?: string; name?: string }>;
  published_at?: string;
  updated_at?: string;
  vulnerabilities?: Array<{
    package?: { ecosystem?: string; name?: string };
    vulnerable_version_range?: string;
    patched_versions?: string | null;
    first_patched_version?: string | null;
  }>;
}

function extractSummary(a: GhsaAdvisory): Record<string, unknown> {
  return {
    id: a.ghsa_id ?? a.cve_id ?? 'unknown',
    cveId: a.cve_id ?? null,
    severity: a.severity ?? 'unknown',
    cvssScore: a.cvss?.score ?? null,
    cvssVector: a.cvss?.vector_string ?? null,
    cwes: (a.cwes ?? []).map((c) => c.cwe_id).filter(Boolean),
    summary: a.summary ?? null,
    description: truncate(a.description ?? '', 1500),
    publishedAt: a.published_at ?? null,
    updatedAt: a.updated_at ?? null,
    advisoryUrl: a.html_url ?? a.url ?? null,
    affectedPackages: (a.vulnerabilities ?? []).map((v) => ({
      ecosystem: v.package?.ecosystem ?? null,
      name: v.package?.name ?? null,
      vulnerableRange: v.vulnerable_version_range ?? null,
      firstPatched: v.first_patched_version ?? null,
    })),
  };
}

function truncate(s: string, n: number): string {
  return s.length <= n ? s : `${s.slice(0, n)}… [truncated]`;
}

function toAbortSignal(token: vscode.CancellationToken): AbortSignal {
  const controller = new AbortController();
  token.onCancellationRequested(() => controller.abort());
  return controller.signal;
}

function errResult(msg: string): vscode.LanguageModelToolResult {
  return new vscode.LanguageModelToolResult([
    new vscode.LanguageModelTextPart(JSON.stringify({ error: msg }, null, 2)),
  ]);
}
