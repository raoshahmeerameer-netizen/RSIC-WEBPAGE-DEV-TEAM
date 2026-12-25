-- Run once in Supabase before deploying the consent checkboxes.
-- It only adds: no row, column or setting is removed.

-- When each school agreed, and to which version of the policies.
-- Rows saved before this stay empty, because nobody was asked then.
alter table public.registrations
  add column if not exists consent_at timestamptz,
  add column if not exists consent_version text;

-- The dashboards list settings by category and position.
create index if not exists site_content_category_position_idx
  on public.site_content (category, position);

-- Wording. Each line only changes a value that still has the old text, so an
-- edit made in the dashboard since then is left alone.
update public.site_content set value = 'Announcements, deadlines and event news go up here first.'
  where key = 'lede.updates.1' and value like '%wired to a live backend%';
update public.site_content set value = 'The artwork so far. Photos and reels go up after the event, on Instagram first.'
  where key = 'lede.media.1' and value like 'Photographs, reels and behind-the-scenes%';
update public.site_content set value = 'Choose your battlefield. Open a realm to see its rounds, its rules, how many delegates it takes and who heads it. Study guides may vary.'
  where key = 'lede.realms.1' and value like '%language, pressure and way of thinking%';
update public.site_content set value = 'RSIC is run by students. These are the people in charge, and what each of them looks after.'
  where key = 'lede.team.1' and value like '%actual experience%';
update public.site_content set value = 'Each school fills in one form for its whole delegation.'
  where key = 'lede.register.1' and value like 'One form, one route%';
update public.site_content set value = 'Fill this in and we''ll place you in your realm. Wait for the message saying your registration has been sent, then you can close this tab. You''ll get a confirmation by email.'
  where key = 'registration.open_note' and value like '%aftewards%';
update public.site_content set value = 'Schools can register a delegation now.'
  where key like 'auto:/updates::%li:nth-of-type(1)>div:nth-of-type(1)>p:nth-of-type(1)' and value like '%realm-by-realm capacity%';
update public.site_content set value = 'PKR 3,000'
  where key = 'fee.delegation' and value = 'PKR 3000';

-- The Bonfire is off the site. Its section sat above the questions on the
-- Register page, so an edited answer below it moves up one place.
update public.site_content
  set key = replace(key, 'section:nth-of-type(7)', 'section:nth-of-type(6)')
  where key = 'auto:/register::body>main:nth-of-type(1)>section:nth-of-type(7)>div:nth-of-type(2)>div:nth-of-type(4)>p:nth-of-type(1)';
