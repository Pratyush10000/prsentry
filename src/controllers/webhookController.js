const Review = require('../models/Review');
const { verifySignature } = require('../github/signature');
const { toEvent } = require('../review/processor');
const { webhookEventLabel } = require('../metrics');

const REVIEW_ACTIONS = new Set(['opened', 'synchronize', 'reopened', 'ready_for_review']);

const createWebhookHandler = ({ config, enqueueReview, publish, metrics }) => async (req, res) => {
  const event = req.get('x-github-event') || 'unknown';
  const deliveryId = req.get('x-github-delivery') || null;
  const count = (result) => metrics.webhooks.inc({ event: webhookEventLabel(event), result });

  if (!verifySignature(config.github.webhookSecret, req.body, req.get('x-hub-signature-256'))) {
    count('bad_signature');
    return res.status(401).json({ error: 'Invalid signature' });
  }

  let payload;
  try {
    payload = JSON.parse(req.body.toString('utf8'));
  } catch {
    count('bad_payload');
    return res.status(400).json({ error: 'Invalid JSON payload' });
  }

  if (event === 'ping') {
    count('ping');
    return res.status(200).json({ ok: true, message: 'pong' });
  }

  if (event !== 'pull_request') {
    count('ignored');
    return res.status(202).json({ ignored: true, reason: `event ${event} not handled` });
  }

  const pr = payload.pull_request;
  const repo = payload.repository?.full_name;
  if (!pr || !repo) {
    count('bad_payload');
    return res.status(400).json({ error: 'Missing pull_request or repository' });
  }
  if (!REVIEW_ACTIONS.has(payload.action)) {
    count('ignored');
    return res.status(202).json({ ignored: true, reason: `action ${payload.action} not reviewed` });
  }
  if (pr.draft) {
    count('ignored');
    return res.status(202).json({ ignored: true, reason: 'draft pull request' });
  }
  if (config.github.allowedRepos.length && !config.github.allowedRepos.includes(repo.toLowerCase())) {
    count('ignored');
    return res.status(202).json({ ignored: true, reason: 'repository not allowed' });
  }

  let review;
  try {
    review = await Review.create({
      deliveryId,
      repo,
      prNumber: pr.number,
      title: pr.title,
      body: pr.body || '',
      author: pr.user?.login,
      prUrl: pr.html_url,
      headSha: pr.head?.sha,
      action: payload.action
    });
  } catch (err) {
    if (err.code === 11000) {
      count('duplicate');
      return res.status(200).json({ duplicate: true, reason: 'commit already reviewed' });
    }
    throw err;
  }

  await enqueueReview(review._id.toString());
  publish({ type: 'review_updated', review: toEvent(review) });
  count('queued');
  return res.status(202).json({ queued: true, reviewId: review._id.toString() });
};

module.exports = { createWebhookHandler, REVIEW_ACTIONS };
