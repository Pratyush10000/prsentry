const ICONS = { critical: '🔴', warning: '🟡', info: '🔵' };
const RISK_LABEL = { low: '🟢 Low', medium: '🟡 Medium', high: '🔴 High' };

const formatComment = ({ summary, risk, findings, model, usage, costUsd, diff, dashboardUrl }) => {
  const lines = ['## 🛡️ PRSentry review', '', `**Risk:** ${RISK_LABEL[risk] || risk}`, '', summary, ''];

  if (findings.length === 0) {
    lines.push('No issues found in the reviewed changes. ✅', '');
  } else {
    const counts = ['critical', 'warning', 'info']
      .map((s) => [s, findings.filter((f) => f.severity === s).length])
      .filter(([, n]) => n > 0)
      .map(([s, n]) => `${n} ${s}`)
      .join(' · ');
    lines.push(`### Findings (${counts})`, '');
    for (const f of findings) {
      const where = f.file ? ` — \`${f.file}${f.line ? `:${f.line}` : ''}\`` : '';
      lines.push(`<details><summary>${ICONS[f.severity]} <b>${escapeHtml(f.title)}</b> <i>(${f.category})</i>${where}</summary>`, '');
      if (f.detail) lines.push(f.detail, '');
      if (f.suggestion) lines.push(`**Suggestion:** ${f.suggestion}`, '');
      lines.push('</details>', '');
    }
  }

  const notes = [];
  if (diff.truncated) notes.push('diff was truncated');
  if (diff.skipped.length) notes.push(`${diff.skipped.length} file(s) skipped (lockfiles, binaries, generated)`);
  lines.push('---');
  lines.push(
    `<sub>Reviewed ${diff.included.length} file(s) with \`${model}\` · ${usage.promptTokens + usage.completionTokens} tokens · ~$${costUsd.toFixed(4)}${notes.length ? ` · ${notes.join(', ')}` : ''}${dashboardUrl ? ` · [dashboard](${dashboardUrl})` : ''}</sub>`
  );
  return lines.join('\n');
};

const escapeHtml = (text) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

module.exports = { formatComment };
