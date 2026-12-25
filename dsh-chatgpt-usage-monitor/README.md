# ChatGPT Usage Monitor (`dsh-chatgpt-usage-monitor`)

A lightweight dual-face plugin for **DeepSeek Harness (`>=0.3.0`)** that displays compact **5-hour (hourly)** and **7-day (weekly)** ChatGPT rate-limit usage percentages plus live **reset countdowns** right beside *Context Used* in the composer dock.

## Key Features

- **Strict Provider Scoping:** Renders **only** when the active session's model provider is OpenAI ChatGPT (`openai-codex`). Completely hidden for OpenRouter, Anthropic, Google, DeepSeek, or custom gateways.
- **Zero Token Leakage:** Reads the authenticated `llm-pi-ai/openai-codex` OAuth record server-side via DeepSeek Harness's `ctx.credentials` seam, queries `https://chatgpt.com/backend-api/wham/usage`, and returns **only** sanitized quota percentages and reset timestamps to the browser (never access tokens, emails, user IDs, or account IDs).
- **Click Popover:** Shows detailed 5h & 7d progress bars, exact reset times, plan type, and a manual Refresh button.
- **Built-In Caching:** Server-side TTL cache (default `45s`) prevents unnecessary upstream requests.

## Installation

Requires DeepSeek Harness `>=0.3.0`. Install the package from this repository's subdirectory:

```bash
dsh plugin --profile web add 'git+https://github.com/fadhriza/dsh-plugin.git#usage-monitor-v1.0.0&path:/dsh-chatgpt-usage-monitor'
```

Restart the profile. The bundle declares both the Host plugin and its web client in [`cordis.patch.yml`](./cordis.patch.yml); no manual configuration is required. The pill is displayed only for an eligible ChatGPT provider such as `openai-codex`, and it reads the existing authenticated usage session without displaying credentials.

### Manual installation

For a source checkout instead of a DSH bundle install, run `./install.sh`, merge [`cordis.patch.example.yml`](./cordis.patch.example.yml) into `~/.dsh/cordis.patch.yml` (replacing `$HOME` with your absolute home directory), and restart DeepSeek Harness.

## Files

- `package.json` — Dual-face bundle manifest declaring `dsh.bundle.patch`, `dsh.client` for web, and `engines.dsh: ">=0.3.0-0 <1.0.0"`.
- `index.mjs` — Host plugin exposing authenticated `GET /api/chatgpt-usage`.
- `usage-client.mjs` — Sanitized ChatGPT usage fetcher with in-memory TTL cache.
- `client.js` — Native composer dock pill (`conversation.composer.dock`) + click detail popover.

## License

MIT
