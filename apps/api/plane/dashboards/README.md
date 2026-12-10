# plane.dashboards: workspace dashboards

Each person has a dashboard per workspace: widgets that aggregate work items, time logs, customers and coding jobs on
the server, in the layout they chose.

## Layout

| Path | Contents |
|---|---|
| `widgets/` | The widget registry (`WIDGETS` in `widgets/__init__.py`) and one module per data source |
| `widgets/base.py` | `Widget` (key, title, parameters, who may use it, compute function), SQL helpers (`PercentileCont`, `EpochSeconds`, ISO weeks in the workspace's time zone) |
| `params.py` | Parsing and validating a widget's parameters, from a query string or a saved layout |
| `scope.py` | What a viewer may count (see "Who sees what") |
| `services.py` | Computing a widget with a short per-viewer cache; reading, saving and resetting a layout; the default layout |
| `models.py` | `DashboardLayout`: one row per person and workspace, created on the first save |
| `views/`, `urls/` | Each endpoint written once and mounted twice: `/api/v1/` (personal access tokens) and `/api/` (session) |

## Endpoints

| Method and path (under `workspaces/<slug>/dashboard/`) | Does |
|---|---|
| `GET widgets/` | The widgets the caller may add, each with its parameters, chart type and unit |
| `GET widgets/<key>/` | One widget's chart-ready data. Query: its parameters, plus `refresh=true` to skip the cache |
| `GET layout/` | The caller's layout, or the default one (`is_default: true`) |
| `PUT layout/` | Replace it: `{"widgets": [{"id", "widget", "size": "S"\|"M"\|"L", "params"}]}` (at most 24) |
| `DELETE layout/` | Back to the default |

The MCP tool `dashboard` has the same five actions (`widgets`, `data`, `layout`, `save_layout`, `reset_layout`).

## Widgets

| Key | Counts | Parameters |
|---|---|---|
| `throughput` | Work items completed per ISO week (by `completed_at`) | range, projects, group by project or priority |
| `cycle_time` | Median and 85th percentile days from the first move into a started state (from the activity log) to completion; also the lead time (created to completed) and how many never passed through a started state | range, projects, group by project or priority |
| `work_aging` | Open work items (backlog, unstarted, started) by age since creation: 0-7, 7-30, 30-90, 90+ days | projects, group by state group, project or priority |
| `time_logged` | Minutes logged per week (by the day the log was written, until work logs have a "day worked" field) | range, projects, group by member or project |
| `customer_health` | Per customer: open (not archived) requests, the oldest one's age, linked work items open vs done; the top N by open requests | projects (for linked items), limit 1-50 |
| `coding_activity` | Coding jobs per week (by when they were requested), success rate (fixed, test written, test passed or bug found, over finished and cancelled jobs), median run time, by agent | range, projects, group by status, agent, action or outcome |

Weeks are ISO weeks (Monday to Sunday, so a week can span a year end), and ranges are whole days, both in the
workspace's time zone. `range` is `4w`, `12w` (default), `26w` or `52w`, ending today; `date_from`/`date_to` give a
custom range of at most 366 days.

Every widget is a constant number of aggregate queries (`annotate`/`aggregate`, percentiles in Postgres) whatever the
data size; no rows are looped over in Python.

### Adding a widget

Write its compute function and a `Widget` in a module under `widgets/`, and append it to `WIDGETS`. The endpoints,
the MCP tool, layout validation and the web app's "Add widget" menu read that list; the web app needs only its i18n
title and description (`workspace_dashboard.widgets.<key>`). A widget for workspace admins only sets
`min_role=ADMIN`; others neither see it in the list nor can add it.

## Who sees what

The dashboard is for workspace admins and members; workspace guests get 403, as for Plane's analytics and for
customers. Inside it, the same rule holds for every widget (`scope.py`):

- **Only projects the viewer is an active member of**, that are not archived or deleted. A workspace admin gets no
  numbers from a project they have not joined, which is how Plane's own analytics work.
- **Restricted guests**: in a project where the viewer is a guest and the project does not let guests see all work
  items (`guest_view_all_features`), only the work items the viewer created count. Time logs, coding jobs and customer
  links follow their work item.
- **Time logged** follows its work item, the same rule as the project time report (`worklog-report`): every member
  of a project counts everyone's time in it, and a restricted guest the time anyone logged on the work items they
  created. The same time is never shown on one screen and hidden on the other.
- **Customers** belong to the workspace and every member sees them on the Customers screens, so the customer list and
  request counts are not filtered by project; the linked work item counts are.
- A `project_ids` filter can only narrow this: ids the viewer cannot see drop out.

## Caching

A widget's result is cached for `DASHBOARD_CACHE_SECONDS` (60; 0 turns it off). The key holds the viewer, the
parameters and a fingerprint of everything the viewer may see, so a result is never served to anyone else, and a
membership or role change takes effect at once.
