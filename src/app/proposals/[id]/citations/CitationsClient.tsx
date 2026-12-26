'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import {
  AlertTriangle,
  ArrowLeft,
  BookOpen,
  CheckCircle2,
  Copy,
  FileCode2,
  GitPullRequest,
  Link2,
  RefreshCw,
  ScrollText,
  XCircle,
} from 'lucide-react';
import type {
  CitationCategory,
  CitationReport,
  CitationStatus,
} from '@/lib/proposals/citation-verifier';

interface CitationsClientProps {
  initialReport: CitationReport;
  initialSections: Record<string, string>;
}

const CATEGORY_LABELS: Record<CitationCategory, { label: string; icon: React.ReactNode }> = {
  github_pr_issue: {
    label: 'GitHub PR / Issue',
    icon: <GitPullRequest className="w-4 h-4 text-sky-400" />,
  },
  rfc_spec: {
    label: 'RFC / Spec',
    icon: <ScrollText className="w-4 h-4 text-violet-400" />,
  },
  academic_docs: {
    label: 'Academic / Docs',
    icon: <BookOpen className="w-4 h-4 text-emerald-400" />,
  },
};

const STATUS_BADGE: Record<CitationStatus, { label: string; cls: string; icon: React.ReactNode }> = {
  valid: {
    label: 'Valid',
    cls: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
    icon: <CheckCircle2 className="w-3.5 h-3.5" />,
  },
  warning: {
    label: 'Warning',
    cls: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
    icon: <AlertTriangle className="w-3.5 h-3.5" />,
  },
  invalid: {
    label: 'Invalid',
    cls: 'bg-rose-500/15 text-rose-300 border-rose-500/30',
    icon: <XCircle className="w-3.5 h-3.5" />,
  },
};

export function CitationsClient({ initialReport, initialSections }: CitationsClientProps) {
  const [sections, setSections] = useState<Record<string, string>>(initialSections);
  const [report, setReport] = useState<CitationReport>(initialReport);
  const [verifying, setVerifying] = useState(false);
  const [exportTab, setExportTab] = useState<'markdown' | 'bibtex'>('markdown');
  const [copied, setCopied] = useState(false);

  const handleVerify = async () => {
    setVerifying(true);
    try {
      const res = await fetch(`/api/proposals/${encodeURIComponent(report.proposalId)}/citations`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sections }),
      });
      if (res.ok) {
        const nextReport: CitationReport = await res.json();
        setReport(nextReport);
      }
    } finally {
      setVerifying(false);
    }
  };

  const handleCopyAppendix = async () => {
    const text = exportTab === 'markdown' ? report.markdownAppendix : report.bibtexAppendix;
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard API unavailable in non-secure contexts
    }
  };

  const categories: CitationCategory[] = ['github_pr_issue', 'rfc_spec', 'academic_docs'];

  return (
    <div className="max-w-6xl mx-auto space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <Link
            href={`/proposals/${report.proposalId}/review`}
            className="inline-flex items-center gap-1.5 text-xs font-medium text-zinc-400 hover:text-white mb-2 transition"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            Back to Proposal Workspace
          </Link>
          <h1 className="text-2xl sm:text-3xl font-bold text-white tracking-tight">
            Proposal Citation &amp; Prior-Art Verifier
          </h1>
          <p className="text-sm text-zinc-400 mt-1">
            Normalize GitHub PRs, RFC specs, and arXiv papers, catch placeholder URLs, and export a clean bibliography.
          </p>
        </div>

        <button
          type="button"
          onClick={handleVerify}
          disabled={verifying}
          className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-zinc-950 font-semibold text-sm transition disabled:opacity-60"
        >
          <RefreshCw className={`w-4 h-4 ${verifying ? 'animate-spin' : ''}`} />
          {verifying ? 'Verifying...' : 'Re-verify Citations'}
        </button>
      </div>

      {/* Metrics Bar */}
      <section className="grid grid-cols-2 sm:grid-cols-5 gap-3">
        <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-4">
          <div className="text-xs text-emerald-300 font-semibold uppercase tracking-wider">
            Completeness Score
          </div>
          <div className="text-2xl font-extrabold text-white mt-1">
            {report.completenessScore}
            <span className="text-xs font-normal text-zinc-400">/100</span>
          </div>
        </div>
        <div className="rounded-xl border border-white/10 bg-zinc-900/75 p-4">
          <div className="text-xs text-zinc-400">Valid References</div>
          <div className="text-2xl font-bold text-emerald-400 mt-1">{report.validCount}</div>
        </div>
        <div className="rounded-xl border border-white/10 bg-zinc-900/75 p-4">
          <div className="text-xs text-zinc-400">Warnings</div>
          <div className="text-2xl font-bold text-amber-400 mt-1">{report.warningCount}</div>
        </div>
        <div className="rounded-xl border border-white/10 bg-zinc-900/75 p-4">
          <div className="text-xs text-zinc-400">Invalid / Placeholders</div>
          <div className="text-2xl font-bold text-rose-400 mt-1">{report.invalidCount}</div>
        </div>
        <div className="rounded-xl border border-white/10 bg-zinc-900/75 p-4">
          <div className="text-xs text-zinc-400">Duplicates Collapsed</div>
          <div className="text-2xl font-bold text-sky-400 mt-1">{report.duplicateCount}</div>
        </div>
      </section>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Proposal Sections Input */}
        <section className="lg:col-span-5 rounded-2xl border border-white/10 bg-zinc-900/75 p-5 space-y-4">
          <h2 className="text-base font-semibold text-white flex items-center gap-2">
            <Link2 className="w-4 h-4 text-emerald-400" />
            Proposal Sections
          </h2>
          {Object.entries(sections).map(([secKey, value]) => (
            <div key={secKey} className="space-y-1.5">
              <label className="block text-xs font-semibold uppercase tracking-wider text-zinc-400">
                {secKey}
              </label>
              <textarea
                rows={4}
                value={value}
                onChange={(e) =>
                  setSections((prev) => ({ ...prev, [secKey]: e.target.value }))
                }
                className="w-full rounded-xl bg-black/40 border border-white/10 px-3 py-2 text-xs text-zinc-100 focus:outline-none focus:border-emerald-500/50"
              />
            </div>
          ))}
        </section>

        {/* Grouped Reference Table + Appendix */}
        <div className="lg:col-span-7 space-y-6">
          <section className="rounded-2xl border border-white/10 bg-zinc-900/75 p-5 space-y-5">
            <h2 className="text-base font-semibold text-white">
              Extracted &amp; Normalized References ({report.uniqueCount})
            </h2>

            {categories.map((cat) => {
              const items = report.citations.filter((c) => c.category === cat);
              if (items.length === 0) return null;
              const catMeta = CATEGORY_LABELS[cat];
              return (
                <div key={cat} className="space-y-2">
                  <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-zinc-400">
                    {catMeta.icon}
                    {catMeta.label} ({items.length})
                  </div>
                  <div className="divide-y divide-white/5 rounded-xl border border-white/10 bg-black/30">
                    {items.map((cit) => {
                      const st = STATUS_BADGE[cit.status];
                      return (
                        <div key={cit.id} className="p-3.5 flex flex-col gap-1.5">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="text-sm font-medium text-white break-all">
                              {cit.title}
                            </span>
                            <span
                              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold border ${st.cls}`}
                            >
                              {st.icon}
                              {st.label}
                            </span>
                          </div>
                          <div className="text-xs text-zinc-400 break-all">
                            {cit.canonicalUrl}
                          </div>
                          <div className="flex flex-wrap items-center gap-2 text-[11px] text-zinc-400">
                            <span>Sections: {cit.sections.join(', ')}</span>
                            <span>•</span>
                            <span>Occurrences: {cit.occurrences}</span>
                          </div>
                          {cit.reason && (
                            <div className="text-xs text-amber-300/90 mt-0.5">
                              {cit.reason}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </section>

          {/* Appendix Export */}
          <section className="rounded-2xl border border-white/10 bg-zinc-900/75 p-5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <FileCode2 className="w-4 h-4 text-sky-400" />
                <h2 className="text-base font-semibold text-white">References Appendix</h2>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setExportTab('markdown')}
                  className={`px-3 py-1 rounded-lg text-xs font-semibold ${
                    exportTab === 'markdown'
                      ? 'bg-white/15 text-white'
                      : 'text-zinc-400 hover:text-white'
                  }`}
                >
                  Markdown
                </button>
                <button
                  type="button"
                  onClick={() => setExportTab('bibtex')}
                  className={`px-3 py-1 rounded-lg text-xs font-semibold ${
                    exportTab === 'bibtex'
                      ? 'bg-white/15 text-white'
                      : 'text-zinc-400 hover:text-white'
                  }`}
                >
                  BibTeX
                </button>
                <button
                  type="button"
                  onClick={handleCopyAppendix}
                  className="inline-flex items-center gap-1.5 px-3 py-1 rounded-lg bg-emerald-500/20 text-emerald-300 border border-emerald-500/30 text-xs font-semibold"
                >
                  <Copy className="w-3.5 h-3.5" />
                  {copied ? 'Copied!' : 'Copy'}
                </button>
              </div>
            </div>

            <pre className="rounded-xl bg-black/50 border border-white/10 p-4 text-xs text-zinc-200 overflow-x-auto whitespace-pre-wrap">
              {exportTab === 'markdown' ? report.markdownAppendix : report.bibtexAppendix}
            </pre>
          </section>
        </div>
      </div>
    </div>
  );
}
