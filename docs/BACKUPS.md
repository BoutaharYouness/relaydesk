# Backup, restore and smoke checks

The SQLite database is the source of truth for chat history, profiles,
workflow state and audit entries. `relaydesk-autodeploy.sh` makes a
consistency-checked backup before every deploy; these scripts add on-demand
backups and an actual restore path.

## Backup

```bash
npm run db:backup
# or with a custom location
npm run db:backup -- --db /mnt/cloud/relaydesk/db/whatsapp.db \
  --out /var/backups/relaydesk/manual.db
```

The default database path is `$STORAGE_DIR/db/whatsapp.db` (or
`./data/db/whatsapp.db`). The backup is made with the SQLite online-backup API,
then `PRAGMA integrity_check` is run and the message count is returned as JSON.
By default the backup is written next to the data directory in
`$STORAGE_DIR/backups/whatsapp-<timestamp>.db`.

In Docker Compose, run the backup inside the service so it is written to the
`relaydesk_data` volume:

```bash
docker compose exec -T relaydesk node scripts/backup-db.mjs
```

The command reports the backup path inside the container. Copy that file to
host storage with `docker compose cp relaydesk:/data/backups/<backup-file> ./`.

## Restore

Stop the service first so no writer is using the old database:

```bash
sudo systemctl stop relaydesk
npm run db:restore -- /var/backups/relaydesk/manual.db --confirm \
  --db /mnt/cloud/relaydesk/db/whatsapp.db
sudo systemctl start relaydesk
npm run smoke -- --base-url http://127.0.0.1:8080
```

`--confirm` is required. Before replacing an existing database, the script
saves it as `<name>.pre-restore-<timestamp>.db`. The backup is integrity-checked
before restore; a corrupt backup is refused, and restoring a file onto itself
(`backupPath === target`) is rejected.

The same workflow is exercised in CI by `tests/backup-restore.test.ts`, which
creates a database, backs it up, restores the backup into a new DB and verifies
the message is intact.

## Post-deploy smoke test

```bash
npm run smoke -- --base-url http://127.0.0.1:8080
# authenticated remote host
API_KEY=... npm run smoke -- --base-url https://relaydesk.example.com
```

The smoke test checks `/health`, `/profiles`, connects to `/mcp`, lists tools
and asserts `wait_for_messages` and `get_inbox` are present.

## Monitoring

The repository does not currently include an external uptime workflow. For
host-level checks and alerting options, see [`MONITORING.md`](MONITORING.md).
