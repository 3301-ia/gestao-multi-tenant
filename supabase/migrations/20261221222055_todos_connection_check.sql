-- Tabela temporaria usada apenas para validar a conexao app <-> Supabase.
-- Pode ser removida depois do teste (migration de drop separada).

create table if not exists public.todos (
  id bigint generated always as identity primary key,
  title text not null,
  created_at timestamptz not null default now()
);

alter table public.todos enable row level security;

drop policy if exists "todos_public_read" on public.todos;
create policy "todos_public_read"
  on public.todos
  for select
  to anon, authenticated
  using (true);

grant select on public.todos to anon, authenticated;

insert into public.todos (title)
select 'Conexao com Supabase OK'
where not exists (select 1 from public.todos);
