const estimateCost = ({ promptTokens, completionTokens }, { priceInputPerM, priceOutputPerM }) => {
  const cost = (promptTokens * priceInputPerM + completionTokens * priceOutputPerM) / 1_000_000;
  return Math.round(cost * 1_000_000) / 1_000_000;
};

module.exports = { estimateCost };
