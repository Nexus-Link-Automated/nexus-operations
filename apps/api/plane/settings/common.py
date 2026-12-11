# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""Global Settings"""

# Python imports
import ipaddress
import logging
import os
import re
from urllib.parse import parse_qs
from urllib.parse import urlparse
from urllib.parse import urljoin

# Third party imports
import dj_database_url

# Django imports
from django.core.management.utils import get_random_secret_key
from corsheaders.defaults import default_headers


# Module imports
from plane.utils.url import is_valid_url


BASE_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

_logger = logging.getLogger("plane")

# Secret Key — use `or` so an explicitly empty env var is treated the same as unset,
# falling back to a random key rather than passing "" to Django (GHSA-cmwv-pjmw-8483).
SECRET_KEY = os.environ.get("SECRET_KEY") or get_random_secret_key()
# Refuse to run silently with a publicly-known or placeholder SECRET_KEY
# (GHSA-cmwv-pjmw-8483). Emit a critical log so operators notice immediately.
# The `or get_random_secret_key()` above means the only way to reach this branch
# is if the environment explicitly passes one of the flagged values.
_INSECURE_SECRET_KEYS = {
    "60gp0byfz2dvffa45cxl20p1scy9xbpf6d8c5y0geejgkyp1b5",  # old publicly-known default
    "change-this-key-on-deployment",  # placeholder shipped in community templates
}
if SECRET_KEY in _INSECURE_SECRET_KEYS:
    _logger.critical(
        "SECURITY: SECRET_KEY is set to a known insecure or placeholder value. "
        "This makes your installation vulnerable to session forgery, CSRF bypass, and "
        "password-reset token forging. Set a unique SECRET_KEY before deploying to production. "
        "Generate one with: "
        'python3 -c "from django.utils.crypto import get_random_secret_key; print(get_random_secret_key())"'
    )

# SECURITY WARNING: don't run with debug turned on in production!
DEBUG = int(os.environ.get("DEBUG", "0"))

# Self-hosted mode
IS_SELF_MANAGED = True

# Webhook IP allowlist — comma-separated IPs or CIDR ranges that are allowed as
# webhook targets even if they resolve to private networks.
# Example: "10.0.0.0/8,192.168.1.0/24,172.16.0.5"
_webhook_allowed_ips_raw = os.environ.get("WEBHOOK_ALLOWED_IPS", "")
WEBHOOK_ALLOWED_IPS = []
for _cidr in _webhook_allowed_ips_raw.split(","):
    _cidr = _cidr.strip()
    if not _cidr:
        continue
    try:
        WEBHOOK_ALLOWED_IPS.append(ipaddress.ip_network(_cidr, strict=False))
    except ValueError:
        _logger.warning("WEBHOOK_ALLOWED_IPS: skipping invalid entry %r", _cidr)

# Webhook hostname allowlist — comma-separated hostnames that bypass the
# private-IP SSRF check. Useful for trusted internal services whose IPs are
# dynamic in containerised deployments (e.g. docker-compose service DNS,
# kubernetes service hostnames).
# Example: "silo,silo.namespace.svc.cluster.local,internal-api.lan"
_webhook_allowed_hosts_raw = os.environ.get("WEBHOOK_ALLOWED_HOSTS", "")
WEBHOOK_ALLOWED_HOSTS = [
    _host.strip().rstrip(".").lower() for _host in _webhook_allowed_hosts_raw.split(",") if _host.strip()
]

# Webhook disallowed domains — comma-separated hostnames. Webhooks targeting
# these domains or any of their subdomains are rejected (the request host is
# always appended at validation time as a loop-back guard). Empty by default
# for self-hosted deployments; set to e.g. "plane.so" to block specific domains.
_webhook_disallowed_domains_raw = os.environ.get("WEBHOOK_DISALLOWED_DOMAINS", "")
WEBHOOK_DISALLOWED_DOMAINS = [
    _d.strip().rstrip(".").lower() for _d in _webhook_disallowed_domains_raw.split(",") if _d.strip()
]

# Allowed Hosts
ALLOWED_HOSTS = os.environ.get("ALLOWED_HOSTS", "*").split(",")

# Application definition
INSTALLED_APPS = [
    "django.contrib.auth",
    "django.contrib.contenttypes",
    "django.contrib.sessions",
    "django.contrib.staticfiles",
    # Inhouse apps
    "plane.analytics",
    "plane.app",
    "plane.space",
    "plane.bgtasks",
    "plane.db",
    "plane.utils",
    "plane.web",
    "plane.middleware",
    "plane.license",
    "plane.api",
    "plane.authentication",
    "plane.nexus",
    "plane.chat",
    "plane.coding",
    "plane.portal",
    "plane.automation",
    "plane.sla",
    "plane.inbound",
    "plane.usage",
    "plane.dashboards",
    "plane.search",
    # Third-party things
    "rest_framework",
    "corsheaders",
    "django_celery_beat",
]

# Middlewares
MIDDLEWARE = [
    "corsheaders.middleware.CorsMiddleware",
    "django.middleware.security.SecurityMiddleware",
    "whitenoise.middleware.WhiteNoiseMiddleware",
    "plane.authentication.middleware.session.SessionMiddleware",
    "django.middleware.common.CommonMiddleware",
    "django.middleware.csrf.CsrfViewMiddleware",
    "django.contrib.auth.middleware.AuthenticationMiddleware",
    "django.middleware.clickjacking.XFrameOptionsMiddleware",
    "crum.CurrentRequestUserMiddleware",
    "django.middleware.gzip.GZipMiddleware",
    "plane.middleware.request_body_size.RequestBodySizeLimitMiddleware",
    "plane.middleware.logger.APITokenLogMiddleware",
    "plane.middleware.logger.RequestLoggerMiddleware",
]

# Rest Framework settings
REST_FRAMEWORK = {
    "DEFAULT_AUTHENTICATION_CLASSES": ("rest_framework.authentication.SessionAuthentication",),
    "DEFAULT_THROTTLE_CLASSES": ("rest_framework.throttling.AnonRateThrottle",),
    "DEFAULT_THROTTLE_RATES": {
        # Per client address; ANON_RATE_LIMIT overrides it (the e2e stack, where every browser shares one address).
        "anon": os.environ.get("ANON_RATE_LIMIT", "30/minute"),
        "asset_id": "5/minute",
    },
    "DEFAULT_PERMISSION_CLASSES": ("rest_framework.permissions.IsAuthenticated",),
    "DEFAULT_RENDERER_CLASSES": ("rest_framework.renderers.JSONRenderer",),
    "DEFAULT_FILTER_BACKENDS": ("django_filters.rest_framework.DjangoFilterBackend",),
    "EXCEPTION_HANDLER": "plane.authentication.adapter.exception.auth_exception_handler",
    # Preserve original Django URL parameter names (pk) instead of converting to 'id'
    "SCHEMA_COERCE_PATH_PK": False,
}

# Number of reverse proxies in front of the API. DRF throttles use it to pick the
# client IP from X-Forwarded-For. Unset keeps DRF's default (None).
_num_proxies_raw = os.environ.get("NUM_PROXIES", "").strip()
if _num_proxies_raw.isdecimal() and len(_num_proxies_raw) <= 3:
    REST_FRAMEWORK["NUM_PROXIES"] = int(_num_proxies_raw)
elif _num_proxies_raw:
    _logger.warning("NUM_PROXIES: ignoring invalid value %r", _num_proxies_raw)

# API key throttle rate (DRF SimpleRateThrottle format, e.g. "60/minute")
API_KEY_RATE_LIMIT = os.environ.get("API_KEY_RATE_LIMIT", "60/minute")

# In-app agent chat. The agent bridge calls the internal agent-session endpoints
# with this shared secret in the X-Agent-Bridge-Secret header. Empty disables them.
AGENT_BRIDGE_SECRET = os.environ.get("AGENT_BRIDGE_SECRET", "")
# Plane MCP server URL handed to agents (reachable from the agent runner).
PLANE_MCP_URL = os.environ.get("PLANE_MCP_URL", "")
# Lifetime of the workspace-scoped API token minted for each agent session.
_agent_ttl_raw = os.environ.get("AGENT_SESSION_TOKEN_TTL_MINUTES", "").strip()
AGENT_SESSION_TOKEN_TTL_MINUTES = 120
if _agent_ttl_raw.isdecimal() and 0 < int(_agent_ttl_raw) <= 7 * 24 * 60:
    AGENT_SESSION_TOKEN_TTL_MINUTES = int(_agent_ttl_raw)
elif _agent_ttl_raw:
    _logger.warning("AGENT_SESSION_TOKEN_TTL_MINUTES: ignoring invalid value %r", _agent_ttl_raw)

# Nexus Messages: how long an @mention stays unread before it is emailed in a digest (`plane.chat.digest`).
_mention_delay_raw = os.environ.get("CHAT_MENTION_EMAIL_DELAY_MINUTES", "").strip()
CHAT_MENTION_EMAIL_DELAY_MINUTES = 30
if _mention_delay_raw.isdecimal() and 0 < int(_mention_delay_raw) <= 7 * 24 * 60:
    CHAT_MENTION_EMAIL_DELAY_MINUTES = int(_mention_delay_raw)
elif _mention_delay_raw:
    _logger.warning("CHAT_MENTION_EMAIL_DELAY_MINUTES: ignoring invalid value %r", _mention_delay_raw)

# Nexus Messages: per-user rate limits on writes and searches (`plane.chat.throttles`). Each is one or more
# DRF rates, comma separated, all of which apply: a short window for bursts and a long one for scripts.
# CHAT_RATE_LIMIT_<NAME> overrides one, e.g. CHAT_RATE_LIMIT_SEND="30/minute,500/hour".
_CHAT_RATE = re.compile(r"[1-9]\d{0,5}/(?:s|m|h|d|sec|min|second|minute|hour|day)")
_CHAT_RATE_LIMIT_DEFAULTS = {
    # Sending a message or a thread reply.
    "send": "30/minute,500/hour",
    # Editing or removing a message.
    "edit": "30/minute,300/hour",
    # Asking for an upload slot for a file.
    "upload": "30/minute,300/hour",
    # Creating a channel or opening a DM.
    "channel": "20/minute,200/hour",
    "search": "30/minute,300/hour",
    # Moving a read cursor. The web app does this as messages arrive in the channel being read.
    "read": "120/minute",
    # Linking a work item created from a message.
    "work_item": "20/minute,200/hour",
    # Agent sessions one person starts by @mentioning agents (`plane.chat.agent_replies`).
    "agent_session": "5/minute,60/hour",
    # Agent sessions started for one agent in one channel, whoever mentions it.
    "agent_channel": "10/minute,120/hour",
    # Messages one agent posts in reply to mentions in one workspace, across its channels. Repeated "still working"
    # and "asked too often" notes are limited separately (one a minute per thread).
    "agent_post": "120/hour",
    # Turns one person starts in their DMs with agents (`plane.chat.agent_dm`); messages sent during a turn share one.
    "agent_dm_turn": "10/minute,200/hour",
}


def _chat_rate_limits(environ):
    limits = dict(_CHAT_RATE_LIMIT_DEFAULTS)
    for name in limits:
        env_var = f"CHAT_RATE_LIMIT_{name.upper()}"
        raw = environ.get(env_var, "").replace(" ", "")
        if raw and all(_CHAT_RATE.fullmatch(rate) for rate in raw.split(",")):
            limits[name] = raw
        elif raw:
            _logger.warning("%s: ignoring invalid value %r", env_var, raw)
    return limits


CHAT_RATE_LIMITS = _chat_rate_limits(os.environ)

# Nexus Messages: agents @mentioned in a channel reply through the agent bridge (`plane.chat.agent_replies`). The
# worker reaches the bridge's internal address with AGENT_BRIDGE_SECRET; empty turns agent replies off (a mention then
# gets a note saying the agent can't reply).
AGENT_BRIDGE_INTERNAL_URL = os.environ.get("AGENT_BRIDGE_INTERNAL_URL", "").strip().rstrip("/")
# How long an agent may work on one mention, or on one turn in an agent DM, before the bridge stops it and a note says
# it ran out of time. An unanswered permission prompt in an agent DM expires with it.
_agent_reply_timeout_raw = os.environ.get("CHAT_AGENT_REPLY_TIMEOUT_SECONDS", "").strip()
CHAT_AGENT_REPLY_TIMEOUT_SECONDS = 300
if _agent_reply_timeout_raw.isdecimal() and 30 <= int(_agent_reply_timeout_raw) <= 3600:
    CHAT_AGENT_REPLY_TIMEOUT_SECONDS = int(_agent_reply_timeout_raw)
elif _agent_reply_timeout_raw:
    _logger.warning("CHAT_AGENT_REPLY_TIMEOUT_SECONDS: ignoring invalid value %r", _agent_reply_timeout_raw)

# Nexus Messages exports from God mode (`plane.chat.export`): how long an archive can be downloaded before it is
# deleted from storage.
_export_hours_raw = os.environ.get("CHAT_EXPORT_EXPIRY_HOURS", "").strip()
CHAT_EXPORT_EXPIRY_HOURS = 24
if _export_hours_raw.isdecimal() and 0 < int(_export_hours_raw) <= 30 * 24:
    CHAT_EXPORT_EXPIRY_HOURS = int(_export_hours_raw)
elif _export_hours_raw:
    _logger.warning("CHAT_EXPORT_EXPIRY_HOURS: ignoring invalid value %r", _export_hours_raw)

# Per-statement limit, in milliseconds, for requests that carry a PQL query (PQL can
# force unindexed scans). 0 turns it off. Scoped to those requests, not the database:
# stock views and Celery have legitimately long queries.
_pql_timeout_raw = os.environ.get("PQL_STATEMENT_TIMEOUT_MS", "").strip()
PQL_STATEMENT_TIMEOUT_MS = 10000
if _pql_timeout_raw.isdecimal() and int(_pql_timeout_raw) <= 3_600_000:
    PQL_STATEMENT_TIMEOUT_MS = int(_pql_timeout_raw)
elif _pql_timeout_raw:
    _logger.warning("PQL_STATEMENT_TIMEOUT_MS: ignoring invalid value %r", _pql_timeout_raw)

# Django Auth Backend
AUTHENTICATION_BACKENDS = ("django.contrib.auth.backends.ModelBackend",)  # default

# Root Urls
ROOT_URLCONF = "plane.urls"

# Templates
TEMPLATES = [
    {
        "BACKEND": "django.template.backends.django.DjangoTemplates",
        "DIRS": ["templates"],
        "APP_DIRS": True,
        "OPTIONS": {
            "context_processors": [
                "django.template.context_processors.debug",
                "django.template.context_processors.request",
                "django.contrib.auth.context_processors.auth",
                "django.contrib.messages.context_processors.messages",
            ]
        },
    }
]


# CORS Settings
CORS_ALLOW_CREDENTIALS = True
cors_origins_raw = os.environ.get("CORS_ALLOWED_ORIGINS", "")
# filter out empty strings
cors_allowed_origins = [origin.strip() for origin in cors_origins_raw.split(",") if origin.strip()]
if cors_allowed_origins:
    CORS_ALLOWED_ORIGINS = cors_allowed_origins
else:
    CORS_ALLOW_ALL_ORIGINS = True

CORS_ALLOW_HEADERS = [*default_headers, "X-API-Key"]

# Application Settings
WSGI_APPLICATION = "plane.wsgi.application"
ASGI_APPLICATION = "plane.asgi.application"

# Django Sites
SITE_ID = 1

# User Model
AUTH_USER_MODEL = "db.User"

# Database
if bool(os.environ.get("DATABASE_URL")):
    # Parse database configuration from $DATABASE_URL
    DATABASES = {"default": dj_database_url.config()}
else:
    DATABASES = {
        "default": {
            "ENGINE": "django.db.backends.postgresql",
            "NAME": os.environ.get("POSTGRES_DB"),
            "USER": os.environ.get("POSTGRES_USER"),
            "PASSWORD": os.environ.get("POSTGRES_PASSWORD"),
            "HOST": os.environ.get("POSTGRES_HOST"),
            "PORT": os.environ.get("POSTGRES_PORT", "5432"),
        }
    }


if os.environ.get("ENABLE_READ_REPLICA", "0") == "1":
    if bool(os.environ.get("DATABASE_READ_REPLICA_URL")):
        # Parse database configuration from $DATABASE_URL
        DATABASES["replica"] = dj_database_url.parse(os.environ.get("DATABASE_READ_REPLICA_URL"))
    else:
        DATABASES["replica"] = {
            "ENGINE": "django.db.backends.postgresql",
            "NAME": os.environ.get("POSTGRES_READ_REPLICA_DB"),
            "USER": os.environ.get("POSTGRES_READ_REPLICA_USER"),
            "PASSWORD": os.environ.get("POSTGRES_READ_REPLICA_PASSWORD"),
            "HOST": os.environ.get("POSTGRES_READ_REPLICA_HOST"),
            "PORT": os.environ.get("POSTGRES_READ_REPLICA_PORT", "5432"),
        }

    # Database Routers
    DATABASE_ROUTERS = ["plane.utils.core.dbrouters.ReadReplicaRouter"]
    # Add middleware at the end for read replica routing
    MIDDLEWARE.append("plane.middleware.db_routing.ReadReplicaRoutingMiddleware")


# Redis Config
REDIS_URL = os.environ.get("REDIS_URL")
REDIS_SSL = REDIS_URL and "rediss" in REDIS_URL


def _redis_ssl_kwargs(url=None):
    """
    TLS options for rediss:// connections. The server certificate and hostname are
    verified against the system CA bundle, or REDIS_SSL_CA_CERTS when set.
    REDIS_SSL_CERT_REQS=none turns verification off.

    Query options in the URL override these kwargs in redis-py, so an ssl_cert_reqs
    there takes precedence over REDIS_SSL_CERT_REQS. The hostname is checked unless
    verification is off (none); an explicit ssl_check_hostname in the URL still wins.
    """
    url_cert_reqs = parse_qs(urlparse(url or "").query).get("ssl_cert_reqs", [""])[0]
    cert_reqs = (url_cert_reqs or os.environ.get("REDIS_SSL_CERT_REQS", "")).strip().lower() or "required"
    kwargs = {"ssl_cert_reqs": cert_reqs, "ssl_check_hostname": cert_reqs != "none"}
    if os.environ.get("REDIS_SSL_CA_CERTS"):
        kwargs["ssl_ca_certs"] = os.environ["REDIS_SSL_CA_CERTS"]
    return kwargs


REDIS_SSL_KWARGS = _redis_ssl_kwargs(REDIS_URL)

if REDIS_SSL:
    CACHES = {
        "default": {
            "BACKEND": "django_redis.cache.RedisCache",
            "LOCATION": REDIS_URL,
            "OPTIONS": {
                "CLIENT_CLASS": "django_redis.client.DefaultClient",
                "CONNECTION_POOL_KWARGS": REDIS_SSL_KWARGS,
            },
        }
    }
else:
    CACHES = {
        "default": {
            "BACKEND": "django_redis.cache.RedisCache",
            "LOCATION": REDIS_URL,
            "OPTIONS": {"CLIENT_CLASS": "django_redis.client.DefaultClient"},
        }
    }

# Password validations
AUTH_PASSWORD_VALIDATORS = [
    {"NAME": "django.contrib.auth.password_validation.UserAttributeSimilarityValidator"},
    {"NAME": "django.contrib.auth.password_validation.MinimumLengthValidator"},
    {"NAME": "django.contrib.auth.password_validation.CommonPasswordValidator"},
    {"NAME": "django.contrib.auth.password_validation.NumericPasswordValidator"},
]

# Password reset time the number of seconds the uniquely generated uid will be valid
PASSWORD_RESET_TIMEOUT = 3600

# Static files (CSS, JavaScript, Images)
STATIC_URL = "/static/"
STATIC_ROOT = os.path.join(BASE_DIR, "static-assets", "collected-static")
STATICFILES_DIRS = (os.path.join(BASE_DIR, "static"),)

# Media Settings
MEDIA_ROOT = "mediafiles"
MEDIA_URL = "/media/"

# Internationalization
LANGUAGE_CODE = "en-us"
USE_I18N = True

# Timezones
USE_TZ = True
TIME_ZONE = "UTC"

# Default Auto Field
DEFAULT_AUTO_FIELD = "django.db.models.BigAutoField"

# Email settings
EMAIL_BACKEND = "django.core.mail.backends.smtp.EmailBackend"

# Storage Settings
# Use Minio settings
USE_MINIO = int(os.environ.get("USE_MINIO", 0)) == 1

STORAGES = {"staticfiles": {"BACKEND": "whitenoise.storage.CompressedManifestStaticFilesStorage"}}
STORAGES["default"] = {"BACKEND": "plane.settings.storage.S3Storage"}
# No fallback: when unset, boto3 resolves credentials through its default chain, as S3Storage does.
AWS_ACCESS_KEY_ID = os.environ.get("AWS_ACCESS_KEY_ID")
AWS_SECRET_ACCESS_KEY = os.environ.get("AWS_SECRET_ACCESS_KEY")
# Warn when the storage credentials are still the template values.
if USE_MINIO and AWS_SECRET_ACCESS_KEY == "secret-key":
    _logger.critical(
        "SECURITY: AWS_SECRET_ACCESS_KEY is set to the placeholder value from the env templates "
        "while USE_MINIO is on. Set unique object-storage credentials (the latest CLI setup.sh "
        "generates them on install and upgrade) and restart MinIO and Plane."
    )
AWS_STORAGE_BUCKET_NAME = os.environ.get("AWS_S3_BUCKET_NAME", "uploads")
AWS_REGION = os.environ.get("AWS_REGION", "")
AWS_DEFAULT_ACL = "public-read"
AWS_QUERYSTRING_AUTH = False
AWS_S3_FILE_OVERWRITE = False
AWS_S3_ENDPOINT_URL = os.environ.get("AWS_S3_ENDPOINT_URL", None) or os.environ.get("MINIO_ENDPOINT_URL", None)
if AWS_S3_ENDPOINT_URL and USE_MINIO:
    parsed_url = urlparse(os.environ.get("WEB_URL", "http://localhost"))
    AWS_S3_CUSTOM_DOMAIN = f"{parsed_url.netloc}/{AWS_STORAGE_BUCKET_NAME}"
    AWS_S3_URL_PROTOCOL = f"{parsed_url.scheme}:"

# RabbitMQ connection settings
RABBITMQ_HOST = os.environ.get("RABBITMQ_HOST", "localhost")
RABBITMQ_PORT = os.environ.get("RABBITMQ_PORT", "5672")
RABBITMQ_USER = os.environ.get("RABBITMQ_USER", "guest")
RABBITMQ_PASSWORD = os.environ.get("RABBITMQ_PASSWORD", "guest")
RABBITMQ_VHOST = os.environ.get("RABBITMQ_VHOST", "/")
AMQP_URL = os.environ.get("AMQP_URL")

# Celery Configuration
if AMQP_URL:
    CELERY_BROKER_URL = AMQP_URL
else:
    CELERY_BROKER_URL = f"amqp://{RABBITMQ_USER}:{RABBITMQ_PASSWORD}@{RABBITMQ_HOST}:{RABBITMQ_PORT}/{RABBITMQ_VHOST}"

CELERY_TIMEZONE = TIME_ZONE
CELERY_TASK_SERIALIZER = "json"
CELERY_RESULT_SERIALIZER = "json"
CELERY_ACCEPT_CONTENT = ["application/json"]


CELERY_IMPORTS = (
    # scheduled tasks
    "plane.bgtasks.issue_automation_task",
    "plane.bgtasks.exporter_expired_task",
    "plane.bgtasks.file_asset_task",
    "plane.bgtasks.email_notification_task",
    "plane.bgtasks.cleanup_task",
    "plane.license.bgtasks.telemetry_metrics",
    # management tasks
    "plane.bgtasks.dummy_data_task",
    # issue version tasks
    "plane.bgtasks.issue_version_sync",
    "plane.bgtasks.issue_description_version_sync",
    # chat posts for work item state changes
    "plane.chat.project_feed",
    # chat agents answering @mentions
    "plane.chat.agent_replies",
    # chat agents' turns in agent DMs
    "plane.chat.agent_dm",
    # chat email digest of unread mentions
    "plane.chat.digest",
    # chat message retention and the files it leaves behind
    "plane.chat.retention",
    # chat exports from God mode
    "plane.chat.export",
    # coding jobs whose machine went quiet or ran out of time
    "plane.coding.tasks",
    # customer portal sign-in links, contact emails and expired sessions
    "plane.portal.tasks",
    # automation rules: events, runs, schedules
    "plane.automation.tasks",
    # SLA timers: warnings, breaches, escalations, recomputes
    "plane.sla.tasks",
    # inbound intake: IMAP polling and AI triage suggestions
    "plane.inbound.tasks",
    # usage: pricing records once a model gets a price
    "plane.usage.tasks",
    # the search index: updates after saves, backfills, embeddings
    "plane.search.tasks",
)

# Customer portal (plane.portal): how long a sign-in link and a session last, how many links one address or one
# client may ask for in PORTAL_LINK_WINDOW_MINUTES, and the shortest gap between two update emails to one contact.
PORTAL_LINK_TTL_MINUTES = int(os.environ.get("PORTAL_LINK_TTL_MINUTES", "15"))
PORTAL_SESSION_HOURS = int(os.environ.get("PORTAL_SESSION_HOURS", "12"))
# A session unused this long ends, whatever is left of PORTAL_SESSION_HOURS.
PORTAL_SESSION_IDLE_MINUTES = int(os.environ.get("PORTAL_SESSION_IDLE_MINUTES", "120"))
# New requests one contact may add per hour (across all their sessions).
PORTAL_REQUESTS_PER_CONTACT_PER_HOUR = int(os.environ.get("PORTAL_REQUESTS_PER_CONTACT_PER_HOUR", "30"))
PORTAL_LINK_WINDOW_MINUTES = int(os.environ.get("PORTAL_LINK_WINDOW_MINUTES", "15"))
PORTAL_LINK_LIMIT_PER_EMAIL = int(os.environ.get("PORTAL_LINK_LIMIT_PER_EMAIL", "3"))
PORTAL_LINK_LIMIT_PER_IP = int(os.environ.get("PORTAL_LINK_LIMIT_PER_IP", "20"))
# Invites staff may send per workspace per hour (each address also counts against PORTAL_LINK_LIMIT_PER_EMAIL).
PORTAL_INVITE_LIMIT_PER_HOUR = int(os.environ.get("PORTAL_INVITE_LIMIT_PER_HOUR", "50"))
PORTAL_NOTICE_MIN_INTERVAL_MINUTES = int(os.environ.get("PORTAL_NOTICE_MIN_INTERVAL_MINUTES", "15"))
# How long after the first update a contact's email waits, so updates close together go out as one.
PORTAL_NOTICE_DELAY_SECONDS = int(os.environ.get("PORTAL_NOTICE_DELAY_SECONDS", "60"))

FILE_SIZE_LIMIT = int(os.environ.get("FILE_SIZE_LIMIT", 5242880))

# Search across the workspace (`plane.search`). The text search configuration words are stemmed in; every row is
# also indexed in `simple`. Changing it needs `python manage.py search_backfill --rebuild`.
SEARCH_TEXT_CONFIG = os.environ.get("SEARCH_TEXT_CONFIG", "english")
# Saves of one work item, comment or page within this many seconds share one index update.
SEARCH_INDEX_DEBOUNCE_SECONDS = os.environ.get("SEARCH_INDEX_DEBOUNCE_SECONDS", "5")
SEARCH_BACKFILL_BATCH_SIZE = os.environ.get("SEARCH_BACKFILL_BATCH_SIZE", "200")
SEARCH_BACKFILL_BATCHES_PER_TASK = os.environ.get("SEARCH_BACKFILL_BATCHES_PER_TASK", "20")
# How many results "ask" gives the AI provider as sources.
SEARCH_ASK_SOURCES = os.environ.get("SEARCH_ASK_SOURCES", "8")
# How long "ask" waits for the AI provider, in seconds (it holds a web worker meanwhile; no retries).
SEARCH_ASK_TIMEOUT = os.environ.get("SEARCH_ASK_TIMEOUT", "45")
# Optional embeddings (God mode → Search holds the endpoint, model, key, vector size and daily token limit).
SEARCH_EMBEDDINGS_REQUESTS_PER_MINUTE = os.environ.get("SEARCH_EMBEDDINGS_REQUESTS_PER_MINUTE", "60")
SEARCH_EMBEDDINGS_DOCS_PER_RUN = os.environ.get("SEARCH_EMBEDDINGS_DOCS_PER_RUN", "256")
SEARCH_EMBEDDINGS_QUERY_TIMEOUT = os.environ.get("SEARCH_EMBEDDINGS_QUERY_TIMEOUT", "5")
# Nearest neighbours further than this cosine distance are not results.
SEARCH_VECTOR_MAX_DISTANCE = os.environ.get("SEARCH_VECTOR_MAX_DISTANCE", "0.65")
# Per-user rate limits, like CHAT_RATE_LIMITS: SEARCH_RATE_LIMIT_SEARCH / SEARCH_RATE_LIMIT_ASK override one.
_SEARCH_RATE_LIMIT_DEFAULTS = {"search": "60/minute,1000/hour", "ask": "5/minute,60/day"}


def _search_rate_limits(environ):
    limits = dict(_SEARCH_RATE_LIMIT_DEFAULTS)
    for name in limits:
        env_var = f"SEARCH_RATE_LIMIT_{name.upper()}"
        raw = environ.get(env_var, "").replace(" ", "")
        if raw and all(_CHAT_RATE.fullmatch(rate) for rate in raw.split(",")):
            limits[name] = raw
        elif raw:
            _logger.warning("%s: ignoring invalid value %r", env_var, raw)
    return limits


SEARCH_RATE_LIMITS = _search_rate_limits(os.environ)

# How long a coding job may run on a machine before it is stopped (plane.coding.dispatch).
CODING_JOB_TIMEOUT_MINUTES = os.environ.get("CODING_JOB_TIMEOUT_MINUTES", "60")
# How long a dashboard widget's data is cached per viewer and parameters (plane.dashboards.services); 0 turns it off.
DASHBOARD_CACHE_SECONDS = int(os.environ.get("DASHBOARD_CACHE_SECONDS", "60"))

# Limits and retention for coding jobs (plane.coding.services, .dispatch, .retention).
CODING_MAX_ACTIVE_JOBS_PER_USER = os.environ.get("CODING_MAX_ACTIVE_JOBS_PER_USER", "10")
CODING_JOB_STARTS_PER_HOUR = os.environ.get("CODING_JOB_STARTS_PER_HOUR", "60")
CODING_JOB_QUEUE_TTL_HOURS = os.environ.get("CODING_JOB_QUEUE_TTL_HOURS", "24")
CODING_JOB_EVENT_RETENTION_DAYS = os.environ.get("CODING_JOB_EVENT_RETENTION_DAYS", "30")
CODING_AUDIT_RETENTION_DAYS = os.environ.get("CODING_AUDIT_RETENTION_DAYS", "365")
# How long a coding agent's question waits for an answer before the job goes on without one (plane.coding.questions).
CODING_QUESTION_TIMEOUT_MINUTES = os.environ.get("CODING_QUESTION_TIMEOUT_MINUTES", "30")
# The GitHub App coding jobs push branches and open pull requests with (plane.coding.github). Server-side only.
GITHUB_APP_ID = os.environ.get("GITHUB_APP_ID", "")
GITHUB_APP_SLUG = os.environ.get("GITHUB_APP_SLUG", "")
GITHUB_APP_PRIVATE_KEY = os.environ.get("GITHUB_APP_PRIVATE_KEY", "")
GITHUB_APP_PRIVATE_KEY_PATH = os.environ.get("GITHUB_APP_PRIVATE_KEY_PATH", "")
# Comma-separated GitHub users or organisations whose repositories the App may be used for; empty: any it is on.
GITHUB_APP_ALLOWED_OWNERS = os.environ.get("GITHUB_APP_ALLOWED_OWNERS", "")
GITHUB_API_URL = os.environ.get("GITHUB_API_URL", "https://api.github.com")
GITHUB_WEB_URL = os.environ.get("GITHUB_WEB_URL", "https://github.com")
# The secret the GitHub App signs its webhook deliveries with (plane.coding.webhooks). Unset: every delivery is refused.
GITHUB_APP_WEBHOOK_SECRET = os.environ.get("GITHUB_APP_WEBHOOK_SECRET", "")
# How long webhook deliveries, and the record of what was acted on, are kept (plane.coding.retention).
GITHUB_WEBHOOK_DELIVERY_RETENTION_DAYS = os.environ.get("GITHUB_WEBHOOK_DELIVERY_RETENTION_DAYS", "14")
GITHUB_WEBHOOK_HANDLED_RETENTION_DAYS = os.environ.get("GITHUB_WEBHOOK_HANDLED_RETENTION_DAYS", "90")
# Events that happened longer ago than this are not acted on (a replayed delivery); keep it below the handled retention.
GITHUB_WEBHOOK_MAX_EVENT_AGE_DAYS = os.environ.get("GITHUB_WEBHOOK_MAX_EVENT_AGE_DAYS", "7")
# Larger webhook bodies are refused (413) before their signature is checked.
GITHUB_WEBHOOK_MAX_BODY_BYTES = os.environ.get("GITHUB_WEBHOOK_MAX_BODY_BYTES", str(5 * 1024 * 1024))
# At most this many GitHub issues become intake items per project and hour (issue sync).
GITHUB_ISSUE_SYNC_HOURLY_LIMIT = os.environ.get("GITHUB_ISSUE_SYNC_HOURLY_LIMIT", "30")

# Automation rules (plane.automation): how deep a chain of rules setting each other off may go, and how long run
# logs are kept.
AUTOMATION_MAX_DEPTH = os.environ.get("AUTOMATION_MAX_DEPTH", "3")
AUTOMATION_RUN_RETENTION_DAYS = os.environ.get("AUTOMATION_RUN_RETENTION_DAYS", "30")
# Agent tasks of automation rules (run_agent_task) running at once: per workspace, and per rule. Past the workspace's
# limit a run waits and tries again; past the rule's, it fails (its previous agent task is still running).
AUTOMATION_AGENT_TASKS_PER_WORKSPACE = os.environ.get("AUTOMATION_AGENT_TASKS_PER_WORKSPACE", "3")
AUTOMATION_AGENT_TASKS_PER_RULE = os.environ.get("AUTOMATION_AGENT_TASKS_PER_RULE", "1")
# Inbound intake (plane.inbound): the largest email a channel may accept, IMAP hosts on a private network that
# channels may reach (comma-separated host names; none by default), and an extra CA bundle for IMAP servers.
INBOUND_MAX_MESSAGE_BYTES = int(os.environ.get("INBOUND_MAX_MESSAGE_BYTES", 25 * 1024 * 1024))
INBOUND_IMAP_ALLOWED_HOSTS = [h for h in os.environ.get("INBOUND_IMAP_ALLOWED_HOSTS", "").split(",") if h.strip()]
INBOUND_IMAP_CA_FILE = os.environ.get("INBOUND_IMAP_CA_FILE", "")
# AI triage calls per project per hour (each new intake item asks once); past it, items wait for a person.
INBOUND_TRIAGE_HOURLY_LIMIT = int(os.environ.get("INBOUND_TRIAGE_HOURLY_LIMIT", 60))

# Unsplash Access key
UNSPLASH_ACCESS_KEY = os.environ.get("UNSPLASH_ACCESS_KEY")
# Github Access Token
GITHUB_ACCESS_TOKEN = os.environ.get("GITHUB_ACCESS_TOKEN", False)

# Analytics
ANALYTICS_SECRET_KEY = os.environ.get("ANALYTICS_SECRET_KEY", False)
ANALYTICS_BASE_API = os.environ.get("ANALYTICS_BASE_API", False)

# Skip environment variable configuration
SKIP_ENV_VAR = os.environ.get("SKIP_ENV_VAR", "1") == "1"

DATA_UPLOAD_MAX_MEMORY_SIZE = int(os.environ.get("FILE_SIZE_LIMIT", 5242880))


def _cookies_secure(web_url, cors_allowed_origins, app_base_url=None):
    """
    Cookies are Secure when Plane is served over https, or when every configured
    CORS origin is https. Plain-http installs keep non-Secure cookies.

    The serving URL is WEB_URL, falling back to APP_BASE_URL when WEB_URL is
    unset or empty, matching the precedence used by base_host().
    """
    if (web_url or app_base_url or "").strip().lower().startswith("https://"):
        return True
    return bool(cors_allowed_origins) and not any("http:" in origin for origin in cors_allowed_origins)


# Cookie Settings
SESSION_COOKIE_SECURE = _cookies_secure(
    os.environ.get("WEB_URL"), cors_allowed_origins, app_base_url=os.environ.get("APP_BASE_URL")
)
SESSION_COOKIE_HTTPONLY = True
SESSION_ENGINE = "plane.db.models.session"
SESSION_COOKIE_AGE = int(os.environ.get("SESSION_COOKIE_AGE", 604800))
SESSION_COOKIE_NAME = os.environ.get("SESSION_COOKIE_NAME", "session-id")
SESSION_COOKIE_DOMAIN = os.environ.get("COOKIE_DOMAIN", None)
SESSION_SAVE_EVERY_REQUEST = os.environ.get("SESSION_SAVE_EVERY_REQUEST", "0") == "1"

# Admin Cookie
ADMIN_SESSION_COOKIE_NAME = "admin-session-id"
ADMIN_SESSION_COOKIE_AGE = int(os.environ.get("ADMIN_SESSION_COOKIE_AGE", 3600))

# CSRF cookies
CSRF_COOKIE_SECURE = SESSION_COOKIE_SECURE
CSRF_COOKIE_HTTPONLY = True
CSRF_TRUSTED_ORIGINS = cors_allowed_origins
CSRF_COOKIE_DOMAIN = os.environ.get("COOKIE_DOMAIN", None)
CSRF_FAILURE_VIEW = "plane.authentication.views.common.csrf_failure"

######  Base URLs ######

# Admin Base URL
ADMIN_BASE_URL = os.environ.get("ADMIN_BASE_URL", None)
if ADMIN_BASE_URL and not is_valid_url(ADMIN_BASE_URL):
    ADMIN_BASE_URL = None
ADMIN_BASE_PATH = os.environ.get("ADMIN_BASE_PATH", "/god-mode/")

# Space Base URL
SPACE_BASE_URL = os.environ.get("SPACE_BASE_URL", None)
if SPACE_BASE_URL and not is_valid_url(SPACE_BASE_URL):
    SPACE_BASE_URL = None
SPACE_BASE_PATH = os.environ.get("SPACE_BASE_PATH", "/spaces/")

# App Base URL
APP_BASE_URL = os.environ.get("APP_BASE_URL", None)
if APP_BASE_URL and not is_valid_url(APP_BASE_URL):
    APP_BASE_URL = None
APP_BASE_PATH = os.environ.get("APP_BASE_PATH", "/")

# Live Base URL
LIVE_BASE_URL = os.environ.get("LIVE_BASE_URL", None)
if LIVE_BASE_URL and not is_valid_url(LIVE_BASE_URL):
    LIVE_BASE_URL = None
LIVE_BASE_PATH = os.environ.get("LIVE_BASE_PATH", "/live/")

LIVE_URL = urljoin(LIVE_BASE_URL, LIVE_BASE_PATH) if LIVE_BASE_URL else None

# WEB URL
WEB_URL = os.environ.get("WEB_URL")

HARD_DELETE_AFTER_DAYS = int(os.environ.get("HARD_DELETE_AFTER_DAYS", 60))


def _retention_days(env_var, default):
    """
    Read a retention window (in days) from the environment, falling back to the
    default when the variable is unset, unparseable, or negative — a negative
    window would otherwise select rows with a future cutoff and delete everything.
    """
    raw = os.environ.get(env_var)
    if raw is None:
        return default
    try:
        days = int(raw)
    except ValueError:
        return default
    return days if days >= 0 else default


# API activity logs hold request/response payloads, so they are retained for a
# shorter window than other logs.
API_ACTIVITY_LOG_RETENTION_DAYS = _retention_days("API_ACTIVITY_LOG_RETENTION_DAYS", 14)

# Webhook delivery logs are retained on their own window, independent of the
# generic HARD_DELETE_AFTER_DAYS.
WEBHOOK_LOG_RETENTION_DAYS = _retention_days("WEBHOOK_LOG_RETENTION_DAYS", 14)

# Email notification logs are retained on their own window.
EMAIL_LOG_RETENTION_DAYS = _retention_days("EMAIL_LOG_RETENTION_DAYS", 7)

# Instance Changelog URL
INSTANCE_CHANGELOG_URL = os.environ.get("INSTANCE_CHANGELOG_URL", "")

ATTACHMENT_MIME_TYPES = [
    # Images
    "image/jpeg",
    "image/png",
    "image/gif",
    "image/svg+xml",
    "image/webp",
    "image/tiff",
    "image/bmp",
    # Documents
    "application/pdf",
    "application/msword",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    "application/vnd.ms-excel",
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    "application/vnd.ms-powerpoint",
    "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    "text/plain",
    "text/markdown",
    "application/rtf",
    "application/vnd.oasis.opendocument.spreadsheet",
    "application/vnd.oasis.opendocument.text",
    "application/vnd.oasis.opendocument.presentation",
    "application/vnd.oasis.opendocument.graphics",
    # Microsoft Visio
    "application/vnd.visio",
    # Netpbm format
    "image/x-portable-graymap",
    "image/x-portable-bitmap",
    "image/x-portable-pixmap",
    # Open Office Bae
    "application/vnd.oasis.opendocument.database",
    # Audio
    "audio/mpeg",
    "audio/wav",
    "audio/ogg",
    "audio/midi",
    "audio/x-midi",
    "audio/aac",
    "audio/flac",
    "audio/x-m4a",
    # Video
    "video/mp4",
    "video/mpeg",
    "video/ogg",
    "video/webm",
    "video/quicktime",
    "video/x-msvideo",
    "video/x-ms-wmv",
    # Archives
    "application/zip",
    "application/x-rar",
    "application/x-rar-compressed",
    "application/x-tar",
    "application/gzip",
    "application/x-zip",
    "application/x-zip-compressed",
    "application/x-7z-compressed",
    "application/x-compressed",
    "application/x-compressed-tar",
    "application/x-compressed-tar-gz",
    "application/x-compressed-tar-bz2",
    "application/x-compressed-tar-zip",
    "application/x-compressed-tar-7z",
    "application/x-compressed-tar-rar",
    "application/x-compressed-tar-zip",
    # 3D Models
    "model/gltf-binary",
    "model/gltf+json",
    "application/octet-stream",  # for .obj files, but be cautious
    # Fonts
    "font/ttf",
    "font/otf",
    "font/woff",
    "font/woff2",
    # Other
    "text/css",
    "text/javascript",
    "application/json",
    "text/xml",
    "text/csv",
    "application/xml",
    # SQL
    "application/x-sql",
    # Gzip
    "application/x-gzip",
    # Markdown
    "text/markdown",
]

# The only MIME types ever served inline (S3Storage.generate_presigned_url pins the
# type on the response). Everything else, including SVG and HTML, downloads.
INLINE_SAFE_MIME_TYPES: frozenset[str] = frozenset(["image/jpeg", "image/jpg", "image/png", "image/gif", "image/webp"])

# Seed directory path
SEED_DIR = os.path.join(BASE_DIR, "seeds")

ENABLE_DRF_SPECTACULAR = os.environ.get("ENABLE_DRF_SPECTACULAR", "0") == "1"

if ENABLE_DRF_SPECTACULAR:
    REST_FRAMEWORK["DEFAULT_SCHEMA_CLASS"] = "drf_spectacular.openapi.AutoSchema"
    INSTALLED_APPS.append("drf_spectacular")
    from .openapi import SPECTACULAR_SETTINGS  # noqa: F401
