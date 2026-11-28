const mongoose = require('mongoose');

const findingSchema = new mongoose.Schema(
  {
    file: String,
    line: Number,
    severity: { type: String, enum: ['critical', 'warning', 'info'] },
    category: String,
    title: String,
    detail: String,
    suggestion: String
  },
  { _id: false }
);

const reviewSchema = new mongoose.Schema(
  {
    deliveryId: { type: String, index: true },
    repo: { type: String, required: true, index: true },
    prNumber: { type: Number, required: true },
    title: String,
    body: String,
    author: String,
    prUrl: String,
    headSha: { type: String, required: true },
    action: String,
    status: {
      type: String,
      enum: ['queued', 'processing', 'completed', 'failed'],
      default: 'queued',
      index: true
    },
    attempts: { type: Number, default: 0 },
    summary: String,
    risk: { type: String, enum: ['low', 'medium', 'high'] },
    findings: [findingSchema],
    model: String,
    promptTokens: { type: Number, default: 0 },
    completionTokens: { type: Number, default: 0 },
    costUsd: { type: Number, default: 0 },
    filesReviewed: [String],
    filesSkipped: [String],
    additions: Number,
    deletions: Number,
    truncated: Boolean,
    commentUrl: String,
    error: String,
    durationMs: Number,
    completedAt: Date
  },
  { timestamps: true }
);

reviewSchema.index({ repo: 1, prNumber: 1, headSha: 1 }, { unique: true });
reviewSchema.index({ createdAt: -1 });

module.exports = mongoose.models.Review || mongoose.model('Review', reviewSchema);
