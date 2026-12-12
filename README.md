# @rendofy/mcp-server

Node.js stdio MCP server for Rendofy's documented asynchronous render intake, callback signature verification, and generated product specifications.

## Quickstart

Requires Node.js 20 or newer. After package publication, run with `npx` and provide the API key through the MCP client's environment configuration. Do not paste secrets into prompts or workflow files.

Environment variables:

- `RENDOFY_API_KEY`: required by `rendofy_submit_render`; sent as `api_key` in the documented JSON request body.
- `RENDOFY_CALLBACK_URL`: optional default when a tool call omits `callback_url`. Must be a public HTTPS URL that accepts callback POSTs.
- `RENDOFY_WEBHOOK_SECRET`: optional default for `rendofy_verify_webhook_signature`.
- `RENDOFY_API_BASE_URL`: optional API origin override; defaults to `https://api.rendofy.com`.

### Claude Code

Add to `.mcp.json` or Claude Code MCP settings:

```json
{
  "mcpServers": {
    "rendofy": {
      "command": "npx",
      "args": ["-y", "@rendofy/mcp-server"],
      "env": {
        "RENDOFY_API_KEY": "replace-with-api-key",
        "RENDOFY_CALLBACK_URL": "https://your-service.example/rendofy/callback",
        "RENDOFY_WEBHOOK_SECRET": "replace-with-webhook-secret"
      }
    }
  }
}
```

### OpenAI Codex CLI

Add to `~/.codex/config.toml`:

```toml
[mcp_servers.rendofy]
command = "npx"
args = ["-y", "@rendofy/mcp-server"]
env = { RENDOFY_API_KEY = "replace-with-api-key", RENDOFY_CALLBACK_URL = "https://your-service.example/rendofy/callback", RENDOFY_WEBHOOK_SECRET = "replace-with-webhook-secret" }
```

### Cursor

Add to `.cursor/mcp.json`:

```json
{
  "mcpServers": {
    "rendofy": {
      "command": "npx",
      "args": ["-y", "@rendofy/mcp-server"],
      "env": {
        "RENDOFY_API_KEY": "replace-with-api-key",
        "RENDOFY_CALLBACK_URL": "https://your-service.example/rendofy/callback",
        "RENDOFY_WEBHOOK_SECRET": "replace-with-webhook-secret"
      }
    }
  }
}
```

For local checkout, set `command` to Node.js and `args` to the absolute path of `packages/mcp-server/dist/index.js`, or run `npm install`, `npm run build`, and `npm start` from this directory.

## Tools

### `rendofy_submit_render`

Inputs: `payload` JSON object; optional `callback_url`; optional `idempotency_key` header supported by the published API reference; optional `idempotency_note` for local context only. Uses only `POST https://api.rendofy.com/webhook/render-intake` (or the configured API base URL) with JSON fields `api_key`, `callback_url`, and `payload`. HTTP 202 response body returns as JSON. HTTP 429 output includes `Retry-After` and current queue guidance: up to 20 pending jobs beyond plan concurrency, then HTTP 429 with `Retry-After: 5`. A 202 response means accepted asynchronously, not completed.

### `rendofy_verify_webhook_signature`

Inputs: exact `raw_body`, `signature_header` (`Rendofy-Signature`), and optional `webhook_secret`. Verifies HMAC-SHA256 over `<timestamp>.<exact raw request body>` using constant-time byte comparison. Result: `{ "valid": true, "algorithm": "HMAC-SHA256" }` (or `valid: false`). Verify raw bytes before parsing callback JSON.

### `rendofy_get_specs_and_pricing`

Returns generated plans and prices, concurrent slots, queue limits, labeled site-reported callback-delivery metrics, verified capabilities, and explicit caveats. Data is bundled from root `data/specs.json` by `npm run geo:generate`.

## Resource

- `rendofy://docs/api-reference`: documented API contract, request and callback examples, `202` response, signature rules, and queue guidance.

No render-status polling endpoint or `/v1/renders` alias is exposed. `GET /health` is a health check only. Production API implementation is outside this repository.

## Development

```sh
npm install
npm run build
npm test
```

After changing root `data/specs.json`, run `npm run geo:generate`, then rebuild the package.

API reference: <https://rendofy.com/video-rendering-api>  
Pricing: <https://rendofy.com/pricing>
