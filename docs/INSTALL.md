# Installation

RelayDesk runs either as a Docker Compose stack (recommended) or directly
with Node.js 20/22. The installer generates scoped API keys and a browser
password, starts the service, waits for health and runs the smoke test.

## One-command installer

From a checkout of the repository:

```bash
node scripts/install.mjs
# or: npm run install:wizard
```

You do not need `npm install` first — the installer script uses only Node.js
built-ins.

It will:

1. Create `.env` from `.env.example` with fresh secrets:
   - `API_KEYS` with three labelled keys: `reader` (read), `assistant`
     (read/draft/send) and `operator` (read/draft/send/admin);
   - a random `CRM_PASSWORD` for the `/profiles` browser login;
   - `PORT` / `PUBLIC_URL` matching the chosen port (default 8080).
   `.env` is written with mode `600`. An existing `.env` is kept unless you pass
   `--force`; with `--force` the old file is backed up as `.env.bak-<timestamp>`.
2. Prepare the data directory for Node.js installs (`./data` or whatever
   `STORAGE_DIR` says). Docker Compose stores data in the managed
   `relaydesk_data` volume.
3. Start the service:
   - **Docker Compose** (`--compose`, or auto when Docker is available):
     `docker compose up -d --build`;
   - **Node.js** (`--node`, or auto when Docker is unavailable):
     `npm ci` when needed, `npm run build`, then start `dist/index.js`
     detached; logs go to `data/logs/server.log`, PID in `.relaydesk.pid`.
4. Wait for `GET /health` and run `scripts/smoke.mjs` with the operator key.

Options:

```text
--compose, --docker   Force Docker Compose
--node                Force local Node.js
--no-start            Only create .env and the data directory
--env-only            Only create .env (useful for provisioning/CI/tests)
--dir <path>          Install from/into another checkout
--port <port>         Host port (default: existing .env PORT or 8080)
--force               Regenerate .env (keeps a timestamped backup)
--reinstall           Run npm ci even if node_modules exists (--node)
--help                Show help
```

After it succeeds:

```bash
open http://localhost:8080/profiles         # sign in with CRM_PASSWORD, pair a number
```

MCP clients connect to `http://localhost:8080/mcp` with
`Authorization: Bearer <assistant or operator key>`. See
[`ACCESS_CONTROL.md`](ACCESS_CONTROL.md) for the key format and scope matrix.

### Running the installer from a fresh clone

```bash
git clone https://github.com/BoutaharYouness/relaydesk.git
cd relaydesk
node scripts/install.mjs --compose
```

Docker Compose uses the managed `relaydesk_data` volume; no host `data/`
directory or ownership adjustment is required. Existing deployments that used
the old `./data` bind mount must migrate that data before starting the updated
Compose configuration:

```bash
docker compose down
docker volume create relaydesk_data
docker run --rm \
  --mount type=bind,src="$(pwd)/data",dst=/source,readonly \
  --mount type=volume,src=relaydesk_data,dst=/target \
  alpine:3.20 sh -c 'cp -a /source/. /target/ && chown -R 1000:1000 /target'
```

Run the copy only once, while the service is stopped and before using the new
volume. It leaves the original `./data` directory untouched.

## Manual Docker Compose

```bash
cp .env.example .env
# edit .env: set CRM_PASSWORD, and either API_KEY or API_KEYS
docker compose up -d --build
curl -fsS http://localhost:8080/health
node scripts/smoke.mjs --base-url http://localhost:8080   # add --api-key <key> if auth is enabled
```

The default image does not include ffmpeg. For `view_media` audio → MP3
conversion, build with `INSTALL_FFMPEG=true docker compose up -d --build`.

## Manual Node.js

Requires Node.js 20 or 22 and a C++ toolchain for `better-sqlite3`.

```bash
npm ci
cp .env.example .env   # set CRM_PASSWORD and API_KEYS/API_KEY
npm run build
npm start
```

For UI/API work without opening WhatsApp sockets:

```bash
SKIP_WHATSAPP_INIT=true npm run dev
```

Stop a background Node install started by the wizard with
`kill "$(cat .relaydesk.pid)"` (or use a process manager/service for
long-running production; see [`deploy/README.md`](../deploy/README.md)).

## Verify and operate

```bash
curl -fsS http://127.0.0.1:8080/health
node scripts/smoke.mjs --base-url http://127.0.0.1:8080 --api-key "$OPERATOR_KEY"
```

- Health diagnostics/alerts: [`MONITORING.md`](MONITORING.md)
- Backups, restore, and health checks: [`BACKUPS.md`](BACKUPS.md)
- Unattended Linux/systemd deploy + auto-deploy/watchdog:
  [`deploy/README.md`](../deploy/README.md)
- Read-only seeded showcase: [`DEMO_MODE.md`](DEMO_MODE.md) (`npm run demo`)

## Updating

- **Docker Compose:** `git pull --ff-only && docker compose up -d --build`.
- **Node.js:** `git pull && npm ci && npm run build`, then restart. The
  installer's detached process can be restarted with
  `kill "$(cat .relaydesk.pid)" && node scripts/install.mjs --node`
  (or just run `npm start`).

Database migrations run automatically on startup; the deploy scripts take a
consistent SQLite backup first. See [`BACKUPS.md`](BACKUPS.md).

## Troubleshooting

- **Port already in use** — `--port 8081` (and `PUBLIC_URL=http://localhost:8081`);
  Docker Compose uses `PORT` from `.env`.
- **Container starts then exits / database permission error** — check the
  service logs with `docker compose logs --tail 100 relaydesk`. For custom bind
  mounts, ensure the directory is writable by uid 1000 (`node`).
- **`/profiles` shows first-time setup instead of the demo** — you are not in
  demo mode and no password/key is set; use `CRM_PASSWORD` from `.env`.
- **Smoke test 401** — authentication is enabled; pass
  `--api-key <operator key>` (the installer does this automatically).
- **Docker not running** — the installer falls back to `--node`; or start
  Docker and rerun with `--compose`.
- **`npm ci` fails on native better-sqlite3** — use Node 20 or 22 with a C++
  toolchain (`python3`, `make`, `g++`), or use Docker.

## Uninstall

Stop the stack (`docker compose down`) or kill the PID. Compose data remains in
`relaydesk_data` after `docker compose down`; **back it up before removal**.
`docker compose down -v` deletes the named volume and its database, WhatsApp
auth state, and media. Node.js installs store their data in `./data` by
default.
