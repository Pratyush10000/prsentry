const test = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const { io: ioClient } = require('socket.io-client');
const { sign } = require('../src/github/signature');
const { startMockUpstream, startStack, stopStack, waitFor } = require('./helpers/harness');

const SECRET = 'test-webhook-secret';
const ADMIN = 'test-admin-token';
const PORT = 4000 + Math.floor(Math.random() * 1000);
const API = `http://127.0.0.1:${PORT}`;
const runId = Date.now();

let upstream;
let stack;

const prPayload = (repo, number, sha, overrides = {}) => ({
  action: 'opened',
  repository: { full_name: repo },
  pull_request: {
    number,
    title: `PR ${number}`,
    body: 'test body',
    draft: false,
    html_url: `https://github.com/${repo}/pull/${number}`,
    user: { login: 'dev' },
    head: { sha },
    ...overrides
  }
});

const sendWebhook = (payload, { event = 'pull_request', secret = SECRET } = {}) => {
  const body = JSON.stringify(payload);
  return request(API)
    .post('/webhooks/github')
    .set('Content-Type', 'application/json')
    .set('X-GitHub-Event', event)
    .set('X-GitHub-Delivery', `d-${Math.random()}`)
    .set('X-Hub-Signature-256', sign(secret, Buffer.from(body)))
    .send(body);
};

const waitForStatus = (id, statuses, timeout = 30000) =>
  waitFor(
    async () => {
      const res = await request(API).get(`/api/reviews/${id}`);
      return statuses.includes(res.body.review?.status) ? res.body.review : false;
    },
    { timeout, label: `review ${id} -> ${statuses.join('|')}` }
  );

test.before(async () => {
  upstream = await startMockUpstream();
  stack = await startStack({
    PORT: String(PORT),
    WORKER_METRICS_PORT: String(PORT + 1),
    MONGO_URI: process.env.MONGO_URI || `mongodb://localhost:27017/prsentry_test_${runId}`,
    REDIS_URI: process.env.REDIS_URI || 'redis://localhost:6379',
    QUEUE_PREFIX: `prsentry-test-${runId}`,
    GITHUB_WEBHOOK_SECRET: SECRET,
    GITHUB_TOKEN: 'fake-token',
    GITHUB_API_URL: `${upstream.url}/gh`,
    AI_API_KEY: 'fake-key',
    AI_BASE_URL: `${upstream.url}/llm`,
    AI_MODEL: 'mock-model',
    ADMIN_TOKEN: ADMIN,
    ALLOWED_REPOS: '',
    POST_COMMENTS: 'true',
    JOB_ATTEMPTS: '2',
    JOB_BACKOFF_MS: '200',
    PUBLIC_URL: 'https://prsentry.example.com'
  });
});

test.after(async () => {
  if (stack) await stopStack(stack.children);
  if (upstream) upstream.server.close();
});

test('health reports mongo and redis ok', async () => {
  const res = await request(API).get('/health');
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.checks, { mongo: 'ok', redis: 'ok' });
});

test('rejects webhook with bad signature', async () => {
  const res = await sendWebhook(prPayload('acme/app', 1, 'abc'), { secret: 'wrong' });
  assert.equal(res.status, 401);
});

test('answers ping and ignores unrelated events, actions and drafts', async () => {
  assert.equal((await sendWebhook({ zen: 'hi' }, { event: 'ping' })).body.message, 'pong');
  assert.equal((await sendWebhook({}, { event: 'issues' })).body.ignored, true);
  const closed = await sendWebhook({ ...prPayload('acme/app', 2, 'c1'), action: 'closed' });
  assert.equal(closed.status, 202);
  assert.equal(closed.body.ignored, true);
  const draft = await sendWebhook(prPayload('acme/app', 3, 'd1', { draft: true }));
  assert.match(draft.body.reason, /draft/);
});

test('reviews a PR end to end and posts one comment', async () => {
  const res = await sendWebhook(prPayload('acme/app', 10, 'sha-10'));
  assert.equal(res.status, 202);
  assert.equal(res.body.queued, true);

  const review = await waitForStatus(res.body.reviewId, ['completed', 'failed']);
  assert.equal(review.status, 'completed', review.error);
  assert.equal(review.risk, 'high');
  assert.equal(review.findings.length, 2);
  assert.equal(review.findings[0].severity, 'critical');
  assert.equal(review.findings[1].file, '');
  assert.deepEqual(review.filesReviewed, ['src/db.js']);
  assert.deepEqual(review.filesSkipped, ['package-lock.json']);
  assert.equal(review.promptTokens, 1200);
  assert.equal(review.costUsd, 0.000945);
  assert.match(review.commentUrl, /issuecomment-/);

  const comments = upstream.state.comments.filter((c) => c.repo === 'acme/app' && c.pr === 10);
  assert.equal(comments.length, 1);
  assert.match(comments[0].body, /<!-- prsentry-review -->/);
  assert.match(comments[0].body, /SQL injection/);
  assert.match(comments[0].body, /prsentry\.example\.com/);
});

test('duplicate commit is not reviewed twice; new commit updates the same comment', async () => {
  const dup = await sendWebhook(prPayload('acme/app', 10, 'sha-10'));
  assert.equal(dup.status, 200);
  assert.equal(dup.body.duplicate, true);

  const next = await sendWebhook({ ...prPayload('acme/app', 10, 'sha-11'), action: 'synchronize' });
  assert.equal(next.status, 202);
  const review = await waitForStatus(next.body.reviewId, ['completed', 'failed']);
  assert.equal(review.status, 'completed', review.error);

  const comments = upstream.state.comments.filter((c) => c.repo === 'acme/app' && c.pr === 10);
  assert.equal(comments.length, 1);
  assert.equal(comments[0].edits, 1);
});

test('failing LLM retries, then lands in failed state; admin retry is guarded', async () => {
  const res = await sendWebhook(prPayload('acme/broken', 5, 'sha-b'));
  const review = await waitForStatus(res.body.reviewId, ['failed', 'completed']);
  assert.equal(review.status, 'failed');
  assert.equal(review.attempts, 2);
  assert.match(review.error, /400|rejected/);

  const unauth = await request(API).post(`/api/reviews/${review._id}/retry`).set('Authorization', 'Bearer nope');
  assert.equal(unauth.status, 401);

  upstream.state.failRepos.delete('acme/broken');
  const retry = await request(API).post(`/api/reviews/${review._id}/retry`).set('Authorization', `Bearer ${ADMIN}`);
  assert.equal(retry.status, 202);
  const done = await waitForStatus(review._id, ['completed']);
  assert.equal(done.error, null);
});

test('live updates use WebSocket only and reach a dashboard socket', async () => {
  const polling = await fetch(`${API}/socket.io/?EIO=4&transport=polling`);
  assert.equal(polling.status, 400);

  const socket = ioClient(API, { transports: ['websocket'], reconnection: false });
  try {
    await new Promise((resolve, reject) => {
      socket.once('connect', resolve);
      socket.once('connect_error', reject);
    });
    const events = [];
    socket.on('review_updated', (event) => events.push(event));

    const res = await sendWebhook(prPayload('acme/app', 30, 'sha-30'));
    assert.equal(res.status, 202);
    await waitFor(
      () => events.some((e) => e.id === res.body.reviewId && e.status === 'completed'),
      { label: 'completed review event on the socket' }
    );
  } finally {
    socket.close();
  }
});

test('stats, list and metrics reflect processed reviews', async () => {
  const stats = await request(API).get('/api/stats');
  assert.equal(stats.status, 200);
  assert.ok(stats.body.totals.completed >= 3);
  assert.ok(stats.body.totals.costUsd > 0);
  assert.equal(stats.body.daily.length, 7);

  const list = await request(API).get('/api/reviews?repo=acme/app');
  assert.ok(list.body.reviews.length >= 2);
  assert.ok(list.body.reviews.every((r) => r.repo === 'acme/app'));

  assert.equal((await request(API).get('/api/reviews/not-an-id')).status, 400);

  assert.equal((await sendWebhook({ zen: 'x' }, { event: 'made-up-event-123', secret: 'wrong' })).status, 401);

  const metrics = await request(API).get('/metrics');
  assert.match(metrics.text, /prsentry_webhooks_total\{event="pull_request",result="queued"[,}]/);
  assert.match(metrics.text, /prsentry_webhooks_total\{event="other",result="bad_signature",service="prsentry-api"\} 1/);
  assert.doesNotMatch(metrics.text, /made-up-event-123/);

  const workerMetrics = await fetch(`http://127.0.0.1:${PORT + 1}/metrics`).then((r) => r.text());
  assert.match(workerMetrics, /prsentry_reviews_total\{outcome="completed"[,}]/);
  assert.match(workerMetrics, /prsentry_llm_tokens_total/);
});

test('dashboard is served', async () => {
  const res = await request(API).get('/');
  assert.equal(res.status, 200);
  assert.match(res.text, /PRSentry/);
});
