# plane.inbound: email and web forms into Intake

A project's **inbound channels** turn email and public web form submissions into intake items:

| Kind | How mail arrives |
|---|---|
| `imap` | A Celery beat task reads unread mail from a mailbox (TLS or STARTTLS only), at most `max_messages_per_poll` a poll |
| `webhook` | An email provider posts each message to `/api/v1/inbound/email/<channel>/<token>/` (or the token in an `X-Inbound-Token` / bearer header). Generic JSON, Postmark inbound and Mailgun routes (signature checked when a signing key is set) |
| `form` | A public page in the space app (`/forms/<anchor>`), served by `/api/public/inbound-forms/<anchor>/` |

When the instance has an AI provider (`LLM_API_KEY`, `LLM_PROVIDER`, `LLM_MODEL`), each new item gets **triage
suggestions**: labels, a priority and possible duplicates. People apply or dismiss them; a channel's
`auto_apply_suggestions` applies labels and priority (never a duplicate).

## Layout

| Path | Contents |
|---|---|
| `models/channel.py` | `InboundChannel`: kind, settings per kind, abuse limits, health (status, last error, backoff, poll lease) |
| `models/message.py` | `InboundMessage`: one email or submission and what became of it; the dedupe key and the threading index |
| `models/suggestion.py` | `IntakeSuggestion`: a label, priority or duplicate suggestion and its decision |
| `intake_items.py` | Intake items, comments and attachments made the way Plane's own endpoints make them |
| `parsing.py` | Reading an email (`email`, `policy.default`): sender, ids, body as safe HTML, attachments, auto-reply check |
| `processing.py` | One email through the pipeline: limits, dedupe, auto-replies, threading, new item, customer |
| `webhook.py` | The three webhook shapes turned into an `EmailMessage`, and the Mailgun signature check |
| `imap.py` | Connecting (address checked and pinned), reading, marking or moving, scheduling and backoff |
| `forms.py` | The form builder's schema, the public payload, spam checks and submissions |
| `customers.py` | Matching a sender to a customer and opening a customer request |
| `triage.py` | Candidates by full-text search, the prompt, strict parsing of the answer, applying and dismissing |
| `channels.py` | Creating, changing, rotating and removing channels |
| `secrets.py` | Encrypting the IMAP password and Mailgun key; hashing the webhook token |
| `bot.py` | The per-workspace "Intake" bot user that authors items and comments |
| `access.py` | Who may see and do what |
| `tasks.py` | `poll_inbound_channels` (every minute), `poll_inbound_channel`, `triage_intake_item` |
| `views/`, `urls/` | Each endpoint written once and mounted twice (public API and session routes), plus the public webhook and forms |

## Rules

- **Permissions.** Channels: project admins (workspace admins in the project too); bot members read but never change
  them. Suggestions: members and admins. Guests: 403. Ids from another project or workspace: 404.
- **Secrets.** The IMAP password and Mailgun signing key are encrypted with the instance key; the webhook token is kept
  only as a SHA-256 hash and shown once, at creation or rotation. No secret is ever returned.
- **One path for items.** An item goes through `IssueCreateSerializer` in the triage state, an `IntakeIssue` and
  `issue_activity` (`issue.activity.created` with the intake id), queued on commit, as the web app's intake create
  does. Comments and attachments queue the activity and webhook tasks their API endpoints queue.
- **Dedupe.** A project handles a Message-ID once (a message without one is keyed by its content hash). A failed
  message is tried again up to 3 times, then left marked read with its error in the log.
- **Threading.** In-Reply-To or References naming a stored Message-ID makes a comment on that item. A `[KEY-123]`
  subject token does too, but only from an earlier sender of that item or a project member: the token is guessable.
- **IMAP.** Bodies are fetched with `BODY.PEEK[]`; a message is marked `\Seen` (or moved) only after its transaction
  committed. Private, loopback and link-local addresses are refused unless the host is in `INBOUND_IMAP_ALLOWED_HOSTS`.
  A failing channel shows its error and waits one interval, then twice as long each time, up to 6 hours.
- **Abuse limits.** Per channel: messages per poll, message size, messages per sender per hour. Automatic replies
  (Auto-Submitted, Precedence bulk/junk/list/auto_reply, X-Autoreply and similar, delivery reports) are ignored.
  Nothing is ever sent back.
- **Forms.** A honeypot field (a fake success), a signed load time with a minimum fill time, an hourly limit per IP and
  per form, and size limits. The public payload names no project, workspace or property.
- **Triage.** The item and candidates go to the model as JSON between random marker lines, as untrusted data. Only one
  JSON object is accepted; labels must be the project's, priorities Plane's, duplicates one of the numbered candidates.

## Settings

| Setting | Default | Meaning |
|---|---|---|
| `INBOUND_MAX_MESSAGE_BYTES` | 25 MB | The largest `max_message_bytes` a channel may set |
| `INBOUND_IMAP_ALLOWED_HOSTS` | empty | Comma-separated IMAP hosts on a private network that channels may reach |
| `INBOUND_IMAP_CA_FILE` | empty | An extra CA bundle for IMAP servers with a private certificate |

Attachments follow the instance's `FILE_SIZE_LIMIT` and attachment types. A webhook's JSON body is also bounded by
Django's `DATA_UPLOAD_MAX_MEMORY_SIZE` (the same `FILE_SIZE_LIMIT` in this fork).
