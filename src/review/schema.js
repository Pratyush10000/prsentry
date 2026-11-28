const SEVERITIES = ['critical', 'warning', 'info'];
const CATEGORIES = ['bug', 'security', 'performance', 'maintainability', 'style'];
const RISKS = ['low', 'medium', 'high'];

const pick = (value, allowed, fallback) => {
  const lowered = typeof value === 'string' ? value.toLowerCase().trim() : '';
  return allowed.includes(lowered) ? lowered : fallback;
};

const str = (value, max) => (typeof value === 'string' ? value.trim().slice(0, max) : '');

const extractJSON = (content) => {
  if (typeof content !== 'string') throw new Error('LLM returned no content');
  try {
    return JSON.parse(content);
  } catch {
    const match = content.match(/\{[\s\S]*\}/);
    if (!match) throw new Error('LLM response contained no JSON object');
    return JSON.parse(match[0]);
  }
};

const normalizeReview = (raw, includedFiles) => {
  if (!raw || typeof raw !== 'object') throw new Error('LLM response is not an object');
  const known = new Set(includedFiles);
  const findings = (Array.isArray(raw.findings) ? raw.findings : [])
    .filter((f) => f && typeof f === 'object' && str(f.title, 200))
    .slice(0, 25)
    .map((f) => {
      const line = Number.parseInt(f.line, 10);
      const file = str(f.file, 300);
      return {
        file: known.size === 0 || known.has(file) ? file : '',
        line: Number.isInteger(line) && line > 0 ? line : null,
        severity: pick(f.severity, SEVERITIES, 'info'),
        category: pick(f.category, CATEGORIES, 'maintainability'),
        title: str(f.title, 200),
        detail: str(f.detail, 1500),
        suggestion: str(f.suggestion, 1500)
      };
    });

  const order = { critical: 0, warning: 1, info: 2 };
  findings.sort((a, b) => order[a.severity] - order[b.severity]);

  const derivedRisk = findings.some((f) => f.severity === 'critical')
    ? 'high'
    : findings.some((f) => f.severity === 'warning')
      ? 'medium'
      : 'low';

  return {
    summary: str(raw.summary, 2000) || 'No summary provided.',
    risk: pick(raw.risk, RISKS, derivedRisk),
    findings
  };
};

module.exports = { extractJSON, normalizeReview, SEVERITIES, CATEGORIES, RISKS };
