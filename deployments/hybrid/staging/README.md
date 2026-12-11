# Staging

A staging host runs the whole hybrid deployment on one machine, web app included, with the images production uses and an anonymised copy of production's data. Use it to try a pull request or a release against real content before it reaches production.

```
browser ── https ──▶ gateway (Caddy, TLS, IP allowlist) ──▶ web, api, live, admin, space, mcp, MinIO, agent-bridge, chat-gateway
                         │                                        │
                         └──▶ /__mailpit/ (password) ──▶ Mailpit   Postgres, Valkey, RabbitMQ, agent-runner
```

| File                         | What it is                                                                                                           |
| ---------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `docker-compose.staging.yml` | An overlay on `../vps/docker-compose.yml`: the same services, plus `web` and `mailpit`, with staging's own settings. |
| `Caddyfile`                  | The gateway: TLS, the IP allowlist, production's routes, the web app and Mailpit.                                    |
| `generate-env.sh`            | Writes staging's `.env` with fresh secrets.                                                                          |
| `staging-restore.sh`         | Refreshes staging from a production backup and anonymises it.                                                        |
| `anonymise/rules.sql`        | What the refresh deletes, masks or keeps, one rule per line. `anonymise/apply.sql` applies them.                     |
| `create_admin.py`            | Creates staging's admin after a refresh.                                                                             |
| `staging-deploy.sh`          | Deploys one commit's images, migrates, restarts in order and runs a smoke check.                                     |

The scripts run `docker compose -p nexus-staging --env-file staging/.env -f vps/docker-compose.yml -f staging/docker-compose.staging.yml`. To run compose yourself, use the same arguments from `deployments/hybrid/`.

## Safety rules

Staging holds production's content, so it is set up so that it cannot act as production or leak what it holds.

- **Nobody's account works.** The refresh replaces every email with `user-<n>@staging.invalid` and every name with `User <n>` (also where a name was copied: assignee activity, the coding audit trail), removes uploaded profile photos, and makes every password unusable. You sign in as staging's own admin, and anyone else uses "forgot password", whose email lands in Mailpit.
- **No credential survives.** Sessions, personal access tokens, bot and agent tokens, OAuth sign-ins, coding machines' keys, members' AI provider keys and sign-ins, integration tokens, webhook secrets and instance secrets (SMTP password, OAuth client secrets, LLM and other API keys) are deleted or blanked. Agents are switched off. Production's encrypted settings were encrypted with production's `SECRET_KEY`, which staging never has, so they could not be read anyway: the refresh checks that staging's `SECRET_KEY` cannot decrypt them, and stops if it can.
- **No email leaves.** Every email goes to Mailpit, which delivers nothing. The SMTP settings in the compose file point at it and cannot be overridden from `.env`, and the refresh points the stored settings at it too. Mailpit is on the `data` network, which has no route out.
- **No webhook reaches production's receivers.** The refresh switches off every webhook and points it at `webhook.staging.invalid`, and does the same for webhook actions in automation rules (which also lose their signing secret, so they fail rather than send). `WEBHOOK_ALLOWED_IPS` and `WEBHOOK_ALLOWED_HOSTS` are forced empty, so no webhook can reach a private address. See [Egress](#egress) for the rest.
- **No production GitHub App or AI keys.** The GitHub App and the instance's LLM key come from `STAGING_GITHUB_APP_*` and `STAGING_LLM_*`, which are empty by default. A production variable such as `GITHUB_APP_ID` or `LLM_API_KEY` in staging's `.env` has no effect.
- **Nothing runs on its own.** The refresh switches off every automation rule, so staging runs no scheduled agents and posts nothing by itself. Turn a rule back on by hand to test it.
- **No mailbox is polled.** Inbound email channels, where deployed, are switched off and lose their mailbox credentials.
- **Only listed networks get in.** The gateway answers 403 to anyone outside `STAGING_ALLOWED_CIDRS`, and tells search engines not to index it.
- **What never comes from the backup:** its `env` file, its extra files and its agent workspaces, which hold members' ChatGPT and Google sign-ins. Copy only the four files the refresh needs (below). `staging-restore.sh` refuses to run if staging's `SECRET_KEY` is production's, and, if the backup's `env` file is there after all, if any other secret (database, Valkey, RabbitMQ, MinIO, agent bridge and runner, live server) is the same as production's.

Content stays as it is: work items, pages, comments, messages, customers' names and requests, inbound emails' subjects and the work items made from them, coding jobs' logs, and uploads (attachments and images in descriptions). That is the point of staging. The uploads lose only the files whose rows the refresh deletes: profile photos and covers, Plane's CSV exports and Messages exports (which list everyone's address). Contact details in content (an address typed into a comment, say) are content too, so treat staging's data as confidential.

## Choosing a host

|        | Minimum                                 | Comfortable |
| ------ | --------------------------------------- | ----------- |
| CPU    | 2 vCPU                                  | 4 vCPU      |
| Memory | 4 GB, plus 4 GB swap                    | 8 GB        |
| Disk   | 40 GB, plus three times a backup's size | 80 GB       |

The services idle at about 2 GB in total. Every service has a memory limit, and the limits add up to about 7 GB, so a busy 4 GB host leans on swap: migrations on a large database, or an agent running builds, are the heavy moments. Images are built by GitHub Actions, never on this host. A refresh needs room for the backup copy, the restored database and the database it replaces, at the same time.

Any Linux host with Docker Engine and the compose plugin works. It needs ports 80 and 443 reachable from the people who use it, and for a Let's Encrypt certificate, a public DNS name pointing at it. A host on your tailnet with `--tls internal` needs neither.

Use a different machine from production. Staging may share one only if it has the memory for both: the compose project, volumes, networks and agent bridge name are all its own, but it binds ports 80 and 443.

## First-time setup

On the host, as root:

```bash
git clone https://github.com/Nexus-Link-Automated/nexus-operations.git /opt/nexus-operations
cd /opt/nexus-operations/deployments/hybrid/staging
./generate-env.sh --domain staging.example.com --release <tag> \
  --tls ops@example.com --allow "100.64.0.0/10 203.0.113.7/32"
```

- `--release` is an image tag that build-hybrid published (see [Deploying](#deploying-a-pull-request-or-a-commit)).
- `--tls` is the email Let's Encrypt writes to about the certificate, or `internal` for Caddy's own CA. With `internal`, browsers warn until you trust staging's root certificate: `docker compose ... exec gateway cat /data/caddy/pki/authorities/local/root.crt`.
- `--allow` lists who may open staging at all: your tailnet (`100.64.0.0/10`), an office address, a VPN. Change `STAGING_ALLOWED_CIDRS` in `.env` later and run `./staging-deploy.sh --skip-smoke <current tag>` to apply it.

`.env` is mode 600 and holds staging's own secrets, the staging admin's password (`STAGING_ADMIN_PASSWORD`) and Mailpit's (`MAILPIT_UI_PASSWORD`). Never copy values from production's `.env` into it.

Allow ports 80 and 443 in the host firewall (for example `ufw allow 80,443/tcp`), or only from the networks you listed. If you will register agents on staging, also install the agent network firewall with staging's bridge name: `ENV_FILE=../staging/.env ../vps/agents-firewall.sh` (see the hybrid README's Agent chat section).

Then start it, load data, and check it:

```bash
./staging-deploy.sh --skip-smoke <tag>   # pulls, creates the schema, starts everything
./staging-restore.sh /srv/staging-backups/<stamp>   # see the next section
./staging-deploy.sh --smoke-only
```

## Refreshing from the latest backup

A refresh replaces staging's database and uploads with a production backup made by `vps/backup.sh` (see the hybrid README's Backups section), anonymised.

**1. Copy the backup to the staging host.** Copy only these four files. Never copy `env`, `extra.tar.gz` or `agent_workspaces.tar.gz`: they hold production's secrets.

```bash
# On the staging host, from a production server that keeps backups in BACKUP_DIR:
mkdir -p -m 700 /srv/staging-backups/latest
rsync -a --delete --include=postgres.dump --include='uploads*.tar.gz' --include=MANIFEST.json --include=SHA256SUMS \
  --exclude='*' production:/srv/backups/nexus-ops/latest/ /srv/staging-backups/latest/
```

`SHA256SUMS` still lists the files you left out; the refresh checks only the ones that are there. To push from production instead, after each nightly backup, give `BACKUP_POST_HOOK` a script that runs the same `rsync` the other way, with an SSH key limited to that directory.

**2. Refresh.**

```bash
./staging-restore.sh /srv/staging-backups/latest
```

It asks you to type staging's hostname, then:

1. checks the checksums, and that the backup fits staging (bucket name, Postgres version);
2. stops staging's services;
3. restores the database into a scratch database, checks that staging's `SECRET_KEY` cannot decrypt production's encrypted settings, and runs `anonymise/rules.sql` on it in one transaction. If anything fails, the scratch database is dropped and staging keeps its old data;
4. swaps the scratch database in and replaces the uploads, then deletes the profile photos and exports whose rows the rules deleted;
5. empties Valkey and the task queues, runs migrations with staging's current release, and runs the rules again;
6. creates staging's admin (`STAGING_ADMIN_EMAIL`, by default `admin@staging.invalid`) with `STAGING_ADMIN_PASSWORD`, as an instance admin and an admin of every workspace and project, turns on password sign-in, and starts everything.

It takes a few minutes for a small database. Then delete the copy, or let the next `rsync` replace it: it is production's data before anonymisation.

For a scheduled refresh, add `--yes`, which skips the question, for example in a weekly cron job after the `rsync`.

`./staging-restore.sh --db-only <name> <backup dir>` restores and anonymises into a new database of that name in staging's Postgres and touches nothing else: an anonymised copy to inspect, or to `pg_dump` for a developer.

## Deploying a pull request or a commit

Staging runs the images that `.github/workflows/build-hybrid.yml` publishes, as production does. Build them for the branch or commit first:

```bash
gh workflow run build-hybrid.yml -R Nexus-Link-Automated/nexus-operations --ref preview -f ref=<branch or commit>
```

The run's summary shows the tag, by default the first 9 characters of the commit's SHA. Then, on the staging host:

```bash
./staging-deploy.sh <commit SHA or tag>
```

It pulls the images (and stops, changing nothing, if they are missing), sets `APP_RELEASE` in `.env`, stops the workers, runs migrations, and starts the API, then the workers and the services that call it, then the web apps and the gateway, each once the previous ones are healthy. Then it runs the smoke check:

- the web app, `/api/instances/`, `/live/health`, `/agents/health`, `/chat/health`, God mode, Spaces, MinIO, MCP and Mailpit, over https through the gateway;
- a sign-in as the staging admin, and `/api/users/me/` with that session;
- `/api/v1/users/me/` and one workspace's projects with a personal access token made for the check and deleted afterwards.

It prints the previous tag. To go back, deploy that tag. **Migrations do not roll back**: after deploying a branch with new migrations, going back to an older release can fail, and the fix is a refresh, which restores production's schema.

The compose overlay and the scripts come from this checkout, not from the deployed commit. If the branch changes `deployments/hybrid/`, check it out here first (`git fetch && git checkout <commit>`).

`--skip-smoke` deploys without the check; `--smoke-only` checks what is running. The deploy also checks that `anonymise/rules.sql` covers the new schema, and warns if a column the next refresh would refuse is missing a rule.

## Signing in and reading email

- Sign in at `https://<staging host>` as `STAGING_ADMIN_EMAIL` with `STAGING_ADMIN_PASSWORD` from `.env`.
- Every email staging sends is at `https://<staging host>/__mailpit/`, user `staging` (`MAILPIT_UI_USER`) and `MAILPIT_UI_PASSWORD` from `.env`.
- To act as another member, use "forgot password" with their staging address (`user-<n>@staging.invalid`; God mode lists them) and open the email in Mailpit.
- Agents and AI features stay off until an instance admin adds staging's own keys in God mode, or sets `STAGING_LLM_*` in `.env`.
- Coding agents need a machine paired with staging and, for pull requests, staging's own GitHub App in `STAGING_GITHUB_APP_*`.

## The anonymisation rules

`anonymise/rules.sql` lists, one rule per line, what the refresh does to each table: `delete` its rows, `set` a column to an expression (where `{n}` is the row's number), or `keep` a column with a reason. A rule for a table this database does not have is skipped, so features that are not deployed everywhere (automations, inbound intake) already have theirs.

Before changing anything, `anonymise/apply.sql` refuses to run when:

- a column whose name contains email, token, secret, passw(ord), key, phone, mobile, credential, private or signing holds text, JSON or bytes, and no rule covers it;
- a rule names a column its table does not have.

So when a feature adds such a column, the next refresh stops and names it, and nothing is restored. Add a rule for it: delete the rows, set the column, or, if its data is not sensitive, `keep` it with the reason. A `keep` without a reason is refused. Columns whose names do not look sensitive but whose data is (a JSON field with a token, say) need a rule too: the check cannot find those, so think about them when you add a table.

The rules are idempotent: running them on an anonymised database changes nothing.

## Egress

Like production, the `app` network has outbound internet, so the API and workers can reach public addresses, and the `agents` network too. The refresh disables what would reach production's integrations, but someone using staging could still add a new webhook to a public URL, or an agent with a key. If staging must not reach the internet at all, block new outbound connections from its containers on the host:

```bash
iptables -I DOCKER-USER -i br-+ ! -o br-+ -m conntrack --ctstate NEW -j REJECT
```

This leaves inbound traffic to the gateway and traffic between containers alone. Image pulls are made by the Docker daemon on the host, so deploys still work. Caddy cannot then get a Let's Encrypt certificate, so use `--tls internal`, or allow the gateway out on ports 80 and 443. Docker re-creates its chains when it restarts, so re-apply the rule then (for example from a systemd unit after `docker.service`, as `vps/agents-firewall.sh` does for the agents).

## Tests

These run without a staging host:

```bash
deployments/hybrid/test/staging-config-test.sh        # generate-env.sh, docker compose config, caddy validate, the gateway's routing
deployments/hybrid/test/staging-deploy-test.sh        # staging-deploy.sh and the order of staging-restore.sh, with docker and curl stubbed
deployments/hybrid/test/staging-restore-e2e-test.sh   # the refresh's database part for real, against the API test stack
```

`staging-restore-e2e-test.sh` needs the API test stack (`docker compose -p nexustest -f docker-compose-test.yml up -d test-db test-minio`). It migrates a database with the API's schema (or copies `STAGING_TEST_SCHEMA_DB`), seeds a row in every table the rules handle, backs it up with `vps/backup.sh`, runs `staging-restore.sh --db-only`, and checks that no seeded secret, address, name, phone number or IP address is left anywhere, that content is unchanged, that a second run changes nothing, and that a new uncovered column fails the refresh until it is allowlisted. It also restores a MinIO data dir into a MinIO with other root credentials. It removes everything it creates.
