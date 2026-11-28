const http = require('http');
const { Worker } = require('bullmq');
const config = require('./src/config');
const { connectDB, disconnectDB } = require('./src/config/db');
const { createRedisConnection, EVENTS_CHANNEL } = require('./src/config/redis');
const { createQueues, REVIEW_QUEUE } = require('./src/queue');
const { createMetrics } = require('./src/metrics');
const { createGitHubClient } = require('./src/github/client');
const { createReviewer } = require('./src/review/llm');
const { createProcessor } = require('./src/review/processor');

const start = async () => {
  await connectDB();

  const queues = createQueues();
  const publisher = createRedisConnection('publisher');
  const workerConnection = createRedisConnection('worker');
  const metrics = createMetrics('worker');

  const publish = (event) => {
    publisher.publish(EVENTS_CHANNEL, JSON.stringify(event)).catch((err) => {
      console.error('Failed to publish event:', err.message);
    });
  };

  const processor = createProcessor({
    github: createGitHubClient(config.github),
    reviewer: createReviewer(config.ai),
    publish,
    config,
    metrics
  });

  const worker = new Worker(REVIEW_QUEUE, (job) => processor.handle(job), {
    connection: workerConnection,
    prefix: config.queuePrefix,
    concurrency: config.review.concurrency
  });

  worker.on('completed', (job) => {
    console.log(`Review job ${job.id} completed`);
  });

  worker.on('failed', async (job, err) => {
    if (!job) return;
    const final = job.attemptsMade >= (job.opts.attempts || 1);
    console.error(`Review job ${job.id} attempt ${job.attemptsMade} failed: ${err.message}`);
    try {
      await processor.markFailed(job, err, { final });
      if (final) {
        await queues.deadLetterQueue.add('dead', {
          ...job.data,
          error: err.message,
          failedAt: new Date().toISOString(),
          attempts: job.attemptsMade
        });
      }
    } catch (markErr) {
      console.error('Failed to record job failure:', markErr.message);
    }
  });

  worker.on('error', (err) => {
    console.error('Worker error:', err.message);
  });

  const metricsServer = http.createServer(async (req, res) => {
    if (req.url === '/metrics') {
      res.setHeader('Content-Type', metrics.registry.contentType);
      res.end(await metrics.registry.metrics());
    } else if (req.url === '/health') {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ status: worker.isRunning() ? 'ok' : 'down' }));
    } else {
      res.statusCode = 404;
      res.end();
    }
  });
  metricsServer.listen(config.workerMetricsPort, () => {
    console.log(`PRSentry worker running (concurrency ${config.review.concurrency}), metrics on ${config.workerMetricsPort}`);
  });

  let shuttingDown = false;
  const shutdown = async (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`${signal} received, draining worker`);
    const force = setTimeout(() => process.exit(1), 30000);
    force.unref();
    await worker.close();
    metricsServer.close();
    await queues.close();
    await workerConnection.quit();
    await publisher.quit();
    await disconnectDB();
    process.exit(0);
  };

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
};

start().catch((err) => {
  console.error('Worker failed to start:', err);
  process.exit(1);
});
