'use strict';
// The HTTP wire: push a message into a live session and read the answer back.
//
// The service behind it is expected to expose a small REST interface:
//
//   POST   {base}/sessions/{id}/messages            body {content, sender}
//   GET    {base}/sessions/{id}/messages?limit=n
//   DELETE {base}/sessions/{id}/messages/{itemId}
//
// Every URL and header is configurable, so the same client works against any
// session service that follows this shape.

const DEFAULT_BASE = 'http://127.0.0.1:8080';

function composeMessage(text, sender) {
  // A sender is an object, never a plain string. Services that expect the
  // remote-sender form reject a string with an internal error.
  const payload = { content: String(text) };
  if (sender) {
    payload.sender = {
      session_id: sender.sessionId || sender.session_id || '',
      device_name: sender.deviceName || sender.device_name || '',
      agent_name: sender.agentName || sender.agent_name || '',
      title: sender.title || '',
    };
  }
  return payload;
}

class HttpBridge {
  constructor(options = {}) {
    this.baseUrl = (options.baseUrl || process.env.AGENT_BRIDGE_URL || DEFAULT_BASE).replace(/\/+$/, '');
    this.token = options.token !== undefined ? options.token : (process.env.AGENT_BRIDGE_TOKEN || '');
    this.fetchImpl = options.fetchImpl || globalThis.fetch;
    this.sessionId = options.sessionId || '';
    this.sender = options.sender || null;
  }

  _headers() {
    const headers = { 'content-type': 'application/json' };
    if (this.token) headers.authorization = `Bearer ${this.token}`;
    return headers;
  }

  async _request(method, path, body) {
    const response = await this.fetchImpl(`${this.baseUrl}${path}`, {
      method,
      headers: this._headers(),
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const raw = await response.text();
    let payload = null;
    if (raw) {
      try {
        payload = JSON.parse(raw);
      } catch (err) {
        payload = { raw };
      }
    }
    if (!response.ok) {
      const error = new Error(`request failed with status ${response.status}`);
      error.status = response.status;
      error.payload = payload;
      throw error;
    }
    return payload;
  }

  async push(text, options = {}) {
    const sessionId = options.sessionId || this.sessionId;
    const sender = options.sender === undefined ? this.sender : options.sender;
    const payload = composeMessage(text, sender);
    const result = await this._request('POST', `/sessions/${encodeURIComponent(sessionId)}/messages`, payload);
    return {
      itemId: (result && (result.itemId || result.item_id)) || null,
      status: (result && result.status) || 'queued',
      raw: result,
    };
  }

  async read(options = {}) {
    const sessionId = options.sessionId || this.sessionId;
    const limit = options.limit || 10;
    const result = await this._request('GET', `/sessions/${encodeURIComponent(sessionId)}/messages?limit=${limit}`);
    const messages = (result && (result.messages || result.items)) || [];
    return { messages, raw: result };
  }

  async cancel(itemId, options = {}) {
    const sessionId = options.sessionId || this.sessionId;
    const result = await this._request(
      'DELETE',
      `/sessions/${encodeURIComponent(sessionId)}/messages/${encodeURIComponent(itemId)}`,
    );
    return { cancelled: true, raw: result };
  }
}

module.exports = { HttpBridge, composeMessage, DEFAULT_BASE };
