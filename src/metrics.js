const client = require('prom-client');

const WEBHOOK_EVENTS = ['pull_request', 'ping'];

const webhookEventLabel = (event) => (WEBHOOK_EVENTS.includes(event) ? event : 'other');

const createMetrics = (role) => {
  const registry = new client.Registry();
  registry.setDefaultLabels({ service: `prsentry-${role}` });
  client.collectDefaultMetrics({ register: registry });

  const webhooks = new client.Counter({
    name: 'prsentry_webhooks_total',
    help: 'GitHub webhook deliveries by event and result',
    labelNames: ['event', 'result'],
    registers: [registry]
  });
  const queueJobs = new client.Gauge({
    name: 'prsentry_queue_jobs',
    help: 'Jobs in the review queues by state',
    labelNames: ['queue', 'state'],
    registers: [registry]
  });
  const reviews = new client.Counter({
    name: 'prsentry_reviews_total',
    help: 'Review jobs by outcome',
    labelNames: ['outcome'],
    registers: [registry]
  });
  const duration = new client.Histogram({
    name: 'prsentry_review_duration_seconds',
    help: 'End-to-end review job duration',
    buckets: [1, 2, 5, 10, 20, 30, 60, 120],
    registers: [registry]
  });
  const tokens = new client.Counter({
    name: 'prsentry_llm_tokens_total',
    help: 'LLM tokens used',
    labelNames: ['type'],
    registers: [registry]
  });
  const cost = new client.Counter({
    name: 'prsentry_llm_cost_usd_total',
    help: 'Estimated LLM spend in USD',
    registers: [registry]
  });
  const findings = new client.Counter({
    name: 'prsentry_findings_total',
    help: 'Findings reported by severity',
    labelNames: ['severity'],
    registers: [registry]
  });

  for (const event of [...WEBHOOK_EVENTS, 'other']) webhooks.inc({ event, result: 'bad_signature' }, 0);
  for (const outcome of ['completed', 'failed', 'retried']) reviews.inc({ outcome }, 0);
  for (const type of ['prompt', 'completion']) tokens.inc({ type }, 0);
  for (const severity of ['critical', 'warning', 'info']) findings.inc({ severity }, 0);

  const recordSuccess = ({ durationMs, usage, costUsd, findings: list }) => {
    reviews.inc({ outcome: 'completed' });
    duration.observe(durationMs / 1000);
    tokens.inc({ type: 'prompt' }, usage.promptTokens);
    tokens.inc({ type: 'completion' }, usage.completionTokens);
    cost.inc(costUsd);
    for (const f of list) findings.inc({ severity: f.severity });
  };

  const recordFailure = ({ final }) => {
    reviews.inc({ outcome: final ? 'failed' : 'retried' });
  };

  return { registry, webhooks, queueJobs, recordSuccess, recordFailure };
};

module.exports = { createMetrics, webhookEventLabel };
