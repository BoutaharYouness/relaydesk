# Third-Party Attribution & Notice

## Upstream Origin

**RelayDesk** began as an independent transformation and enhancement of:

- **whatsapp-mcp** (v2.2.0) — https://github.com/leonhelfinger/whatsapp-mcp
  - Copyright (c) 2026 Leon Helfinger
  - Licensed under the MIT License (preserved in [`LICENSE`](LICENSE))

RelayDesk is an independent open-source project and is **not** affiliated with,
endorsed by, or officially connected to Leon Helfinger, WhatsApp, or Meta
Platforms, Inc.

## Major Dependencies

| Package | License | Role |
| :--- | :--- | :--- |
| `@modelcontextprotocol/sdk` | MIT | MCP server, Streamable HTTP & SSE transports |
| `@whiskeysockets/baileys` | MIT | Unofficial WhatsApp Web multi-device protocol client |
| `better-sqlite3` | MIT | Local SQLite WAL & FTS5 database driver |
| `express` | MIT | HTTP server and REST API routing |
| `cors` | MIT | Cross-Origin Resource Sharing middleware |
| `express-rate-limit` | MIT | Auth endpoint rate limiting |
| `pino` | MIT | Structured JSON logging |
| `qrcode-terminal` | Apache-2.0 | Local QR matrix encoder (used to render inline SVG) |
| `link-preview-js` | MIT | Optional link preview helper |
| `zod` | MIT | Runtime schema validation for MCP tools and prompts |

## Trademark Notice

"WhatsApp" is a trademark of Meta Platforms, Inc. All other product names,
logos, and brands referenced in compatibility documentation belong to their
respective owners.
