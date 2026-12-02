-- Street Art Map — Supabase Postgres & Storage Schema
-- Run this in the Supabase SQL Editor to initialize the database and storage bucket.

-- 1. Spots table
create table if not exists public.spots (
  id uuid primary key default gen_random_uuid(),
  image_url text not null,
  storage_path text,
  latitude double precision not null check (latitude >= -90 and latitude <= 90),
  longitude double precision not null check (longitude >= -180 and longitude <= 180),
  title text check (title is null or char_length(title) <= 120),
  artist text check (artist is null or char_length(artist) <= 80),
  artist_instagram text check (artist_instagram is null or char_length(artist_instagram) <= 30),
  notes text check (notes is null or char_length(notes) <= 500),
  neighborhood text check (neighborhood is null or char_length(neighborhood) <= 80),
  taken_at timestamptz,
  created_at timestamptz not null default now(),
  last_verified_at timestamptz not null default now(),
  still_there_count integer not null default 0,
  gone_count integer not null default 0,
  last_gone_at timestamptz
);

-- 2. Indexes for time-range filtering and spatial bounding lookups
create index if not exists idx_spots_created_at
  on public.spots (created_at desc);

create index if not exists idx_spots_coords
  on public.spots (latitude, longitude);

-- 3. Row Level Security on public.spots
alter table public.spots enable row level security;

-- Public read-only access; inserts are routed through /api/spots using service_role
drop policy if exists "Public can view all spots" on public.spots;
create policy "Public can view all spots"
  on public.spots
  for select
  to anon, authenticated
  using (true);

-- 4. Public Storage Bucket for street art photos
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'street-art',
  'street-art',
  true,
  5242880, -- 5 MB
  array['image/jpeg', 'image/png', 'image/webp']
)
on conflict (id) do update
set
  public = excluded.public,
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

-- Storage RLS: anyone can view photos in the street-art bucket.
-- Uploads are handled exclusively by the server API route via service_role.
drop policy if exists "Public read access for street-art images" on storage.objects;
create policy "Public read access for street-art images"
  on storage.objects
  for select
  to anon, authenticated
  using (bucket_id = 'street-art');
