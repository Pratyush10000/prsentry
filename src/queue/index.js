const { Queue } = require('bullmq');
const config = require('../config');
const { createRedisConnection } = require('../config/redis');

const REVIEW_QUEUE = 'pr-review';
const DEAD_LETTER_QUEUE = 'pr-review-dead';

const createQueues = () => {
  const connection = createRedisConnection('queue');
  const reviewQueue = new Queue(REVIEW_QUEUE, {
    connection,
    prefix: config.queuePrefix,
    defaultJobOptions: {
      attempts: config.review.attempts,
      backoff: { type: 'exponential', delay: config.review.backoffMs },
      removeOnComplete: { count: 1000 },
      removeOnFail: { count: 1000 }
    }
  });
  const deadLetterQueue = new Queue(DEAD_LETTER_QUEUE, {
    connection,
    prefix: config.queuePrefix,
    defaultJobOptions: { removeOnComplete: { count: 5000 } }
  });

  const enqueueReview = (reviewId) =>
    reviewQueue.add('review', { reviewId }, { jobId: `review-${reviewId}-${Date.now()}` });

  const close = async () => {
    await reviewQueue.close();
    await deadLetterQueue.close();
    await connection.quit();
  };

  return { reviewQueue, deadLetterQueue, enqueueReview, connection, close };
};

module.exports = { createQueues, REVIEW_QUEUE, DEAD_LETTER_QUEUE };
