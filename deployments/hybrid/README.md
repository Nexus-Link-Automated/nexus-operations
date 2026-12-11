# Hybrid deployment: Railway + dedicated VPS

Runs Nexus Operations (a fork of Plane) with the web frontend on Railway and everything else on a VPS, behind one public domain.

```
browser ── https ──▶ Railway edge ──▶ router ──▶ web (private network)
                                        │
                                        │ Tailscale (encrypted, outbound from both sides)
                                        ▼
                                  VPS: tailscale serve ──▶ gateway ──▶ api, live, admin, space, mcp, MinIO, agent-bridge, chat-gateway
                                                                            │                              │
                                                                   Postgres, Valkey, RabbitMQ        agent-runner ──▶ internet, mcp
```

| Path                                                  | Runs on | Service          |
| ----------------------------------------------------- | ------- | ---------------- |
| everything else (`/`, app assets, client-side routes) | Railway | web              |
| `/api/*`, `/auth/*`, `/static/*`                      | VPS     | Django API       |
| `/live/*`                                             | VPS     | Live             |
| `/mcp`, `/mcp/*`                                      | VPS     | Plane MCP server |
| `/agents`, `/agents/*` (WebSocket included)           | VPS     | Agent bridge     |
| `/chat`, `/chat/*` (WebSocket included)               | VPS     | Chat gateway     |
| `/god-mode`, `/god-mode/*`                            | VPS     | Admin            |
| `/spaces`, `/spaces/*`                                | VPS     | Space            |
| `/uploads`, `/uploads/*`                              | VPS     | MinIO            |

The path list exists in `railway/router/Caddyfile` and `vps/Caddyfile`. Compare both with `apps/proxy/Caddyfile.ce` on every upgrade. Only the root `/agents` path goes to the bridge: the chat page itself, `/<workspace-slug>/agents`, is a client-side route of web. Likewise only the root `/chat` path goes to the chat gateway, and the Messages page, `/<workspace-slug>/messages`, is web's. The API reserves these root paths as workspace slugs so that no workspace can collide with them. The gateway answers `/api/internal/*` with a 404, because only the bridge calls those endpoints, and it reaches the API directly.

## Production today

The production VPS does not run `vps/` yet. It runs a separately maintained stack, and the two differ in ways that matter:

- **Different compose project.** Production's is `nexus-plane`, so its data lives in volumes such as `nexus-plane_pgdata` and `nexus-plane_uploads`. Starting `vps/` on that server would create a second, empty set of `nexus-ops_*` volumes, and its gateway could not bind `127.0.0.1:8080`, which the live gateway already holds.
- **Different `.env`.** Production uses `NEXUS_RELEASE`, `WEB_URL`, `MINIO_ACCESS_KEY` and `MINIO_SECRET_KEY` where `vps/` uses `APP_RELEASE`, `IMAGE_REGISTRY` and the `AWS_*` names.
- **Different images.** Production builds the fork's images on the server and tags them `nexus/plane-*:<commit>`. `vps/` pulls them from `$IMAGE_REGISTRY`.

The datastores and the gateway run the same images in both, including the RabbitMQ setting in `vps/rabbitmq-nexus.conf`. Change them in both places together: Valkey and RabbitMQ cannot be downgraded over existing data, and `pg_restore` cannot read a dump from a newer Postgres major version.

Steps 2 to 4 and Upgrades assume a server that runs `vps/`. Do not follow them on the production VPS. `backup.sh` and `restore.sh verify` can be pointed at another stack through their compose settings (see [Backups](#backups)), but `restore.sh restore` has only been tried on `vps/`. Moving production onto `vps/` means aligning these differences first, then migrating the data.

## Things worth knowing

- **The web app is a static bundle, not a Next.js server.** It is a Vite build served from a small web server container.
- **Railway pulls the web image and builds only the router.** Railway rejects Docker cache mounts unless their ID contains a literal service ID, and Plane's Dockerfiles use them, so `web` runs an image from `.github/workflows/build-hybrid.yml`. That workflow builds every image under one tag, which also keeps the frontend and backend on the same release. The router's Dockerfile has no cache mounts, so Railway builds it from source with `railway up` (step 5). The workflow also publishes a `plane-hybrid-router` image, but nothing deploys it.
- **The router runs Tailscale in userspace mode.** Railway containers have no tunnel device, so `tailscaled` runs alongside Caddy and Caddy reaches the VPS through its local SOCKS5 proxy. If either process stops, the container exits so Railway restarts it.
- **The gateway sets `Host`.** Plane signs upload URLs, builds OAuth callbacks and checks origins from the request's host, and MinIO verifies signatures against it. `vps/Caddyfile` always sends the public hostname to Django and MinIO.
- **The client IP travels in its own header.** Otherwise every user would appear to come from the tailnet proxy and share one rate-limit bucket, which allows 10 sign-in attempts per minute. The router copies Railway's `X-Real-IP` to `X-Plane-Client-IP`, and the gateway turns that into `X-Forwarded-For`.
- **The MCP server is built from `apps/mcp`,** the vendored Plane MCP server, under the same tag as the other images. Its entrypoint serves only the header-auth endpoint at `/mcp`. It calls Plane through `http://gateway`, so the gateway listens on port 80 inside the compose network.
- **The gateway trusts whatever reaches it,** so the tailnet policy is the access control. Step 3 limits the router to this one port, and the router's tag stops a compromised Railway container from reaching your other devices.
- **The agent runner is the sandbox.** The in-app agent chat runs agents that execute shell commands. See [Agent chat](#agent-chat) below.

## Before you start

You need:

- A **VPS** running Ubuntu LTS with 4 vCPU, 8 GB RAM and 100 GB NVMe, plus SSH access as root, joined to your tailnet.
- **Tailscale admin access**, to edit the policy file and create an OAuth client.
- A **Railway account**, in a project created for this deployment. Environments created after 16 October 2025 resolve private hostnames over both IPv4 and IPv6.
- **Off-server backup storage** that rclone supports, such as Cloudflare R2 or Backblaze B2.
- **SMTP credentials**, for invitations and notifications.

Below, `$RELEASE` is the image tag, `$APP_DOMAIN` is `operations.nexuslinkautomated.com`, and `$VPS_TAILNET_IP` is the VPS address from `tailscale ip -4`.

## 1. Build the images

The workflow must be on the default branch before it can be dispatched.

```bash
gh workflow run build-hybrid.yml -R Nexus-Link-Automated/nexus-operations --ref preview
```

This builds the head of `preview`, this fork's code, and tags every image with the first 9 characters of that commit's SHA, which becomes `$RELEASE`. The run summary shows the tag. To build another branch, tag or commit, add `-f ref=<ref>`; to choose the tag, add `-f tag=<tag>`. The ref is resolved to one commit before anything is built, so all images match even if the branch moves during the run. Do not build an upstream Plane tag such as `v1.4.3`: that is stock Plane, not this fork.

GitHub may create the packages as private. Set each one to public in the organization's package settings, then confirm that an anonymous pull works:

```bash
docker logout ghcr.io
docker pull ghcr.io/nexus-link-automated/plane-frontend:$RELEASE
```

## 2. Prepare the VPS

```bash
git clone https://github.com/Nexus-Link-Automated/nexus-operations.git /opt/nexus-operations
cd /opt/nexus-operations/deployments/hybrid/vps
./bootstrap.sh
./generate-env.sh --domain $APP_DOMAIN --release $RELEASE
```

`bootstrap.sh` installs Docker, allows only SSH inbound, enables automatic security updates, adds swap, schedules the daily backup and installs the agent network firewall (`agents-firewall.sh`, re-applied whenever Docker starts and re-checked every minute).

It also turns off SSH password login and limits root to keys, with `harden-ssh.sh`. It only does this when root has an authorized key that can open a shell, and it checks the new config with `sshd -t` before reloading sshd. If there is no such key it leaves SSH alone and prints a warning: add a key, confirm that logging in with it works, then run `./harden-ssh.sh`.

Set up the backup remote. It must be an rclone **crypt** remote, because backups contain `.env`; `backup.sh` refuses anything else.

```bash
mkdir -p rclone
docker run --rm -it -v "$PWD/rclone:/config/rclone" rclone/rclone:1.75.2 config
```

Create the storage remote first, then a crypt remote named `nexus-backup-crypt` wrapping it. **Keep the crypt passwords and a copy of `rclone.conf` outside this VPS**, for example in a password manager. Without them, the backups cannot be decrypted.

## 3. Configure Tailscale

Tailscale's default policy lets every device reach every other device, and that would include the Railway container. In the [access controls](https://login.tailscale.com/admin/acls), add a tag for the router and limit it to the gateway port:

```json
{
  "tagOwners": { "tag:nexus-router": ["autogroup:admin"] },
  "hosts": { "nexus-vps": "$VPS_TAILNET_IP" },
  "grants": [
    { "src": ["autogroup:member"], "dst": ["*"], "ip": ["*"] },
    { "src": ["tag:nexus-router"], "dst": ["nexus-vps"], "ip": ["tcp:8080"] }
  ]
}
```

Merge this with your existing policy, and remove any rule whose source is `*`, since that would also match the tagged router. The `autogroup:member` rule keeps your own devices connected as they are now.

Then, under Settings → OAuth clients, create a client with the `auth_keys` write scope and `tag:nexus-router`. Its secret becomes the router's `TS_AUTHKEY`. Use this instead of a normal auth key, because those expire after at most 90 days, and the next router restart after that would fail.

## 4. Start the VPS stack

```bash
docker compose pull
docker compose up -d
docker compose ps
```

`migrator` exits with status 0 when it finishes, and the API waits for it. `docker compose ps` shows each long-running service as `healthy` once it passes its check; the API and both workers pass only after migrations have finished. `chat-gateway`, `agent-bridge` and `agent-runner` start with the rest; no agent is available until you register one (see [Agent chat](#agent-chat)). The gateway listens on loopback only. Expose it to the tailnet:

```bash
tailscale serve --bg --tcp=8080 tcp://localhost:8080
curl http://$VPS_TAILNET_IP:8080/__gateway/health   # from another tailnet device
```

## 5. Deploy to Railway

```bash
railway login
railway init -n nexus-operations
railway add --service web --image $IMAGE_REGISTRY/plane-frontend:$RELEASE
railway add --service router \
  --variables "PORT=8080" \
  --variables "WEB_UPSTREAM=web.railway.internal:3000" \
  --variables "ORIGIN_ADDR=$VPS_TAILNET_IP:8080" \
  --variables "BUCKET_NAME=uploads" \
  --variables "TS_TAGS=tag:nexus-router" \
  --variables "TS_HOSTNAME=nexus-railway-router"
```

`$IMAGE_REGISTRY` must match the VPS, and `web` must run the same `$RELEASE` as the backend.

The router rejects request bodies larger than `ROUTER_MAX_BODY_SIZE` (default `6MiB`). Keep it above the VPS's `FILE_SIZE_LIMIT`: a browser upload is the file plus its multipart form fields. If you raise `FILE_SIZE_LIMIT`, add `--variables "ROUTER_MAX_BODY_SIZE=<bigger>"`, for example `12MiB`.

Set the Tailscale secret without putting it in your shell history. The `?preauthorized=true` suffix skips device approval:

```bash
railway variable set TS_AUTHKEY --service router --stdin   # paste: <secret>?preauthorized=true
```

Build and deploy the router from this directory:

```bash
railway up deployments/hybrid/railway/router --path-as-root --service router
```

Railway can build this Dockerfile because it uses no cache mounts. If the router cannot connect through the tailnet, see "If Railway blocks the tailnet" below.

In the Railway dashboard, set the router's healthcheck path to `/__router/health`. Do not give `web` a public domain: only the router should have one.

```bash
railway domain $APP_DOMAIN --service router --port 8080
railway domain status $APP_DOMAIN --service router
```

## 6. Point the domain at Railway

In **Google Cloud DNS**, add the CNAME and any verification record shown by `railway domain status`. Nothing else in the zone needs to change.

## 7. Verify

```bash
python3 deployments/hybrid/test/smoke.py --public-url https://$APP_DOMAIN
```

Before launch, while there is no real data, add `--write`. It creates the first instance admin on a new install with a random email and password, so **use the normal setup screen at `/god-mode/` first** if you want your own admin account. It also leaves behind a test user and workspace.

Then check the things a script cannot:

- Check that the VPS's public IP has no open ports other than SSH: `nmap -Pn <public-ip>` from a machine off the tailnet.
- From the router's tag, confirm that only the gateway port is reachable, and not your other devices.
- Check `tailscale status` for the router's connection. `direct` is ideal. `relay` works but adds latency and limits throughput, so test a large attachment.
- Configure SMTP under `/god-mode/` and send a real invitation.
- Open one work item in two browsers and confirm that edits appear live in both.
- Sign in from two different networks, and confirm that the API log's `remote_addr` shows each real address.
- Send a request with a forged `X-Real-IP` header and confirm that the log shows your real address, which shows Railway's edge overwrites it.
- Run `sudo reboot` on the VPS, then repeat the smoke test, and confirm that `iptables -S DOCKER-USER` still jumps to `NEXUS-AGENTS-FWD`.
- Check the agent sandbox from inside the runner (see [Agent chat](#agent-chat)).
- Open `/<workspace-slug>/messages` in two browsers signed in as different members, and confirm that a message sent in one appears in the other at once. Leave both open and idle for 20 minutes, then send again: the socket either survived or reconnected and caught up (see [Nexus Messages](#nexus-messages)).
- Register an agent in God mode, open `/<workspace-slug>/agents`, and chat with it: ask it to list work items, which goes through Plane MCP, and approve and deny a permission prompt.
- Run a backup and verify it, as described below.

## Upgrades

Back up first, because migrations run automatically and do not roll back.

1. Compare `apps/proxy/Caddyfile.ce` in the new release with the path lists here. If the release merges in upstream Plane, follow [Merging upstream Plane](#merging-upstream-plane) first.
2. Check out the commit you are about to deploy and run the local test, which builds its images: `deployments/hybrid/test/run.sh`.
3. Build the images (step 1).
4. On the VPS, run `git pull` and `./generate-env.sh --add-missing`, which adds any secret the new release needs and never changes an existing one. Set `APP_RELEASE` in `.env`, then run `docker compose pull && docker compose up -d`. If `bootstrap.sh` changed, run it again.
5. In Railway, change the source image of `web` to the new tag. If `railway/router/` changed, redeploy the router with `railway up` (step 5).

Between steps 4 and 5 the frontend is one version behind the backend, so do them together and at a quiet time.

### Merging upstream Plane

This fork adds migrations to two of Plane's own apps, and they use the numbers Plane's next migrations will take:

| App       | Fork migrations                                                       |
| --------- | --------------------------------------------------------------------- |
| `db`      | `0126_agentprovidercredential`                                        |
| `license` | `0007_agent_definition` to `0009_alter_instance_is_telemetry_enabled` |

When a merge from upstream brings a new migration in either app, that app ends up with two leaf migrations, and `migrate` refuses to run until something joins them. The migrator would fail on deploy, so the Migration check workflow already fails the merge's pull request with "Conflicting migrations detected". Fix it on the merge branch, before building images:

1. In `apps/api`, run `uv run python manage.py makemigrations db license --merge --name merge_upstream_<version>`, for example `merge_upstream_v1_5_0`. It writes one merge migration per app that needs it. A merge migration has no operations: it only depends on both leaves, so `migrate` applies both lines in either order.
2. Read the operations the command lists for each branch. If both sides change the same model or field, a merge migration is not enough: add a migration after it that settles the difference.
3. Run `uv run python manage.py makemigrations --check --dry-run`. It must report no changes.
4. Commit the merge migrations with the merge.

Never renumber, rename or edit the fork's migrations to make room. Every database that has applied them records them by name, and the Migration check rejects a pull request that changes a merged migration.

Expect to do this on every upstream merge that adds a migration to `db` or `license`, not only the first. Plane's next migration depends on Plane's previous one, not on our merge migration, so each one splits the graph again. New fork migrations in these apps go after the current leaf, which is where `makemigrations` puts them.

## Backups

`backup.sh` backs up the Postgres database (`pg_dump` custom format), the uploads bucket, the agents' working dirs (`agent_workspaces.tar.gz`), `.env`, and any extra paths you add, with a `MANIFEST.json` and `SHA256SUMS`. It can keep backups on this server's disk (`BACKUP_DIR`), send them to an rclone crypt remote (`BACKUP_REMOTE`), or both. Valkey and RabbitMQ are not backed up: they hold caches and queued tasks, and a restore empties both anyway.

`bootstrap.sh` installs two timers from `systemd/`:

- `nexus-ops-backup.timer` runs `backup.sh` nightly at 03:30 UTC (up to 15 minutes later, at random), and at the next boot if the server was off then.
- `nexus-ops-backup-verify.timer` runs `restore.sh verify latest` on Sundays at 05:00 UTC. A test missed while the server was off is not caught up at boot, where it would compete with the stack starting, and a backup that comes due during a test waits for it.

Both run at low CPU and idle I/O priority. The heavy part of the dump runs inside the database container, so that priority covers the archiving and checksumming on the host. Check on them with `systemctl list-timers 'nexus-ops-backup*'` and `journalctl -u nexus-ops-backup -u nexus-ops-backup-verify`.

```bash
./backup.sh                          # run one now
./restore.sh list                    # show finished backups, oldest first
./restore.sh verify [<backup>]       # restore into a throwaway database (default: latest); touches nothing live
./restore.sh restore <backup>        # replaces live data; asks you to type the backup name
```

### Where backups go

With `BACKUP_DIR` set, each backup is a directory `BACKUP_DIR/<UTC start time>/`, such as `20261210T033012Z/`, and `BACKUP_DIR/latest` points at the newest. A backup is put together in a hidden `.incomplete-*` directory next to the others and renamed into place once its `SHA256SUMS` is written, so a backup either exists complete or not at all. A run that dies leaves only its `.incomplete-*` directory, which the next run removes. Everything is readable by root only.

After a good run, rotation keeps the newest backup of each of the last `BACKUP_KEEP_DAILY` days that have one, of each of the last `BACKUP_KEEP_WEEKLY` ISO weeks, and of each of the last `BACKUP_KEEP_MONTHLY` months, and deletes the rest. With nightly backups and the defaults (7/4/6), that keeps 13 to 15 backups. Rotation reads the dates from the directory names, and never touches other directories in `BACKUP_DIR`.

With `BACKUP_REMOTE` set too, each finished backup is also uploaded there, and remote backups older than `BACKUP_RETENTION_DAYS` are deleted after a good run. With only `BACKUP_REMOTE`, the backup is put together in `BACKUP_STAGING_DIR` and removed after the upload. A remote backup only counts as finished once its `SHA256SUMS` has been uploaded, which happens last; `restore.sh list` offers only finished backups. The remote must be an rclone **crypt** remote, because backups contain `.env`. For any other off-server copy, `BACKUP_POST_HOOK` names a program that `backup.sh` runs after each good local backup, with the backup's directory as its argument; if it fails, the run fails.

Before dumping, `backup.sh` checks the free space where the backup is written: it needs the size of the last backup plus a fifth (or, for the first, the database's size on disk), plus `BACKUP_MIN_FREE_MB`.

### What is in a backup

| File                                               | Contents                                                                                                                                                                    |
| -------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `postgres.dump`                                    | `pg_dump -Fc`. A psql session holds a repeatable-read transaction open and `pg_dump` uses its snapshot, so the row counts in the manifest describe exactly the dumped data. |
| `uploads.tar.gz` or `uploads-mirror.tar.gz`        | MinIO's data dir (`BACKUP_UPLOADS_METHOD=volume`), or the bucket's objects as plain files, copied with `mc mirror` (`mirror`).                                              |
| `agent_workspaces.tar.gz`, or `WORKSPACES_OMITTED` | The agents' working dirs; see below.                                                                                                                                        |
| `env`, `extra.tar.gz`                              | The `.env` file, and `BACKUP_EXTRA_PATHS`.                                                                                                                                  |
| `MANIFEST.json`                                    | When and where the backup was made, the Postgres version and image, the row counts of key tables, the number of uploaded objects, and each file's size and sha256.          |
| `SHA256SUMS`                                       | Checksums of everything above. Written last.                                                                                                                                |

### Failures and alerts

`backup.sh` exits 0 for a good backup, 75 when another backup, verify or restore holds the lock (`.lock` in `BACKUP_DIR`), 129/130/143 when stopped by a signal, and 1 for anything else. A run that fails before its backup is complete keeps nothing, and skips rotation and retention. If only the upload or `BACKUP_POST_HOOK` fails, the local backup is kept and rotated as usual, but the run still counts as failed. Rotation never removes the backup its own run wrote, even if the clock was wrong. The lock is an `flock`, so it is released when the process ends, including after a crash or a reboot.

Every run that gets past checking its settings and taking the lock writes `status.json` (or `BACKUP_STATUS_FILE`): `status` (`ok` or `failed`), the step that failed, the error, the backup's path and size, and `last_success_stamp` and `last_success_at`, which a failed run carries over. A monitor can alert on a failed status or on a last success older than a day. `restore.sh verify` writes `verify-status.json` next to it.

If `BACKUP_ALERT_WEBHOOK_URL` is set, a failed backup or verify POSTs that JSON there, with `text` and `content` fields that Slack and Discord webhooks show as the message. `BACKUP_ALERT_ON_SUCCESS=true` posts good runs too, for a dead man's switch such as Healthchecks. A failed run also leaves the systemd service failed, so `systemctl --failed` shows it.

### Restore test

`restore.sh verify` checks the checksums and the archives, then starts a throwaway Postgres container with no network, one CPU and `BACKUP_VERIFY_MEMORY`, from the image the backup was made with (from the manifest; older backups use `plane-db`'s image in the compose file). It lists the dump with `pg_restore --list`, restores it, and compares the number of tables, the row counts of the key tables and the number of uploaded objects with the manifest. The container and its volume are removed afterwards, whether it passed or not. Any difference fails the verify.

### Settings

From the environment, `/etc/nexus-ops/backup.env` (the systemd units read it if it exists) or `.env`:

| Setting                       | Default                       | Meaning                                                                                                                             |
| ----------------------------- | ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `BACKUP_DIR`                  | (none)                        | Keep backups on this server's disk, here. Set this, `BACKUP_REMOTE`, or both.                                                       |
| `BACKUP_KEEP_DAILY`           | `7`                           | Rotation of `BACKUP_DIR`: days, ISO weeks and months to keep a backup of.                                                           |
| `BACKUP_KEEP_WEEKLY`          | `4`                           |                                                                                                                                     |
| `BACKUP_KEEP_MONTHLY`         | `6`                           |                                                                                                                                     |
| `BACKUP_MIN_FREE_MB`          | `1024`                        | Disk to leave free, beyond the backup's estimated size.                                                                             |
| `BACKUP_STATUS_FILE`          | `status.json` in the dir      | Status of the last run.                                                                                                             |
| `BACKUP_ALERT_WEBHOOK_URL`    | (none)                        | POST the status here when a backup or verify fails.                                                                                 |
| `BACKUP_ALERT_ON_SUCCESS`     | `false`                       | `true` posts good runs too.                                                                                                         |
| `BACKUP_POST_HOOK`            | (none)                        | Program run after each good local backup, with its directory as the argument.                                                       |
| `BACKUP_REMOTE`               | (none)                        | rclone crypt remote, such as `nexus-backup-crypt:`.                                                                                 |
| `BACKUP_RETENTION_DAYS`       | `30`                          | Remote backups older than this are deleted, after a successful run only.                                                            |
| `BACKUP_STAGING_DIR`          | `/var/backups/nexus-ops`      | Remote only: where a backup is put together, or a restore downloaded. It needs room for a full backup, so not a small tmpfs.        |
| `BACKUP_EXTRA_PATHS`          | (none)                        | Extra host paths to include, space-separated, such as deployment config. Must exist, or the backup fails.                           |
| `BACKUP_WORKSPACES_MAX_BYTES` | 20 GiB                        | Cap on the agent workspaces archive; see below.                                                                                     |
| `BACKUP_WORKSPACES_SERVICE`   | `agent-runner`                | Service holding the agent workspaces; `none` leaves them out.                                                                       |
| `BACKUP_DB_SERVICE`           | `plane-db`                    | Postgres service.                                                                                                                   |
| `BACKUP_PG_USER`              | the service's `POSTGRES_USER` | Role and database to dump.                                                                                                          |
| `BACKUP_PG_DB`                | the service's `POSTGRES_DB`   |                                                                                                                                     |
| `BACKUP_COUNT_TABLES`         | users, workspaces, issues…    | Tables whose row counts go in the manifest and are checked by verify. Missing tables are skipped.                                   |
| `BACKUP_MINIO_SERVICE`        | `plane-minio`                 | MinIO service.                                                                                                                      |
| `BACKUP_UPLOADS_METHOD`       | `volume`                      | `volume` archives MinIO's data dir; `mirror` copies the bucket through MinIO's API, which also works when the data is not a volume. |
| `BACKUP_UPLOADS_PATH`         | `/export`                     | `volume`: MinIO's data dir inside its container.                                                                                    |
| `BACKUP_UPLOADS_BUCKET`       | `uploads`                     | The uploads bucket.                                                                                                                 |
| `BACKUP_VERIFY_IMAGE`         | from the manifest             | Postgres image for the restore test.                                                                                                |
| `BACKUP_VERIFY_MEMORY`        | `1g`                          | Memory limit of the restore test's database.                                                                                        |
| `BACKUP_SOURCE`               | `local` if `BACKUP_DIR` set   | Where `restore.sh` reads backups: `local` or `remote`.                                                                              |
| `ENV_FILE`                    | `./.env`                      | Env file to read, and to back up. It has to come from the environment.                                                              |
| `COMPOSE_FILES`               | `-f docker-compose.yml`       | Compose arguments.                                                                                                                  |
| `COMPOSE_PROJECT`             | the file's own                | Compose project name.                                                                                                               |
| `RCLONE_CONFIG_DIR`           | `./rclone`                    | Directory holding `rclone.conf`.                                                                                                    |

`ENV_FILE`, `COMPOSE_FILES` and `COMPOSE_PROJECT` also let the scripts back up a stack that does not run from this directory: point them at that stack's `.env`, compose file and project name in `/etc/nexus-ops/backup.env`, and install the units with `@INSTALL_DIR@` replaced by this directory. `ENV_FILE` is read as shell, so its values must be valid shell assignments.

To get extra paths back from a remote backup, download the archive and unpack it where you want to review it:

```bash
docker run --rm -v "$PWD/rclone:/config/rclone:ro" -v "$PWD:/out" rclone/rclone:1.75.2 \
  copy "$BACKUP_REMOTE<backup>/extra.tar.gz" /out
tar xzf extra.tar.gz -C /path/to/review
```

### Restoring

The database runs Postgres 18, the same major version as production, because `pg_restore` cannot read a dump made by a newer major version.

`restore` stops every application service, including `agent-bridge` and `agent-runner`, then replaces the database, the uploads and the `agent_workspaces` volume. A `volume` uploads archive replaces MinIO's data dir; a `mirror` one is copied back into the bucket with `mc mirror --remove`. The workspaces are unpacked with their numeric owners and modes, because each one belongs to its own uid; the uid map in `.runner/uids.json` comes back with them. A backup made before the agent chat, or with `BACKUP_WORKSPACES_SERVICE=none`, has no workspaces archive, and a restore of one leaves the volume as it is.

It also stops Valkey and RabbitMQ, and once the data is back it empties both before starting anything that consumes them. Tasks queued before the restore refer to data that may no longer exist, so they must not run against it.

A restore does not apply the backed-up `.env`. If you are rebuilding on a new server, copy that `env` file into place as `.env` before starting the stack, or Plane cannot read its encrypted settings.

The agent workspaces archive stores sparse files as holes, and is capped at `BACKUP_WORKSPACES_MAX_BYTES` (default 20 GiB, set it in `.env`). A larger archive is left out of the backup and `backup.sh` exits with an error, so the database and uploads are still backed up while the failure shows up in `systemctl status` and `status.json`. Rotation and retention are skipped for that run. Such a backup is still kept and can be restored, and a `WORKSPACES_OMITTED` file inside it records why the archive is missing. `restore.sh` says so before asking for confirmation, and leaves the `agent_workspaces` volume as it is.

## Staging

[`staging/`](staging/README.md) runs the whole deployment on one machine, web app included, with production's images and an anonymised copy of a production backup: `staging-restore.sh` refreshes it from a backup made by `backup.sh`, and `staging-deploy.sh` deploys one commit's images to it and runs a smoke check. Its README covers choosing a host, setting it up, and the rules that keep it from sending email, calling production's webhooks or using production's keys.

## Testing locally

`test/run.sh` builds this checkout's images with the same Dockerfiles as `build-hybrid.yml` and tags them `nexus-hybrid-test/plane-*:<commit>`, adding `-dirty` if the checkout has uncommitted changes. It then starts the real topology with those images, the router and the MCP server, behind a local stand-in for the tailnet, and runs the smoke checks with `--write`.

```bash
deployments/hybrid/test/run.sh                     # build and test this checkout
APP_RELEASE=<tag> deployments/hybrid/test/run.sh   # test images build-hybrid.yml published
```

The first build takes a while and needs several GB of free memory. Later runs reuse Docker's build cache.

`test/backup-restore-test.sh` checks `backup.sh` and `restore.sh` with a stubbed `docker` on `PATH`, using a local directory as the remote. It starts no containers, needs no root, and covers the staging directory, extra paths, partial and failed backups, and the order of the restore steps. `test/backup-local-test.sh` does the same for local backups: rotation over a year of backups with faked dates, the status file and webhook, the lock, the disk-space check, the post hook and the systemd units.

`test/backup-e2e-test.sh` runs the real thing against the API test stack (`docker compose -p nexustest -f docker-compose-test.yml up -d test-db test-minio`), in a database and bucket of its own, and against a throwaway project with `vps/`'s Postgres and MinIO images: a backup, `restore.sh verify` including a row count that does not match, a failed login, the lock, and rotation over backups with faked dates. It removes everything it creates.

Besides the smoke checks, the test:

- Registers the echo test agent. The test override enables it with `AGENT_RUNNER_ENABLE_ECHO=true`; production never does.
- Chats with that agent through the router, gateway, bridge and runner, including a permission prompt.
- Checks that, from inside `agent-runner`, `api`, `gateway`, Postgres, Valkey, RabbitMQ, MinIO and live are unreachable, both by name and by IP address, while `mcp` and the internet are reachable.
- Checks that the chat's working dir belongs to its own uid with mode 700, and that no agent process outlives the chat.
- Opens a Nexus Messages socket with the session cookie, creates a channel and sends a message over REST, and waits for both events on the socket.

A plain SOCKS5 proxy stands in for the tailnet. The test cannot exercise Railway's edge or a real Tailscale connection, so those are covered in step 7. It also does not install `agents-firewall.sh`, which changes the host's iptables, so check that on the VPS.

The host scripts have their own tests, which use stubs on `PATH` and change nothing on the machine, and need no root:

```bash
deployments/hybrid/test/agents-firewall-test.sh    # atomic updates, --verify, and the rule order
deployments/hybrid/test/harden-ssh-test.sh         # the SSH lockout guards
deployments/hybrid/test/backup-workspaces-test.sh  # sparse files and the workspace archive cap
deployments/hybrid/test/backup-local-test.sh       # local backups, rotation, status, lock, units
```

The staging kit has its own tests, described in [`staging/README.md`](staging/README.md#tests).

## Agent chat

Workspace members chat with agents at `/<workspace-slug>/agents`. The browser speaks the Agent Client Protocol (ACP) over a WebSocket to `wss://$APP_DOMAIN/agents/acp`.

Like the rest of this file, this describes a server that runs `vps/`. The production VPS runs its own stack (see [Production today](#production-today)), so the services, network, volume, secrets, firewall and `/agents` route below have to be added there too.

```
browser ──▶ router ──▶ gateway ──▶ agent-bridge ──▶ agent-runner ──▶ plane-acp-claude | -codex | -deepseek | -gemini
                                        │                                   │
                                        └─▶ api (cookie check, token)       └─▶ mcp (Plane data, as the user)
```

### Services, networks, volume

| Service        | Networks        | What it does                                                                                                                                                                                                                                                                                                                                                             |
| -------------- | --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `agent-bridge` | `app`, `agents` | Policy proxy. It checks the session cookie with the API and the `Origin` header, mints a short-lived token scoped to the workspace for each chat, and relays ACP to the runner. It never runs agents. It also serves `/agents/connections/*`, the ChatGPT and Google account sign-ins of Workspace settings → AI providers, which the runner performs as the user's uid. |
| `agent-runner` | `agents` only   | Runs each agent as its own unprivileged uid, with a persistent working dir in the `agent_workspaces` volume.                                                                                                                                                                                                                                                             |
| `mcp`          | `app`, `agents` | Joins `agents` so that agents reach Plane at `http://mcp:8211/mcp`, with their session token.                                                                                                                                                                                                                                                                            |

The `agents` network has outbound internet but no route to `api`, `gateway`, Postgres, Valkey, RabbitMQ or MinIO. Its bridge interface has a fixed name, `br-nexus-agents` (`AGENTS_BRIDGE_NAME` in `.env`). `agents-firewall.sh` uses that name to also block the tailnet, private and link-local addresses (cloud metadata included) and the host itself. Without it, agents could reach your other tailnet devices as this VPS.

The volume `agent_workspaces` is mounted at `/workspaces`. It holds `<workspace_id>/<user_id>/`, the agent's working dir, which persists across sessions. It also holds each agent's `HOME` under `.homes/`, where agent CLIs keep their session history and members' ChatGPT and Google sign-ins (`.codex/`, `.gemini/`), and the uid map in `.runner/uids.json`. `backup.sh` includes all of it except `.tmp/`.

### Secrets and settings

All of these are in `.env`. `generate-env.sh` writes them, and `generate-env.sh --add-missing` adds them to an existing `.env`.

| Variable                                | Used by                    | Meaning                                                                                                                                      |
| --------------------------------------- | -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `AGENT_BRIDGE_SECRET`                   | api, agent-bridge          | The bridge sends it as `X-Agent-Bridge-Secret` to the internal agent-session endpoint. If it is empty, the API disables that endpoint.       |
| `AGENT_RUNNER_SECRET`                   | agent-bridge, agent-runner | Signs the bridge's single-use spawn tickets. 32 or more characters.                                                                          |
| `AGENT_SESSION_TOKEN_TTL_MINUTES`       | api                        | Lifetime of each chat's token (default 120). When it expires, the chat closes with 4410, and the browser reconnects and reloads the session. |
| `CHAT_AGENT_REPLY_TIMEOUT_SECONDS`      | api, worker                | How long an agent @mentioned in Messages may work before it is stopped and says so in the thread (default 300, 30 to 3600).                  |
| `AGENT_RUNNER_CPUS`, `_MEMORY`, `_PIDS` | agent-runner               | Container limits shared by all running agents (defaults 2, `3g`, 1024).                                                                      |
| `AGENT_RUNNER_NPROC_LIMIT`              | agent-runner               | Processes and threads each uid may own (default 256).                                                                                        |
| `AGENT_RUNNER_FILE_SIZE_LIMIT_BYTES`    | agent-runner               | Largest file an agent can create (default 4 GiB).                                                                                            |
| `AGENT_RUNNER_USER_DISK_LIMIT_BYTES`    | agent-runner               | Disk each workspace dir may use before its agents are refused and stopped (default 10 GiB, `0` is off).                                      |
| `AGENT_RUNNER_TMP_SIZE`                 | agent-runner               | Size of the runner's `/tmp` tmpfs, which counts against its memory limit (default `512m`).                                                   |

The compose file sets the rest:

- `AGENT_WORKSPACES_ROOT=/workspaces` on both the bridge and the runner. They must match, because each computes the working dir from it.
- `AGENT_RUNNER_ISOLATION=uid`.
- `AGENT_RUNNER_ENABLE_ECHO=false`.
- `PLANE_MCP_URL=http://mcp:8211/mcp`, set on the api and the bridge.
- `AGENT_BRIDGE_INTERNAL_URL=http://agent-bridge:3400`, set on the api and the workers: where the worker starts the session of an agent @mentioned in Messages (`POST /internal/channel-sessions`) or a turn in an agent DM (`POST /internal/dm-turns`), and where the API passes on a person's answer to a permission prompt or Stop, all with `AGENT_BRIDGE_SECRET`. The gateway forwards only `/agents` to the bridge, so these routes can't be reached from outside. The bridge keeps an agent DM's session open between turns for `AGENT_BRIDGE_DM_IDLE_TIMEOUT_MS` (default 10 minutes).
- `CORS_ALLOWED_ORIGINS=https://$APP_DOMAIN`, set on the bridge.

The web image is built with `VITE_AGENT_BRIDGE_BASE_URL` empty, meaning the page's own origin, and with `VITE_AGENT_BRIDGE_BASE_PATH=/agents`. Keep it that way: the bridge authenticates with the browser's session cookie and refuses other origins, so the chat must stay on the same site as the app.

To rotate a secret, change it in `.env` and run `docker compose up -d`, which recreates every service that reads it. Open chats are dropped, and users reopen them.

### The runner is the sandbox

Agents get a full toolbox: shell, file edits, git, compilers, web access and Plane MCP. They run inside `agent-runner`, which needs to run as root to switch uids. It is limited in several ways:

- It holds only the capabilities that switching uids takes (`CHOWN`, `DAC_OVERRIDE`, `FOWNER`, `KILL`, `SETUID`, `SETGID`), and it runs with `no-new-privileges`.
- It has CPU, memory and pids limits, and `/tmp` is a size-limited tmpfs.
- Each uid has its own process and file size limits, and each workspace dir has a disk cap (see `apps/agent-runner/README.md`). Over the cap, new agents are refused and running ones are stopped until someone clears files in the volume or raises the limit.
- Each workspace and user pair gets its own uid, in the range 20000–59999. Its working dir, `HOME` and `TMPDIR` are mode 0700, and its environment is built from scratch, with only the agent's own settings and its session token.
- When a chat ends, its processes are killed and its token is revoked.

Agents in the same pair share a uid, so they can see each other's files, but they cannot see anyone else's. Agents do not get the host's or the other services' credentials. They can reach the public internet, so treat whatever you give an agent, including its API key and everything in its working dir, as something it could send elsewhere.

Check the sandbox after the first deploy and after changing the firewall. These run `bash`, `curl` and `iptables` from inside the runner or on the host:

```bash
docker compose exec agent-runner bash -c '</dev/tcp/api/8000'            # fails: unknown host
docker compose exec agent-runner bash -c '</dev/tcp/mcp/8211' && echo ok  # ok
docker compose exec agent-runner curl -sI https://example.com | head -1  # HTTP/2 200
docker compose exec agent-runner curl -m 5 http://169.254.169.254/       # refused (metadata)
docker compose exec agent-runner curl -m 5 http://<another tailnet device>:<port>/  # refused
sudo iptables -S NEXUS-AGENTS-FWD                                        # the rules
sudo iptables -S FORWARD | sed -n 2p                                     # the jump to them, first in FORWARD
sudo ./agents-firewall.sh --verify                                       # silent when nothing has drifted
```

`nexus-ops-agents-firewall-check.timer` runs `agents-firewall.sh --verify` every minute. It only re-applies the rules when they differ, and updates are atomic: new rules are built in new chains before the jumps move, so traffic is never left unfiltered. Check its work with `journalctl -u nexus-ops-agents-firewall-check`.

### Registering an agent

Agents are configured for the whole instance, by an instance admin:

1. Open `/god-mode/agents` and choose to add an agent.
2. Pick the adapter: Claude, Codex, Gemini or DeepSeek. Each maps to a fixed program in the runner, so an admin cannot enter an arbitrary command.
3. Fill in the credentials: `ANTHROPIC_API_KEY` for Claude, `OPENAI_API_KEY` for Codex, `GEMINI_API_KEY` for Gemini, or `DEEPSEEK_API_KEY` for DeepSeek (members and workspace admins can override the first three in Workspace settings → AI providers). Then fill in the model, the default and maximum permission levels (ask for everything, ask for writes, or never ask), and whether to attach Plane MCP.
4. Enable it. Every member of every workspace now sees it at `/<workspace-slug>/agents`.

Credentials are encrypted in the database with `SECRET_KEY`, never shown again, and passed only to that agent's process.

### Backing up and restoring agent workspaces

`backup.sh` archives the volume from inside the running `agent-runner`. It uses GNU tar with `--numeric-owner`, because every dir belongs to its own uid. Agents may be writing while the backup runs, so a file that changes during the backup is kept as it was read, not treated as an error. `restore.sh verify <backup>` lists the archive, and `restore.sh restore <backup>` replaces the volume while the runner is stopped (see [Backups](#backups)).

To restore only the agent workspaces, after downloading and checking a backup with `restore.sh verify`:

```bash
docker compose stop agent-bridge agent-runner
docker compose run --rm -T --no-deps --entrypoint sh agent-runner -c \
  'find /workspaces -mindepth 1 -delete && tar --numeric-owner -xpzf - -C /workspaces' <agent_workspaces.tar.gz
docker compose up -d agent-bridge agent-runner
```

## Nexus Messages

Team chat lives at `/<workspace-slug>/messages`. Everything it stores goes through the Django API at `/api/workspaces/<slug>/chat/`. Live updates come from `chat-gateway` over a WebSocket to `wss://$APP_DOMAIN/chat/ws`. `apps/chat-gateway/README.md` describes the protocol.

As with the agent chat, the production VPS runs its own stack (see [Production today](#production-today)), so the service and the `/chat` route below have to be added there too.

```
browser ──▶ router ──▶ gateway ──▶ chat-gateway ──▶ api (cookie check, which channels the user may see)
   │                                    ▲
   └── REST writes ──▶ api ──▶ Valkey ──┘ (chat events, after each write commits)
```

| Service        | Networks      | What it does                                                                                                                                                                                                           |
| -------------- | ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `chat-gateway` | `app`, `data` | Checks the session cookie and the `Origin` header, asks the API which channels the user may see, and forwards the events Django publishes to Valkey. It never writes data and holds no secret but the Valkey password. |

The compose file sets `API_BASE_URL=http://api:8000`, `REDIS_URL=redis://:$VALKEY_PASSWORD@plane-redis:6379/` (the API's Valkey; it must be the same one), and `CORS_ALLOWED_ORIGINS=https://$APP_DOMAIN`. The web image is built with `VITE_CHAT_GATEWAY_BASE_URL` empty, meaning the page's own origin, and `VITE_CHAT_GATEWAY_BASE_PATH=/chat`. Keep it that way: the session cookie is host-only, so the gateway must be a path on `$APP_DOMAIN`, not a subdomain.

The gateway keeps nothing between connections. Restarting it drops every socket, and browsers reconnect and fetch what they missed over REST. It pings each socket every 30 seconds, which also keeps idle sockets alive through Railway's edge and the tunnel. If a proxy still cuts a socket, the browser reconnects the same way. `GET /chat/health` reports the open connection count and whether the gateway hears Valkey (`live`).

## If Railway blocks the tailnet

Userspace Tailscale works from Railway: on 5 November 2026 the router joined the tailnet and got a TCP response from the VPS. In December 2024 a [Railway employee said](https://station.railway.com/questions/allowing-for-outgoing-requests-to-tailsc-0b83d33b) this was not possible and pointed to [railtail](https://github.com/half0wl/railtail) instead, so keep it in mind if Railway's runtime changes. If the router's backend routes fail while `tailscale up` succeeded, deploy railtail as its own Railway service with no public domain, in raw TCP mode:

```
TARGET_ADDR=$VPS_TAILNET_IP:8080
LISTEN_PORT=8080
TS_HOSTNAME=nexus-railtail
TS_AUTH_KEY=<a key tagged tag:nexus-router>
```

Then change the router so it reaches `railtail.railway.internal:8080` directly: set `ORIGIN_ADDR` to that address, remove the `network_proxy` line from its Caddyfile, and start Caddy without `tailscaled`. The router then needs no Tailscale key of its own.
