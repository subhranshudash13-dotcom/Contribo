export type VelocityEventType = 'pr' | 'commit' | 'review' | 'issue';

export interface VelocityEvent {
  timestamp: string | Date;
  type?: VelocityEventType;
  weight?: number;
}

export interface WeeklyVelocityBucket {
  weekStart: string;
  weekLabel: string;
  count: number;
  weightedScore: number;
  weekendCount: number;
  offHoursCount: number;
  isBurstAnomaly: boolean;
}

export type PacingTier = 'Sustainable' | 'Elevated Load' | 'Burnout Risk';

export interface VelocityReport {
  username: string;
  windowWeeks: number;
  rolling4WeekAvg: number;
  fourWeekMedian: number;
  peakWeekCount: number;
  burstRatio: number;
  weekendRatio: number;
  offHoursRatio: number;
  totalEvents: number;
  activeWeeks: number;
  inactiveWeeks: number;
  pacingTier: PacingTier;
  pacingScore: number;
  buckets: WeeklyVelocityBucket[];
  recommendations: string[];
  analyzedAt: string;
}

const MS_PER_DAY = 86_400_000;
const MS_PER_WEEK = 7 * MS_PER_DAY;

function getUtcWeekStart(date: Date): Date {
  const utc = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  const day = utc.getUTCDay();
  const diffToMonday = day === 0 ? -6 : 1 - day;
  utc.setUTCDate(utc.getUTCDate() + diffToMonday);
  return utc;
}

function formatWeekLabel(isoDate: string): string {
  const d = new Date(`${isoDate}T00:00:00Z`);
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return `${months[d.getUTCMonth()]} ${d.getUTCDate()}`;
}

export function computeMedian(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid];
  return Number(((sorted[mid - 1] + sorted[mid]) / 2).toFixed(2));
}

function round2(n: number): number {
  return Number(n.toFixed(2));
}

export function analyzeWeeklyVelocity(
  username: string,
  events: VelocityEvent[],
  options?: { now?: Date; windowWeeks?: number }
): VelocityReport {
  const now = options?.now ? new Date(options.now) : new Date();
  const windowWeeks = Math.min(26, Math.max(4, Math.floor(options?.windowWeeks ?? 8)));
  const currentWeekStart = getUtcWeekStart(now);
  const earliestWeekStart = new Date(currentWeekStart.getTime() - (windowWeeks - 1) * MS_PER_WEEK);

  const bucketsMap = new Map<string, WeeklyVelocityBucket>();
  const orderedKeys: string[] = [];

  for (let i = 0; i < windowWeeks; i += 1) {
    const start = new Date(earliestWeekStart.getTime() + i * MS_PER_WEEK);
    const key = start.toISOString().slice(0, 10);
    orderedKeys.push(key);
    bucketsMap.set(key, {
      weekStart: key,
      weekLabel: formatWeekLabel(key),
      count: 0,
      weightedScore: 0,
      weekendCount: 0,
      offHoursCount: 0,
      isBurstAnomaly: false,
    });
  }

  let totalEvents = 0;
  let totalWeekend = 0;
  let totalOffHours = 0;

  for (const ev of events) {
    const d = ev.timestamp instanceof Date ? ev.timestamp : new Date(ev.timestamp);
    if (Number.isNaN(d.getTime())) continue;
    const weekKey = getUtcWeekStart(d).toISOString().slice(0, 10);
    const bucket = bucketsMap.get(weekKey);
    if (!bucket) continue;

    const weight = typeof ev.weight === 'number' && Number.isFinite(ev.weight) && ev.weight > 0 ? ev.weight : 1;
    const day = d.getUTCDay();
    const hour = d.getUTCHours();
    const isWeekend = day === 0 || day === 6;
    const isOffHours = hour < 6 || hour >= 22;

    bucket.count += 1;
    bucket.weightedScore = round2(bucket.weightedScore + weight);
    if (isWeekend) {
      bucket.weekendCount += 1;
      totalWeekend += 1;
    }
    if (isOffHours) {
      bucket.offHoursCount += 1;
      totalOffHours += 1;
    }
    totalEvents += 1;
  }

  const buckets = orderedKeys.map((k) => bucketsMap.get(k)!);
  const recent4 = buckets.slice(-4).map((b) => b.count);
  const rolling4WeekAvg = round2(recent4.reduce((sum, v) => sum + v, 0) / recent4.length);
  const fourWeekMedian = computeMedian(recent4);

  const allCounts = buckets.map((b) => b.count);
  const peakWeekCount = Math.max(0, ...allCounts);
  const burstRatio =
    fourWeekMedian > 0
      ? round2(peakWeekCount / fourWeekMedian)
      : peakWeekCount > 0
        ? round2(peakWeekCount)
        : 0;

  const weekendRatio = totalEvents > 0 ? round2(totalWeekend / totalEvents) : 0;
  const offHoursRatio = totalEvents > 0 ? round2(totalOffHours / totalEvents) : 0;

  const activeWeeks = buckets.filter((b) => b.count > 0).length;
  const inactiveWeeks = windowWeeks - activeWeeks;

  const burstThreshold = Math.max(4, fourWeekMedian * 2.0);
  for (const bucket of buckets) {
    bucket.isBurstAnomaly = bucket.count > burstThreshold;
  }

  let pacingTier: PacingTier = 'Sustainable';
  if (
    burstRatio >= 2.5 ||
    (weekendRatio >= 0.45 && totalEvents >= 6) ||
    (offHoursRatio >= 0.5 && totalEvents >= 6) ||
    (rolling4WeekAvg >= 12 && inactiveWeeks >= 2)
  ) {
    pacingTier = 'Burnout Risk';
  } else if (
    burstRatio >= 1.75 ||
    (weekendRatio >= 0.3 && totalEvents >= 4) ||
    (offHoursRatio >= 0.35 && totalEvents >= 4) ||
    rolling4WeekAvg >= 8
  ) {
    pacingTier = 'Elevated Load';
  }

  // Health score: 100 is perfectly steady sustainable cadence; penalize burst spikes & off-hours crunch.
  let pacingScore = 100;
  if (totalEvents === 0) {
    pacingScore = 75;
  } else {
    if (burstRatio > 1.5) pacingScore -= Math.min(35, (burstRatio - 1.5) * 18);
    if (weekendRatio > 0.25) pacingScore -= Math.min(25, (weekendRatio - 0.25) * 50);
    if (offHoursRatio > 0.3) pacingScore -= Math.min(20, (offHoursRatio - 0.3) * 40);
    if (inactiveWeeks > windowWeeks / 2 && peakWeekCount >= 5) pacingScore -= 10;
    pacingScore = Math.max(10, Math.min(100, Math.round(pacingScore)));
  }

  const recommendations: string[] = [];
  if (totalEvents === 0) {
    recommendations.push(
      'No contribution events recorded in this window. Start with 1-2 small PRs per week to establish a steady baseline.'
    );
  } else {
    if (burstRatio >= 2.0) {
      recommendations.push(
        `Peak week (${peakWeekCount} events) is ${burstRatio}x your 4-week median (${fourWeekMedian}). Split large PRs into smaller weekly milestones to avoid crunch cycles.`
      );
    }
    if (weekendRatio >= 0.3) {
      recommendations.push(
        `${Math.round(weekendRatio * 100)}% of activity occurred on weekends. Reserve at least one full rest day per week to prevent contributor fatigue.`
      );
    }
    if (offHoursRatio >= 0.35) {
      recommendations.push(
        `${Math.round(offHoursRatio * 100)}% of commits/PRs occurred late at night (22:00-06:00 UTC). Shift review & coding blocks earlier to protect sleep consistency.`
      );
    }
    if (inactiveWeeks >= 3 && peakWeekCount >= 4) {
      recommendations.push(
        `Detected ${inactiveWeeks} inactive weeks alongside high-output spikes. Aim for 2-4 focused contributions per week rather than sporadic sprints.`
      );
    }
    if (recommendations.length === 0) {
      recommendations.push(
        'Cadence is well-balanced across weeks with healthy weekday distribution. Maintain your current 4-week rolling pace.'
      );
    }
  }

  return {
    username,
    windowWeeks,
    rolling4WeekAvg,
    fourWeekMedian,
    peakWeekCount,
    burstRatio,
    weekendRatio,
    offHoursRatio,
    totalEvents,
    activeWeeks,
    inactiveWeeks,
    pacingTier,
    pacingScore,
    buckets,
    recommendations,
    analyzedAt: now.toISOString(),
  };
}
