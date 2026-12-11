# End-to-end browser tests

Playwright specs that drive the web app in a real Chromium against a real, seeded stack:
the Django API and Celery worker (production image), the chat gateway, Postgres, Valkey,
RabbitMQ and MinIO, all behind one Caddy proxy that also serves the web app's production
bundle. CI runs them on every pull request that touches the web app, the API, the chat
gateway, a shared package or the workspace setup (`.github/workflows/e2e.yml`). Add a path
there when the stack gains a service (the live server, for instance).

```
e2e/
  stack/docker-compose.yml  the stack, on http://localhost:8080 (tmpfs data, starts empty)
  stack/Caddyfile           one origin: /api, /auth, /static -> api; /chat -> chat-gateway;
                            /uploads -> minio; anything else -> apps/web/build/client
  seed/seed.py              instance setup, users, workspace, project, tokens (idempotent)
  bin/stack-up.sh       start, wait, seed -> .auth/seed.json
  bin/stack-down.sh     stop and delete everything
  support/                  fixtures, the /api/v1 helper, seed types
  tests/auth.setup.ts       signs each seeded user in once and saves their cookies
  tests/*.spec.ts           the specs
```

## Running locally

You need Docker with Compose v2, Node (see `.node-version`) with Corepack, and about 8 GB of
free memory: the web build alone takes 4 to 6 GB, and the stack about 2 GB.

```bash
# 1. Dependencies and the web bundle (every base URL empty: the app calls its own origin;
#    the base paths are Dockerfile.web's, as in CI)
corepack enable pnpm
pnpm install --filter=web... --filter=e2e...
VITE_ADMIN_BASE_PATH=/god-mode VITE_LIVE_BASE_PATH=/live VITE_SPACE_BASE_PATH=/spaces \
  NODE_OPTIONS=--max-old-space-size=6144 pnpm turbo run build --filter=web

# 2. Chromium for Playwright
(cd e2e && pnpm exec playwright install --with-deps chromium)

# 3. The stack: builds the API and chat gateway images the first time, then seeds.
#    Migrations on the empty database take a few minutes.
bash e2e/bin/stack-up.sh          # --build to rebuild the images after backend changes

# 4. The specs
cd e2e
pnpm exec playwright test                       # everything
pnpm exec playwright test tests/messages.spec.ts --headed
pnpm exec playwright test --ui                  # watch mode with time travel
pnpm exec playwright show-report                # last HTML report

# 5. Done
bash bin/stack-down.sh
```

The package has no `test` script on purpose: CI's unit test job runs `turbo run test` in every
package and has no stack. Use `pnpm exec playwright test` (or `pnpm test:e2e`).

Rebuild the web bundle after frontend changes; the proxy serves `apps/web/build/client` straight
from disk, so a rebuild needs no restart. Port 8080 is taken? `E2E_PORT=8090 bash
e2e/bin/stack-up.sh` and `E2E_PORT=8090 pnpm exec playwright test`.

The seeded users (password `E2e-Password-123!`, only valid in this stack):

| Role   | Email                    | Workspace and project role                     |
| ------ | ------------------------ | ---------------------------------------------- |
| admin  | `admin@e2e.example.com`  | instance admin, workspace admin, project admin |
| member | `member@e2e.example.com` | member                                         |
| guest  | `guest@e2e.example.com`  | guest                                          |

Workspace `e2e` (`/e2e/...`) has one project, `E2E Project` (identifier `E2E`). The instance's agent
registry has one enabled agent, `E2E Agent` (`seed.agent`); nothing runs it, since the stack has no
agent bridge.

### Debugging a CI failure

The run uploads `playwright-report` (always) and, on failure, `playwright-test-results`: a
trace, a screenshot and a video per failed test, plus `compose-logs.txt` with every
service's log. Fetch them with `gh run download <run-id>`, then
`pnpm exec playwright show-trace <trace.zip>` (or drop the zip on https://trace.playwright.dev).

## Adding specs

Later UI slices add a spec file to `tests/` for their screens. The rules that keep the suite
fast and stable:

- **Import `test` and `expect` from `../support/fixtures`.** The default `page` is signed in as
  the workspace admin. Another role for a whole file:
  `test.use({ storageState: storageStatePath("member") })`. A second user next to the first in
  one test: `const other = await pageAs("member")`.
- **Seed through the API, not the UI.** Only the part under test goes through the browser. The
  `api` fixture is the public API (`/api/v1`, personal access token) as the admin; `apiAs(role)`
  gives the same as another user. Helpers live in `support/api.ts`: `createProject`,
  `createWorkItem`, `configureCodingJobs`, `startCodingJob`, plus `get`/`post`/`patch`/`delete`
  with `workspacePath()`/`projectPath()` for anything else. Add a method there when your slice
  needs to seed something, so the next slice can reuse it:

  ```ts
  // support/api.ts
  createCustomer(name: string): Promise<Customer> {
    return this.post<Customer>(this.workspacePath("customers/"), { name });
  }
  ```

  Messages has no `/api/v1` routes; a spec that needs channels made beforehand can sign in
  through `request` with the user's storage state and call `/api/workspaces/<slug>/chat/...`.

- **Keep tests independent.** Use `uniqueName()` for anything you create, and create your own
  project (`api.createProject`) when you change project settings: tests run in parallel and
  share one database for the whole run.
- **Locate by role, label or test id** (`getByRole`, `getByLabel`, `getByTestId`), the way a
  user finds things. Add a `data-testid` to the component when nothing better exists. Never
  use `waitForTimeout`: web-first assertions (`await expect(locator).toBeVisible()`) retry.
- **Something the seed must hold for every spec** (an instance setting, another user) belongs
  in `seed/seed.py`, with its fields added to `SeedData` in `support/seed.ts`.
- **A real product bug** found by a spec: fix it if it is small, otherwise mark the test
  `test.fixme()` with a comment that says what fails and links the issue.

Run `pnpm exec tsc --noEmit` and `pnpm exec oxlint .` in `e2e/` before pushing; CI's lint job
checks formatting with oxfmt.
