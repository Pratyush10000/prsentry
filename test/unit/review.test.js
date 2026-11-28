const test = require('node:test');
const assert = require('node:assert/strict');
const { sign, verifySignature } = require('../../src/github/signature');
const { buildDiff, shouldSkip } = require('../../src/review/diff');
const { extractJSON, normalizeReview } = require('../../src/review/schema');
const { estimateCost } = require('../../src/review/cost');
const { formatComment } = require('../../src/review/format');

test('signature: accepts valid, rejects tampered or missing', () => {
  const body = Buffer.from('{"a":1}');
  const header = sign('s3cret', body);
  assert.equal(verifySignature('s3cret', body, header), true);
  assert.equal(verifySignature('s3cret', Buffer.from('{"a":2}'), header), false);
  assert.equal(verifySignature('other', body, header), false);
  assert.equal(verifySignature('s3cret', body, undefined), false);
  assert.equal(verifySignature('', body, header), false);
});

test('diff: skips lockfiles, binaries and files without patch', () => {
  assert.equal(shouldSkip('package-lock.json'), true);
  assert.equal(shouldSkip('web/dist/app.js'), true);
  assert.equal(shouldSkip('logo.PNG'), true);
  assert.equal(shouldSkip('src/index.js'), false);

  const diff = buildDiff(
    [
      { filename: 'src/a.js', status: 'modified', additions: 2, deletions: 1, patch: '@@ +a' },
      { filename: 'yarn.lock', status: 'modified', additions: 10, deletions: 0, patch: '@@' },
      { filename: 'img.png', status: 'added', additions: 0, deletions: 0 }
    ],
    { maxChars: 10000, maxFiles: 10 }
  );
  assert.deepEqual(diff.included, ['src/a.js']);
  assert.deepEqual(diff.skipped, ['yarn.lock', 'img.png']);
  assert.equal(diff.truncated, false);
  assert.equal(diff.additions, 12);
  assert.match(diff.text, /--- src\/a\.js \(modified, \+2\/-1\)/);
});

test('diff: truncates by size and file count', () => {
  const big = { filename: 'src/big.js', status: 'modified', additions: 1, deletions: 0, patch: 'x'.repeat(5000) };
  const bySize = buildDiff([big], { maxChars: 1000, maxFiles: 10 });
  assert.equal(bySize.truncated, true);
  assert.ok(bySize.text.length < 1100);
  assert.match(bySize.text, /\[diff truncated\]/);

  const files = [1, 2, 3].map((n) => ({ filename: `f${n}.js`, status: 'added', additions: 1, deletions: 0, patch: '+x' }));
  const byCount = buildDiff(files, { maxChars: 10000, maxFiles: 2 });
  assert.deepEqual(byCount.included, ['f1.js', 'f2.js']);
  assert.deepEqual(byCount.skipped, ['f3.js']);
  assert.equal(byCount.truncated, true);
});

test('schema: extracts JSON wrapped in prose', () => {
  assert.deepEqual(extractJSON('Sure! {"risk":"low"} done'), { risk: 'low' });
  assert.throws(() => extractJSON('no json here'), /no JSON/);
});

test('schema: normalizes untrusted LLM output', () => {
  const review = normalizeReview(
    {
      summary: '  ok  ',
      risk: 'EXTREME',
      findings: [
        { file: 'src/a.js', line: '7', severity: 'Info', category: 'style', title: 'nit' },
        { file: 'invented.js', line: 'x', severity: 'LOUD', category: 'vibes', title: 'bad' },
        { file: 'src/a.js', severity: 'critical', category: 'security', title: 'hole' },
        { title: '' },
        null
      ]
    },
    ['src/a.js']
  );
  assert.equal(review.summary, 'ok');
  assert.equal(review.risk, 'high');
  assert.equal(review.findings.length, 3);
  assert.equal(review.findings[0].severity, 'critical');
  const invented = review.findings.find((f) => f.title === 'bad');
  assert.equal(invented.file, '');
  assert.equal(invented.line, null);
  assert.equal(invented.severity, 'info');
  assert.equal(invented.category, 'maintainability');
  assert.equal(review.findings.find((f) => f.title === 'nit').line, 7);
});

test('cost: per-million pricing', () => {
  assert.equal(estimateCost({ promptTokens: 1_000_000, completionTokens: 0 }, { priceInputPerM: 0.59, priceOutputPerM: 0.79 }), 0.59);
  assert.equal(estimateCost({ promptTokens: 1200, completionTokens: 300 }, { priceInputPerM: 0.59, priceOutputPerM: 0.79 }), 0.000945);
});

test('format: renders findings and escapes titles', () => {
  const body = formatComment({
    summary: 'Summary text',
    risk: 'high',
    findings: [{ file: 'src/a.js', line: 3, severity: 'critical', category: 'security', title: '<script>', detail: 'd', suggestion: 's' }],
    model: 'm',
    usage: { promptTokens: 10, completionTokens: 5 },
    costUsd: 0.0001,
    diff: { included: ['src/a.js'], skipped: ['yarn.lock'], truncated: false },
    dashboardUrl: 'https://example.com'
  });
  assert.match(body, /PRSentry review/);
  assert.match(body, /🔴 High/);
  assert.match(body, /1 critical/);
  assert.match(body, /&lt;script&gt;/);
  assert.match(body, /`src\/a\.js:3`/);
  assert.match(body, /15 tokens/);
  assert.match(body, /1 file\(s\) skipped/);

  const clean = formatComment({
    summary: 's',
    risk: 'low',
    findings: [],
    model: 'm',
    usage: { promptTokens: 1, completionTokens: 1 },
    costUsd: 0,
    diff: { included: [], skipped: [], truncated: false }
  });
  assert.match(clean, /No issues found/);
});
