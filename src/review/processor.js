const Review = require('../models/Review');
const { buildDiff } = require('./diff');
const { estimateCost } = require('./cost');
const { formatComment } = require('./format');

const createProcessor = ({ github, reviewer, publish, config, metrics }) => {
  const update = async (reviewId, fields) => {
    const review = await Review.findByIdAndUpdate(reviewId, fields, { returnDocument: 'after' });
    if (review) publish({ type: 'review_updated', review: toEvent(review) });
    return review;
  };

  const handle = async (job) => {
    const { reviewId } = job.data;
    const started = Date.now();
    const review = await Review.findById(reviewId);
    if (!review) throw new Error(`Review ${reviewId} not found`);

    await update(reviewId, { status: 'processing', attempts: job.attemptsMade + 1, error: null });

    const files = await github.listPullFiles(review.repo, review.prNumber);
    const diff = buildDiff(files, { maxChars: config.review.maxDiffChars, maxFiles: config.review.maxFiles });

    let result;
    if (diff.included.length === 0) {
      result = {
        summary: 'Only lockfiles, binaries or generated files changed; nothing to review.',
        risk: 'low',
        findings: [],
        usage: { promptTokens: 0, completionTokens: 0 },
        model: config.ai.model
      };
    } else {
      result = await reviewer.review({
        repo: review.repo,
        prNumber: review.prNumber,
        title: review.title,
        body: review.body,
        diff
      });
    }

    const costUsd = estimateCost(result.usage, config.ai);
    let commentUrl = null;
    if (config.github.postComments) {
      const body = formatComment({ ...result, costUsd, diff, dashboardUrl: config.publicUrl });
      const comment = await github.upsertReviewComment(review.repo, review.prNumber, body);
      commentUrl = comment.url;
    }

    const durationMs = Date.now() - started;
    metrics?.recordSuccess({ durationMs, usage: result.usage, costUsd, findings: result.findings });

    return update(reviewId, {
      status: 'completed',
      summary: result.summary,
      risk: result.risk,
      findings: result.findings,
      model: result.model,
      promptTokens: result.usage.promptTokens,
      completionTokens: result.usage.completionTokens,
      costUsd,
      filesReviewed: diff.included,
      filesSkipped: diff.skipped,
      additions: diff.additions,
      deletions: diff.deletions,
      truncated: diff.truncated,
      commentUrl,
      durationMs,
      completedAt: new Date()
    });
  };

  const markFailed = async (job, err, { final }) => {
    const { reviewId } = job.data;
    metrics?.recordFailure({ final });
    if (final) {
      await update(reviewId, { status: 'failed', error: err.message, attempts: job.attemptsMade });
    } else {
      await update(reviewId, { status: 'queued', error: `Attempt ${job.attemptsMade} failed: ${err.message}` });
    }
  };

  return { handle, markFailed };
};

const toEvent = (review) => ({
  id: review._id.toString(),
  repo: review.repo,
  prNumber: review.prNumber,
  title: review.title,
  status: review.status,
  risk: review.risk,
  findingsCount: review.findings?.length || 0,
  costUsd: review.costUsd,
  error: review.error,
  updatedAt: review.updatedAt
});

module.exports = { createProcessor, toEvent };
