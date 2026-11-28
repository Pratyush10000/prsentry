const path = require('path');
const express = require('express');
const { createWebhookHandler } = require('./controllers/webhookController');
const { listReviews, getReview, getStats, createRetryHandler } = require('./controllers/reviewController');

const createApp = ({ config, enqueueReview, publish, metrics, checkHealth }) => {
  const app = express();
  app.disable('x-powered-by');

  app.post(
    '/webhooks/github',
    express.raw({ type: '*/*', limit: '5mb' }),
    createWebhookHandler({ config, enqueueReview, publish, metrics })
  );

  app.use(express.json({ limit: '100kb' }));

  app.get('/health', async (req, res) => {
    const checks = await checkHealth();
    const healthy = Object.values(checks).every((v) => v === 'ok');
    res.status(healthy ? 200 : 503).json({ status: healthy ? 'ok' : 'degraded', checks });
  });

  app.get('/metrics', async (req, res) => {
    res.set('Content-Type', metrics.registry.contentType);
    res.send(await metrics.registry.metrics());
  });

  app.get('/api/reviews', listReviews);
  app.get('/api/reviews/:id', getReview);
  app.post('/api/reviews/:id/retry', createRetryHandler({ config, enqueueReview, publish }));
  app.get('/api/stats', getStats);

  app.use(express.static(path.join(__dirname, '..', 'public')));

  app.use((req, res) => res.status(404).json({ error: 'Not found' }));

  app.use((err, req, res, next) => {
    if (res.headersSent) return next(err);
    if (err.type === 'entity.too.large') return res.status(413).json({ error: 'Payload too large' });
    console.error('Unhandled error:', err);
    res.status(500).json({ error: 'Internal server error' });
  });

  return app;
};

module.exports = { createApp };
