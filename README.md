# ChatGPT Francais API Proxy

OpenAI-compatible API proxy for chatgptfrancais.org free AI chat.

## Endpoints

- `GET /` - Web UI for testing
- `GET /v1/models` - List available models
- `POST /v1/chat/completions` - Chat completions (OpenAI format)

## Models

| Model | Description |
|-------|-------------|
| `gpt-5` | GPT-5 (default) |
| `gpt-5-nano` | GPT-5 Nano (lighter version) |

## Usage

```bash
curl -X POST https://your-worker.workers.dev/v1/chat/completions \
  -H "Content-Type: application/json" \
  -d '{
    "model": "gpt-5",
    "messages": [{"role": "user", "content": "Hello!"}],
    "stream": false
  }'
```

### Streaming

```bash
curl -X POST https://your-worker.workers.dev/v1/chat/completions \
  -H "Content-Type: application/json" \
  -d '{
    "model": "gpt-5-nano",
    "messages": [{"role": "user", "content": "Hello!"}],
    "stream": true
  }'
```

## Deploy

```bash
npx wrangler deploy
```

## Local Development

```bash
npx wrangler dev
```
