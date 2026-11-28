const COMMENT_MARKER = '<!-- prsentry-review -->';
const MAX_FILE_PAGES = 3;

class GitHubError extends Error {
  constructor(message, status) {
    super(message);
    this.name = 'GitHubError';
    this.status = status;
  }
}

const createGitHubClient = ({ token, apiUrl }) => {
  const request = async (method, path, body) => {
    const res = await fetch(`${apiUrl}${path}`, {
      method,
      headers: {
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'prsentry',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(body ? { 'Content-Type': 'application/json' } : {})
      },
      body: body ? JSON.stringify(body) : undefined
    });
    if (!res.ok) {
      const text = await res.text();
      throw new GitHubError(`GitHub ${method} ${path} failed: ${res.status} ${text.slice(0, 200)}`, res.status);
    }
    return res.status === 204 ? null : res.json();
  };

  const listPullFiles = async (repo, prNumber) => {
    const files = [];
    for (let page = 1; page <= MAX_FILE_PAGES; page += 1) {
      const batch = await request('GET', `/repos/${repo}/pulls/${prNumber}/files?per_page=100&page=${page}`);
      files.push(...batch);
      if (batch.length < 100) break;
    }
    return files;
  };

  const upsertReviewComment = async (repo, prNumber, body) => {
    const fullBody = `${COMMENT_MARKER}\n${body}`;
    const comments = await request('GET', `/repos/${repo}/issues/${prNumber}/comments?per_page=100`);
    const existing = comments.find((c) => typeof c.body === 'string' && c.body.includes(COMMENT_MARKER));
    if (existing) {
      const updated = await request('PATCH', `/repos/${repo}/issues/comments/${existing.id}`, { body: fullBody });
      return { id: updated.id, url: updated.html_url, updated: true };
    }
    const created = await request('POST', `/repos/${repo}/issues/${prNumber}/comments`, { body: fullBody });
    return { id: created.id, url: created.html_url, updated: false };
  };

  return { listPullFiles, upsertReviewComment };
};

module.exports = { createGitHubClient, GitHubError, COMMENT_MARKER };
