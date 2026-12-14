import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const root = fileURLToPath(new URL('../', import.meta.url));
const require = createRequire(import.meta.url);

function sourceLoader(mocks = {}) {
  const cache = new Map();
  function load(filename) {
    const resolved = path.resolve(root, filename);
    if (cache.has(resolved)) return cache.get(resolved).exports;
    const mod = { exports: {} };
    cache.set(resolved, mod);
    const compiled = ts.transpileModule(fs.readFileSync(resolved, 'utf8'), {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2020,
        jsx: ts.JsxEmit.ReactJSX,
        esModuleInterop: true,
      },
    }).outputText;
    const localRequire = (id) => {
      if (Object.hasOwn(mocks, id)) return mocks[id];
      if (!id.startsWith('@/') && !id.startsWith('.')) return require(id);
      const base = id.startsWith('@/')
        ? path.join(root, 'src', id.slice(2))
        : path.resolve(path.dirname(resolved), id);
      const target = ['.ts', '.tsx'].map((ext) => base + ext).find(fs.existsSync);
      assert.ok(target, `Cannot resolve production module ${id}`);
      return load(target);
    };
    vm.runInThisContext(`(function(require, module, exports) {\n${compiled}\n})`, {
      filename: resolved,
    })(localRequire, mod, mod.exports);
    return mod.exports;
  }
  return { load };
}

const { analyzeWeeklyVelocity, computeMedian } = sourceLoader().load(
  'src/lib/passport/velocity-monitor.ts'
);

test('computeMedian handles empty, odd, and even arrays accurately', () => {
  assert.equal(computeMedian([]), 0);
  assert.equal(computeMedian([7]), 7);
  assert.equal(computeMedian([1, 5, 3]), 3);
  assert.equal(computeMedian([2, 4, 6, 8]), 5);
});

test('analyzeWeeklyVelocity handles zero-activity edge case gracefully', () => {
  const now = new Date('2026-11-25T12:00:00Z');
  const report = analyzeWeeklyVelocity('alice', [], { now, windowWeeks: 8 });

  assert.equal(report.username, 'alice');
  assert.equal(report.windowWeeks, 8);
  assert.equal(report.buckets.length, 8);
  assert.equal(report.totalEvents, 0);
  assert.equal(report.burstRatio, 0);
  assert.equal(report.pacingTier, 'Sustainable');
  assert.equal(report.inactiveWeeks, 8);
  assert.ok(report.recommendations[0].includes('No contribution events'));
});

test('analyzeWeeklyVelocity classifies steady weekday cadence as Sustainable', () => {
  const now = new Date('2026-11-25T15:00:00Z');
  const events = [];
  for (let w = 0; w < 4; w += 1) {
    const wed = new Date(now.getTime() - w * 7 * 86_400_000);
    wed.setUTCHours(14, 0, 0, 0);
    const thu = new Date(wed.getTime() + 86_400_000);
    thu.setUTCHours(15, 0, 0, 0);
    events.push({ timestamp: wed, type: 'pr' });
    events.push({ timestamp: thu, type: 'commit' });
  }

  const report = analyzeWeeklyVelocity('steady_dev', events, { now, windowWeeks: 8 });
  assert.equal(report.rolling4WeekAvg, 2);
  assert.equal(report.fourWeekMedian, 2);
  assert.equal(report.peakWeekCount, 2);
  assert.equal(report.burstRatio, 1);
  assert.equal(report.weekendRatio, 0);
  assert.equal(report.offHoursRatio, 0);
  assert.equal(report.pacingTier, 'Sustainable');
  assert.equal(report.buckets.some((b) => b.isBurstAnomaly), false);
});

test('analyzeWeeklyVelocity detects crunch burst anomalies and Burnout Risk', () => {
  const now = new Date('2026-11-25T15:00:00Z');
  const events = [];

  for (let w = 1; w <= 3; w += 1) {
    const base = new Date(now.getTime() - w * 7 * 86_400_000);
    base.setUTCHours(11, 0, 0, 0);
    events.push({ timestamp: base });
    events.push({ timestamp: new Date(base.getTime() + 3_600_000) });
  }

  for (let i = 0; i < 10; i += 1) {
    const d = new Date(now.getTime() - i * 3_600_000);
    events.push({ timestamp: d });
  }

  const report = analyzeWeeklyVelocity('crunch_dev', events, { now, windowWeeks: 8 });
  assert.equal(report.fourWeekMedian, 2);
  assert.equal(report.peakWeekCount, 10);
  assert.equal(report.burstRatio, 5);
  assert.equal(report.pacingTier, 'Burnout Risk');
  assert.equal(report.buckets[report.buckets.length - 1].isBurstAnomaly, true);
  assert.ok(report.recommendations.some((r) => r.includes('Peak week')));
});

test('analyzeWeeklyVelocity flags high weekend and off-hours concentration', () => {
  const now = new Date('2026-11-25T15:00:00Z');
  const sundayLate = new Date('2026-11-22T23:30:00Z');
  const saturdayLate = new Date('2026-11-21T02:00:00Z');
  const events = [
    { timestamp: sundayLate },
    { timestamp: sundayLate },
    { timestamp: sundayLate },
    { timestamp: saturdayLate },
    { timestamp: saturdayLate },
    { timestamp: saturdayLate },
  ];

  const report = analyzeWeeklyVelocity('night_owl', events, { now, windowWeeks: 4 });
  assert.equal(report.weekendRatio, 1);
  assert.equal(report.offHoursRatio, 1);
  assert.equal(report.pacingTier, 'Burnout Risk');
  assert.ok(report.recommendations.some((r) => r.includes('weekends')));
  assert.ok(report.recommendations.some((r) => r.includes('late at night')));
});

test('GET /api/passport/[username]/velocity validates username, privacy, and returns report', async () => {
  const mockNextServer = {
    NextResponse: {
      json: (data, init = {}) =>
        new Response(JSON.stringify(data), {
          status: init.status || 200,
          headers: { 'content-type': 'application/json', ...(init.headers || {}) },
        }),
    },
  };

  const { GET } = sourceLoader({
    'next/server': mockNextServer,
    '@/lib/repositories/passport': {
      getPublicPassport: async (u) => {
        if (u === 'missing_user') return null;
        if (u === 'private_user') return { isPrivate: true, username: u };
        return { isPrivate: false, username: u, githubUsername: u, targetOrganizations: [] };
      },
    },
    '@/lib/github/activity-sync': {
      getOrSyncUserActivity: async () => ({
        items: [
          { type: 'PR', createdAt: new Date().toISOString(), isTargetOrg: true },
          { type: 'REVIEW', createdAt: new Date().toISOString(), isTargetOrg: false },
        ],
      }),
    },
  }).load('src/app/api/passport/[username]/velocity/route.ts');

  const badRes = await GET(new Request('http://localhost/api/passport/@@@/velocity'), {
    params: { username: '@@@' },
  });
  assert.equal(badRes.status, 400);

  const missingRes = await GET(new Request('http://localhost/api/passport/missing_user/velocity'), {
    params: { username: 'missing_user' },
  });
  assert.equal(missingRes.status, 404);

  const privRes = await GET(new Request('http://localhost/api/passport/private_user/velocity'), {
    params: { username: 'private_user' },
  });
  assert.equal(privRes.status, 200);
  const privBody = await privRes.json();
  assert.equal(privBody.isPrivate, true);

  const okRes = await GET(new Request('http://localhost/api/passport/alice/velocity?weeks=12'), {
    params: { username: 'alice' },
  });
  assert.equal(okRes.status, 200);
  const okBody = await okRes.json();
  assert.equal(okBody.report.windowWeeks, 12);
  assert.equal(okBody.report.totalEvents, 2);
});
