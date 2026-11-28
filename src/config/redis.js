const Redis = require('ioredis');
const config = require('./index');

const createRedisConnection = (name) => {
  const connection = new Redis(config.redisUri, {
    maxRetriesPerRequest: null,
    tls: config.redisUri.startsWith('rediss://') ? {} : undefined
  });
  connection.on('error', (err) => {
    console.error(`[redis:${name}] ${err.message}`);
  });
  return connection;
};

const EVENTS_CHANNEL = `${config.queuePrefix}:review-events`;

module.exports = { createRedisConnection, EVENTS_CHANNEL };
