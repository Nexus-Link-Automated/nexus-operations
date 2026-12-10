# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""One search over work items (title, description, comments), pages (title, content) and messages.

Matching:
- Postgres full text: `websearch_to_tsquery` in the instance's configuration (stemmed: "failing" finds "failed"),
  or'd with the same words in `simple` with the last word as a prefix (results while typing, and words in any
  language). Quotes make a phrase, `or` either word, `-` leaves a word out.
- With pg_trgm, a title that is close to the query also matches (typos), and scores by how close.
- A work item identifier (`APP-12`) finds that item first.
- Messages are matched by Nexus Messages' own index and rule (`plane.chat.search`), never copied.

Ranking: `ts_rank_cd` with title above body, normalised to 0..1; plus trigram similarity; plus 2 for an identifier.
A work item matched by its title, description and several comments is one result, at its best score. Ties go to
the most recently updated. When embeddings are on (`plane.search.vectors`), the full-text list and the
nearest-neighbour list are fused by reciprocal rank (`k = 60`).

Pagination is by offset (`cursor`), at most `MAX_DEPTH` results deep. Who may see a result is decided on every
query from the live tables (`plane.search.scope`), never from the index.
"""

import re
import uuid
from dataclasses import dataclass, field
from datetime import datetime

from django.conf import settings
from django.db import connection
from django.db.models import (
    BooleanField,
    Case,
    Exists,
    ExpressionWrapper,
    F,
    FloatField,
    Func,
    OuterRef,
    Q,
    TextField,
    Value,
    When,
)
from django.db.models.expressions import RawSQL, Window
from django.db.models.functions import Coalesce, Left, RowNumber
from django.contrib.postgres.search import SearchConfig

from plane.chat.models import Message, search_document
from plane.chat.search import _LT, _START, _STOP, search_messages, snippet_segments, to_tsquery_text, with_snippet
from plane.db.models import Issue, ProjectPage
from plane.search import config as search_config
from plane.search import indexing
from plane.search.models import DocumentKind, SearchDocument
from plane.search.scope import Reader, visible_documents

TYPES = ("work_item", "page", "message")
KINDS_OF_TYPE = {
    "work_item": (DocumentKind.WORK_ITEM, DocumentKind.COMMENT),
    "page": (DocumentKind.PAGE,),
}
MIN_QUERY_LENGTH = 2
MAX_QUERY_LENGTH = 200
DEFAULT_LIMIT = 20
MAX_LIMIT = 50
MAX_DEPTH = 500
COUNT_CAP = 100
RRF_K = 60
# Up to this many words of a long question are searched for ("ask" matches any of them).
MAX_ANY_TERMS = 32

_IDENTIFIER = re.compile(r"^\s*([A-Za-z][A-Za-z0-9]{0,11})-(\d{1,9})\s*$")
_DOC_WEIGHTS = "'{0.1,0.2,0.4,1.0}'::float4[]"
# A message has no title: all of it scores like a body.
_MESSAGE_WEIGHTS = "'{0.4,0.4,0.4,0.4}'::float4[]"
_SNIPPET_OPTIONS = f"StartSel={_START}, StopSel={_STOP}, MaxWords=30, MinWords=12"
_TITLE_OPTIONS = f"StartSel={_START}, StopSel={_STOP}, HighlightAll=true"
_PASSAGE_OPTIONS = 'StartSel="", StopSel="", MaxFragments=3, MaxWords=45, MinWords=15, FragmentDelimiter=" … "'
_T = SearchDocument._meta.db_table


@dataclass
class Query:
    text: str
    config: str
    # Text of the tsquery for documents (configuration or'd with simple), for messages (simple only).
    documents: str
    messages: str
    identifier: tuple | None = None
    # The work items the identifier names in the reader's workspace (looked up once, `_identifier_q`).
    identifier_issues: list | None = None
    trigrams: bool = False

    @property
    def empty(self) -> bool:
        return not self.documents and not self.messages and not self.identifier and not self.trigrams


@dataclass
class Filters:
    types: tuple = TYPES
    project: uuid.UUID | None = None
    states: tuple = ()
    state_groups: tuple = ()
    since: datetime | None = None
    until: datetime | None = None
    include_archived: bool = False

    @property
    def work_items_only(self) -> bool:
        return bool(self.states or self.state_groups)

    def wants(self, type_name) -> bool:
        if self.work_items_only and type_name != "work_item":
            return False
        return type_name in self.types

    def kinds(self):
        return [kind for name, kinds in KINDS_OF_TYPE.items() if self.wants(name) for kind in kinds]


@dataclass
class Hit:
    type: str
    id: uuid.UUID  # the document row, or the message
    score: float
    updated: datetime | None
    group: object = None
    matched_text: bool = True
    extra: dict = field(default_factory=dict)


def _quote_lexeme(lexeme: str) -> str | None:
    if "\\" in lexeme or not lexeme.strip():
        return None
    return "'" + lexeme.replace("'", "''") + "'"


def _any_terms(cfg, text):
    """`a | b | c` of the words in `text` (stemmed in `cfg`), for a question rather than a search box."""
    with connection.cursor() as cursor:
        cursor.execute("SELECT lexeme FROM unnest(to_tsvector(%s::regconfig, %s))", [cfg, text])
        lexemes = [row[0] for row in cursor.fetchall()]
    quoted = [q for q in (_quote_lexeme(lexeme) for lexeme in lexemes if len(lexeme) >= 2) if q]
    return " | ".join(quoted[:MAX_ANY_TERMS])


def parse(text: str, *, any_words: bool = False) -> Query:
    """The query to run for `text`. `any_words`: match any word (for "ask"), else all of them (a search box)."""
    text = (text or "").strip()[:MAX_QUERY_LENGTH]
    cfg = search_config.text_config()
    if any_words:
        stemmed = _any_terms(cfg, text)
        simple = _any_terms("simple", text) if cfg != "simple" else ""
        parts = [part for part in (stemmed, simple) if part]
        documents = " | ".join(parts)
        # Messages are indexed in `simple` only.
        messages = stemmed if cfg == "simple" else simple
    else:
        with connection.cursor() as cursor:
            cursor.execute(
                "SELECT q::text, querytree(q) FROM websearch_to_tsquery(%s::regconfig, %s) AS q", [cfg, text]
            )
            stemmed, tree = cursor.fetchone()
        if tree == "T":
            stemmed = ""  # only words to leave out: nothing to look for
        simple = to_tsquery_text(text)
        documents = " | ".join(f"( {part} )" for part in (stemmed, simple) if part)
        messages = simple
    match = _IDENTIFIER.match(text)
    identifier = (match.group(1).upper(), int(match.group(2))) if match else None
    trigrams = (not any_words) and len(text) >= 3 and search_config.has_trigrams()
    return Query(
        text=text, config=cfg, documents=documents, messages=messages, identifier=identifier, trigrams=trigrams
    )


def _tsquery_sql(text):
    return RawSQL("%s::tsquery", (text,))


def _identifier_q(query: Query, reader: Reader) -> Q:
    """The row of the work item `APP-12` names. Looked up first, by id, so the planner can still use the text index
    (a join condition OR'd with the text match made Postgres read every row of the table)."""
    if not query.identifier:
        return Q(pk__in=[])
    if query.identifier_issues is None:
        ident, sequence = query.identifier
        query.identifier_issues = list(
            Issue.all_objects.filter(
                workspace_id=reader.workspace.id, project__identifier__iexact=ident, sequence_id=sequence
            ).values_list("id", flat=True)
        )
    return Q(kind=DocumentKind.WORK_ITEM, issue_id__in=query.identifier_issues)


def _doc_match_sql(query: Query):
    parts, params = [], []
    if query.documents:
        parts.append(f'"{_T}"."search_vector" @@ %s::tsquery')
        params.append(query.documents)
    if query.trigrams:
        parts.append(f'("{_T}"."kind" IN (\'work_item\', \'page\') AND %s <%% "{_T}"."title")')
        params.append(query.text)
    if not parts:
        return RawSQL("false", (), output_field=BooleanField())
    return RawSQL("(" + " OR ".join(parts) + ")", tuple(params), output_field=BooleanField())


def _doc_score(query: Query, reader: Reader):
    parts, params = [], []
    if query.documents:
        parts.append(f'ts_rank_cd({_DOC_WEIGHTS}, "{_T}"."search_vector", %s::tsquery, 32)')
        params.append(query.documents)
    if query.trigrams:
        parts.append(
            f"(CASE WHEN \"{_T}\".\"kind\" IN ('work_item', 'page')"
            f' THEN 0.3 * word_similarity(%s, "{_T}"."title") ELSE 0 END)'
        )
        params.append(query.text)
    text_score = RawSQL("(" + (" + ".join(parts) or "0") + ")", tuple(params), output_field=FloatField())
    if not query.identifier:
        return ExpressionWrapper(text_score, output_field=FloatField())
    bonus = Case(When(_identifier_q(query, reader), then=Value(2.0)), default=Value(0.0), output_field=FloatField())
    return ExpressionWrapper(text_score + bonus, output_field=FloatField())


def _doc_filters(queryset, filters: Filters):
    if filters.project:
        queryset = queryset.filter(
            Q(issue__project_id=filters.project)
            | Q(
                Exists(
                    ProjectPage.objects.filter(
                        page_id=OuterRef("page_id"), project_id=filters.project, deleted_at__isnull=True
                    )
                )
            )
        )
    if filters.states:
        queryset = queryset.filter(issue__state_id__in=filters.states)
    if filters.state_groups:
        queryset = queryset.filter(issue__state__group__in=filters.state_groups)
    if filters.since:
        queryset = queryset.filter(source_updated_at__gte=filters.since)
    if filters.until:
        queryset = queryset.filter(source_updated_at__lt=filters.until)
    return queryset


def documents_in_scope(reader: Reader, filters: Filters):
    kinds = filters.kinds()
    if not kinds:
        return SearchDocument.objects.none()
    queryset = SearchDocument.objects.filter(
        visible_documents(reader, include_archived=filters.include_archived, kinds=kinds)
    )
    return _doc_filters(queryset, filters)


def _best_per_result(queryset, score):
    """One row per work item (its own row or one of its comments) or page: the best-scoring one."""
    return queryset.annotate(
        score=score,
        place=Window(
            RowNumber(),
            partition_by=[F("issue_id"), F("page_id")],
            order_by=[score.desc(), F("kind").desc(), F("pk").asc()],
        ),
    ).filter(place=1)


def document_hits(reader: Reader, query: Query, filters: Filters, window: int) -> list[Hit]:
    queryset = documents_in_scope(reader, filters)
    queryset = queryset.alias(text_match=_doc_match_sql(query)).filter(
        Q(text_match=True) | _identifier_q(query, reader)
    )
    rows = (
        _best_per_result(queryset, _doc_score(query, reader))
        .order_by("-score", F("source_updated_at").desc(nulls_last=True), "pk")
        .values("id", "kind", "issue_id", "page_id", "score", "source_updated_at")[:window]
    )
    return [
        Hit(
            type="page" if row["kind"] == DocumentKind.PAGE else "work_item",
            id=row["id"],
            score=float(row["score"] or 0),
            updated=row["source_updated_at"],
            group=("work_item", row["issue_id"]) if row["issue_id"] else ("page", row["page_id"]),
        )
        for row in rows
    ]


def _messages_in_scope(reader: Reader, query: Query, filters: Filters):
    if not filters.wants("message") or not query.messages:
        return Message.objects.none()
    messages = search_messages(reader.user, reader.workspace.slug, reader.role, query.messages)
    if filters.project:
        messages = messages.filter(channel__project_id=filters.project)
    if filters.since:
        messages = messages.filter(created_at__gte=filters.since)
    if filters.until:
        messages = messages.filter(created_at__lt=filters.until)
    return messages


def message_hits(reader: Reader, query: Query, filters: Filters, window: int) -> list[Hit]:
    messages = _messages_in_scope(reader, query, filters)
    if messages.query.is_empty():
        return []
    score = Func(
        RawSQL(_MESSAGE_WEIGHTS, ()),
        search_document(),
        _tsquery_sql(query.messages),
        Value(32),
        function="ts_rank_cd",
        output_field=FloatField(),
    )
    rows = (
        messages.annotate(score=score)
        .order_by("-score", "-created_at", "pk")
        .values("id", "score", "created_at")[:window]
    )
    return [
        Hit(
            type="message",
            id=row["id"],
            score=float(row["score"] or 0),
            updated=row["created_at"],
            group=("message", row["id"]),
        )
        for row in rows
    ]


def _sort_key(hit: Hit):
    updated = hit.updated.timestamp() if hit.updated else 0
    return (-hit.score, -updated, str(hit.id))


def fuse(*lists: list[Hit]) -> list[Hit]:
    """Reciprocal rank fusion: each list adds 1 / (k + rank) for every result it has."""
    fused: dict = {}
    for hits in lists:
        for rank, hit in enumerate(hits, start=1):
            entry = fused.get(hit.group)
            if entry is None:
                fused[hit.group] = entry = Hit(
                    type=hit.type, id=hit.id, score=0.0, updated=hit.updated, group=hit.group, matched_text=False
                )
            entry.score += 1.0 / (RRF_K + rank)
            entry.extra.update(hit.extra)
            if hit.matched_text and not entry.matched_text:
                # Show the row the words matched in, so its snippet has the highlights.
                entry.id, entry.matched_text = hit.id, True
    return sorted(fused.values(), key=_sort_key)


@dataclass
class Ranked:
    hits: list
    has_more: bool
    mode: str


def rank(reader: Reader, query: Query, filters: Filters, *, offset: int, limit: int, use_vectors=True) -> Ranked:
    window = offset + limit + 1
    text_hits = sorted(
        document_hits(reader, query, filters, window) + message_hits(reader, query, filters, window), key=_sort_key
    )[:window]
    mode = "fulltext"
    if use_vectors:
        from plane.search import vectors

        nearest = vectors.nearest_hits(reader, query, filters, window)
        if nearest is not None:
            mode = "hybrid"
            text_hits = fuse(text_hits, nearest)[:window]
    page = text_hits[offset : offset + limit]
    return Ranked(hits=page, has_more=len(text_hits) > offset + limit, mode=mode)


def counts(reader: Reader, query: Query, filters: Filters) -> dict:
    """How many results each type has, up to `COUNT_CAP` + 1 (shown as "100+")."""
    result = {}
    for type_name in TYPES:
        if not filters.wants(type_name):
            result[type_name] = 0
            continue
        only = Filters(**{**filters.__dict__, "types": (type_name,)})
        if type_name == "message":
            result[type_name] = _messages_in_scope(reader, query, only).order_by().values("pk")[: COUNT_CAP + 1].count()
            continue
        queryset = documents_in_scope(reader, only)
        queryset = queryset.alias(text_match=_doc_match_sql(query)).filter(
            Q(text_match=True) | _identifier_q(query, reader)
        )
        key = "issue_id" if type_name == "work_item" else "page_id"
        result[type_name] = queryset.order_by().values(key).distinct()[: COUNT_CAP + 1].count()
    return result


# Showing results -------------------------------------------------------------------------------------------------


def _headline(expression, query: Query, options):
    """Postgres's headline of `expression`, matches between `_START` and `_STOP` (`snippet_segments` reads it).

    `<` stands in as `_LT` meanwhile: the headline parser would drop text that looks like a tag.
    """
    text = Func(
        expression, Value("<" + _START + _STOP + _LT), Value(_LT), function="translate", output_field=TextField()
    )
    return Func(
        SearchConfig(query.config),
        text,
        _tsquery_sql(query.documents or "''"),
        Value(options),
        function="ts_headline",
        output_field=TextField(),
    )


def _has_match(segments) -> bool:
    return any(segment["match"] for segment in segments)


def _web_url(path: str) -> str | None:
    base = getattr(settings, "WEB_URL", None) or getattr(settings, "APP_BASE_URL", None)
    return f"{base.rstrip('/')}{path}" if base else None


def _project(project):
    return {"id": str(project.id), "identifier": project.identifier, "name": project.name} if project else None


class _TrigramMatch(Func):
    """`query <% text`: pg_trgm's word similarity is above its threshold, as the search itself matched titles."""

    template = "%(expressions)s"
    arg_joiner = " <%% "
    output_field = BooleanField()


# The text a result shows comes from its work item, comment or page as they are now, never from the index: a row is
# rewritten a few seconds after a save, and until then it may still hold words that were taken out.
_LIVE_TITLE = Left(
    Coalesce(
        Case(
            When(kind=DocumentKind.WORK_ITEM, then=F("issue__name")),
            When(kind=DocumentKind.PAGE, then=F("page__name")),
            default=Value(""),
            output_field=TextField(),
        ),
        Value(""),
        output_field=TextField(),
    ),
    indexing.MAX_TITLE_CHARS,
)
_LIVE_BODY = Left(
    Coalesce(
        Case(
            When(kind=DocumentKind.WORK_ITEM, then=F("issue__description_stripped")),
            When(kind=DocumentKind.COMMENT, then=F("comment__comment_stripped")),
            When(kind=DocumentKind.PAGE, then=F("page__description_stripped")),
            default=Value(""),
            output_field=TextField(),
        ),
        Value(""),
        output_field=TextField(),
    ),
    indexing.MAX_BODY_CHARS,
)
# Never needed to show a result, and the biggest columns of those tables.
_UNUSED_COLUMNS = (
    "issue__description_html",
    "issue__description_binary",
    "issue__description_json",
    "page__description_html",
    "page__description_binary",
    "page__description_json",
    "comment__comment_html",
    "comment__comment_json",
)


def _documents_by_id(reader: Reader, query: Query, ids, passages=False):
    queryset = (
        SearchDocument.objects.filter(pk__in=ids)
        .select_related("issue", "issue__project", "issue__state", "comment", "page")
        .defer("body", "search_vector", *_UNUSED_COLUMNS)
    )
    annotations = {
        "live_title": _LIVE_TITLE,
        "live_body": _LIVE_BODY,
        "snippet": _headline(_LIVE_BODY, query, _SNIPPET_OPTIONS),
        "title_snippet": _headline(_LIVE_TITLE, query, _TITLE_OPTIONS),
    }
    if query.trigrams:
        annotations["title_trigram"] = _TrigramMatch(Value(query.text), _LIVE_TITLE)
    if passages:
        annotations["passage"] = Func(
            SearchConfig(query.config),
            _LIVE_BODY,
            _tsquery_sql(query.documents or "''"),
            Value(_PASSAGE_OPTIONS),
            function="ts_headline",
            output_field=TextField(),
        )
    return {doc.id: doc for doc in queryset.annotate(**annotations)}


def _is_stale(doc, query: Query) -> bool:
    """The row no longer holds what its work item, comment or page says now."""
    return indexing.content_hash(doc.live_title, doc.live_body, query.config) != doc.content_hash


def _identifier_hit(doc, query: Query) -> bool:
    if not query.identifier or doc.kind != DocumentKind.WORK_ITEM:
        return False
    ident, sequence = query.identifier
    return doc.issue.project.identifier.upper() == ident and doc.issue.sequence_id == sequence


def _still_matches(doc, query: Query) -> bool:
    """Whether the live text still has what the search found in the row (an identifier counts too)."""
    if _identifier_hit(doc, query) or getattr(doc, "title_trigram", False):
        return True
    title = snippet_segments(doc.title_snippet, doc.live_title) if doc.live_title else []
    body = snippet_segments(doc.snippet, doc.live_body) if doc.live_body else []
    return _has_match(title) or _has_match(body)


def _page_projects(reader: Reader, page_ids):
    """A project each page can be opened in by the reader (a full-access one first)."""
    links = (
        ProjectPage.objects.filter(page_id__in=page_ids, project_id__in=reader.project_ids, deleted_at__isnull=True)
        .select_related("project")
        .order_by("created_at")
    )
    full = set(reader.full_projects)
    chosen = {}
    for link in links:
        current = chosen.get(link.page_id)
        if current is None or (current.project_id not in full and link.project_id in full):
            chosen[link.page_id] = link
    return {page_id: link.project for page_id, link in chosen.items()}


def _work_item_result(doc, slug):
    issue, project = doc.issue, doc.issue.project
    identifier = f"{project.identifier}-{issue.sequence_id}"
    title = snippet_segments(doc.title_snippet, doc.live_title) if doc.kind == DocumentKind.WORK_ITEM else []
    if doc.kind == DocumentKind.COMMENT:
        matched_in = "comment"
    elif _has_match(title):
        matched_in = "title"
    else:
        matched_in = "description"
    path = f"/{slug}/browse/{identifier}/"
    state = issue.state
    return {
        "type": "work_item",
        "id": str(issue.id),
        "title": issue.name,
        "title_highlight": title if _has_match(title) else [{"text": issue.name, "match": False}],
        "snippet": snippet_segments(doc.snippet, doc.live_body) if doc.live_body else [],
        "matched_in": matched_in,
        "project": _project(project),
        "work_item": {
            "identifier": identifier,
            "sequence_id": issue.sequence_id,
            "state": {"id": str(state.id), "name": state.name, "group": state.group, "color": state.color}
            if state
            else None,
            "archived": issue.archived_at is not None,
            "comment_id": str(doc.comment_id) if doc.kind == DocumentKind.COMMENT else None,
        },
        "url": path,
        "web_url": _web_url(path),
        "updated_at": issue.updated_at,
    }


def _page_result(doc, slug, project):
    page = doc.page
    title = snippet_segments(doc.title_snippet, doc.live_title)
    path = f"/{slug}/projects/{project.id}/pages/{page.id}" if project else None
    return {
        "type": "page",
        "id": str(page.id),
        "title": page.name,
        "title_highlight": title if _has_match(title) else [{"text": page.name, "match": False}],
        "snippet": snippet_segments(doc.snippet, doc.live_body) if doc.live_body else [],
        "matched_in": "title" if _has_match(title) else "content",
        "project": _project(project),
        "page": {"access": "private" if page.access == 1 else "public", "archived": page.archived_at is not None},
        "url": path,
        "web_url": _web_url(path) if path else None,
        "updated_at": page.updated_at,
    }


def _message_result(message, slug, reader: Reader):
    channel = message.channel
    # A channel can be linked to a project the reader is not in; Plane shows a project's name and identifier only to
    # its members (Messages itself gives others just the project's ID).
    project = channel.project if channel.project_id and channel.project_id in reader.project_ids else None
    if message.parent_id:
        path = f"/{slug}/messages/{channel.id}?message={message.parent_id}&reply={message.id}"
    else:
        path = f"/{slug}/messages/{channel.id}?message={message.id}"
    sender = message.sender
    return {
        "type": "message",
        "id": str(message.id),
        "title": channel.name or "",
        "title_highlight": [{"text": channel.name or "", "match": False}],
        "snippet": snippet_segments(getattr(message, "snippet", None), message.body_stripped),
        "matched_in": "message",
        "project": _project(project),
        "message": {
            "channel_id": str(channel.id),
            "channel_name": channel.name or "",
            "channel_kind": channel.kind,
            "parent_id": str(message.parent_id) if message.parent_id else None,
            "sender": {"id": str(sender.id), "display_name": sender.display_name} if sender else None,
            "sender_agent": message.sender_agent,
        },
        "url": path,
        "web_url": _web_url(path),
        "updated_at": message.created_at,
    }


def present(reader: Reader, query: Query, hits: list[Hit], *, passages=False) -> list[dict]:
    """The results to return, in the order of `hits`. A hit the reader lost access to meanwhile is left out."""
    slug = reader.workspace.slug
    doc_ids = [hit.id for hit in hits if hit.type != "message"]
    message_ids = [hit.id for hit in hits if hit.type == "message"]
    docs = _documents_by_id(reader, query, doc_ids, passages=passages) if doc_ids else {}
    # Re-checked: a result only ever comes from rows the reader may see right now.
    allowed = set(
        SearchDocument.objects.filter(pk__in=doc_ids)
        .filter(visible_documents(reader, include_archived=True))
        .values_list("pk", flat=True)
    )
    page_projects = _page_projects(reader, [doc.page_id for doc in docs.values() if doc.page_id])
    messages = {}
    if message_ids:
        readable = search_messages(reader.user, slug, reader.role, query.messages) if query.messages else None
        base = (readable if readable is not None else Message.objects.none()).filter(pk__in=message_ids)
        for message in with_snippet(
            base.select_related("channel", "channel__project", "sender"), query.messages or "''"
        ):
            messages[message.id] = message
    results = []
    for hit in hits:
        if hit.type == "message":
            message = messages.get(hit.id)
            if message is None:
                continue
            result = _message_result(message, slug, reader)
            if passages:
                result["passage"] = message.body_stripped[:1500]
        else:
            doc = docs.get(hit.id)
            if doc is None or doc.id not in allowed:
                continue
            stale = _is_stale(doc, query)
            if stale:
                # Write the row again soon; meanwhile show only what is there now.
                indexing.schedule(doc.kind, doc.entity_id)
                if hit.matched_text and not _still_matches(doc, query):
                    # Found by words that have since been taken out.
                    continue
            if doc.kind == DocumentKind.PAGE:
                result = _page_result(doc, slug, page_projects.get(doc.page_id))
            else:
                result = _work_item_result(doc, slug)
            if passages:
                # Found by meaning only: the closest piece of it says more than its first lines.
                # (Not when the row is stale: the piece may hold words that have since been taken out.)
                chunk = hit.extra.get("chunk") if not hit.matched_text and not stale else None
                result["passage"] = (chunk or doc.passage or "")[:1500]
        result["score"] = round(hit.score, 6)
        results.append(result)
    return results
