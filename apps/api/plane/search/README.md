# plane.search: search across the workspace, and "ask the workspace"

One search over work items (title, description, comments), pages (title, content) and Nexus Messages, filtered by
what the reader may see at the moment they search. "Ask" sends the best results the asker may read to the instance's
AI provider and returns its answer with numbered citations to those results only.

Embeddings are an optional upgrade. Without them (the default, and wherever the database has no pgvector) search is
Postgres full text plus trigram matching on titles.

## Layout

| Path | Contents |
|---|---|
| `models.py` | `SearchDocument` (one row of text per work item, comment, page), `SearchBackfill` (runs), `SearchEmbeddingUsage` (tokens per day) |
| `indexing.py`, `signals.py` | Saves queue a debounced Celery update after commit; the task writes or removes the row |
| `backfill.py`, `management/commands/search_backfill.py` | Indexing everything that exists, in batches, resumable |
| `scope.py` | Who may find what (checked live on every query) |
| `query.py` | Parsing, matching, ranking, grouping, paging, snippets, result shapes |
| `vectors.py`, `management/commands/search_vectors.py` | Optional pgvector table, the embeddings endpoint, the cost guard, nearest-neighbour hits |
| `ask.py` | Ask the workspace |
| `config.py` | Text search configuration, pg_trgm and pgvector detection, embeddings settings, AI provider check |
| `views/`, `urls/` | Endpoints, written once and mounted on the public API and the web app's routes; God mode's endpoints |

## Why messages are not copied into the index

Nexus Messages already has a full-text index over `body_stripped` (GIN) and the rule for who reads which channel
(`plane.chat.permissions.visible_channels`). Searching it in place means a message is findable the moment it is sent,
a removed message is gone at once, channel membership changes need no re-indexing, and there is one permission rule
for messages, not two. Its rank is computed with the same `ts_rank_cd` as documents (all of a message weighted like a
body), so the lists merge. Messages are not embedded.

## Endpoints

| Path | Method | Who |
|---|---|---|
| `/api/v1/workspaces/<slug>/workspace-search/` and `/api/workspaces/<slug>/workspace-search/` | GET | workspace members (PAT or session) |
| `.../workspace-search/ask/` | POST | workspace members |
| `.../workspace-search/status/` | GET | workspace members |
| `/api/instances/search/settings/` | GET, PATCH | instance admins |
| `/api/instances/search/backfill/` | GET, POST | instance admins |
| `/api/instances/search/vectors/` | POST | instance admins (create the embeddings table) |

Search parameters: `q` (2-200 characters), `type` (`work_item`, `page`, `message`, comma separated), `project`,
`state`, `state_group`, `since`, `until`, `include_archived`, `cursor`, `limit` (1-50), `counts`.

## Who finds what

See `scope.py`. In short: project membership (active, project neither archived nor deleted) for work items, comments
and project pages; guests only their own items and pages unless the project lets guests see everything; workspace
pages (the API's wiki) for workspace members and admins, never guests, and a public one filed in a private collection
only for that collection's owner and members; private pages only for their owner, and so are the pages nested under
them; deleted things never, archived things only with `include_archived`; drafts and intake items awaiting triage
never; messages by channel membership and public channels for members and admins (never for guests).

The index rows hold text only. Every query joins the live tables for access, and every result's title, snippet and
"ask" passage is made from the live work item, comment or page, not from the row: a row is rewritten a few seconds
after a save, and until then a result found only by words that were taken out is dropped (and its row queued again).
A stale row can therefore miss a word, but never show something the reader may not see, or text that was removed.

## Settings

| Setting | Default | Meaning |
|---|---|---|
| `SEARCH_TEXT_CONFIG` | `english` | Postgres text search configuration for stemming (every row is also indexed in `simple`). Changing it needs `search_backfill --rebuild` |
| `SEARCH_INDEX_DEBOUNCE_SECONDS` | 5 | Saves of one entity within this window share one update |
| `SEARCH_BACKFILL_BATCH_SIZE`, `SEARCH_BACKFILL_BATCHES_PER_TASK` | 200, 20 | Backfill pace |
| `SEARCH_ASK_SOURCES` | 8 | Results given to the model |
| `SEARCH_ASK_TIMEOUT` | 45 | Seconds "ask" waits for the AI provider (no retries) |
| `SEARCH_RATE_LIMIT_SEARCH`, `SEARCH_RATE_LIMIT_ASK` | `60/minute,1000/hour`, `5/minute,60/day` | Per user |
| `SEARCH_EMBEDDINGS_REQUESTS_PER_MINUTE` | 60 | Calls to the embeddings endpoint, all workers together |
| `SEARCH_EMBEDDINGS_DOCS_PER_RUN` | 256 | Documents embedded per beat run |
| `SEARCH_EMBEDDINGS_QUERY_TIMEOUT` | 5 | Seconds to embed a query before falling back to full text |
| `SEARCH_VECTOR_MAX_DISTANCE` | 0.65 | Nearest neighbours further than this (cosine distance) are not results |

Turning embeddings on sends the text of every work item, comment and page of every workspace (and the words people
search for) to that endpoint; God mode says so next to the switch. Messages are never sent.

God mode → Search holds the embeddings endpoint: base URL (OpenAI-compatible, `<base>/embeddings`), model, API key
(encrypted at rest like `LLM_API_KEY`), vector size and daily token limit. "Ask" uses the instance's AI provider
(`LLM_API_KEY`, `LLM_PROVIDER`, `LLM_MODEL`, God mode → AI) and is disabled with a clear message without one.

## Turning on embeddings

1. The database server needs pgvector (for example the `pgvector/pgvector:pg15` image instead of `postgres:15`).
2. Set the endpoint, model and vector size in God mode → Search, and turn embeddings on.
3. `python manage.py search_vectors enable` creates the extension (needs the right to) and the table. Without the
   right, a superuser runs `CREATE EXTENSION vector;` first; the table is then created by the command, God mode, or
   the first embedding run.
4. The beat task `embed_search_documents` embeds a batch every minute until all rows are done, within the daily token
   limit. Searches then fuse full text and nearest neighbours (`mode: "hybrid"`).
