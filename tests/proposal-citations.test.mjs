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

const { verifyProposalCitations } = sourceLoader().load(
  'src/lib/proposals/citation-verifier.ts'
);

test('verifyProposalCitations extracts, normalizes, and deduplicates URLs across sections', () => {
  const report = verifyProposalCitations('prop-1', {
    summary: 'See https://github.com/subhranshudash13-dotcom/Contribo/pull/189.',
    architecture: 'Matches https://github.com/subhranshudash13-dotcom/Contribo/pull/189/?utm_source=test!',
  });

  assert.equal(report.totalFound, 2);
  assert.equal(report.uniqueCount, 1);
  assert.equal(report.duplicateCount, 1);
  assert.equal(report.validCount, 1);
  assert.equal(
    report.citations[0].canonicalUrl,
    'https://github.com/subhranshudash13-dotcom/Contribo/pull/189'
  );
  assert.deepEqual(report.citations[0].sections, ['summary', 'architecture']);
  assert.equal(report.citations[0].category, 'github_pr_issue');
});

test('verifyProposalCitations rejects localhost and example.com placeholders', () => {
  const report = verifyProposalCitations('prop-2', {
    testing: 'Hit http://localhost:3000/api/test and https://example.com/docs.',
  });

  assert.equal(report.uniqueCount, 2);
  assert.equal(report.invalidCount, 2);
  assert.equal(report.validCount, 0);
  assert.ok(report.citations.every((c) => c.status === 'invalid'));
  assert.equal(report.completenessScore, 0);
});

test('verifyProposalCitations parses RFC and arXiv identifiers and builds Markdown + BibTeX', () => {
  const report = verifyProposalCitations('prop-3', {
    summary: 'Follows RFC 9110 and arXiv:2305.10601 with https://github.com/org/repo/issues/42.',
  });

  assert.equal(report.uniqueCount, 3);
  assert.equal(report.validCount, 3);
  assert.ok(report.completenessScore >= 60);
  assert.ok(report.markdownAppendix.includes('## References'));
  assert.ok(report.markdownAppendix.includes('https://datatracker.ietf.org/doc/html/rfc9110'));
  assert.ok(report.bibtexAppendix.includes('@misc{'));
  assert.ok(report.bibtexAppendix.includes('https://arxiv.org/abs/2305.10601'));
});

test('verifyProposalCitations flags empty fragments and http warnings', () => {
  const report = verifyProposalCitations('prop-4', {
    architecture: 'Check http://docs.python.org/3/library/asyncio.html and https://nextjs.org/docs#',
  });

  assert.equal(report.warningCount, 2);
  assert.equal(report.invalidCount, 0);
});

test('POST /api/proposals/[id]/citations validates payload and returns report', async () => {
  const mockNextServer = {
    NextResponse: {
      json: (data, init = {}) =>
        new Response(JSON.stringify(data), {
          status: init.status || 200,
          headers: { 'content-type': 'application/json', ...(init.headers || {}) },
        }),
    },
  };

  const { POST } = sourceLoader({
    'next/server': mockNextServer,
  }).load('src/app/api/proposals/[id]/citations/route.ts');

  const badReq = new Request('http://localhost/api/proposals/demo/citations', {
    method: 'POST',
    body: JSON.stringify({}),
  });
  const badRes = await POST(badReq, { params: { id: 'demo' } });
  assert.equal(badRes.status, 400);

  const okReq = new Request('http://localhost/api/proposals/demo/citations', {
    method: 'POST',
    body: JSON.stringify({
      sections: {
        summary: 'Based on RFC 5545 and https://github.com/subhranshudash13-dotcom/Contribo/pull/189',
      },
    }),
  });
  const okRes = await POST(okReq, { params: { id: 'demo' } });
  assert.equal(okRes.status, 200);
  const body = await okRes.json();
  assert.equal(body.proposalId, 'demo');
  assert.equal(body.validCount, 2);
});
