-- ROCCODURO : base partagée (à coller dans Supabase > SQL Editor, puis « Run »)

-- Endroits partagés dans un groupe d'amis
create table if not exists places (
  id uuid primary key,
  grp text not null check (char_length(grp) between 4 and 40),
  lat double precision not null,
  lon double precision not null,
  name text not null check (char_length(name) <= 60),
  type text not null check (type in ('spot','vue','depart','pause','autre')),
  note text check (char_length(note) <= 300),
  author text check (char_length(author) <= 30),
  created_at timestamptz default now()
);
create index if not exists places_grp on places (grp);
alter table places enable row level security;
drop policy if exists "lecture" on places;
drop policy if exists "ajout" on places;
drop policy if exists "modif" on places;
drop policy if exists "suppression" on places;
create policy "lecture"     on places for select using (true);
create policy "ajout"       on places for insert with check (true);
create policy "modif"       on places for update using (true);
create policy "suppression" on places for delete using (true);

-- Signalements (barrière, interdiction…) partagés avec tous les utilisateurs
create table if not exists reports (
  id uuid primary key,
  lat double precision not null,
  lon double precision not null,
  type text not null check (type in ('barrage','interdit','autorise','impraticable','info')),
  comment text check (char_length(comment) <= 300),
  author text check (char_length(author) <= 30),
  created_at timestamptz default now()
);
alter table reports enable row level security;
drop policy if exists "lecture" on reports;
drop policy if exists "ajout" on reports;
drop policy if exists "suppression" on reports;
create policy "lecture"     on reports for select using (true);
create policy "ajout"       on reports for insert with check (true);
create policy "suppression" on reports for delete using (true);

-- Droits d'accès pour l'appli (clé publishable = rôle « anon ») : les règles ci-dessus limitent ce qu'elle peut faire
grant usage on schema public to anon;
grant select, insert, update, delete on public.places to anon;
grant select, insert, delete on public.reports to anon;
