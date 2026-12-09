# agent-live-bridge

Talk to an agent session that is already running.

Two separate wires, pick the one that fits the job:

| Need | Wire | Entry point |
|---|---|---|
| Put one message into a session that is running right now | HTTP | `agent-bridge push` |
| Drive a whole conversation and read the answer | ACP over stdio | `agent-bridge acp` |
| Leave a note for later, no wake-up needed | any queue you already have | not this tool |

The point of the tool is that a message can be delivered while the agent is
busy, and the reply can be read back afterwards. It works over SSH, from a
cron job, or from another machine.

## Install

```bash
git clone https://github.com/yasonok/agent-live-bridge.git
cd agent-live-bridge
node bin/agent-bridge.cjs --help
```

There is nothing to install: the tool has no dependencies and no install
step. Node 18 or newer is enough.

## The ACP wire

The agent CLI has to speak the Agent Client Protocol over stdio: one JSON-RPC
message per line on stdin and stdout. Point `AGENT_CLI` at it.

```bash
export AGENT_CLI=/path/to/agent-cli          # the program to start
export AGENT_CLI_ARGS=acp                     # arguments for it

node bin/agent-bridge.cjs acp list
node bin/agent-bridge.cjs acp new /path/to/workdir
node bin/agent-bridge.cjs acp run <sessionId> /path/to/workdir "summarise the diff"
node bin/agent-bridge.cjs acp queue <sessionId> /path/to/workdir "and now review the tests"
```

Four rules that cost real time to learn:

1. `session/load` rejects a `cwd` that is not the workspace the session was
   created in. The error is `-32602`.
2. A session must be loaded in the same process that prompts it. A fresh
   process that prompts without loading gets `-32002 Resource not found`.
3. `session/prompt` only works on an idle session. If the agent is busy, use
   the queue method instead.
4. Loading a session replays its history before the new answer, so the answer
   is the last group of text chunks. `AcpClient.prompt()` already returns only
   that group, with the history in `reply.history`.

Which CLI does this work with? Any CLI that speaks ACP. The tool was written
against MiniMax Code (`mcode acp`), whose queue extension is not the standard
one, so the method name is configurable:

```bash
export AGENT_QUEUE_METHOD=mcode/session/queue/enqueue
```

The default is `session/queue/enqueue`.

## The HTTP wire

The HTTP side talks to a small session service. It has to expose:

```
POST   {base}/sessions/{id}/messages             body: {content, sender?}
GET    {base}/sessions/{id}/messages?limit=n
DELETE {base}/sessions/{id}/messages/{itemId}
```

```bash
export AGENT_BRIDGE_URL=http://127.0.0.1:8080
export AGENT_BRIDGE_TOKEN=change-me

node bin/agent-bridge.cjs push --session <id> --text "status?"
node bin/agent-bridge.cjs read --session <id> --limit 10
node bin/agent-bridge.cjs cancel --session <id> --item <itemId>
node bin/agent-bridge.cjs watch --session <id>      # one message per input line
```

A `sender` is always an object (`session_id`, `device_name`, `agent_name`,
`title`), never a plain string. Services that expect the remote-sender form
answer a plain string with an internal error.

## Caveats

- A queued message is only picked up by the session the agent is actually
  working on. For a background session, use the ACP wire and read the answer
  there.
- A leftover queued item can block the next prompt. Cancel it first.
- `agent-bridge` does not start the agent for you and it does not log into
  anything. It only speaks to what is already running.

## Tests

```bash
npm test
```

The suite never touches a real agent or the network: the ACP tests drive a
fake stdio server (`fixtures/fake-acp-cli.cjs`), the HTTP tests run against a
throwaway server on `127.0.0.1` with a random port.

## License

MIT, see [LICENSE](LICENSE).

---

## 繁體中文

agent-live-bridge 讓你可以從別台機器丟訊息進一個「正在跑」的 agent 對話，然後把回覆讀回來。

安裝：

```bash
git clone https://github.com/yasonok/agent-live-bridge.git
cd agent-live-bridge
```

不用安裝任何套件，這個工具沒有相依套件，Node 18 以上就能直接跑。

兩條線：

- **ACP**（stdio JSON-RPC）：用 `AGENT_CLI` 指定你的 agent CLI 位置，
  `agent-bridge acp list` 看對話、`acp run` 問一題並印出回覆。
- **HTTP**：`AGENT_BRIDGE_URL` 指向你的 session 服務，
  `agent-bridge push --session <id> --text "..."` 送訊息，
  `agent-bridge read --session <id>` 讀回覆。

要留意的是：排隊中的訊息只有在那個 agent 真的在跑的對話才會被處理，
背景 session 請走 ACP 那條線。session 一定要在同一個 process 裡 load 再 prompt，
不然會拿到 `Resource not found`。

測試：`npm test`，全部在本機跑，不會連到真的 agent。

授權：MIT。
