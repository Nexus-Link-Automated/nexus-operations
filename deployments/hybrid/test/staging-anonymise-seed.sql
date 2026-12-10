-- Seeds a migrated Plane database with a row in every table the staging anonymisation
-- handles, for staging-restore-e2e-test.sh. Every secret holds the marker SEKRET and
-- every personal address or name holds realcorp, so the test can check a full data
-- dump of the anonymised copy for both. Content rows (work items, pages, comments,
-- messages) hold neither: they must come through unchanged.
--
-- pg_temp.seed fills NOT NULL columns that have no database default with a plain value
-- of their type, so the inserts below only name what matters.

create function pg_temp.seed(t text, vals jsonb) returns void language plpgsql as $$
declare
  col record;
  filled jsonb := vals;
  cols text;
begin
  for col in
    select column_name, data_type from information_schema.columns
     where table_schema = 'public' and table_name = t and is_nullable = 'NO' and column_default is null
  loop
    continue when filled ? col.column_name;
    filled := filled || jsonb_build_object(col.column_name, case
      when col.data_type = 'uuid' then to_jsonb(gen_random_uuid())
      when col.data_type in ('character varying', 'text', 'character', 'bytea') then to_jsonb(''::text)
      when col.data_type in ('integer', 'smallint', 'bigint', 'double precision', 'numeric', 'real') then to_jsonb(0)
      when col.data_type = 'boolean' then to_jsonb(false)
      when col.data_type like 'timestamp%' or col.data_type = 'date' then to_jsonb(now())
      when col.data_type in ('json', 'jsonb') then '{}'::jsonb
      when col.data_type = 'ARRAY' then '[]'::jsonb
    end);
  end loop;
  select string_agg(format('%I', k), ', ') into cols from jsonb_object_keys(filled) as k;
  execute format('insert into public.%I (%s) select %s from jsonb_populate_record(null::public.%I, $1)', t, cols, cols, t)
    using filled;
end
$$;

begin;

-- People: three humans and the coding bot, created in that order.
select pg_temp.seed('users', jsonb_build_object('id', 'a0000000-0000-4000-8000-000000000001', 'email', 'alice@realcorp.example',
  'username', 'alice.realcorp', 'first_name', 'Alice', 'last_name', 'Realcorp', 'display_name', 'alice.realcorp',
  'password', 'pbkdf2_sha256$600000$SEKRET$hash', 'token', 'SEKRETusertoken', 'mobile_number', '+44 7700 900123',
  'avatar', 'https://realcorp.example/alice.png', 'last_login_ip', '198.51.100.7', 'last_logout_ip', '198.51.100.7',
  'last_login_uagent', 'Mozilla/5.0 SEKRET', 'last_location', 'realcorp office', 'created_location', 'realcorp office',
  'is_active', true, 'is_bot', false, 'date_joined', now() - interval '3 days', 'created_at', now() - interval '3 days'));
select pg_temp.seed('users', jsonb_build_object('id', 'a0000000-0000-4000-8000-000000000002', 'email', 'bob@realcorp.example',
  'username', 'bob.realcorp', 'first_name', 'Bob', 'last_name', 'Realcorp', 'display_name', 'bob.realcorp',
  'password', 'pbkdf2_sha256$600000$SEKRET$hash2', 'is_active', true, 'is_bot', false,
  'date_joined', now() - interval '2 days', 'created_at', now() - interval '2 days'));
select pg_temp.seed('users', jsonb_build_object('id', 'a0000000-0000-4000-8000-000000000003', 'email', 'carol@realcorp.example',
  'username', 'carol.realcorp', 'first_name', 'Carol', 'last_name', 'Realcorp', 'display_name', 'carol.realcorp',
  'password', 'pbkdf2_sha256$600000$SEKRET$hash3', 'is_active', true, 'is_bot', false,
  'date_joined', now() - interval '1 day', 'created_at', now() - interval '1 day'));
select pg_temp.seed('users', jsonb_build_object('id', 'a0000000-0000-4000-8000-000000000004', 'email', 'f00d@coding-agent.invalid',
  'username', 'coding-bot-1', 'first_name', 'Coding', 'last_name', 'agent', 'display_name', 'Coding agent',
  'password', '!unusable', 'is_active', true, 'is_bot', true, 'bot_type', 'CODING_AGENT', 'created_at', now()));
select pg_temp.seed('profiles', jsonb_build_object('id', gen_random_uuid(), 'user_id', 'a0000000-0000-4000-8000-000000000001',
  'billing_address', jsonb_build_object('street', '1 Realcorp Road'), 'billing_address_country', 'realcorp-land',
  'company_name', 'Realcorp Ltd', 'mobile_onboarding_step', '{"profile_complete": true}'::jsonb));

-- Content.
select pg_temp.seed('workspaces', jsonb_build_object('id', 'b0000000-0000-4000-8000-000000000001', 'name', 'Acme',
  'slug', 'acme', 'owner_id', 'a0000000-0000-4000-8000-000000000001', 'timezone', 'UTC'));
select pg_temp.seed('workspace_members', jsonb_build_object('id', gen_random_uuid(), 'workspace_id', 'b0000000-0000-4000-8000-000000000001',
  'member_id', 'a0000000-0000-4000-8000-000000000001', 'role', 20, 'is_active', true));
select pg_temp.seed('workspace_members', jsonb_build_object('id', gen_random_uuid(), 'workspace_id', 'b0000000-0000-4000-8000-000000000001',
  'member_id', 'a0000000-0000-4000-8000-000000000002', 'role', 15, 'is_active', true));
select pg_temp.seed('projects', jsonb_build_object('id', 'c0000000-0000-4000-8000-000000000001', 'name', 'Website',
  'identifier', 'WEB', 'network', 2, 'workspace_id', 'b0000000-0000-4000-8000-000000000001', 'timezone', 'UTC'));
select pg_temp.seed('states', jsonb_build_object('id', 'c1000000-0000-4000-8000-000000000001', 'name', 'Todo', 'group', 'unstarted',
  'color', '#000000', 'project_id', 'c0000000-0000-4000-8000-000000000001', 'workspace_id', 'b0000000-0000-4000-8000-000000000001'));
select pg_temp.seed('issues', jsonb_build_object('id', 'c2000000-0000-4000-8000-000000000001', 'name', 'Fix the sign-in page',
  'description_html', '<p>It fails on Safari.</p>', 'priority', 'high', 'sequence_id', 1, 'state_id', 'c1000000-0000-4000-8000-000000000001',
  'project_id', 'c0000000-0000-4000-8000-000000000001', 'workspace_id', 'b0000000-0000-4000-8000-000000000001'));
select pg_temp.seed('issue_comments', jsonb_build_object('id', gen_random_uuid(), 'comment_html', '<p>Reproduced.</p>',
  'comment_stripped', 'Reproduced.', 'issue_id', 'c2000000-0000-4000-8000-000000000001', 'actor_id', 'a0000000-0000-4000-8000-000000000002',
  'project_id', 'c0000000-0000-4000-8000-000000000001', 'workspace_id', 'b0000000-0000-4000-8000-000000000001'));
select pg_temp.seed('pages', jsonb_build_object('id', gen_random_uuid(), 'name', 'Runbook', 'description_html', '<p>Restart the API.</p>',
  'owned_by_id', 'a0000000-0000-4000-8000-000000000001', 'workspace_id', 'b0000000-0000-4000-8000-000000000001'));
select pg_temp.seed('chat_channels', jsonb_build_object('id', 'c3000000-0000-4000-8000-000000000001', 'kind', 'public', 'name', 'general',
  'workspace_id', 'b0000000-0000-4000-8000-000000000001'));
select pg_temp.seed('chat_messages', jsonb_build_object('id', 'c4000000-0000-4000-8000-000000000001', 'body_html', '<p>Deploy at 5?</p>',
  'body_stripped', 'Deploy at 5?', 'sender_id', 'a0000000-0000-4000-8000-000000000001',
  'channel_id', 'c3000000-0000-4000-8000-000000000001', 'workspace_id', 'b0000000-0000-4000-8000-000000000001'));

-- Customers and contacts.
select pg_temp.seed('nexus_customers', jsonb_build_object('id', 'd0000000-0000-4000-8000-000000000001', 'name', 'Globex',
  'email', 'buyer@realcorp.example', 'description_html', '<p>Our biggest account.</p>', 'workspace_id', 'b0000000-0000-4000-8000-000000000001'));
select pg_temp.seed('nexus_customers', jsonb_build_object('id', 'd0000000-0000-4000-8000-000000000002', 'name', 'Initech',
  'email', '', 'workspace_id', 'b0000000-0000-4000-8000-000000000001'));
select pg_temp.seed('nexus_customer_properties', jsonb_build_object('id', 'd1000000-0000-4000-8000-000000000001', 'name', 'billing_email',
  'display_name', 'Billing email', 'property_type', 'EMAIL', 'workspace_id', 'b0000000-0000-4000-8000-000000000001'));
select pg_temp.seed('nexus_customer_properties', jsonb_build_object('id', 'd1000000-0000-4000-8000-000000000002', 'name', 'phone',
  'display_name', 'Phone', 'property_type', 'TEXT', 'workspace_id', 'b0000000-0000-4000-8000-000000000001'));
select pg_temp.seed('nexus_customer_properties', jsonb_build_object('id', 'd1000000-0000-4000-8000-000000000003', 'name', 'plan',
  'display_name', 'Plan', 'property_type', 'TEXT', 'workspace_id', 'b0000000-0000-4000-8000-000000000001'));
select pg_temp.seed('nexus_customer_property_values', jsonb_build_object('id', gen_random_uuid(), 'customer_id', 'd0000000-0000-4000-8000-000000000001',
  'property_id', 'd1000000-0000-4000-8000-000000000001', 'value', 'billing@realcorp.example', 'workspace_id', 'b0000000-0000-4000-8000-000000000001'));
select pg_temp.seed('nexus_customer_property_values', jsonb_build_object('id', gen_random_uuid(), 'customer_id', 'd0000000-0000-4000-8000-000000000001',
  'property_id', 'd1000000-0000-4000-8000-000000000002', 'value', '+44 7700 900456', 'workspace_id', 'b0000000-0000-4000-8000-000000000001'));
select pg_temp.seed('nexus_customer_property_values', jsonb_build_object('id', gen_random_uuid(), 'customer_id', 'd0000000-0000-4000-8000-000000000001',
  'property_id', 'd1000000-0000-4000-8000-000000000003', 'value', 'Enterprise', 'workspace_id', 'b0000000-0000-4000-8000-000000000001'));
select pg_temp.seed('nexus_work_item_properties', jsonb_build_object('id', 'd2000000-0000-4000-8000-000000000001', 'name', 'reporter_email',
  'display_name', 'Reporter email', 'property_type', 'EMAIL', 'workspace_id', 'b0000000-0000-4000-8000-000000000001'));
select pg_temp.seed('nexus_work_item_properties', jsonb_build_object('id', 'd2000000-0000-4000-8000-000000000002', 'name', 'browser',
  'display_name', 'Browser', 'property_type', 'TEXT', 'workspace_id', 'b0000000-0000-4000-8000-000000000001'));
select pg_temp.seed('nexus_work_item_property_values', jsonb_build_object('id', gen_random_uuid(), 'issue_id', 'c2000000-0000-4000-8000-000000000001',
  'property_id', 'd2000000-0000-4000-8000-000000000001', 'value_text', 'reporter@realcorp.example',
  'project_id', 'c0000000-0000-4000-8000-000000000001', 'workspace_id', 'b0000000-0000-4000-8000-000000000001'));
select pg_temp.seed('nexus_work_item_property_values', jsonb_build_object('id', gen_random_uuid(), 'issue_id', 'c2000000-0000-4000-8000-000000000001',
  'property_id', 'd2000000-0000-4000-8000-000000000002', 'value_text', 'Safari 18',
  'project_id', 'c0000000-0000-4000-8000-000000000001', 'workspace_id', 'b0000000-0000-4000-8000-000000000001'));
select pg_temp.seed('intakes', jsonb_build_object('id', 'd3000000-0000-4000-8000-000000000001', 'name', 'Intake',
  'project_id', 'c0000000-0000-4000-8000-000000000001', 'workspace_id', 'b0000000-0000-4000-8000-000000000001'));
select pg_temp.seed('intake_issues', jsonb_build_object('id', gen_random_uuid(), 'intake_id', 'd3000000-0000-4000-8000-000000000001',
  'issue_id', 'c2000000-0000-4000-8000-000000000001', 'source', 'EMAIL', 'source_email', 'reporter@realcorp.example',
  'project_id', 'c0000000-0000-4000-8000-000000000001', 'workspace_id', 'b0000000-0000-4000-8000-000000000001'));

-- Sessions, tokens and sign-in providers.
select pg_temp.seed('sessions', jsonb_build_object('session_key', 'SEKRETsession1', 'session_data', 'SEKRET',
  'expire_date', now() + interval '1 day', 'user_id', 'a0000000-0000-4000-8000-000000000001'));
select pg_temp.seed('django_session', jsonb_build_object('session_key', 'SEKRETsession2', 'session_data', 'SEKRET',
  'expire_date', now() + interval '1 day'));
select pg_temp.seed('devices', jsonb_build_object('id', 'e0000000-0000-4000-8000-000000000001', 'user_id', 'a0000000-0000-4000-8000-000000000001',
  'device_id', 'SEKRETdevice', 'push_token', 'SEKRETpush'));
select pg_temp.seed('device_sessions', jsonb_build_object('id', gen_random_uuid(), 'device_id', 'e0000000-0000-4000-8000-000000000001',
  'session_id', 'SEKRETsession1', 'user_agent', 'realcorp phone', 'ip_address', '198.51.100.7'));
select pg_temp.seed('accounts', jsonb_build_object('id', gen_random_uuid(), 'user_id', 'a0000000-0000-4000-8000-000000000001',
  'provider', 'google', 'provider_account_id', 'realcorp-123', 'access_token', 'SEKRETaccess', 'refresh_token', 'SEKRETrefresh',
  'id_token', 'SEKRETid', 'metadata', '{"email": "alice@realcorp.example"}'::jsonb));
select pg_temp.seed('social_login_connections', jsonb_build_object('id', gen_random_uuid(), 'user_id', 'a0000000-0000-4000-8000-000000000001',
  'medium', 'Google', 'token_data', '{"access_token": "SEKRET"}'::jsonb));
select pg_temp.seed('api_tokens', jsonb_build_object('id', 'e1000000-0000-4000-8000-000000000001', 'user_id', 'a0000000-0000-4000-8000-000000000001',
  'token', 'plane_api_SEKRET1', 'label', 'CI', 'workspace_id', 'b0000000-0000-4000-8000-000000000001', 'is_active', true));
select pg_temp.seed('api_tokens', jsonb_build_object('id', 'e1000000-0000-4000-8000-000000000002', 'user_id', 'a0000000-0000-4000-8000-000000000004',
  'token', 'plane_api_SEKRET2', 'label', 'bot', 'user_type', 1, 'is_active', true));
select pg_temp.seed('api_activity_logs', jsonb_build_object('id', gen_random_uuid(), 'token_identifier', 'plane_api_SEKRET1',
  'path', '/api/v1/users/me/', 'method', 'GET', 'headers', 'X-Api-Key: plane_api_SEKRET1', 'ip_address', '198.51.100.7'));
select pg_temp.seed('agent_definitions', jsonb_build_object('id', gen_random_uuid(), 'name', 'Claude', 'slug', 'claude', 'adapter', 'claude',
  'env', 'gAAAA-SEKRET-encrypted', 'is_enabled', true, 'default_permission_level', 'ask_writes', 'max_permission_level', 'ask_writes'));
select pg_temp.seed('agent_provider_credentials', jsonb_build_object('id', gen_random_uuid(), 'workspace_id', 'b0000000-0000-4000-8000-000000000001',
  'user_id', 'a0000000-0000-4000-8000-000000000001', 'provider', 'anthropic', 'method', 'api_key', 'secret', 'gAAAA-SEKRET',
  'secret_hint', 'SEKR', 'account_label', 'alice@realcorp.example'));
select pg_temp.seed('coding_machines', jsonb_build_object('id', gen_random_uuid(), 'workspace_id', 'b0000000-0000-4000-8000-000000000001',
  'owner_id', 'a0000000-0000-4000-8000-000000000001', 'name', 'Laptop', 'state', 'active', 'key_hash', 'SEKRETkeyhash',
  'join_code_hash', 'SEKRETjoin', 'join_code_expires_at', now() + interval '1 hour', 'hostname', 'alice-realcorp-mbp'));

-- Plane's integrations.
select pg_temp.seed('integrations', jsonb_build_object('id', 'e2000000-0000-4000-8000-000000000001', 'title', 'GitHub', 'provider', 'github',
  'webhook_secret', 'SEKRETintegration', 'webhook_url', 'https://hooks.realcorp.example/github'));
select pg_temp.seed('workspace_integrations', jsonb_build_object('id', 'e3000000-0000-4000-8000-000000000001',
  'workspace_id', 'b0000000-0000-4000-8000-000000000001', 'actor_id', 'a0000000-0000-4000-8000-000000000001',
  'integration_id', 'e2000000-0000-4000-8000-000000000001', 'api_token_id', 'e1000000-0000-4000-8000-000000000001',
  'config', '{"installation_id": "SEKRET"}'::jsonb));
select pg_temp.seed('github_repositories', jsonb_build_object('id', 'e4000000-0000-4000-8000-000000000001', 'name', 'site',
  'url', 'https://github.com/realcorp/site', 'repository_id', 1, 'owner', 'realcorp',
  'project_id', 'c0000000-0000-4000-8000-000000000001', 'workspace_id', 'b0000000-0000-4000-8000-000000000001'));
select pg_temp.seed('github_repository_syncs', jsonb_build_object('id', gen_random_uuid(), 'repository_id', 'e4000000-0000-4000-8000-000000000001',
  'credentials', '{"access_token": "SEKRET"}'::jsonb, 'actor_id', 'a0000000-0000-4000-8000-000000000001',
  'workspace_integration_id', 'e3000000-0000-4000-8000-000000000001',
  'project_id', 'c0000000-0000-4000-8000-000000000001', 'workspace_id', 'b0000000-0000-4000-8000-000000000001'));
select pg_temp.seed('slack_project_syncs', jsonb_build_object('id', gen_random_uuid(), 'access_token', 'SEKRETslack',
  'webhook_url', 'https://hooks.slack.example/SEKRET', 'workspace_integration_id', 'e3000000-0000-4000-8000-000000000001',
  'project_id', 'c0000000-0000-4000-8000-000000000001', 'workspace_id', 'b0000000-0000-4000-8000-000000000001'));
select pg_temp.seed('importers', jsonb_build_object('id', gen_random_uuid(), 'service', 'github', 'status', 'completed',
  'token_id', 'e1000000-0000-4000-8000-000000000001', 'config', '{"SEKRET": true}'::jsonb, 'initiated_by_id', 'a0000000-0000-4000-8000-000000000001',
  'project_id', 'c0000000-0000-4000-8000-000000000001', 'workspace_id', 'b0000000-0000-4000-8000-000000000001'));
select pg_temp.seed('exporters', jsonb_build_object('id', gen_random_uuid(), 'name', 'CSV', 'type', 'issue_exports', 'provider', 'csv',
  'status', 'completed', 'key', 'exports/SEKRET.csv', 'url', 'https://minio/SEKRET', 'token', 'SEKRETexport',
  'initiated_by_id', 'a0000000-0000-4000-8000-000000000001', 'workspace_id', 'b0000000-0000-4000-8000-000000000001'));

-- Outbound webhooks.
select pg_temp.seed('webhooks', jsonb_build_object('id', 'e5000000-0000-4000-8000-000000000001', 'workspace_id', 'b0000000-0000-4000-8000-000000000001',
  'url', 'https://hooks.realcorp.example/plane', 'secret_key', 'SEKRETwebhook', 'is_active', true, 'issue', true));
select pg_temp.seed('project_webhooks', jsonb_build_object('id', gen_random_uuid(), 'webhook_id', 'e5000000-0000-4000-8000-000000000001',
  'project_id', 'c0000000-0000-4000-8000-000000000001', 'workspace_id', 'b0000000-0000-4000-8000-000000000001'));
select pg_temp.seed('webhook_logs', jsonb_build_object('id', gen_random_uuid(), 'workspace_id', 'b0000000-0000-4000-8000-000000000001',
  'webhook', 'e5000000-0000-4000-8000-000000000001', 'event_type', 'issue', 'request_headers', 'X-Plane-Signature: SEKRET',
  'request_body', '{"by": "alice@realcorp.example"}'));

-- The instance and its settings.
select pg_temp.seed('instances', jsonb_build_object('id', 'e6000000-0000-4000-8000-000000000001', 'instance_name', 'Nexus',
  'instance_id', 'prod-instance', 'current_version', '1.0', 'whitelist_emails', 'alice@realcorp.example',
  'is_telemetry_enabled', true, 'is_setup_done', true, 'last_checked_at', now()));
select pg_temp.seed('instance_admins', jsonb_build_object('id', gen_random_uuid(), 'user_id', 'a0000000-0000-4000-8000-000000000001',
  'instance_id', 'e6000000-0000-4000-8000-000000000001', 'role', 20, 'is_verified', true));
select pg_temp.seed('instance_configurations', jsonb_build_object('id', gen_random_uuid(), 'key', k, 'value', v, 'category', c, 'is_encrypted', e))
  from (values
    ('EMAIL_HOST', 'smtp.realcorp.example', 'SMTP', false),
    ('EMAIL_HOST_USER', 'mailer@realcorp.example', 'SMTP', false),
    ('EMAIL_HOST_PASSWORD', 'gAAAA-SEKRET-smtp', 'SMTP', true),
    ('EMAIL_PORT', '587', 'SMTP', false),
    ('EMAIL_USE_TLS', '1', 'SMTP', false),
    ('EMAIL_USE_SSL', '0', 'SMTP', false),
    ('EMAIL_FROM', 'Realcorp <noreply@realcorp.example>', 'SMTP', false),
    ('GOOGLE_CLIENT_ID', 'SEKRET-google-client', 'GOOGLE', false),
    ('GOOGLE_CLIENT_SECRET', 'gAAAA-SEKRET-google', 'GOOGLE', true),
    ('IS_GOOGLE_ENABLED', '1', 'GOOGLE', false),
    ('LLM_API_KEY', 'gAAAA-SEKRET-llm', 'AI', true),
    ('UNSPLASH_ACCESS_KEY', 'gAAAA-SEKRET-unsplash', 'UNSPLASH', true),
    ('POSTHOG_API_KEY', 'SEKRET-posthog', 'ANALYTICS', false),
    ('ENABLE_SIGNUP', '0', 'AUTHENTICATION', false)
  ) as s(k, v, c, e);

-- Invitations, queued emails, notifications.
select pg_temp.seed('workspace_member_invites', jsonb_build_object('id', gen_random_uuid(), 'workspace_id', 'b0000000-0000-4000-8000-000000000001',
  'email', 'new@realcorp.example', 'token', 'SEKRETinvite', 'role', 15));
select pg_temp.seed('project_member_invites', jsonb_build_object('id', gen_random_uuid(), 'workspace_id', 'b0000000-0000-4000-8000-000000000001',
  'project_id', 'c0000000-0000-4000-8000-000000000001', 'email', 'new@realcorp.example', 'token', 'SEKRETpinvite', 'role', 15));
select pg_temp.seed('email_notification_logs', jsonb_build_object('id', gen_random_uuid(), 'receiver_id', 'a0000000-0000-4000-8000-000000000002',
  'triggered_by_id', 'a0000000-0000-4000-8000-000000000001', 'entity_name', 'issue', 'entity', 'issue',
  'data', '{"to": "bob@realcorp.example"}'::jsonb));
select pg_temp.seed('notifications', jsonb_build_object('id', 'e7000000-0000-4000-8000-000000000001',
  'workspace_id', 'b0000000-0000-4000-8000-000000000001', 'project_id', 'c0000000-0000-4000-8000-000000000001',
  'receiver_id', 'a0000000-0000-4000-8000-000000000002', 'title', 'Alice Realcorp mentioned you', 'sender', 'in_app:realcorp'));
select pg_temp.seed('chat_pending_mention_emails', jsonb_build_object('id', gen_random_uuid(), 'notification_id', 'e7000000-0000-4000-8000-000000000001',
  'receiver_id', 'a0000000-0000-4000-8000-000000000002', 'message_id', 'c4000000-0000-4000-8000-000000000001'));
select pg_temp.seed('chat_message_exports', jsonb_build_object('id', gen_random_uuid(), 'workspace_id', 'b0000000-0000-4000-8000-000000000001',
  'workspace_slug', 'acme', 'workspace_name', 'Acme', 'requested_by_email', 'alice@realcorp.example',
  'status', 'ready', 'storage_key', 'exports/SEKRET.zip'));

-- Tables of features that are not in every deployment (automations, inbound intake),
-- in the shape their rules expect, so the guarded rules run too.
create table if not exists automation_rules (id uuid primary key, name text not null, actions jsonb not null default '[]');
create table if not exists automation_runs (id uuid primary key, definition jsonb not null default '{}');
create table if not exists inbound_channels (id uuid primary key, name text not null, is_enabled boolean not null,
  imap_host text not null, imap_username text not null, imap_password_encrypted text not null,
  webhook_token_hash text not null, mailgun_signing_key_encrypted text not null);
create table if not exists inbound_messages (id uuid primary key, created_at timestamptz not null default now(),
  sender_email text not null, sender_name text not null, subject text not null);
insert into automation_rules values ('f0000000-0000-4000-8000-000000000001', 'Notify CRM', '[
  {"type": "set_priority", "config": {"priority": "high"}},
  {"type": "webhook", "config": {"url": "https://crm.realcorp.example/hook", "secret": "SEKRETautomation"}}]');
insert into automation_runs values ('f1000000-0000-4000-8000-000000000001', '{"name": "Notify CRM", "actions": [
  {"type": "webhook", "config": {"url": "https://crm.realcorp.example/hook", "secret": "SEKRETautomation"}}]}');
insert into inbound_channels values ('f2000000-0000-4000-8000-000000000001', 'Support mailbox', true, 'imap.realcorp.example',
  'support@realcorp.example', 'gAAAA-SEKRET-imap', 'SEKRETinboundhash', 'gAAAA-SEKRET-mailgun');
insert into inbound_messages values ('f3000000-0000-4000-8000-000000000001', now(), 'customer@realcorp.example',
  'Dana Realcorp', 'Cannot sign in');

commit;
