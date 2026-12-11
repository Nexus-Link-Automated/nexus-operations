# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""What this instance's database and settings allow: the text search configuration, trigram matching, pgvector, the
embeddings endpoint and the AI provider "Ask" uses."""

import logging
import os
import time
from dataclasses import dataclass
from urllib.parse import urlsplit

from django.conf import settings
from django.db import connection

from plane.license.utils.instance_value import get_configuration_value

logger = logging.getLogger("plane.search")

# Instance configuration keys (God mode → Search). The API key is stored encrypted, like LLM_API_KEY.
EMBEDDINGS_ENABLED = "SEARCH_EMBEDDINGS_ENABLED"
EMBEDDINGS_BASE_URL = "SEARCH_EMBEDDINGS_BASE_URL"
EMBEDDINGS_MODEL = "SEARCH_EMBEDDINGS_MODEL"
EMBEDDINGS_API_KEY = "SEARCH_EMBEDDINGS_API_KEY"
EMBEDDINGS_DIMENSIONS = "SEARCH_EMBEDDINGS_DIMENSIONS"
EMBEDDINGS_DAILY_TOKENS = "SEARCH_EMBEDDINGS_DAILY_TOKEN_LIMIT"
EMBEDDING_KEYS = (
    EMBEDDINGS_ENABLED,
    EMBEDDINGS_BASE_URL,
    EMBEDDINGS_MODEL,
    EMBEDDINGS_API_KEY,
    EMBEDDINGS_DIMENSIONS,
    EMBEDDINGS_DAILY_TOKENS,
)
DEFAULT_DAILY_TOKENS = 1_000_000
MAX_DIMENSIONS = 4000  # pgvector's HNSW index takes at most 2000; above that the table has no index.

# How long a database capability probe is trusted, per process.
_PROBE_SECONDS = 60
_probes: dict[str, tuple[float, object]] = {}


def _probe(name, compute):
    now = time.monotonic()
    cached = _probes.get(name)
    if cached and now - cached[0] < _PROBE_SECONDS:
        return cached[1]
    value = compute()
    _probes[name] = (now, value)
    return value


def forget_probes():
    """After creating an extension or the embeddings table, or in tests."""
    _probes.clear()


def _scalar(sql, params=()):
    with connection.cursor() as cursor:
        cursor.execute(sql, params)
        row = cursor.fetchone()
    return row[0] if row else None


def text_config() -> str:
    """The text search configuration for stemming (`SEARCH_TEXT_CONFIG`, default `english`).

    Every row is also indexed in `simple` (no stemming, no stop words), so words in any language and prefixes of
    words still match. An unknown name falls back to `simple`. Changing it needs a rebuild:
    `python manage.py search_backfill --rebuild`.
    """

    def compute():
        wanted = (getattr(settings, "SEARCH_TEXT_CONFIG", "") or "english").strip()
        if _scalar("SELECT 1 FROM pg_ts_config WHERE cfgname = %s", [wanted]):
            return wanted
        logger.warning("SEARCH_TEXT_CONFIG %r is not a text search configuration; using simple", wanted)
        return "simple"

    return _probe("text_config", compute)


def has_trigrams() -> bool:
    """pg_trgm is installed: titles also match with typos (migration 0002 installs it where allowed)."""
    return bool(_probe("pg_trgm", lambda: _scalar("SELECT 1 FROM pg_extension WHERE extname = 'pg_trgm'")))


def vector_extension() -> dict:
    """{"available": the server has pgvector, "installed": `CREATE EXTENSION vector` was run, "version": ...}."""

    def compute():
        with connection.cursor() as cursor:
            cursor.execute("SELECT default_version, installed_version FROM pg_available_extensions WHERE name='vector'")
            row = cursor.fetchone()
        return {
            "available": bool(row),
            "installed": bool(row and row[1]),
            "version": (row[1] or row[0]) if row else None,
        }

    return _probe("vector", compute)


@dataclass(frozen=True)
class EmbeddingSettings:
    enabled: bool
    base_url: str
    model: str
    api_key: str
    dimensions: int
    daily_token_limit: int

    @property
    def complete(self) -> bool:
        return bool(self.enabled and self.base_url and self.model and self.dimensions)


def _int(value, default=0):
    try:
        return int(str(value).strip())
    except (TypeError, ValueError):
        return default


def embedding_settings() -> EmbeddingSettings:
    enabled, base_url, model, api_key, dimensions, daily = get_configuration_value(
        [
            {"key": EMBEDDINGS_ENABLED, "default": os.environ.get(EMBEDDINGS_ENABLED, "0")},
            {"key": EMBEDDINGS_BASE_URL, "default": os.environ.get(EMBEDDINGS_BASE_URL, "")},
            {"key": EMBEDDINGS_MODEL, "default": os.environ.get(EMBEDDINGS_MODEL, "")},
            {"key": EMBEDDINGS_API_KEY, "default": os.environ.get(EMBEDDINGS_API_KEY, "")},
            {"key": EMBEDDINGS_DIMENSIONS, "default": os.environ.get(EMBEDDINGS_DIMENSIONS, "")},
            {"key": EMBEDDINGS_DAILY_TOKENS, "default": os.environ.get(EMBEDDINGS_DAILY_TOKENS, "")},
        ]
    )
    return EmbeddingSettings(
        enabled=str(enabled or "").strip() in ("1", "true", "True"),
        base_url=(base_url or "").strip().rstrip("/"),
        model=(model or "").strip(),
        api_key=(api_key or "").strip(),
        dimensions=_int(dimensions),
        daily_token_limit=_int(daily, DEFAULT_DAILY_TOKENS) if str(daily or "").strip() else DEFAULT_DAILY_TOKENS,
    )


def validate_base_url(value: str) -> str:
    """An http(s) URL without credentials in it; the endpoint is `<base>/embeddings`. Raises ValueError."""
    value = (value or "").strip().rstrip("/")
    if not value:
        return ""
    parts = urlsplit(value)
    if parts.scheme not in ("http", "https") or not parts.hostname:
        raise ValueError("Enter an http or https URL, such as https://api.openai.com/v1.")
    if parts.username or parts.password:
        raise ValueError("Put the API key in its own field, not in the URL.")
    if parts.query or parts.fragment:
        raise ValueError("The base URL cannot have a query or fragment.")
    return value


def llm_configured() -> bool:
    """An AI provider is set up for "Ask" (the instance's LLM_* settings), checked without logging an error."""
    (api_key,) = get_configuration_value([{"key": "LLM_API_KEY", "default": os.environ.get("LLM_API_KEY", None)}])
    if not api_key:
        return False
    from plane.app.views.external.base import get_llm_config

    key, model, provider = get_llm_config()
    return bool(key and model and provider)
