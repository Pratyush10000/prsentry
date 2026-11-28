const crypto = require('crypto');
const mongoose = require('mongoose');
const Review = require('../models/Review');
const { toEvent } = require('../review/processor');

const LIST_FIELDS = 'repo prNumber title author prUrl headSha status risk findings costUsd promptTokens completionTokens durationMs error commentUrl createdAt updatedAt';

const listReviews = async (req, res) => {
  const filter = {};
  if (typeof req.query.repo === 'string' && req.query.repo) filter.repo = req.query.repo;
  if (typeof req.query.status === 'string' && req.query.status) filter.status = req.query.status;
  const limit = Math.min(Math.max(Number.parseInt(req.query.limit, 10) || 50, 1), 200);
  const reviews = await Review.find(filter).sort({ createdAt: -1 }).limit(limit).select(LIST_FIELDS).lean();
  res.json({ reviews });
};

const getReview = async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) return res.status(400).json({ error: 'Invalid review id' });
  const review = await Review.findById(req.params.id).lean();
  if (!review) return res.status(404).json({ error: 'Review not found' });
  res.json({ review });
};

const getStats = async (req, res) => {
  const since = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
  const [totals] = await Review.aggregate([
    {
      $group: {
        _id: null,
        total: { $sum: 1 },
        completed: { $sum: { $cond: [{ $eq: ['$status', 'completed'] }, 1, 0] } },
        failed: { $sum: { $cond: [{ $eq: ['$status', 'failed'] }, 1, 0] } },
        pending: { $sum: { $cond: [{ $in: ['$status', ['queued', 'processing']] }, 1, 0] } },
        highRisk: { $sum: { $cond: [{ $eq: ['$risk', 'high'] }, 1, 0] } },
        findings: { $sum: { $size: { $ifNull: ['$findings', []] } } },
        tokens: { $sum: { $add: ['$promptTokens', '$completionTokens'] } },
        costUsd: { $sum: '$costUsd' },
        avgDurationMs: { $avg: '$durationMs' }
      }
    }
  ]);
  const daily = await Review.aggregate([
    { $match: { createdAt: { $gte: since } } },
    {
      $group: {
        _id: { $dateToString: { format: '%Y-%m-%d', date: '$createdAt' } },
        reviews: { $sum: 1 },
        costUsd: { $sum: '$costUsd' }
      }
    },
    { $sort: { _id: 1 } }
  ]);
  const { _id, ...rest } = totals || {};
  res.json({
    totals: {
      total: 0, completed: 0, failed: 0, pending: 0, highRisk: 0, findings: 0, tokens: 0, costUsd: 0, avgDurationMs: null,
      ...rest
    },
    daily: Array.from({ length: 7 }, (_, i) => {
      const date = new Date(Date.now() - (6 - i) * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
      const found = daily.find((d) => d._id === date);
      return { date, reviews: found?.reviews || 0, costUsd: found?.costUsd || 0 };
    })
  });
};

const safeEqual = (a, b) => {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && crypto.timingSafeEqual(left, right);
};

const createRetryHandler = ({ config, enqueueReview, publish }) => async (req, res) => {
  if (!config.adminToken) return res.status(403).json({ error: 'Retry is disabled: ADMIN_TOKEN is not set' });
  const header = req.get('authorization') || '';
  if (!safeEqual(header, `Bearer ${config.adminToken}`)) return res.status(401).json({ error: 'Unauthorized' });
  if (!mongoose.isValidObjectId(req.params.id)) return res.status(400).json({ error: 'Invalid review id' });

  const review = await Review.findOneAndUpdate(
    { _id: req.params.id, status: { $in: ['failed', 'completed'] } },
    { status: 'queued', error: null },
    { returnDocument: 'after' }
  );
  if (!review) return res.status(409).json({ error: 'Review not found or still in progress' });
  await enqueueReview(review._id.toString());
  publish({ type: 'review_updated', review: toEvent(review) });
  res.status(202).json({ queued: true, reviewId: review._id.toString() });
};

module.exports = { listReviews, getReview, getStats, createRetryHandler };
