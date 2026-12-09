#!/usr/bin/env node
'use strict';
// agent-bridge - talk to a live agent session from anywhere.
//
//   agent-bridge acp new [cwd]
//   agent-bridge acp list
//   agent-bridge acp load <sessionId> <cwd>
//   agent-bridge acp run <sessionId> <cwd> <message>
//   agent-bridge acp prompt <sessionId> <message>
//   agent-bridge acp queue <sessionId> <cwd> <message>
//   agent-bridge push --session <id> --text "hello"
//   agent-bridge read --session <id> [--limit 10]
//   agent-bridge cancel --session <id> --item <itemId>

const readline = require('node:readline');
const { parseArgs, usage } = require('../lib/args.cjs');
const { AcpClient } = require('../lib/acp-client.cjs');
const { HttpBridge } = require('../lib/http-bridge.cjs');

function fail(message, code = 1) {
  console.error(message);
  process.exit(code);
}

async function runAcp(options) {
  const client = new AcpClient({ cli: options.cli }).start();
  try {
    await client.initialize();
    const [first, second] = options.positional || [];
    switch (options.mode) {
      case 'new': {
        const result = await client.newSession(first || process.cwd());
        console.log(result.sessionId);
        break;
      }
      case 'list': {
        const result = await client.listSessions();
        const sessions = (result && (result.sessions || result.items)) || [];
        for (const session of sessions) {
          console.log([session.sessionId || session.id, session.title || session.cwd || '',
            session.updatedAt || ''].join('\t'));
        }
        if (!sessions.length) console.log('(no sessions)');
        break;
      }
      case 'load': {
        const result = await client.loadSession(first, second);
        console.log(`LOADED ${JSON.stringify(result || {}).slice(0, 300)}`);
        break;
      }
      case 'run': {
        await client.loadSession(first, second);
        const reply = await client.prompt(first, options.positional.slice(2).join(' '));
        console.log(reply.text.trim() || '(no text chunk)');
        if (reply.stopReason) console.error(`[stopReason] ${reply.stopReason}`);
        break;
      }
      case 'prompt': {
        const reply = await client.prompt(first, second);
        console.log(reply.text.trim() || '(no text chunk)');
        if (reply.stopReason) console.error(`[stopReason] ${reply.stopReason}`);
        break;
      }
      case 'queue': {
        try {
          await client.loadSession(first, second);
        } catch (err) {
          console.log(`LOAD-ERROR ${err.message}`);
        }
        const result = await client.enqueue(first, options.positional.slice(2).join(' '));
        console.log(`QUEUED ${JSON.stringify(result || {}).slice(0, 300)}`);
        break;
      }
      default:
        fail(`unknown acp mode: ${options.mode}`);
    }
  } finally {
    client.close();
  }
}

async function runWatch(options) {
  const bridge = new HttpBridge({
    baseUrl: options.url,
    token: options.token,
    sessionId: options.session,
  });
  const rl = readline.createInterface({ input: process.stdin, terminal: false });
  for await (const line of rl) {
    if (!line.trim()) continue;
    try {
      const result = await bridge.push(line);
      console.log(`QUEUED ${result.itemId || ''} ${result.status}`);
    } catch (err) {
      console.log(`ERROR ${err.message}`);
    }
  }
}

async function main() {
  const parsed = parseArgs(process.argv.slice(2));
  if (parsed.command === 'help') {
    console.log(usage());
    return 0;
  }
  if (parsed.command === 'error') {
    fail(parsed.message);
  }
  const options = parsed.options;
  if (parsed.command === 'acp') {
    await runAcp(options);
    return 0;
  }
  const bridge = new HttpBridge({
    baseUrl: options.url,
    token: options.token,
    sessionId: options.session,
  });
  if (parsed.command === 'push') {
    if (!options.session || !options.text) fail('push needs --session and --text');
    const result = await bridge.push(options.text);
    console.log(JSON.stringify({ itemId: result.itemId, status: result.status }));
    return 0;
  }
  if (parsed.command === 'read') {
    if (!options.session) fail('read needs --session');
    const result = await bridge.read({ limit: Number(options.limit || 10) });
    for (const message of result.messages) {
      console.log(`${message.at || ''} ${message.sender || ''} ${message.content || ''}`.trim());
    }
    return 0;
  }
  if (parsed.command === 'cancel') {
    if (!options.session || !options.item) fail('cancel needs --session and --item');
    await bridge.cancel(options.item);
    console.log('CANCELLED');
    return 0;
  }
  if (parsed.command === 'watch') {
    await runWatch(options);
    return 0;
  }
  console.log(usage());
  return 0;
}

main().catch((err) => fail(`FAIL ${err.message}`));
