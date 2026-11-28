const test = require('node:test');
const assert = require('node:assert/strict');
const { createMetrics, webhookEventLabel } = require('../../src/metrics');

test('metrics: labelled counters start at zero so the first event shows up in increase()', async () => {
  const { registry } = createMetrics('test');
  const text = await registry.metrics();
  assert.match(text, /prsentry_reviews_total\{outcome="failed",service="prsentry-test"\} 0/);
  assert.match(text, /prsentry_reviews_total\{outcome="completed",service="prsentry-test"\} 0/);
  assert.match(text, /prsentry_reviews_total\{outcome="retried",service="prsentry-test"\} 0/);
  assert.match(text, /prsentry_webhooks_total\{event="other",result="bad_signature",service="prsentry-test"\} 0/);
  assert.match(text, /prsentry_llm_tokens_total\{type="prompt",service="prsentry-test"\} 0/);
  assert.match(text, /prsentry_findings_total\{severity="critical",service="prsentry-test"\} 0/);
});

test('metrics: unknown webhook event names share one label value', () => {
  assert.equal(webhookEventLabel('pull_request'), 'pull_request');
  assert.equal(webhookEventLabel('ping'), 'ping');
  assert.equal(webhookEventLabel('made-up-event-123'), 'other');
  assert.equal(webhookEventLabel(undefined), 'other');
});
