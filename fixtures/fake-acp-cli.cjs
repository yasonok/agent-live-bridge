'use strict';
// A fake agent CLI that speaks the Agent Client Protocol over stdio.
// Used by the test suite so nothing has to be installed and no real agent is
// ever contacted.

const readline = require('node:readline');

function send(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

function notify(sessionId, messageId, text) {
  send({
    jsonrpc: '2.0',
    method: 'session/update',
    params: {
      sessionId,
      update: {
        sessionUpdate: 'agent_message_chunk',
        messageId,
        content: { type: 'text', text },
      },
    },
  });
}

const rl = readline.createInterface({ input: process.stdin, terminal: false });

rl.on('line', (line) => {
  if (!line.trim()) return;
  let request;
  try {
    request = JSON.parse(line);
  } catch (err) {
    return;
  }
  const { id, method, params } = request;
  switch (method) {
    case 'initialize':
      send({ jsonrpc: '2.0', id, result: { protocolVersion: 1 } });
      break;
    case 'session/new':
      send({ jsonrpc: '2.0', id, result: { sessionId: 'session-1' } });
      break;
    case 'session/load':
      if (params && params.cwd === '/wrong') {
        send({ jsonrpc: '2.0', id, error: { code: -32602, message: 'cwd does not match' } });
      } else {
        send({ jsonrpc: '2.0', id, result: { sessionId: params.sessionId } });
      }
      break;
    case 'session/list':
      send({
        jsonrpc: '2.0',
        id,
        result: { sessions: [{ sessionId: 'session-1', title: 'demo', updatedAt: '2026-01-01T00:00:00Z' }] },
      });
      break;
    case 'session/prompt': {
      const sessionId = (params && params.sessionId) || 'session-1';
      // history first, then the new answer
      notify(sessionId, 'history-1', 'older message');
      notify(sessionId, 'answer-1', 'the answer');
      send({ jsonrpc: '2.0', id, result: { stopReason: 'end_turn' } });
      break;
    }
    case 'session/queue/enqueue':
      send({ jsonrpc: '2.0', id, result: { queued: true, itemId: 'item-1' } });
      break;
    default:
      send({ jsonrpc: '2.0', id, error: { code: -32601, message: `unknown method ${method}` } });
  }
});
