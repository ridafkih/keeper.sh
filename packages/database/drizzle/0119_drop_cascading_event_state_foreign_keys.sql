DO $$
DECLARE
  stray_constraint record;
  attempt integer;
  session_lock_timeout text := current_setting('lock_timeout');
BEGIN
  FOR stray_constraint IN
    SELECT conname
    FROM pg_constraint
    WHERE conrelid = to_regclass('public.event_mappings')
      AND confrelid = to_regclass('public.event_states')
      AND contype = 'f'
      AND conkey = ARRAY[(
        SELECT attnum
        FROM pg_attribute
        WHERE attrelid = to_regclass('public.event_mappings')
          AND attname = 'eventStateId'
      )]::smallint[]
      AND conname <> 'event_mappings_eventStateId_event_states_id_fk'
  LOOP
    attempt := 0;
    LOOP
      attempt := attempt + 1;
      BEGIN
        PERFORM set_config('lock_timeout', '2s', true);
        EXECUTE format(
          'ALTER TABLE "event_mappings" DROP CONSTRAINT IF EXISTS %I',
          stray_constraint.conname
        );
        EXIT;
      EXCEPTION WHEN lock_not_available THEN
        IF attempt >= 30 THEN
          RAISE;
        END IF;
        PERFORM pg_sleep(1);
      END;
    END LOOP;
  END LOOP;
  PERFORM set_config('lock_timeout', session_lock_timeout, true);
END $$;
