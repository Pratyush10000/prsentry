const dotenv = require('dotenv');

dotenv.config({ quiet: true });

const num = (value, fallback) => {
  const parsed = Number(value);
  return Number.isFinite(parsed) && value !== '' && value !== undefined ? parsed : fallback;
};

const list = (value) =>
  (value || '')
    .split(',')
    .map((item) => item.trim().toLowerCase())
    .filter(Boolean);

const config = {
  port: num(process.env.PORT, 3000),
  workerMetricsPort: num(process.env.WORKER_METRICS_PORT, 9100),
  mongoUri: process.env.MONGO_URI || 'mongodb://localhost:27017/prsentry',
  redisUri: process.env.REDIS_URI || 'redis://localhost:6379',
  queuePrefix: process.env.QUEUE_PREFIX || 'prsentry',
  adminToken: process.env.ADMIN_TOKEN || '',
  publicUrl: (process.env.PUBLIC_URL || '').replace(/\/$/, ''),
  github: {
    token: process.env.GITHUB_TOKEN || '',
    apiUrl: (process.env.GITHUB_API_URL || 'https://api.github.com').replace(/\/$/, ''),
    webhookSecret: process.env.GITHUB_WEBHOOK_SECRET || '',
    allowedRepos: list(process.env.ALLOWED_REPOS),
    postComments: process.env.POST_COMMENTS !== 'false'
  },
  ai: {
    apiKey: process.env.AI_API_KEY || '',
    baseUrl: process.env.AI_BASE_URL || 'https://api.groq.com/openai/v1',
    model: process.env.AI_MODEL || 'llama-3.3-70b-versatile',
    timeoutMs: num(process.env.AI_TIMEOUT_MS, 60000),
    priceInputPerM: num(process.env.PRICE_INPUT_PER_M, 0.59),
    priceOutputPerM: num(process.env.PRICE_OUTPUT_PER_M, 0.79)
  },
  review: {
    maxDiffChars: num(process.env.MAX_DIFF_CHARS, 60000),
    maxFiles: num(process.env.MAX_FILES, 50),
    attempts: num(process.env.JOB_ATTEMPTS, 3),
    backoffMs: num(process.env.JOB_BACKOFF_MS, 5000),
    concurrency: num(process.env.WORKER_CONCURRENCY, 2)
  }
};

module.exports = config;
