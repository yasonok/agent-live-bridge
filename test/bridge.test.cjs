'use strict';
const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const path = require('node:path');

const { parseArgs, usage } = require('../lib/args.cjs');
const { AcpClient } = require('../lib/acp-client.cjs');
const { HttpBridge, composeMessage } = require('../lib/http-bridge.cjs');

const FAKE_CLI = path.join(__dirname, '..', 'fixtures', 'fake-acp-cli.cjs');

// ---------------------------------------------------------------- arguments
test('parseArgs reads flags and values', () => {
  const parsed = parseArgs(['push', '--session', 'abc', '--text', 'hello world']);
  assert.equal(parsed.command, 'push');
  assert.equal(parsed.options.session, 'abc');
  assert.equal(parsed.options.text, 'hello world');
});

test('parseArgs keeps a flag without a value as true', () => {
  const parsed = parseArgs(['read', '--session', 'abc', '--verbose']);
  assert.equal(parsed.options.verbose, 'true');
});

test('parseArgs reports an unknown command', () => {
  const parsed = parseArgs(['nope']);
  assert.equal(parsed.command, 'error');
  assert.match(parsed.message, /unknown command/);
});

test('parseArgs needs a valid acp mode', () => {
  assert.equal(parseArgs(['acp', 'bogus']).command, 'error');
  assert.equal(parseArgs(['acp', 'run', 's1', '/tmp']).options.mode, 'run');
});

test('usage lists every command', () => {
  const text = usage();
  for (const name of ['acp', 'push', 'read', 'cancel', 'watch']) {
    assert.ok(text.includes(name), `usage should mention ${name}`);
  }
});

// --------------------------------------------------------------------- ACP
test('the ACP client talks to a stdio agent and gets the last answer', async () => {
  const client = new AcpClient({ cli: FAKE_CLI }).start();
  try {
    await client.initialize();
    const session = await client.newSession('/tmp');
    assert.equal(session.sessionId, 'session-1');
    const reply = await client.prompt('session-1', 'what is up');
    assert.equal(reply.text, 'the answer');
    assert.equal(reply.history.length, 1);
    assert.equal(reply.history[0].text, 'older message');
    assert.equal(reply.stopReason, 'end_turn');
  } finally {
    client.close();
  }
});

test('the ACP client surfaces protocol errors', async () => {
  const client = new AcpClient({ cli: FAKE_CLI }).start();
  try {
    await client.initialize();
    await assert.rejects(() => client.loadSession('session-1', '/wrong'), /cwd does not match/);
  } finally {
    client.close();
  }
});

test('the ACP client lists sessions and enqueues a message', async () => {
  const client = new AcpClient({ cli: FAKE_CLI }).start();
  try {
    await client.initialize();
    const list = await client.listSessions();
    assert.equal(list.sessions[0].sessionId, 'session-1');
    const queued = await client.enqueue('session-1', 'later');
    assert.equal(queued.itemId, 'item-1');
  } finally {
    client.close();
  }
});

// -------------------------------------------------------------------- HTTP
function startServer(handler) {
  return new Promise((resolve) => {
    const server = http.createServer(handler);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({ server, base: `http://127.0.0.1:${port}` });
    });
  });
}

test('push sends the message and returns the queue item id', async () => {
  const seen = [];
  const { server, base } = await startServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => {
      seen.push({ method: req.method, url: req.url, body: JSON.parse(body || '{}') });
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ itemId: 'item-42', status: 'queued' }));
    });
  });
  try {
    const bridge = new HttpBridge({ baseUrl: base, sessionId: 'session-1' });
    const result = await bridge.push('hello');
    assert.equal(result.itemId, 'item-42');
    assert.equal(result.status, 'queued');
    assert.equal(seen[0].method, 'POST');
    assert.equal(seen[0].url, '/sessions/session-1/messages');
    assert.equal(seen[0].body.content, 'hello');
  } finally {
    server.close();
  }
});

test('read returns the messages of a session', async () => {
  const { server, base } = await startServer((req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ messages: [{ id: 'm1', content: 'hi', at: '2026-01-01T00:00:00Z' }] }));
  });
  try {
    const bridge = new HttpBridge({ baseUrl: base, sessionId: 'session-1' });
    const result = await bridge.read({ limit: 3 });
    assert.equal(result.messages.length, 1);
    assert.equal(result.messages[0].content, 'hi');
  } finally {
    server.close();
  }
});

test('cancel removes a queued message', async () => {
  const seen = [];
  const { server, base } = await startServer((req, res) => {
    seen.push(`${req.method} ${req.url}`);
    res.writeHead(204);
    res.end();
  });
  try {
    const bridge = new HttpBridge({ baseUrl: base, sessionId: 'session-1' });
    const result = await bridge.cancel('item-42');
    assert.equal(result.cancelled, true);
    assert.deepEqual(seen, ['DELETE /sessions/session-1/messages/item-42']);
  } finally {
    server.close();
  }
});

test('a failing request raises an error with the status code', async () => {
  const { server, base } = await startServer((req, res) => {
    res.writeHead(401, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: 'unauthorized' }));
  });
  try {
    const bridge = new HttpBridge({ baseUrl: base, sessionId: 'session-1' });
    await assert.rejects(() => bridge.push('hello'), (err) => {
      assert.equal(err.status, 401);
      return true;
    });
  } finally {
    server.close();
  }
});

test('the bearer token is sent when one is configured', async () => {
  const seen = [];
  const { server, base } = await startServer((req, res) => {
    seen.push(req.headers.authorization);
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ itemId: 'x', status: 'queued' }));
  });
  try {
    const bridge = new HttpBridge({ baseUrl: base, sessionId: 's', token: 'change-me' });
    await bridge.push('hello');
    assert.equal(seen[0], 'Bearer change-me');
  } finally {
    server.close();
  }
});

// ------------------------------------------------------------ message shape
test('a sender is always an object, never a plain string', () => {
  const payload = composeMessage('hello', { sessionId: 's1', deviceName: 'laptop', agentName: 'bot' });
  assert.equal(payload.content, 'hello');
  assert.equal(typeof payload.sender, 'object');
  assert.equal(payload.sender.session_id, 's1');
  assert.equal(payload.sender.agent_name, 'bot');
  assert.equal(payload.sender.title, '');
});

test('a message without a sender has no sender field', () => {
  const payload = composeMessage('hello');
  assert.equal(payload.content, 'hello');
  assert.equal('sender' in payload, false);
});

// ------------------------------------------------------------ edge cases
const { spawn } = require('node:child_process');

const BIN = path.join(__dirname, '..', 'bin', 'agent-bridge.cjs');
const SILENT_CLI = path.join(__dirname, '..', 'fixtures', 'silent-acp-cli.cjs');

function runCli(args, env = {}, input = '') {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [BIN, ...args], {
      env: { ...process.env, ...env },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.on('close', (code) => resolve({ code, stdout, stderr }));
    child.stdin.end(input);
  });
}

test('parseArgs without a command shows the help', () => {
  assert.equal(parseArgs([]).command, 'help');
  assert.equal(parseArgs(['--help']).command, 'help');
  assert.equal(parseArgs(['-h']).command, 'help');
  assert.equal(parseArgs(undefined).command, 'help');
});

test('parseArgs reads a value that contains spaces', () => {
  const parsed = parseArgs(['push', '--text', 'a b c', '--session', 's1']);
  assert.equal(parsed.options.text, 'a b c');
  assert.equal(parsed.options.session, 's1');
  const trailing = parseArgs(['read', '--session']);
  assert.equal(trailing.options.session, 'true');
});

test('parseArgs rejects acp without a mode', () => {
  const parsed = parseArgs(['acp']);
  assert.equal(parsed.command, 'error');
  assert.match(parsed.message, /acp needs a mode/);
});

test('a request times out when the agent never answers', async () => {
  const client = new AcpClient({ cli: SILENT_CLI, timeout: 300 }).start();
  try {
    await assert.rejects(() => client.initialize(), /timeout on initialize/);
  } finally {
    client.close();
  }
});

test('pending requests fail when the agent cli exits', async () => {
  const client = new AcpClient({ cli: SILENT_CLI, timeout: 5000 }).start();
  try {
    const pending = client.initialize();
    client.proc.kill();
    await assert.rejects(() => pending, /agent cli exited/);
  } finally {
    client.close();
  }
});

test('a request before start is an error', () => {
  const client = new AcpClient({ cli: FAKE_CLI });
  assert.throws(() => client.request('initialize', {}), /client not started/);
});

test('noise on stdout that is not JSON is ignored', async () => {
  const client = new AcpClient({ cli: FAKE_CLI }).start();
  try {
    client._onData('this is not json\n\n');
    await client.initialize();
    const session = await client.newSession('/tmp');
    assert.equal(session.sessionId, 'session-1');
  } finally {
    client.close();
  }
});

test('a prompt with no text chunks returns empty text', async () => {
  const client = new AcpClient({ cli: FAKE_CLI }).start();
  try {
    client.request = async () => ({ stopReason: 'end_turn' });
    const reply = await client.prompt('s', 'hello');
    assert.equal(reply.text, '');
    assert.deepEqual(reply.history, []);
    assert.equal(reply.stopReason, 'end_turn');
  } finally {
    client.close();
  }
});

test('http errors carry the status and the body', async () => {
  const { server, base } = await startServer((req, res) => {
    res.writeHead(500, { 'content-type': 'text/plain' });
    res.end('boom');
  });
  try {
    const bridge = new HttpBridge({ baseUrl: base, sessionId: 's' });
    await assert.rejects(() => bridge.read(), (err) => {
      assert.equal(err.status, 500);
      assert.deepEqual(err.payload, { raw: 'boom' });
      return true;
    });
  } finally {
    server.close();
  }
});

test('an empty response body is not a crash', async () => {
  const { server, base } = await startServer((req, res) => {
    res.writeHead(204);
    res.end();
  });
  try {
    const bridge = new HttpBridge({ baseUrl: base, sessionId: 's' });
    const result = await bridge.read();
    assert.deepEqual(result.messages, []);
  } finally {
    server.close();
  }
});

test('session ids are url encoded and a trailing slash on the base is fine', async () => {
  const seen = [];
  const { server, base } = await startServer((req, res) => {
    seen.push(req.url);
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ itemId: 'i' }));
  });
  try {
    const bridge = new HttpBridge({ baseUrl: base + '/', sessionId: 'a/b c' });
    await bridge.push('');
    assert.deepEqual(seen, ['/sessions/a%2Fb%20c/messages']);
  } finally {
    server.close();
  }
});

test('no bearer header is sent when no token is configured', async () => {
  const seen = [];
  const { server, base } = await startServer((req, res) => {
    seen.push(req.headers.authorization);
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end('{}');
  });
  const saved = process.env.AGENT_BRIDGE_TOKEN;
  delete process.env.AGENT_BRIDGE_TOKEN;
  try {
    const bridge = new HttpBridge({ baseUrl: base, sessionId: 's' });
    await bridge.push('hello');
    assert.equal(seen[0], undefined);
  } finally {
    if (saved !== undefined) process.env.AGENT_BRIDGE_TOKEN = saved;
    server.close();
  }
});

test('the CLI rejects an unknown command with exit code 1', async () => {
  const result = await runCli(['nope']);
  assert.equal(result.code, 1);
  assert.match(result.stderr, /unknown command: nope/);
});

test('the CLI shows the usage when called without arguments', async () => {
  const result = await runCli([]);
  assert.equal(result.code, 0);
  assert.match(result.stdout, /Usage: agent-bridge/);
});

test('push without --text is rejected before any request', async () => {
  const result = await runCli(['push', '--session', 's1'], { AGENT_BRIDGE_URL: 'http://127.0.0.1:1' });
  assert.equal(result.code, 1);
  assert.match(result.stderr, /push needs --session and --text/);
});

test('push through the CLI reaches the HTTP service', async () => {
  const seen = [];
  const { server, base } = await startServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => {
      seen.push(JSON.parse(body || '{}'));
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ itemId: 'item-7' }));
    });
  });
  try {
    const result = await runCli(['push', '--session', 's1', '--text', 'hi', '--url', base],
      { AGENT_BRIDGE_TOKEN: '' });
    assert.equal(result.code, 0);
    assert.deepEqual(JSON.parse(result.stdout), { itemId: 'item-7', status: 'queued' });
    assert.equal(seen[0].content, 'hi');
  } finally {
    server.close();
  }
});

test('a connection failure is reported by the CLI instead of crashing', async () => {
  const result = await runCli(['read', '--session', 's1', '--url', 'http://127.0.0.1:1']);
  assert.equal(result.code, 1);
  assert.match(result.stderr, /^FAIL /);
});
