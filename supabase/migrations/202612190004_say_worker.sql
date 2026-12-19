-- Siesie says "worker" everywhere: never "pro" or "professional". This changes only the words people read in
-- messages and alerts. Each function keeps its rules, owner, permissions and search path, because its own
-- current definition is put back with those phrases replaced. Running it twice changes nothing.

do $say_worker$
declare
  phrases constant text[] := array[
    'register as a professional.',                     'register as a worker.',
    'verified backup professional in this service',    'verified backup worker in this service',
    'cannot switch to professional accounts.',         'cannot switch to worker accounts.',
    'to verified backup pro''',                        'to verified backup worker''',
    'Log in as a customer or pro to call.',            'Log in as a customer or worker to call.',
    'Log in as a customer or professional to use',     'Log in as a customer or worker to use',
    'Customer or professional access required.',       'Customer or worker access required.',
    'already linked to another professional.',         'already linked to another worker.',
    'Professional account not found.',                 'Worker account not found.',
    'Professional account required.',                  'Worker account required.',
    'No professional found for this',                  'No worker found for this',
    '''A professional''',                              '''A worker''',
    'Choose a verified pro.',                          'Choose a verified worker.',
    'You can save up to 100 pros.',                    'You can save up to 100 workers.',
    'is being released to your pro.',                  'is being released to your worker.',
    'Wait for a pro to answer',                        'Wait for a worker to answer'
  ];
  fn record;
  said text;
begin
  for fn in
    select pg_get_functiondef(p.oid) as definition
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname in ('public', 'siesie_private') and p.prokind = 'f' and p.prosrc ~* '\m(pros?|professionals?)\M'
  loop
    said := fn.definition;
    for i in 1 .. array_length(phrases, 1) / 2 loop
      said := replace(said, phrases[2 * i - 1], phrases[2 * i]);
    end loop;
    if said <> fn.definition then execute said; end if;
  end loop;
end $say_worker$;
