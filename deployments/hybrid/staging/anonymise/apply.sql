-- Applies the rules in staging_anon_rule (rules.sql) to the current database.
-- staging-restore.sh runs rules.sql and this file in ONE transaction, so either every
-- rule applies or nothing changes. Running it again on an anonymised database changes
-- nothing further.
--
-- Before changing anything it refuses to go on when:
--   - a rule names a column that its (existing) table does not have, which means the
--     rule is stale;
--   - a column whose name looks sensitive (see sensitive_pattern) holds text, JSON or
--     bytes and no rule covers it. Cover it with a rule, or allowlist it with a 'keep'
--     rule and a reason.
--
-- With `set staging_anon.check_only = on` beforehand it only runs those checks.

do $anonymise$
declare
  -- Column names that suggest a secret or personal contact data.
  sensitive_pattern constant text := '(email|token|secret|passw|key|phone|mobile|credential|private|signing)';
  check_only constant boolean := coalesce(current_setting('staging_anon.check_only', true), '') in ('on', 'true', '1');
  r record;
  problems text;
  order_by text;
  target text;
  value_expr text;
  filter text;
  affected bigint;
  referenced boolean;
begin
  -- Stale rules: the table exists but the column does not.
  select string_agg(format('%s.%s', r2.table_name, r2.column_name), ', ' order by r2.table_name, r2.column_name)
    into problems
    from staging_anon_rule r2
   where r2.column_name is not null
     and to_regclass(format('public.%I', r2.table_name)) is not null
     and not exists (
       select 1 from information_schema.columns c
        where c.table_schema = 'public' and c.table_name = r2.table_name and c.column_name = r2.column_name
     );
  if problems is not null then
    raise exception 'Anonymisation rules name columns that do not exist: %', problems
      using hint = 'The schema changed. Update deployments/hybrid/staging/anonymise/rules.sql.';
  end if;

  -- Sensitive-looking columns that no rule covers. A 'delete' rule without a filter
  -- covers its whole table; 'set' and 'keep' rules cover their column.
  select string_agg(format('%s.%s (%s)', c.table_name, c.column_name, c.data_type), E'\n  ' order by c.table_name, c.column_name)
    into problems
    from information_schema.columns c
    join information_schema.tables t
      on t.table_schema = c.table_schema and t.table_name = c.table_name and t.table_type = 'BASE TABLE'
   where c.table_schema = 'public'
     and c.column_name ~* sensitive_pattern
     and c.data_type in ('text', 'character varying', 'character', 'json', 'jsonb', 'bytea', 'ARRAY', 'USER-DEFINED')
     and not exists (
       select 1 from staging_anon_rule r2
        where r2.table_name = c.table_name and r2.action = 'delete' and r2.where_sql is null
     )
     and not exists (
       select 1 from staging_anon_rule r2
        where r2.table_name = c.table_name and r2.column_name = c.column_name and r2.action in ('set', 'keep')
     );
  if problems is not null then
    raise exception E'These columns look sensitive and no anonymisation rule covers them:\n  %', problems
      using hint = 'Add a rule for each to deployments/hybrid/staging/anonymise/rules.sql: '
                   'delete the rows, set the column, or keep it with the reason it is safe.';
  end if;

  if check_only then
    raise notice 'Anonymisation rules cover every sensitive-looking column.';
    return;
  end if;

  for r in select * from staging_anon_rule where action <> 'keep' order by seq loop
    -- Tables that this database does not have (yet) are skipped: that is the guard for
    -- features that are not deployed everywhere.
    if to_regclass(format('public.%I', r.table_name)) is null then
      raise notice 'skip %: no such table', r.table_name;
      continue;
    end if;
    target := format('public.%I', r.table_name);
    filter := coalesce(' where ' || r.where_sql, '');

    if r.action = 'delete' then
      -- TRUNCATE is much faster on large log tables, but refuses tables that other
      -- tables reference, even when those are emptied too.
      select exists (
        select 1 from pg_constraint fk where fk.contype = 'f' and fk.confrelid = to_regclass(target)
      ) into referenced;
      if r.where_sql is null and not referenced then
        execute format('select count(*) from %s', target) into affected;
        execute format('truncate %s', target);
      else
        execute format('delete from %s', target) || filter;
        get diagnostics affected = row_count;
      end if;
      raise notice 'delete %: % rows', r.table_name, affected;
      continue;
    end if;

    -- 'set'. {n} in the value is the row's number, counting from 1 in order of
    -- creation, so the same rows get the same numbers on every run.
    if position('{n}' in r.value_sql) = 0 then
      execute format('update %s set %I = (%s)', target, r.column_name, r.value_sql) || filter;
      get diagnostics affected = row_count;
    else
      if exists (
        select 1 from information_schema.columns c
         where c.table_schema = 'public' and c.table_name = r.table_name and c.column_name = 'created_at'
      ) then
        order_by := 'created_at, id';
      else
        order_by := 'id';
      end if;
      value_expr := replace(r.value_sql, '{n}', '_anon._anon_n');
      -- First a value unique to the row, so a unique column (users.email) cannot
      -- collide with a row that has not been renumbered yet.
      execute format('update %s set %I = %L || id::text', target, r.column_name, 'staging-anon-') || filter;
      execute format(
        'update %s as _t set %I = (%s) from (select id as _anon_id, row_number() over (order by %s) as _anon_n from %s%s) as _anon where _t.id = _anon._anon_id',
        target, r.column_name, value_expr, order_by, target, filter
      );
      get diagnostics affected = row_count;
    end if;
    raise notice 'set %.%: % rows', r.table_name, r.column_name, affected;
  end loop;
end
$anonymise$;

-- Foreign keys are deferred until commit. Check them now, so a rule that orphans rows
-- fails here, with the constraint's name, while the transaction is still open.
set constraints all immediate;
