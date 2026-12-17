-- 금액 맞히기 이벤트. Supabase SQL Editor에 통째로 붙여 넣고 Run (다시 실행해도 기록은 유지된다).
-- 아래 '__ADMIN_PW__'를 관리자 비밀번호로 바꾼 뒤 실행할 것. 실제 비밀번호가 든 파일은 Git에 올리지 않는다.

create table if not exists public.guess_state (
  id int primary key check (id = 1),
  pw_hash text not null,
  answer bigint
);
-- 발표 시각. 이 시각 전에는 정답이 저장돼 있어도 어디에도 나가지 않는다. 관리자 화면에서 바꾼다.
alter table public.guess_state add column if not exists reveal_at timestamptz not null default '2026-12-18 12:00+09';
create table if not exists public.guess_entries (
  token uuid primary key,          -- 기록마다 하나. 같은 이름으로 들어오면 어느 기기든 이 값을 받아 쓴다
  name text not null unique,
  amount bigint not null,
  at timestamptz not null default now()
);

-- 이름별 고유번호. 이미 있던 기록에는 적은 순서대로 번호만 붙인다.
alter table public.guess_entries add column if not exists no int unique;
update public.guess_entries e set no = o.n
  from (select token, row_number() over (order by at) + coalesce((select max(no) from public.guess_entries), 0) as n
        from public.guess_entries where no is null) o
  where e.token = o.token;

-- 테이블은 직접 못 읽고 못 쓴다. 아래 함수로만 접근.
alter table public.guess_state enable row level security;
alter table public.guess_entries enable row level security;
revoke all on public.guess_state, public.guess_entries from public, anon, authenticated;

-- 발표된 정답. 발표 시각 전이거나 정답이 없으면 null. 공개 화면·순위·마감은 모두 이 값만 본다.
create or replace function public.guess_revealed()
returns bigint language sql stable set search_path = '' as $$
  select case when now() >= s.reveal_at then s.answer end from public.guess_state s
$$;

-- 정답과의 차이·순위 (발표 전이면 둘 다 null)
create or replace function public.guess_ranked()
returns table (token uuid, name text, amount bigint, at timestamptz, diff bigint, rank bigint)
language sql stable set search_path = '' as $$
  select e.token, e.name, e.amount, e.at, abs(e.amount - s.answer),
         case when s.answer is not null then rank() over (order by abs(e.amount - s.answer)) end
  from public.guess_entries e cross join (select public.guess_revealed() as answer) s
$$;

-- 공개 화면: 모두의 이름·금액(쪽지), 내 기록, 정답 발표 후에는 당첨자. token은 내보내지 않는다.
create or replace function public.guess_view(p_token uuid default null)
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'answer', public.guess_revealed(),
    'reveal_at', s.reveal_at,
    'count', (select count(*) from public.guess_entries),
    'entries', coalesce((select jsonb_agg(jsonb_build_object('no', e.no, 'name', r.name, 'amount', r.amount, 'rank', r.rank) order by r.rank, r.at)
                         from public.guess_ranked() r join public.guess_entries e using (token)), '[]'::jsonb),
    'me', (select jsonb_build_object('no', e.no, 'name', r.name, 'amount', r.amount, 'diff', r.diff, 'rank', r.rank)
           from public.guess_ranked() r join public.guess_entries e using (token) where e.token = p_token),
    'winners', (select jsonb_agg(jsonb_build_object('name', r.name, 'amount', r.amount, 'diff', r.diff) order by r.at)
                from public.guess_ranked() r where r.rank = 1))
  from public.guess_state s
$$;

-- 이름으로 들어가기: 이미 적은 이름이면 그 기록의 token, 처음이면 null. 띄어쓰기·대소문자는 무시한다.
-- ponytail: 이름만 알면 남의 기록도 고칠 수 있다. 장난이 생기면 개인 비밀번호(PIN)를 추가할 것.
create or replace function public.guess_login(p_name text)
returns uuid language sql stable security definer set search_path = '' as $$
  select token from public.guess_entries
  where lower(regexp_replace(name, '\s', '', 'g')) = lower(regexp_replace(p_name, '\s', '', 'g'))
  order by at limit 1
$$;

create or replace function public.guess_submit(p_token uuid, p_name text, p_amount bigint)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_name text := btrim(regexp_replace(coalesce(p_name, ''), '\s+', ' ', 'g'));
  v_answer bigint;
begin
  if p_token is null then raise exception 'bad_token'; end if;
  if char_length(v_name) not between 1 and 20 then raise exception 'bad_name'; end if;
  if p_amount is null or p_amount not between 0 and 1000000000000 then raise exception 'bad_amount'; end if;
  select case when now() >= reveal_at then answer end into v_answer
    from public.guess_state for update;                            -- 한 명씩 처리: 발표와 동시에 들어온 제출 차단, 번호 중복 방지
  if v_answer is not null then raise exception 'closed'; end if;
  update public.guess_entries set name = v_name, amount = p_amount, at = now() where token = p_token;
  if not found then
    insert into public.guess_entries (token, name, amount, no)
    values (p_token, v_name, p_amount, (select coalesce(max(no), 0) + 1 from public.guess_entries));
  end if;
  return public.guess_view(p_token);
exception when unique_violation then raise exception 'dup_name';
end $$;

create or replace function public.guess_check(p_pw text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not exists (select 1 from public.guess_state
                 where pw_hash = encode(sha256(convert_to(coalesce(p_pw, ''), 'utf8')), 'hex')) then
    perform pg_sleep(1);                                           -- 비밀번호 대입 늦추기
    raise exception 'bad_password';
  end if;
end $$;

create or replace function public.guess_admin(p_pw text)
returns jsonb language plpgsql security definer set search_path = '' as $$
begin
  perform public.guess_check(p_pw);
  return (select jsonb_build_object(
    'answer', s.answer,
    'reveal_at', s.reveal_at,
    'revealed', public.guess_revealed() is not null,
    'entries', coalesce((select jsonb_agg(jsonb_build_object(
        'no', e.no, 'name', r.name, 'amount', r.amount, 'at', r.at, 'diff', r.diff, 'rank', r.rank) order by r.rank, r.at)
      from public.guess_ranked() r join public.guess_entries e using (token)), '[]'::jsonb))
    from public.guess_state s);
end $$;

-- 정답 예약: p_at이 되면 접수 마감 + 당첨자 선정. 지난 시각이면 바로 발표.
create or replace function public.guess_schedule(p_pw text, p_answer bigint, p_at timestamptz)
returns jsonb language plpgsql security definer set search_path = '' as $$
begin
  perform public.guess_check(p_pw);
  if p_answer is null or p_answer not between 0 and 1000000000000 then raise exception 'bad_amount'; end if;
  if p_at is null then raise exception 'bad_time'; end if;
  update public.guess_state set answer = p_answer, reveal_at = p_at where id = 1;
  return public.guess_admin(p_pw);
end $$;

-- 발표 시각은 두고 정답만 바꾼다. null이면 정답 취소, 다시 접수.
create or replace function public.guess_answer(p_pw text, p_answer bigint)
returns jsonb language plpgsql security definer set search_path = '' as $$
begin
  perform public.guess_check(p_pw);
  if p_answer not between 0 and 1000000000000 then raise exception 'bad_amount'; end if;
  update public.guess_state set answer = p_answer where id = 1;
  return public.guess_admin(p_pw);
end $$;

-- 참가자 한 명 삭제. 이름이 null이면 전체 초기화(정답 포함).
create or replace function public.guess_delete(p_pw text, p_name text)
returns jsonb language plpgsql security definer set search_path = '' as $$
begin
  perform public.guess_check(p_pw);
  delete from public.guess_entries where p_name is null or name = p_name;
  if p_name is null then update public.guess_state set answer = null where id = 1; end if;
  return public.guess_admin(p_pw);
end $$;

revoke execute on function public.guess_ranked(), public.guess_revealed(), public.guess_check(text) from public, anon, authenticated;
grant execute on function public.guess_view(uuid), public.guess_login(text), public.guess_submit(uuid, text, bigint),
  public.guess_admin(text), public.guess_answer(text, bigint),
  public.guess_schedule(text, bigint, timestamptz), public.guess_delete(text, text) to anon;

insert into public.guess_state (id, pw_hash)
values (1, encode(sha256(convert_to('__ADMIN_PW__', 'utf8')), 'hex'))
on conflict (id) do update set pw_hash = excluded.pw_hash;
