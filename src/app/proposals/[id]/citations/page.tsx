import React from 'react';
import type { Metadata } from 'next';
import { verifyProposalCitations } from '@/lib/proposals/citation-verifier';
import { CitationsClient } from './CitationsClient';

type Props = {
  params: Promise<{ id: string }> | { id: string };
};

export async function generateMetadata(): Promise<Metadata> {
  return {
    title: 'Proposal Citation & Prior-Art Verifier | Contribo',
    description:
      'Extract, normalize, deduplicate, and validate GitHub PR, RFC, and academic citations inside open-source proposals.',
  };
}

const DEFAULT_SECTIONS: Record<string, string> = {
  summary:
    'Building on prior work in https://github.com/subhranshudash13-dotcom/Contribo/pull/189 and HTTP semantics from RFC 9110.',
  architecture:
    'We adopt the attention-free retrieval pattern described in arXiv:2305.10601 and reference https://github.com/subhranshudash13-dotcom/Contribo/pull/189?utm_source=draft for UI integration.',
  testing:
    'Integration tests run locally (remove placeholder http://localhost:3000/api/health before PDF export) and validate against RFC 5545.',
};

export default async function ProposalCitationsPage(props: Props) {
  const resolved = await Promise.resolve(props.params);
  const proposalId = (resolved?.id || 'demo').trim() || 'demo';
  const initialReport = verifyProposalCitations(proposalId, DEFAULT_SECTIONS);

  return (
    <main className="min-h-screen w-full px-4 sm:px-8 lg:px-12 pt-[130px] pb-24">
      <CitationsClient
        initialReport={initialReport}
        initialSections={DEFAULT_SECTIONS}
      />
    </main>
  );
}
