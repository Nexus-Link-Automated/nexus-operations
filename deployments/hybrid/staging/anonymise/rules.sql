-- What staging-restore.sh removes or masks in a copy of production's database before
-- anyone can use it. apply.sql runs these rules in order, in the same transaction.
--
-- The rule is: content stays (work items, pages, comments, messages, customers'
-- names), and everything that identifies a person, lets someone in, or reaches the
-- outside world goes.
--
-- One row per rule:
--   table_name   the table. A rule for a table this database does not have is skipped,
--                so features that are not deployed everywhere can have rules already.
--   column_name  the column ('set' and 'keep'); null for 'delete'.
--   action       delete  delete the rows (all of them, unless where_sql says which).
--                set     set column_name to value_sql, an SQL expression over the row.
--                        {n} in it is the row's number (1, 2, ... in order of creation).
--                keep    nothing to do: an allowlist entry for a column whose name looks
--                        sensitive but whose data is not. Say why in the reason.
--   where_sql    optional filter for 'delete' and 'set'.
--   reason       why. Required.
--
-- apply.sql refuses to run if a column whose name looks sensitive (email, token,
-- secret, password, key, phone, ...) holds text, JSON or bytes and no rule here covers
-- it. When a new feature adds such a column, add a rule for it below.

create temp table staging_anon_rule (
  seq serial primary key,
  table_name text not null,
  column_name text,
  action text not null check (action in ('delete', 'set', 'keep')),
  value_sql text,
  where_sql text,
  reason text not null check (length(trim(reason)) > 0),
  check ((action = 'delete') = (column_name is null)),
  check ((action = 'set') = (value_sql is not null))
) on commit drop;

-- Shorthands, so each rule below fits on a line or two.
create function pg_temp.rule_delete(t text, reason text, w text default null) returns void language sql as
  $$ insert into staging_anon_rule (table_name, action, where_sql, reason) values (t, 'delete', w, reason) $$;
create function pg_temp.rule_set(t text, c text, v text, reason text, w text default null) returns void language sql as
  $$ insert into staging_anon_rule (table_name, column_name, action, value_sql, where_sql, reason) values (t, c, 'set', v, w, reason) $$;
create function pg_temp.rule_keep(t text, c text, reason text) returns void language sql as
  $$ insert into staging_anon_rule (table_name, column_name, action, reason) values (t, c, 'keep', reason) $$;

-- People -------------------------------------------------------------------------------
-- Sign-in: staging-restore.sh creates its own admin afterwards. Anyone else can use
-- "forgot password": the email lands in Mailpit, as every staging email does.
select pg_temp.rule_set('users', 'email', $$'user-' || {n} || '@staging.invalid'$$, 'real addresses; every user gets a unique fake one');
select pg_temp.rule_set('users', 'username', $$'user-' || {n}$$, 'often derived from the email');
select pg_temp.rule_set('users', 'first_name', $$'User'$$, 'real names', 'not is_bot');
select pg_temp.rule_set('users', 'last_name', $${n}::text$$, 'real names', 'not is_bot');
select pg_temp.rule_set('users', 'display_name', $$'user-' || {n}$$, 'real names', 'not is_bot');
select pg_temp.rule_set('users', 'password', $$'!staging-anonymised'$$, 'a password starting with ! never matches in Django');
select pg_temp.rule_set('users', 'token', $$''$$, 'sign-in and reset token');
select pg_temp.rule_set('users', 'mobile_number', $$null$$, 'phone number');
select pg_temp.rule_set('users', 'avatar', $$''$$, 'external avatar URLs, such as a Google profile picture');
select pg_temp.rule_set('users', 'last_login_ip', $$''$$, 'IP address');
select pg_temp.rule_set('users', 'last_logout_ip', $$''$$, 'IP address');
select pg_temp.rule_set('users', 'last_login_uagent', $$''$$, 'browser fingerprint');
select pg_temp.rule_set('users', 'last_location', $$''$$, 'location');
select pg_temp.rule_set('users', 'created_location', $$''$$, 'location');
-- Uploaded profile photos and covers: the rows go, and staging-restore.sh deletes their
-- files from the restored uploads.
select pg_temp.rule_set('users', 'avatar_asset_id', $$null$$, 'uploaded profile photo', 'avatar_asset_id is not null');
select pg_temp.rule_set('users', 'cover_image_asset_id', $$null$$, 'uploaded profile cover', 'cover_image_asset_id is not null');
select pg_temp.rule_delete('file_assets', 'profile photos and covers', $$entity_type in ('USER_AVATAR', 'USER_COVER')$$);
-- Copies of people's names elsewhere: the assignee activity and the coding audit trail
-- store the display name as it was, so they get the anonymised one (these rules run
-- after the users rules above).
select pg_temp.rule_set('issue_activities', 'new_value',
  $$coalesce((select u.display_name from users u where u.id = new_identifier), '')$$, 'assignee''s display name',
  $$field = 'assignees' and coalesce(new_value, '') <> ''$$);
select pg_temp.rule_set('issue_activities', 'old_value',
  $$coalesce((select u.display_name from users u where u.id = old_identifier), '')$$, 'assignee''s display name',
  $$field = 'assignees' and coalesce(old_value, '') <> ''$$);
select pg_temp.rule_set('coding_audit_events', 'actor_name',
  $$coalesce((select case when u.is_bot then u.first_name || ' (bot)' else u.display_name end from users u where u.id = actor_id), '')$$,
  'who did it, by name', 'actor_id is not null');
select pg_temp.rule_set('profiles', 'billing_address', $$null$$, 'postal address');
select pg_temp.rule_set('profiles', 'billing_address_country', $$''$$, 'postal address');
select pg_temp.rule_set('profiles', 'company_name', $$''$$, 'identifies the person');
select pg_temp.rule_keep('profiles', 'mobile_onboarding_step', 'which mobile onboarding steps are done; no phone data');
select pg_temp.rule_set('instances', 'whitelist_emails', $$null$$, 'real addresses');
select pg_temp.rule_set('instances', 'is_telemetry_enabled', $$false$$, 'staging must not report as production');

-- Sessions, tokens and sign-in providers --------------------------------------------
select pg_temp.rule_delete('sessions', 'live sign-in sessions');
select pg_temp.rule_delete('django_session', 'sessions, if any');
select pg_temp.rule_delete('device_sessions', 'sessions with IP addresses and user agents');
select pg_temp.rule_delete('devices', 'mobile push tokens');
select pg_temp.rule_delete('accounts', 'OAuth access, refresh and id tokens of social sign-in');
select pg_temp.rule_delete('social_login_connections', 'OAuth token data');
select pg_temp.rule_delete('api_tokens', 'personal access tokens, bot and agent session tokens');
select pg_temp.rule_delete('api_activity_logs', 'request headers and bodies, including tokens');
select pg_temp.rule_delete('agent_provider_credentials', 'members'' own AI provider keys and sign-ins');
select pg_temp.rule_set('agent_definitions', 'env', $$''$$, 'instance AI keys (encrypted, but still production''s)');
select pg_temp.rule_set('agent_definitions', 'is_enabled', $$false$$, 'no keys left; an admin enables agents with staging keys');

-- Coding agents: machines must pair again with staging; GitHub is staging's own App.
select pg_temp.rule_set('coding_machines', 'key_hash', $$null$$, 'machine keys');
select pg_temp.rule_set('coding_machines', 'join_code_hash', $$null$$, 'pairing codes');
select pg_temp.rule_set('coding_machines', 'join_code_expires_at', $$null$$, 'pairing codes');
select pg_temp.rule_set('coding_machines', 'hostname', $$''$$, 'names people''s computers');
select pg_temp.rule_set('coding_machines', 'name', $$'Machine ' || {n}$$, 'names people''s computers');
select pg_temp.rule_set('coding_jobs', 'ran_on_name', $$coalesce((select m.name from coding_machines m where m.id = ran_on_id), '')$$,
  'copy of the machine''s name', $$ran_on_name <> ''$$);
select pg_temp.rule_set('coding_machines', 'revoked_at', $$coalesce(revoked_at, now())$$, 'machines must pair again', $$state <> 'revoked'$$);
select pg_temp.rule_set('coding_machines', 'state', $$'revoked'$$, 'machines must pair again');

-- Plane's own integrations (GitHub, Slack importers): tokens and installation data.
-- GitHub link-back, where deployed: the raw webhook payloads name people (logins, commit
-- authors' emails) and the App's installation.
select pg_temp.rule_delete('coding_github_deliveries', 'raw GitHub webhook payloads');
select pg_temp.rule_keep('coding_github_handled_events', 'key', 'which GitHub events were handled (event, repo, number); no secret');
select pg_temp.rule_delete('github_comment_syncs', 'GitHub integration data');
select pg_temp.rule_delete('github_issue_syncs', 'GitHub integration data');
select pg_temp.rule_delete('github_repository_syncs', 'GitHub installation credentials');
select pg_temp.rule_delete('github_repositories', 'GitHub integration data');
select pg_temp.rule_delete('slack_project_syncs', 'Slack access tokens and webhook URLs');
select pg_temp.rule_delete('importers', 'import credentials');
select pg_temp.rule_delete('exporters', 'signed download URLs and their tokens');
select pg_temp.rule_delete('workspace_integrations', 'integration tokens and config');
select pg_temp.rule_set('integrations', 'webhook_secret', $$''$$, 'integration webhook secret');
select pg_temp.rule_set('integrations', 'webhook_url', $$''$$, 'outbound webhook');

-- Outbound webhooks: off, pointed nowhere, with a new secret.
select pg_temp.rule_set('webhooks', 'is_active', $$false$$, 'staging must not call production''s receivers');
select pg_temp.rule_set('webhooks', 'url', $$'https://webhook.staging.invalid/' || id$$, 'staging must not call production''s receivers');
select pg_temp.rule_set('webhooks', 'secret_key', $$md5(random()::text || id::text)$$, 'signing secret');
select pg_temp.rule_delete('webhook_logs', 'request and response headers and bodies');

-- Instance settings. Secrets are blanked, sign-in with Google and the like is off, and
-- SMTP points at Mailpit. Encrypted values were encrypted with production's SECRET_KEY,
-- which staging does not have, so they could not be read anyway.
select pg_temp.rule_set('instance_configurations', 'value', $$''$$, 'secrets: SMTP password, OAuth secrets, LLM and other API keys',
  $$is_encrypted or key ~* '(secret|password|passwd|token|api_key|access_key|private|client_id)'$$);
select pg_temp.rule_set('instance_configurations', 'value', $$'0'$$, 'OAuth sign-in needs staging''s own apps',
  $$key in ('IS_GOOGLE_ENABLED', 'IS_GITHUB_ENABLED', 'IS_GITLAB_ENABLED', 'IS_GITEA_ENABLED')$$);
select pg_temp.rule_set('instance_configurations', 'value', $$'mailpit'$$, 'mail goes to Mailpit', $$key = 'EMAIL_HOST'$$);
select pg_temp.rule_set('instance_configurations', 'value', $$'1025'$$, 'mail goes to Mailpit', $$key = 'EMAIL_PORT'$$);
select pg_temp.rule_set('instance_configurations', 'value', $$''$$, 'mail goes to Mailpit', $$key = 'EMAIL_HOST_USER'$$);
select pg_temp.rule_set('instance_configurations', 'value', $$'0'$$, 'mail goes to Mailpit', $$key in ('EMAIL_USE_TLS', 'EMAIL_USE_SSL')$$);
select pg_temp.rule_set('instance_configurations', 'value', $$'Nexus Staging <noreply@staging.invalid>'$$, 'mail goes to Mailpit', $$key = 'EMAIL_FROM'$$);
select pg_temp.rule_keep('instance_configurations', 'key', 'setting names; the values are handled above');

-- Invitations, emails waiting to go out, notifications ------------------------------
select pg_temp.rule_delete('workspace_member_invites', 'invitations: real addresses and join tokens');
select pg_temp.rule_delete('project_member_invites', 'invitations: real addresses and join tokens');
select pg_temp.rule_delete('email_notification_logs', 'the queue of notification emails');
select pg_temp.rule_delete('chat_pending_mention_emails', 'the queue of mention digest emails');
select pg_temp.rule_delete('notifications', 'inbox entries about production activity, which would otherwise be emailed');
select pg_temp.rule_delete('chat_message_exports', 'who exported Messages, and where the export is stored');

-- Customers and other contacts ------------------------------------------------------
-- Names, requests and descriptions are content and stay; contact details go.
select pg_temp.rule_set('nexus_customers', 'email', $$'customer-' || {n} || '@staging.invalid'$$, 'customer contact address',
  $$coalesce(email, '') <> ''$$);
select pg_temp.rule_set('nexus_customer_property_values', 'value', $$'contact-' || {n} || '@staging.invalid'$$, 'customer contact address',
  $$property_id in (select id from nexus_customer_properties where property_type = 'EMAIL')$$);
select pg_temp.rule_set('nexus_customer_property_values', 'value', $$'+1 555 01' || lpad(({n} % 100)::text, 2, '0')$$, 'customer phone number',
  $$property_id in (select id from nexus_customer_properties where property_type <> 'EMAIL' and (name ~* '(phone|mobile|tel|whatsapp)' or display_name ~* '(phone|mobile|tel|whatsapp)'))$$);
select pg_temp.rule_set('nexus_work_item_property_values', 'value_text', $$'contact-' || {n} || '@staging.invalid'$$, 'email properties hold contact addresses',
  $$property_id in (select id from nexus_work_item_properties where property_type = 'EMAIL')$$);
select pg_temp.rule_set('intake_issues', 'source_email', $$'intake-' || {n} || '@staging.invalid'$$, 'sender of an intake email',
  $$coalesce(source_email, '') <> ''$$);

-- Inbound intake (email, webhook and form channels), where deployed. Channels are
-- switched off so staging never polls production's mailboxes.
select pg_temp.rule_set('inbound_channels', 'is_enabled', $$false$$, 'staging must not poll production''s mailboxes');
select pg_temp.rule_set('inbound_channels', 'imap_password_encrypted', $$''$$, 'mailbox password');
select pg_temp.rule_set('inbound_channels', 'imap_username', $$''$$, 'mailbox login');
select pg_temp.rule_set('inbound_channels', 'imap_host', $$''$$, 'mailbox server');
select pg_temp.rule_set('inbound_channels', 'webhook_token_hash', $$''$$, 'inbound webhook token');
select pg_temp.rule_set('inbound_channels', 'mailgun_signing_key_encrypted', $$''$$, 'Mailgun signing key');
select pg_temp.rule_set('inbound_messages', 'sender_email', $$'sender-' || {n} || '@staging.invalid'$$, 'sender address',
  $$coalesce(sender_email, '') <> ''$$);
select pg_temp.rule_set('inbound_messages', 'sender_name', $$'Sender ' || {n}$$, 'sender name', $$coalesce(sender_name, '') <> ''$$);
select pg_temp.rule_set('inbound_messages', 'detail', $$''$$, 'error text, which can quote the sender or the mailbox', $$detail <> ''$$);
select pg_temp.rule_set('inbound_channels', 'last_error', $$''$$, 'IMAP errors name the mailbox server and login', $$last_error <> ''$$);

-- Automation rules, where deployed. Actions keep their place in the rule, but every
-- action's config loses anything secret-looking (call_webhook's signing secret), and a
-- URL (call_webhook's receiver) points nowhere. Without its secret a webhook action
-- fails instead of sending. Runs keep a copy of the rule, so they get the same.
create function pg_temp.anon_actions(actions jsonb) returns jsonb language sql immutable as $fn$
  select coalesce(jsonb_agg(case when jsonb_typeof(a -> 'config') = 'object' then jsonb_set(a, '{config}', (
      select coalesce(jsonb_object_agg(k, case when k = 'url' then '"https://webhook.staging.invalid/"'::jsonb else v end), '{}'::jsonb)
        from jsonb_each(a -> 'config') as c(k, v)
       where k !~* '(secret|token|passw|key|private|credential)'))
    else a end order by i), '[]'::jsonb)
  from jsonb_array_elements(actions) with ordinality as e(a, i)
$fn$;
-- Every rule is switched off: staging must not run scheduled agents or post anything on
-- its own. Turn a rule back on by hand to test it.
select pg_temp.rule_set('automation_rules', 'enabled', $$false$$, 'staging acts only when someone tests a rule', 'enabled');
select pg_temp.rule_set('automation_rules', 'actions', $$pg_temp.anon_actions(actions)$$,
  'webhook URLs and secrets', $$jsonb_typeof(actions) = 'array'$$);
select pg_temp.rule_set('automation_runs', 'definition', $$jsonb_set(definition, '{actions}', pg_temp.anon_actions(definition -> 'actions'))$$,
  'copies of webhook URLs and secrets', $$jsonb_typeof(definition -> 'actions') = 'array'$$);

-- Allowlist: names that look sensitive, data that is not ----------------------------
select pg_temp.rule_keep('chat_channels', 'dm_key', 'the two members'' ids that identify a direct-message channel; no secret');
select pg_temp.rule_keep('workspace_home_preferences', 'key', 'name of a home-page widget');
select pg_temp.rule_keep('workspace_user_preferences', 'key', 'name of a sidebar preference');
select pg_temp.rule_keep('django_celery_beat_periodictask', 'routing_key', 'Celery queue routing');
