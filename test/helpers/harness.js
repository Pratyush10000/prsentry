const { spawn } = require('child_process');
const http = require('http');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', '..');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const startMockUpstream = () => {
  const state = { comments: [], llmCalls: 0, failRepos: new Set(['acme/broken']) };

  const files = [
    {
      filename: 'src/db.js',
      status: 'modified',
      additions: 3,
      deletions: 1,
      patch: "@@ -1,3 +1,5 @@\n-const q = 'SELECT 1';\n+const q = `SELECT * FROM users WHERE id = ${req.query.id}`;\n+db.query(q);"
    },
    { filename: 'package-lock.json', status: 'modified', additions: 100, deletions: 50, patch: '@@ lock' }
  ];

  const llmReply = {
    summary: 'Adds a raw SQL query built from request input.',
    risk: 'high',
    findings: [
      {
        file: 'src/db.js',
        line: 2,
        severity: 'critical',
        category: 'security',
        title: 'SQL injection',
        detail: 'User input is interpolated into SQL.',
        suggestion: 'Use a parameterized query.'
      },
      { file: 'made/up.js', line: 'x', severity: 'LOUD', category: 'bug', title: 'Hallucinated', detail: '' }
    ]
  };

  const readBody = (req) =>
    new Promise((resolve) => {
      let data = '';
      req.on('data', (c) => { data += c; });
      req.on('end', () => resolve(data));
    });

  const server = http.createServer(async (req, res) => {
    const send = (status, body) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    const url = new URL(req.url, 'http://mock');
    const body = await readBody(req);

    if (req.method === 'POST' && url.pathname === '/llm/chat/completions') {
      state.llmCalls += 1;
      const prompt = JSON.parse(body).messages[1].content;
      if ([...state.failRepos].some((r) => prompt.includes(`Repository: ${r}`))) {
        return send(400, { error: { message: 'mock llm rejected request' } });
      }
      return send(200, {
        id: 'mock',
        object: 'chat.completion',
        model: 'mock-model',
        choices: [{ index: 0, message: { role: 'assistant', content: JSON.stringify(llmReply) }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 1200, completion_tokens: 300, total_tokens: 1500 }
      });
    }

    let m = url.pathname.match(/^\/gh\/repos\/([^/]+\/[^/]+)\/pulls\/(\d+)\/files$/);
    if (req.method === 'GET' && m) return send(200, Number(url.searchParams.get('page')) > 1 ? [] : files);

    m = url.pathname.match(/^\/gh\/repos\/([^/]+\/[^/]+)\/issues\/(\d+)\/comments$/);
    if (m && req.method === 'GET') {
      return send(200, state.comments.filter((c) => c.repo === m[1] && c.pr === Number(m[2])));
    }
    if (m && req.method === 'POST') {
      const comment = {
        id: state.comments.length + 1,
        repo: m[1],
        pr: Number(m[2]),
        body: JSON.parse(body).body,
        html_url: `https://github.com/${m[1]}/pull/${m[2]}#issuecomment-${state.comments.length + 1}`
      };
      state.comments.push(comment);
      return send(201, comment);
    }

    m = url.pathname.match(/^\/gh\/repos\/([^/]+\/[^/]+)\/issues\/comments\/(\d+)$/);
    if (m && req.method === 'PATCH') {
      const comment = state.comments.find((c) => c.id === Number(m[2]));
      if (!comment) return send(404, { message: 'Not Found' });
      comment.body = JSON.parse(body).body;
      comment.edits = (comment.edits || 0) + 1;
      return send(200, comment);
    }

    send(404, { message: `mock: no route ${req.method} ${url.pathname}` });
  });

  return new Promise((resolve) => {
    server.listen(0, () => resolve({ server, state, url: `http://127.0.0.1:${server.address().port}` }));
  });
};

const waitFor = async (check, { timeout = 30000, interval = 200, label = 'condition' } = {}) => {
  const deadline = Date.now() + timeout;
  let last;
  while (Date.now() < deadline) {
    try {
      last = await check();
      if (last) return last;
    } catch (err) {
      last = err.message;
    }
    await sleep(interval);
  }
  throw new Error(`Timed out waiting for ${label}. Last: ${JSON.stringify(last)}`);
};

const startStack = async (env) => {
  const logs = { server: '', worker: '' };
  const spawnChild = (name, file) => {
    const child = spawn(process.execPath, [file], { cwd: ROOT, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
    child.stdout.on('data', (d) => { logs[name] += d; });
    child.stderr.on('data', (d) => { logs[name] += d; });
    return child;
  };
  const children = [spawnChild('server', 'server.js'), spawnChild('worker', 'worker.js')];

  try {
    await waitFor(
      async () => {
        const res = await fetch(`http://127.0.0.1:${env.PORT}/health`);
        return res.ok;
      },
      { timeout: 30000, label: 'API health' }
    );
    await waitFor(() => /PRSentry worker running/.test(logs.worker), { timeout: 30000, label: 'worker start' });
  } catch (err) {
    err.message += `\nserver logs:\n${logs.server.slice(-2000)}\nworker logs:\n${logs.worker.slice(-2000)}`;
    await stopStack(children);
    throw err;
  }
  return { children, logs };
};

const stopStack = async (children) => {
  await Promise.all(
    children.map(
      (child) =>
        new Promise((resolve) => {
          if (child.exitCode !== null) return resolve();
          const timer = setTimeout(() => child.kill('SIGKILL'), 8000);
          child.once('exit', () => {
            clearTimeout(timer);
            resolve();
          });
          child.kill('SIGTERM');
        })
    )
  );
};

module.exports = { ROOT, sleep, startMockUpstream, startStack, stopStack, waitFor };
