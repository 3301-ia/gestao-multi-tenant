-- ============================================================================
-- 0004_branding_storage.sql
-- Identidade visual por empresa (logo vetorial, cores e vídeo de boas-vindas)
-- + bucket público no Supabase Storage com escrita restrita ao admin da empresa.
-- Rode DEPOIS de 0003_segments_modules.sql. Idempotente.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- Colunas de branding em companies
-- ---------------------------------------------------------------------------
alter table public.companies
  add column if not exists logo_url text,
  add column if not exists primary_color text not null default '#b45309',
  add column if not exists secondary_color text not null default '#1c1813',
  add column if not exists accent_color text not null default '#e08a2e',
  add column if not exists welcome_video_url text;

alter table public.companies drop constraint if exists companies_primary_color_check;
alter table public.companies
  add constraint companies_primary_color_check check (primary_color ~ '^#[0-9a-fA-F]{6}$');

alter table public.companies drop constraint if exists companies_secondary_color_check;
alter table public.companies
  add constraint companies_secondary_color_check check (secondary_color ~ '^#[0-9a-fA-F]{6}$');

alter table public.companies drop constraint if exists companies_accent_color_check;
alter table public.companies
  add constraint companies_accent_color_check check (accent_color ~ '^#[0-9a-fA-F]{6}$');

-- ---------------------------------------------------------------------------
-- Bucket público de mídia das empresas (logos SVG, vídeos de boas-vindas)
-- Estrutura de caminho: <company_id>/logo.svg, <company_id>/welcome-<ts>.mp4
-- ---------------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'company-assets',
  'company-assets',
  true,
  52428800, -- 50 MB
  array[
    'image/png',
    'image/jpeg',
    'image/webp',
    'image/svg+xml',
    'video/mp4',
    'video/webm',
    'video/quicktime'
  ]
)
on conflict (id) do update
  set public = true,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

-- Extrai o company_id do primeiro segmento do caminho, sem quebrar com caminhos inválidos
create or replace function public.company_asset_owner(p_name text)
returns uuid
language plpgsql
immutable
as $$
begin
  return split_part(p_name, '/', 1)::uuid;
exception when others then
  return null;
end;
$$;

-- Leitura pública (bucket público para carregamento rápido via CDN)
drop policy if exists "company_assets_public_read" on storage.objects;
create policy "company_assets_public_read"
  on storage.objects for select
  using (bucket_id = 'company-assets');

-- Escrita apenas para admin da empresa dona da pasta
drop policy if exists "company_assets_admin_write" on storage.objects;
create policy "company_assets_admin_write"
  on storage.objects for all to authenticated
  using (
    bucket_id = 'company-assets'
    and public.has_company_role(
      public.company_asset_owner(name),
      array['admin']::public.app_role[]
    )
  )
  with check (
    bucket_id = 'company-assets'
    and public.has_company_role(
      public.company_asset_owner(name),
      array['admin']::public.app_role[]
    )
  );

-- ---------------------------------------------------------------------------
-- RPC: salvar identidade visual (admin da empresa)
-- ---------------------------------------------------------------------------
create or replace function public.update_company_branding(
  p_company_id uuid,
  p_logo_url text,
  p_primary_color text,
  p_secondary_color text,
  p_accent_color text,
  p_welcome_video_url text
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_primary text;
  v_secondary text;
  v_accent text;
begin
  if not public.has_company_role(p_company_id, array['admin']::public.app_role[]) then
    raise exception 'Apenas administradores podem alterar a identidade visual da empresa';
  end if;

  v_primary := coalesce(nullif(trim(p_primary_color), ''), '#b45309');
  v_secondary := coalesce(nullif(trim(p_secondary_color), ''), '#1c1813');
  v_accent := coalesce(nullif(trim(p_accent_color), ''), '#e08a2e');

  if v_primary !~ '^#[0-9a-fA-F]{6}$'
     or v_secondary !~ '^#[0-9a-fA-F]{6}$'
     or v_accent !~ '^#[0-9a-fA-F]{6}$' then
    raise exception 'Cor inválida. Use o formato hexadecimal #RRGGBB';
  end if;

  update public.companies
     set logo_url = nullif(trim(p_logo_url), ''),
         primary_color = lower(v_primary),
         secondary_color = lower(v_secondary),
         accent_color = lower(v_accent),
         welcome_video_url = nullif(trim(p_welcome_video_url), '')
   where id = p_company_id;
end;
$$;

grant execute on function public.update_company_branding(uuid, text, text, text, text, text) to authenticated;
grant execute on function public.company_asset_owner(text) to authenticated;

notify pgrst, 'reload schema';
