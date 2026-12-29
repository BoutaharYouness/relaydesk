# Security Policy

## Supported Versions

| Version | Supported |
| :--- | :--- |
| `1.0.x` | Yes |

## Reporting a Vulnerability

Please **do not** report security vulnerabilities in public GitHub issues.

Report vulnerabilities privately using GitHub Security Advisories for your
repository (`Security` → `Report a vulnerability`), or contact the maintainer
directly. Include:

- Affected version and deployment method (Docker Compose / Node.js)
- Reproduction steps or minimal proof of concept
- Potential impact (authentication bypass, SSRF, data exposure, etc.)

Please redact any real API keys, session cookies, phone numbers, QR payloads,
or private messages from reports.

## Security Design Notes

RelayDesk is designed for self-hosted deployments:

- **Authentication**: Set `CRM_PASSWORD` and scoped `API_KEYS` whenever the
  server is reachable beyond localhost. Sessions use HMAC-SHA256 `HttpOnly;
  SameSite=Lax` cookies (`relaydesk_session`), gaining `Secure` behind HTTPS.
- **Authorization**: Hierarchical scopes (`read` < `draft` < `send` < `admin`)
  are enforced on every MCP tool, MCP resource (`read`), and REST endpoint.
- **Session Isolation**: Streamable HTTP and SSE sessions bind to the
  originating key label; cross-key reuse returns `403`.
- **SSRF Controls**:
  - Cloud instance metadata hosts (`169.254.169.254`,
    `metadata.google.internal`, `metadata.azure.com`, etc.) are blocked for
    both outbound media fetches and webhook URLs.
  - Outbound media fetches (`send_media`) block loopback and private IP
    literals by default (`OUTBOUND_MEDIA_ALLOW_PRIVATE_IPS=false`).
  - Webhooks allow loopback/private IPs by default for self-hosted sidecars;
    set `WEBHOOK_ALLOW_PRIVATE_IPS=false` in internet-facing multi-tenant setups.
- **HTTP Hardening**: Emits `X-Content-Type-Options: nosniff`,
  `X-Frame-Options: DENY`, `Referrer-Policy: same-origin`,
  `Permissions-Policy`, `X-DNS-Prefetch-Control: off`, and HTTPS-only HSTS.
- **Storage Limitation**: SQLite WAL files (`db/whatsapp.db`) and Baileys auth
  keys inside `STORAGE_DIR` are **not encrypted at rest** by RelayDesk. Use
  OS-level disk encryption (LUKS, FileVault, BitLocker, encrypted Docker volumes)
  and restrictive file permissions (`0700`).
- **Sensitive Files**: Never commit `.env`, `data/`, `auth_info/`, `accounts/`,
  `media/`, `*.db`, or `backups/`.

## Hardening Checklist for Production

1. Terminate TLS at a reverse proxy (Caddy, Nginx, Traefik, Cloudflare Tunnel) and set `PUBLIC_URL=https://...`.
2. Use scoped `API_KEYS` instead of a single shared `API_KEY`.
3. Set a strong dedicated `CRM_PASSWORD` (16+ random characters).
4. Set `OUTBOUND_CONFIRMATION=required` when connected clients must not send without human approval.
5. Set `WEBHOOK_ALLOW_PRIVATE_IPS=false` if webhook URLs are configured by untrusted operators.
6. Restrict `CORS_ORIGIN` (leave empty for same-origin only).
7. Keep `STORAGE_DIR` encrypted at rest and schedule regular backups via `relaydesk backup`.
