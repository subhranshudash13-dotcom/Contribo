export type CitationCategory = 'github_pr_issue' | 'rfc_spec' | 'academic_docs';
export type CitationStatus = 'valid' | 'warning' | 'invalid';

export interface ExtractedCitation {
  id: string;
  raw: string;
  canonicalUrl: string;
  title: string;
  category: CitationCategory;
  status: CitationStatus;
  reason?: string;
  sections: string[];
  occurrences: number;
  identifier?: string;
}

export interface CitationReport {
  proposalId: string;
  totalFound: number;
  uniqueCount: number;
  validCount: number;
  warningCount: number;
  invalidCount: number;
  duplicateCount: number;
  completenessScore: number;
  citations: ExtractedCitation[];
  markdownAppendix: string;
  bibtexAppendix: string;
}

const PLACEHOLDER_HOSTS = new Set([
  'localhost',
  '127.0.0.1',
  '0.0.0.0',
  '::1',
  'example.com',
  'www.example.com',
  'example.org',
  'example.net',
  'test.com',
  'placeholder.com',
  'your-domain.com',
]);

const TRACKING_PARAMS = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content', 'ref', 'fbclid'];

function stripTrailingPunctuation(raw: string): string {
  return raw.replace(/[).,;:!?\]>'"]+$/, '');
}

function normalizeUrl(rawUrl: string): {
  canonicalUrl: string;
  hostname: string;
  pathname: string;
  hash: string;
  protocol: string;
  isMalformed: boolean;
} {
  try {
    const u = new URL(rawUrl);
    for (const param of TRACKING_PARAMS) {
      u.searchParams.delete(param);
    }
    const hostname = u.hostname.toLowerCase();
    const pathname = u.pathname.replace(/\/+$/, '') || '/';
    const protocol = u.protocol.toLowerCase();
    const search = u.searchParams.toString();
    const canonicalProtocol = protocol === 'http:' && !PLACEHOLDER_HOSTS.has(hostname) ? 'https:' : protocol;
    const canonicalUrl = `${canonicalProtocol}//${hostname}${pathname === '/' ? '' : pathname}${search ? `?${search}` : ''}${u.hash}`;
    return {
      canonicalUrl,
      hostname,
      pathname,
      hash: u.hash,
      protocol,
      isMalformed: false,
    };
  } catch {
    return {
      canonicalUrl: rawUrl,
      hostname: '',
      pathname: '',
      hash: '',
      protocol: '',
      isMalformed: true,
    };
  }
}

function classifyUrl(hostname: string, pathname: string): CitationCategory {
  if (hostname === 'github.com' || hostname.endsWith('.github.com') || hostname === 'gitlab.com') {
    return 'github_pr_issue';
  }
  if (
    hostname.includes('ietf.org') ||
    hostname.includes('rfc-editor.org') ||
    hostname === 'w3.org' ||
    hostname.endsWith('.w3.org') ||
    hostname.includes('tc39.es') ||
    pathname.includes('/rfc')
  ) {
    return 'rfc_spec';
  }
  return 'academic_docs';
}

function buildHumanTitle(canonicalUrl: string, hostname: string, pathname: string, identifier?: string): string {
  if (identifier) return identifier;
  if (hostname === 'github.com') {
    const parts = pathname.split('/').filter(Boolean);
    if (parts.length >= 4 && (parts[2] === 'pull' || parts[2] === 'issues')) {
      const kind = parts[2] === 'pull' ? 'PR' : 'Issue';
      return `${parts[0]}/${parts[1]} ${kind} #${parts[3]}`;
    }
    if (parts.length >= 4 && parts[2] === 'commit') {
      return `${parts[0]}/${parts[1]} Commit ${parts[3].slice(0, 7)}`;
    }
    if (parts.length >= 2) {
      return `GitHub: ${parts[0]}/${parts[1]}`;
    }
  }
  if (hostname.includes('arxiv.org')) {
    const id = pathname.split('/').filter(Boolean).pop();
    return id ? `arXiv:${id}` : canonicalUrl;
  }
  return hostname ? `${hostname}${pathname}` : canonicalUrl;
}

function makeBibtexKey(citation: ExtractedCitation, index: number): string {
  const base = (citation.identifier || citation.title)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 28);
  return `${base || 'ref'}_${index + 1}`;
}

export function verifyProposalCitations(
  proposalId: string,
  sections: Record<string, string>
): CitationReport {
  const byCanonical = new Map<string, ExtractedCitation>();
  let totalFound = 0;

  const register = (
    raw: string,
    canonicalUrl: string,
    category: CitationCategory,
    status: CitationStatus,
    title: string,
    sectionName: string,
    reason?: string,
    identifier?: string
  ) => {
    totalFound += 1;
    const dedupeKey = canonicalUrl.toLowerCase();
    const existing = byCanonical.get(dedupeKey);
    if (existing) {
      existing.occurrences += 1;
      if (!existing.sections.includes(sectionName)) {
        existing.sections.push(sectionName);
      }
      return;
    }
    byCanonical.set(dedupeKey, {
      id: `cit_${byCanonical.size + 1}`,
      raw,
      canonicalUrl,
      title,
      category,
      status,
      ...(reason ? { reason } : {}),
      sections: [sectionName],
      occurrences: 1,
      ...(identifier ? { identifier } : {}),
    });
  };

  for (const [sectionName, content] of Object.entries(sections || {})) {
    if (typeof content !== 'string' || !content.trim()) continue;

    // 1. Extract URLs
    const urlMatches = content.match(/https?:\/\/[^\s<>"'`)]+/gi) || [];
    for (const rawMatch of urlMatches) {
      const cleaned = stripTrailingPunctuation(rawMatch);
      const norm = normalizeUrl(cleaned);

      if (norm.isMalformed || !norm.hostname || !norm.hostname.includes('.')) {
        register(
          cleaned,
          cleaned,
          'academic_docs',
          'invalid',
          cleaned,
          sectionName,
          'Malformed URL or missing top-level domain'
        );
        continue;
      }

      if (
        PLACEHOLDER_HOSTS.has(norm.hostname) ||
        cleaned.toLowerCase().includes('your-repo') ||
        cleaned.toLowerCase().includes('placeholder')
      ) {
        register(
          cleaned,
          norm.canonicalUrl,
          classifyUrl(norm.hostname, norm.pathname),
          'invalid',
          buildHumanTitle(norm.canonicalUrl, norm.hostname, norm.pathname),
          sectionName,
          `Placeholder or local host (${norm.hostname}) is not allowed in final proposals`
        );
        continue;
      }

      let status: CitationStatus = 'valid';
      let reason: string | undefined;

      if (
        cleaned.endsWith('#') ||
        norm.hash === '#' ||
        norm.hash.toLowerCase() === '#todo' ||
        norm.hash.toLowerCase() === '#fixme'
      ) {
        status = 'warning';
        reason = `Suspicious or empty URL fragment (${norm.hash || '#'})`;
      } else if (norm.protocol === 'http:') {
        status = 'warning';
        reason = 'Non-HTTPS URL; normalized to HTTPS in appendix';
      }

      const category = classifyUrl(norm.hostname, norm.pathname);
      const title = buildHumanTitle(norm.canonicalUrl, norm.hostname, norm.pathname);
      register(cleaned, norm.canonicalUrl, category, status, title, sectionName, reason);
    }

    // 2. Extract standalone RFC references (e.g., RFC 9110, RFC-5545)
    const rfcRegex = /\bRFC[-\s]?(\d{3,5})\b/gi;
    let rfcMatch: RegExpExecArray | null;
    while ((rfcMatch = rfcRegex.exec(content)) !== null) {
      const rfcNum = rfcMatch[1];
      const canonical = `https://datatracker.ietf.org/doc/html/rfc${rfcNum}`;
      register(
        rfcMatch[0],
        canonical,
        'rfc_spec',
        'valid',
        `RFC ${rfcNum} (IETF Specification)`,
        sectionName,
        undefined,
        `RFC ${rfcNum}`
      );
    }

    // 3. Extract standalone arXiv references (e.g., arXiv:2305.10601)
    const arxivRegex = /\barXiv:(\d{4}\.\d{4,5}(?:v\d+)?)\b/gi;
    let arxivMatch: RegExpExecArray | null;
    while ((arxivMatch = arxivRegex.exec(content)) !== null) {
      const arxivId = arxivMatch[1];
      const canonical = `https://arxiv.org/abs/${arxivId}`;
      register(
        arxivMatch[0],
        canonical,
        'academic_docs',
        'valid',
        `arXiv:${arxivId}`,
        sectionName,
        undefined,
        `arXiv:${arxivId}`
      );
    }
  }

  const citations = Array.from(byCanonical.values());
  const uniqueCount = citations.length;
  const validCount = citations.filter((c) => c.status === 'valid').length;
  const warningCount = citations.filter((c) => c.status === 'warning').length;
  const invalidCount = citations.filter((c) => c.status === 'invalid').length;
  const duplicateCount = Math.max(0, totalFound - uniqueCount);

  const distinctCategories = new Set(citations.filter((c) => c.status !== 'invalid').map((c) => c.category)).size;
  let completenessScore = 0;
  if (uniqueCount > 0) {
    const basePoints = Math.min(75, validCount * 15 + warningCount * 8);
    const diversityBonus = Math.min(25, distinctCategories * 9);
    const penalty = invalidCount * 20;
    completenessScore = Math.max(0, Math.min(100, basePoints + diversityBonus - penalty));
  }

  const exportable = citations.filter((c) => c.status !== 'invalid');
  const markdownAppendix =
    exportable.length === 0
      ? '## References\n\n_No valid citations found yet._'
      : [
          '## References',
          '',
          ...exportable.map(
            (c, idx) => `${idx + 1}. [${c.title}](${c.canonicalUrl}) — cited in ${c.sections.join(', ')}`
          ),
        ].join('\n');

  const bibtexAppendix =
    exportable.length === 0
      ? '% No valid citations found yet.'
      : exportable
          .map((c, idx) => {
            const key = makeBibtexKey(c, idx);
            return [
              `@misc{${key},`,
              `  title = {${c.title}},`,
              `  howpublished = {\\url{${c.canonicalUrl}}},`,
              `  note = {Cited in proposal sections: ${c.sections.join(', ')}}`,
              `}`,
            ].join('\n');
          })
          .join('\n\n');

  return {
    proposalId,
    totalFound,
    uniqueCount,
    validCount,
    warningCount,
    invalidCount,
    duplicateCount,
    completenessScore,
    citations,
    markdownAppendix,
    bibtexAppendix,
  };
}
