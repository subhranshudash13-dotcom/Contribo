import React from 'react';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { sanitizeUsername } from '@/lib/passport';
import { getPublicPassport } from '@/lib/repositories/passport';
import { getOrSyncUserActivity } from '@/lib/github/activity-sync';
import { analyzeWeeklyVelocity, type VelocityEvent } from '@/lib/passport/velocity-monitor';
import { VelocityClient } from './VelocityClient';

export const dynamic = 'force-dynamic';

interface VelocityPageProps {
  params: Promise<{ username: string }> | { username: string };
}

export async function generateMetadata(props: VelocityPageProps): Promise<Metadata> {
  const resolved = await Promise.resolve(props.params);
  const username = sanitizeUsername(resolved?.username);
  if (!username) {
    return {
      title: 'Velocity Telemetry | Contribo',
      description: 'Contributor weekly velocity and burnout telemetry monitor.',
    };
  }
  return {
    title: `@${username} — Velocity Telemetry | Contribo`,
    description: `Weekly contribution cadence, burst-ratio analysis, and burnout pacing monitor for @${username}.`,
  };
}

export default async function VelocityPage(props: VelocityPageProps) {
  const resolved = await Promise.resolve(props.params);
  const username = sanitizeUsername(resolved?.username);
  if (!username) notFound();

  const passport = await getPublicPassport(username);
  if (!passport) notFound();

  let events: VelocityEvent[] = [];
  if (!passport.isPrivate) {
    try {
      const { items } = await getOrSyncUserActivity(
        passport.githubUsername || username,
        { targetOrgs: passport.targetOrganizations }
      );
      events = items.map((item) => ({
        timestamp: item.mergedAt || item.createdAt,
        type: item.type === 'issue_discussion' ? 'issue' : item.type === 'commit' ? 'commit' : 'pr',
        weight: item.isTargetOrg ? 1.5 : 1,
      }));
    } catch {
      events = [];
    }
  }

  const report = analyzeWeeklyVelocity(username, events, { windowWeeks: 8 });

  return (
    <main className="min-h-screen w-full px-4 sm:px-8 lg:px-12 pt-[130px] pb-24">
      <VelocityClient
        initialReport={report}
        displayName={passport.name || `@${username}`}
        isPrivate={passport.isPrivate}
      />
    </main>
  );
}
