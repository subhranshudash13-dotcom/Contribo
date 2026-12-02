import { NextResponse } from 'next/server';
import { verifyProposalCitations } from '@/lib/proposals/citation-verifier';

export const dynamic = 'force-dynamic';

export async function POST(
  req: Request,
  props: { params: Promise<{ id: string }> | { id: string } }
) {
  try {
    const resolved = await Promise.resolve(props.params);
    const proposalId = (resolved?.id || '').trim();

    if (!proposalId || !/^[a-zA-Z0-9_-]{1,80}$/.test(proposalId)) {
      return NextResponse.json(
        { error: 'Invalid or missing proposal id parameter' },
        { status: 400 }
      );
    }

    let body: unknown;
    try {
      body = await req.json();
    } catch {
      return NextResponse.json({ error: 'Invalid JSON request body' }, { status: 400 });
    }

    const sections = (body as { sections?: unknown })?.sections;
    if (!sections || typeof sections !== 'object' || Array.isArray(sections)) {
      return NextResponse.json(
        { error: 'Request body must include a "sections" object mapping section names to text' },
        { status: 400 }
      );
    }

    const sanitizedSections: Record<string, string> = {};
    for (const [key, val] of Object.entries(sections as Record<string, unknown>)) {
      if (typeof val === 'string') {
        sanitizedSections[key.slice(0, 64)] = val.slice(0, 50_000);
      }
    }

    const report = verifyProposalCitations(proposalId, sanitizedSections);
    return NextResponse.json(report, { status: 200 });
  } catch (error) {
    console.error('POST /api/proposals/[id]/citations failed:', error);
    return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 });
  }
}
