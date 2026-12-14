import { NextResponse } from 'next/server';
import { sanitizeUsername } from '@/lib/passport';
import { getPublicPassport } from '@/lib/repositories/passport';
import { getOrSyncUserActivity } from '@/lib/github/activity-sync';
import { analyzeWeeklyVelocity, type VelocityEvent } from '@/lib/passport/velocity-monitor';

export const dynamic = 'force-dynamic';

export async function GET(
  req: Request,
  props: { params: Promise<{ username: string }> | { username: string } }
) {
  try {
    const resolvedParams = await Promise.resolve(props.params);
    const username = sanitizeUsername(resolvedParams?.username);

    if (!username) {
      return NextResponse.json(
        { error: 'Invalid or missing username parameter' },
        { status: 400 }
      );
    }

    const url = new URL(req.url);
    const rawWeeks = Number.parseInt(url.searchParams.get('weeks') || '8', 10);
    const windowWeeks = Number.isFinite(rawWeeks) ? Math.min(26, Math.max(4, rawWeeks)) : 8;

    const passport = await getPublicPassport(username);

    if (!passport) {
      return NextResponse.json(
        { error: `Passport for username "${username}" not found` },
        { status: 404 }
      );
    }

    if (passport.isPrivate) {
      return NextResponse.json(
        {
          username,
          isPrivate: true,
          report: analyzeWeeklyVelocity(username, [], { windowWeeks }),
        },
        { status: 200 }
      );
    }

    const { items } = await getOrSyncUserActivity(
      passport.githubUsername || username,
      { targetOrgs: passport.targetOrganizations }
    );

    const events: VelocityEvent[] = items.map((item) => ({
      timestamp: item.mergedAt || item.createdAt,
      type: item.type === 'issue_discussion' ? 'issue' : item.type === 'commit' ? 'commit' : 'pr',
      weight: item.isTargetOrg ? 1.5 : 1,
    }));

    const report = analyzeWeeklyVelocity(username, events, { windowWeeks });

    return NextResponse.json(
      {
        username,
        isPrivate: false,
        report,
      },
      {
        headers: {
          'Cache-Control': 'public, max-age=300, stale-while-revalidate=1800',
        },
      }
    );
  } catch (error) {
    console.error('GET /api/passport/[username]/velocity failed:', error);
    return NextResponse.json(
      { error: 'Internal Server Error' },
      { status: 500 }
    );
  }
}
