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

set client_min_messages = warning;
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

-- Copies of names, and uploaded photos.
select pg_temp.seed('issue_activities', jsonb_build_object('id', gen_random_uuid(), 'verb', 'updated', 'field', 'assignees',
  'comment', 'added assignee ', 'new_value', 'carol.realcorp', 'new_identifier', 'a0000000-0000-4000-8000-000000000003',
  'actor_id', 'a0000000-0000-4000-8000-000000000001', 'issue_id', 'c2000000-0000-4000-8000-000000000001',
  'project_id', 'c0000000-0000-4000-8000-000000000001', 'workspace_id', 'b0000000-0000-4000-8000-000000000001'));
select pg_temp.seed('issue_activities', jsonb_build_object('id', gen_random_uuid(), 'verb', 'updated', 'field', 'assignees',
  'comment', 'removed assignee ', 'old_value', 'bob.realcorp', 'old_identifier', 'a0000000-0000-4000-8000-000000000002',
  'actor_id', 'a0000000-0000-4000-8000-000000000001', 'issue_id', 'c2000000-0000-4000-8000-000000000001',
  'project_id', 'c0000000-0000-4000-8000-000000000001', 'workspace_id', 'b0000000-0000-4000-8000-000000000001'));
select pg_temp.seed('file_assets', jsonb_build_object('id', 'a1000000-0000-4000-8000-000000000001', 'entity_type', 'USER_AVATAR',
  'asset', 'a1b2c3-realcorp-alice-photo.png', 'attributes', '{"name": "realcorp-alice-photo.png"}'::jsonb, 'is_uploaded', true));
select pg_temp.seed('file_assets', jsonb_build_object('id', 'a1000000-0000-4000-8000-000000000002', 'entity_type', 'USER_COVER',
  'asset', 'd4e5f6-realcorp-alice-cover.jpg', 'attributes', '{"name": "realcorp-alice-cover.jpg"}'::jsonb, 'is_uploaded', true));
select pg_temp.seed('file_assets', jsonb_build_object('id', 'a1000000-0000-4000-8000-000000000003', 'entity_type', 'ISSUE_ATTACHMENT',
  'asset', 'b0000000-0000-4000-8000-000000000001/screenshot.png', 'attributes', '{"name": "screenshot.png"}'::jsonb,
  'is_uploaded', true, 'workspace_id', 'b0000000-0000-4000-8000-000000000001', 'project_id', 'c0000000-0000-4000-8000-000000000001',
  'issue_id', 'c2000000-0000-4000-8000-000000000001'));
update users set avatar_asset_id = 'a1000000-0000-4000-8000-000000000001', cover_image_asset_id = 'a1000000-0000-4000-8000-000000000002'
 where id = 'a0000000-0000-4000-8000-000000000001';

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
select pg_temp.seed('coding_machines', jsonb_build_object('id', 'e8000000-0000-4000-8000-000000000001', 'workspace_id', 'b0000000-0000-4000-8000-000000000001',
  'owner_id', 'a0000000-0000-4000-8000-000000000001', 'name', 'Laptop', 'state', 'active', 'key_hash', 'SEKRETkeyhash',
  'join_code_hash', 'SEKRETjoin', 'join_code_expires_at', now() + interval '1 hour', 'hostname', 'alice-realcorp-mbp'));
update coding_machines set name = 'Alice Realcorp laptop' where id = 'e8000000-0000-4000-8000-000000000001';
select pg_temp.seed('coding_jobs', jsonb_build_object('id', gen_random_uuid(), 'action', 'implement', 'agent', 'claude', 'status', 'done',
  'issue_id', 'c2000000-0000-4000-8000-000000000001', 'project_id', 'c0000000-0000-4000-8000-000000000001',
  'workspace_id', 'b0000000-0000-4000-8000-000000000001', 'ran_on_id', 'e8000000-0000-4000-8000-000000000001',
  'ran_on_name', 'Alice Realcorp laptop'));
select pg_temp.seed('coding_audit_events', jsonb_build_object('id', gen_random_uuid(), 'workspace_id', 'b0000000-0000-4000-8000-000000000001',
  'actor_id', 'a0000000-0000-4000-8000-000000000001', 'actor_name', 'alice.realcorp', 'action', 'machine.paired', 'target_type', 'machine'));
select pg_temp.seed('coding_audit_events', jsonb_build_object('id', gen_random_uuid(), 'workspace_id', 'b0000000-0000-4000-8000-000000000001',
  'actor_id', 'a0000000-0000-4000-8000-000000000004', 'actor_name', 'Coding (bot)', 'action', 'job.started', 'target_type', 'job'));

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
    -- Fernet under PBKDF2('production-secret-key'), as Plane encrypts.
    ('EMAIL_HOST_PASSWORD', 'gAAAAABrGi16Ed27VC0drhB3UXs45v_CuGui2auluWUbK5AwUAbUdTkGyHGmO7QTWegUPdNcbLPgK7suetfO2V8kZlVFHvYDMHWAnDoau-L-CnnG_kjZJxo=', 'SMTP', true),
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

-- Tables of features that are not in every deployment yet: automations (W03, with
-- scheduled agents), inbound intake (W10) and GitHub link-back. The columns are those
-- their migrations create (foreign keys left out); where the schema already has a
-- table, its own definition is used. The rows use real ids, so they also fit then.
create table if not exists automation_rules (created_at timestamptz not null, updated_at timestamptz not null, deleted_at timestamptz, id uuid primary key, name varchar not null, description text not null, enabled boolean not null, trigger_type varchar not null, trigger_config jsonb not null, conditions jsonb not null, actions jsonb not null, run_on_automation_events boolean not null, max_runs_per_hour integer not null, next_run_at timestamptz, last_run_at timestamptz, rate_limited_count integer not null, last_rate_limited_at timestamptz, created_by_id uuid, owner_id uuid, project_id uuid, updated_by_id uuid, workspace_id uuid not null);
create table if not exists automation_runs (created_at timestamptz not null, updated_at timestamptz not null, deleted_at timestamptz, id uuid primary key, event_id varchar not null, trigger_type varchar not null, event jsonb not null, definition jsonb not null, depth smallint not null, status varchar not null, conditions_matched boolean, condition_results jsonb not null, action_results jsonb not null, error text not null, attempts smallint not null, started_at timestamptz, finished_at timestamptz, created_by_id uuid, issue_id uuid, project_id uuid, rule_id uuid not null, triggered_by_id uuid, updated_by_id uuid, workspace_id uuid not null);
create table if not exists inbound_channels (created_at timestamptz not null, updated_at timestamptz not null, deleted_at timestamptz, id uuid primary key, kind varchar not null, name varchar not null, is_enabled boolean not null, ai_triage boolean not null, auto_apply_suggestions boolean not null, match_customers boolean not null, max_messages_per_poll integer not null, max_message_bytes integer not null, sender_hourly_limit integer not null, imap_host varchar not null, imap_port integer not null, imap_security varchar not null, imap_username varchar not null, imap_password_encrypted text not null, imap_folder varchar not null, imap_processed_folder varchar not null, poll_interval_seconds integer not null, webhook_format varchar not null, webhook_token_hash varchar not null, mailgun_signing_key_encrypted text not null, form_anchor varchar, form_title varchar not null, form_description text not null, form_fields jsonb not null, form_success_message text not null, form_min_fill_seconds integer not null, form_hourly_limit_per_ip integer not null, status varchar not null, last_error text not null, last_error_at timestamptz, last_success_at timestamptz, consecutive_failures integer not null, next_poll_at timestamptz, poll_lease_until timestamptz, created_by_id uuid, project_id uuid not null, updated_by_id uuid, workspace_id uuid not null);
create table if not exists inbound_messages (created_at timestamptz not null, updated_at timestamptz not null, deleted_at timestamptz, id uuid primary key, source varchar not null, message_id varchar not null, sender_email varchar not null, sender_name varchar not null, subject varchar not null, result varchar not null, detail text not null, attempts integer not null, customer_match varchar not null, channel_id uuid, comment_id uuid, created_by_id uuid, customer_id uuid, customer_request_id uuid, intake_issue_id uuid, issue_id uuid, project_id uuid not null, updated_by_id uuid, workspace_id uuid not null);
create table if not exists coding_github_deliveries (created_at timestamptz not null, updated_at timestamptz not null, deleted_at timestamptz, id uuid primary key, delivery_id varchar not null, event varchar not null, action varchar not null, repo varchar not null, status varchar not null, result varchar not null, payload jsonb not null, processed_at timestamptz, created_by_id uuid, project_id uuid, updated_by_id uuid);
create table if not exists coding_github_handled_events (created_at timestamptz not null, updated_at timestamptz not null, deleted_at timestamptz, id uuid primary key, key varchar not null, delivery_id varchar not null, created_by_id uuid, updated_by_id uuid);

-- A webhook action as W03 stores it (type call_webhook, with its signing secret), next
-- to one that must stay as it is.
select pg_temp.seed('automation_rules', jsonb_build_object('id', 'f0000000-0000-4000-8000-000000000001', 'name', 'Notify CRM',
  'workspace_id', 'b0000000-0000-4000-8000-000000000001', 'project_id', 'c0000000-0000-4000-8000-000000000001',
  'trigger_type', 'work_item_created', 'trigger_config', '{}'::jsonb, 'conditions', '{}'::jsonb, 'enabled', true, 'actions', '[
  {"type": "set_priority", "config": {"priority": "high"}},
  {"type": "call_webhook", "config": {"url": "https://crm.realcorp.example/hook", "secret": "SEKRETautomation", "include_work_item": true}}]'::jsonb));
select pg_temp.seed('automation_rules', jsonb_build_object('id', 'f0000000-0000-4000-8000-000000000002', 'name', 'Morning triage',
  'workspace_id', 'b0000000-0000-4000-8000-000000000001', 'project_id', 'c0000000-0000-4000-8000-000000000001',
  'trigger_type', 'schedule', 'trigger_config', '{"cron": "0 8 * * 1-5", "timezone": "UTC"}'::jsonb, 'conditions', '{}'::jsonb,
  'enabled', true, 'next_run_at', now() + interval '1 hour',
  'actions', '[{"type": "add_comment", "config": {"text": "Good morning"}}]'::jsonb));
select pg_temp.seed('automation_runs', jsonb_build_object('id', 'f1000000-0000-4000-8000-000000000001',
  'rule_id', 'f0000000-0000-4000-8000-000000000001', 'workspace_id', 'b0000000-0000-4000-8000-000000000001',
  'event_id', 'e1', 'trigger_type', 'work_item_created', 'status', 'succeeded', 'event', '{}'::jsonb,
  'condition_results', '[]'::jsonb, 'action_results', '[]'::jsonb, 'definition', '{"name": "Notify CRM", "actions": [
  {"type": "call_webhook", "config": {"url": "https://crm.realcorp.example/hook", "secret": "SEKRETautomation", "include_work_item": true}}]}'::jsonb));
select pg_temp.seed('inbound_channels', jsonb_build_object('id', 'f2000000-0000-4000-8000-000000000001', 'name', 'Support mailbox',
  'kind', 'imap', 'is_enabled', true, 'imap_host', 'imap.realcorp.example', 'imap_username', 'support@realcorp.example',
  'imap_password_encrypted', 'gAAAA-SEKRET-imap', 'webhook_token_hash', 'SEKRETinboundhash', 'mailgun_signing_key_encrypted', 'gAAAA-SEKRET-mailgun',
  'last_error', 'LOGIN failed for support@realcorp.example at imap.realcorp.example', 'form_fields', '[]'::jsonb,
  'project_id', 'c0000000-0000-4000-8000-000000000001', 'workspace_id', 'b0000000-0000-4000-8000-000000000001'));
select pg_temp.seed('inbound_messages', jsonb_build_object('id', 'f3000000-0000-4000-8000-000000000001', 'created_at', now(),
  'sender_email', 'customer@realcorp.example', 'sender_name', 'Dana Realcorp', 'subject', 'Cannot sign in', 'result', 'failed',
  'detail', 'ValueError: rejected customer@realcorp.example', 'channel_id', 'f2000000-0000-4000-8000-000000000001',
  'project_id', 'c0000000-0000-4000-8000-000000000001', 'workspace_id', 'b0000000-0000-4000-8000-000000000001'));
select pg_temp.seed('coding_github_deliveries', jsonb_build_object('id', gen_random_uuid(), 'delivery_id', 'd-1', 'event', 'pull_request',
  'action', 'closed', 'repo', 'acme/site', 'status', 'processed', 'payload',
  '{"installation": {"id": 4242}, "sender": {"login": "alice-realcorp"}, "head_commit": {"author": {"email": "alice@realcorp.example"}}}'::jsonb));
select pg_temp.seed('coding_github_handled_events', jsonb_build_object('id', gen_random_uuid(), 'key', 'pr_merged:acme/site#7', 'delivery_id', 'd-1'));

commit;
