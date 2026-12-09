'use strict';
// Argument parsing for the agent-bridge CLI. Pure function, no side effects,
// so it can be unit tested without spawning anything.

const COMMANDS = {
  acp: { description: 'drive a conversation over the Agent Client Protocol (stdio)' },
  push: { description: 'queue one message into a live session' },
  read: { description: 'read the last messages of a session' },
  cancel: { description: 'remove a queued message' },
  watch: { description: 'keep one connection and send one message per input line' },
};

const ACP_MODES = ['new', 'list', 'load', 'run', 'prompt', 'queue'];

function usage() {
  const lines = ['Usage: agent-bridge <command> [options]'];
  for (const [name, meta] of Object.entries(COMMANDS)) {
    lines.push(`  ${name.padEnd(8)} ${meta.description}`);
  }
  lines.push('');
  lines.push('Options:');
  lines.push('  --session <id>      target session id');
  lines.push('  --cwd <path>        workspace of the session');
  lines.push('  --text <message>    message to send');
  lines.push('  --url <base>        base URL of the session HTTP service');
  lines.push('  --token <token>     bearer token for the HTTP service');
  lines.push('  --limit <n>         how many messages to read');
  lines.push('  --cli <path>        agent CLI to start (overrides AGENT_CLI)');
  lines.push('  --item <id>         queued item id, used by cancel');
  return lines.join('\n');
}

function parseArgs(argv) {
  const args = Array.isArray(argv) ? argv.slice() : [];
  const command = args.shift();
  if (!command || command === '--help' || command === '-h') {
    return { command: 'help', options: {} };
  }
  if (!Object.prototype.hasOwnProperty.call(COMMANDS, command)) {
    return { command: 'error', options: {}, message: `unknown command: ${command}` };
  }
  const options = {};
  const positional = [];
  while (args.length) {
    const token = args.shift();
    if (!token.startsWith('--')) {
      positional.push(token);
      continue;
    }
    const name = token.slice(2);
    const value = args.length && !args[0].startsWith('--') ? args.shift() : 'true';
    options[name] = value;
  }
  if (command === 'acp') {
    const mode = positional.shift();
    if (!mode || !ACP_MODES.includes(mode)) {
      return {
        command: 'error',
        options,
        message: `acp needs a mode (${ACP_MODES.join(', ')})`,
      };
    }
    options.mode = mode;
    options.positional = positional;
  }
  return { command, options, positional };
}

module.exports = { parseArgs, usage, COMMANDS, ACP_MODES };
