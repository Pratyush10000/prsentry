const http = require('http');
const { Server } = require('socket.io');
const config = require('./src/config');
const { connectDB, disconnectDB, isDBReady } = require('./src/config/db');
const { createRedisConnection, EVENTS_CHANNEL } = require('./src/config/redis');
const { createQueues } = require('./src/queue');
const { createMetrics } = require('./src/metrics');
const { createApp } = require('./src/app');

const start = async () => {
  await connectDB();

  const queues = createQueues();
  const publisher = createRedisConnection('publisher');
  const subscriber = createRedisConnection('subscriber');
  const metrics = createMetrics('api');

  const publish = (event) => {
    publisher.publish(EVENTS_CHANNEL, JSON.stringify(event)).catch((err) => {
      console.error('Failed to publish event:', err.message);
    });
  };

  const checkHealth = async () => {
    let redis = 'down';
    try {
      redis = (await queues.connection.ping()) === 'PONG' ? 'ok' : 'down';
    } catch {
      redis = 'down';
    }
    return { mongo: isDBReady() ? 'ok' : 'down', redis };
  };

  const refreshQueueGauge = async () => {
    for (const [name, queue] of [['review', queues.reviewQueue], ['dead', queues.deadLetterQueue]]) {
      const counts = await queue.getJobCounts('waiting', 'active', 'delayed', 'failed', 'completed');
      for (const [state, value] of Object.entries(counts)) metrics.queueJobs.set({ queue: name, state }, value);
    }
  };

  const app = createApp({ config, enqueueReview: queues.enqueueReview, publish, metrics, checkHealth });
  const server = http.createServer(app);
  const io = new Server(server, { transports: ['websocket'] });

  await subscriber.subscribe(EVENTS_CHANNEL);
  subscriber.on('message', (channel, message) => {
    if (channel !== EVENTS_CHANNEL) return;
    try {
      const event = JSON.parse(message);
      io.emit(event.type, event.review);
    } catch (err) {
      console.error('Bad event on channel:', err.message);
    }
  });

  const gaugeTimer = setInterval(() => {
    refreshQueueGauge().catch((err) => console.error('Queue gauge refresh failed:', err.message));
  }, 5000);

  server.listen(config.port, () => {
    console.log(`PRSentry API listening on port ${config.port}`);
  });

  let shuttingDown = false;
  const shutdown = async (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`${signal} received, shutting down API`);
    clearInterval(gaugeTimer);
    const force = setTimeout(() => process.exit(1), 10000);
    force.unref();
    io.close();
    await new Promise((resolve) => server.close(resolve));
    await queues.close();
    await subscriber.quit();
    await publisher.quit();
    await disconnectDB();
    process.exit(0);
  };

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
};

start().catch((err) => {
  console.error('API failed to start:', err);
  process.exit(1);
});
