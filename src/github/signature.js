const crypto = require('crypto');

const sign = (secret, payload) =>
  `sha256=${crypto.createHmac('sha256', secret).update(payload).digest('hex')}`;

const verifySignature = (secret, payload, header) => {
  if (!secret || !payload || typeof header !== 'string') return false;
  const expected = Buffer.from(sign(secret, payload));
  const received = Buffer.from(header);
  return expected.length === received.length && crypto.timingSafeEqual(expected, received);
};

module.exports = { sign, verifySignature };
