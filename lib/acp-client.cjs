'use strict';
// A small client for the Agent Client Protocol (ACP) over stdio.
//
// The agent CLI is a separate process that speaks JSON-RPC, one message per
// line, on stdin/stdout.  Which CLI that is does not matter here: point
// AGENT_CLI (or --cli) at it.

const { spawn } = require('node:child_process');

const DEFAULT_TIMEOUT = 120000;

class AcpClient {
  constructor(options = {}) {
    this.cli = options.cli || process.env.AGENT_CLI || 'agent-cli';
    this.args = options.args || (process.env.AGENT_CLI_ARGS ? process.env.AGENT_CLI_ARGS.split(' ') : ['acp']);
    this.timeout = options.timeout || DEFAULT_TIMEOUT;
    this.spawnFn = options.spawnFn || spawn;
    this.proc = null;
    this.nextId = 1;
    this.pending = new Map();
    this.chunks = [];
    this.buffer = '';
  }

  start() {
    const useNode = /\.(c|m)?js$/i.test(this.cli);
    const argv = useNode ? [this.cli, ...this.args] : [...this.args];
    const command = useNode ? process.execPath : this.cli;
    this.proc = this.spawnFn(command, argv, { stdio: ['pipe', 'pipe', 'pipe'] });
    this.proc.stdout.setEncoding('utf8');
    this.proc.stdout.on('data', (chunk) => this._onData(chunk));
    if (this.proc.stderr) this.proc.stderr.on('data', () => {});
    this.proc.on('exit', () => {
      for (const [, pending] of this.pending) pending.reject(new Error('agent cli exited'));
      this.pending.clear();
    });
    return this;
  }

  _onData(chunk) {
    this.buffer += chunk;
    const lines = this.buffer.split('\n');
    this.buffer = lines.pop();
    for (const line of lines) {
      if (!line.trim()) continue;
      let message;
      try {
        message = JSON.parse(line);
      } catch (err) {
        continue; // not JSON-RPC, ignore
      }
      if (message.id !== undefined && this.pending.has(message.id)) {
        const { resolve, reject } = this.pending.get(message.id);
        this.pending.delete(message.id);
        if (message.error) {
          reject(new Error(message.error.message || JSON.stringify(message.error)));
        } else {
          resolve(message.result);
        }
        continue;
      }
      this._onNotification(message);
    }
  }

  _onNotification(message) {
    if (message.method !== 'session/update') return;
    const update = message.params && message.params.update;
    if (!update || update.sessionUpdate !== 'agent_message_chunk') return;
    const text = update.content && update.content.text;
    if (!text) return;
    const key = update.messageId || 'noid';
    const last = this.chunks[this.chunks.length - 1];
    if (last && last.key === key) last.text += text;
    else this.chunks.push({ key, text });
  }

  request(method, params, timeoutMs = this.timeout) {
    if (!this.proc) throw new Error('client not started');
    const id = this.nextId++;
    const message = { jsonrpc: '2.0', id, method, params };
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.proc.stdin.write(`${JSON.stringify(message)}\n`);
      setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          reject(new Error(`timeout on ${method}`));
        }
      }, timeoutMs).unref?.();
    });
  }

  initialize() {
    return this.request('initialize', {
      protocolVersion: 1,
      clientCapabilities: { fs: { readTextFile: false, writeTextFile: false } },
    });
  }

  newSession(cwd) {
    return this.request('session/new', { cwd, mcpServers: [] });
  }

  loadSession(sessionId, cwd) {
    return this.request('session/load', { sessionId, cwd, mcpServers: [] });
  }

  listSessions() {
    return this.request('session/list', {});
  }

  async prompt(sessionId, text) {
    this.chunks = [];
    const result = await this.request('session/prompt', {
      sessionId,
      prompt: [{ type: 'text', text }],
    });
    // A loaded session replays its history before the new answer, so the
    // answer is the last group of chunks.
    const last = this.chunks[this.chunks.length - 1];
    return {
      text: last ? last.text : '',
      history: this.chunks.slice(0, -1),
      stopReason: result && result.stopReason,
    };
  }

  enqueue(sessionId, text) {
    const method = process.env.AGENT_QUEUE_METHOD || 'session/queue/enqueue';
    return this.request(method, { sessionId, text });
  }

  close() {
    if (this.proc) {
      try {
        this.proc.kill();
      } catch (err) {
        // ignore
      }
      this.proc = null;
    }
  }
}

module.exports = { AcpClient };
