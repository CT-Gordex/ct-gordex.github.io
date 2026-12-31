-- Check-in por QR code — CT Gordex - Barão (Supabase)
-- Independente das outras tabelas. Pode ser rodado de novo sem perder dados.
-- A página pública NÃO lê nenhuma tabela: só chama as duas funções do final.
-- Dados de alunos e o código do cartaz entram direto no banco, nunca neste repositório.

create table if not exists public.checkin_config (
  id int primary key default 1 check (id = 1),
  codigo text not null            -- código que vai dentro do QR; trocar aqui invalida o cartaz antigo
);

create table if not exists public.checkin_alunos (
  id text primary key,            -- mesmo id do Gordex Studio
  nome text not null,             -- só o primeiro nome (com inicial do sobrenome se repetir)
  pin text not null check (pin ~ '^\d{4}$'),  -- 4 últimos números do celular cadastrado
  ativo boolean not null default true
);
create index if not exists checkin_alunos_pin on public.checkin_alunos (pin);

create table if not exists public.checkin_turmas (
  id text primary key,
  dia int not null check (dia between 0 and 6),   -- 0 = domingo
  inicio time not null,
  fim time not null,
  nome text not null,
  vigencia_inicio date
);

create table if not exists public.checkins (
  id bigint generated always as identity primary key,
  data date not null,
  hora time not null,
  aluno_id text,                  -- vazio quando o PIN não está no cadastro; aí valem os dois campos abaixo
  nome_informado text,
  telefone_informado text,
  turma_id text not null,         -- id da turma ou 'personal'
  criado_em timestamptz not null default now()
);
create unique index if not exists checkins_unico
  on public.checkins (data, turma_id, (coalesce(aluno_id, telefone_informado || lower(nome_informado))));

create table if not exists public.checkin_tentativas (
  origem text not null,           -- hash do endereço de rede, apagado após 1 dia
  em timestamptz not null default now()
);
create index if not exists checkin_tentativas_i on public.checkin_tentativas (origem, em);

alter table public.checkin_config     enable row level security;
alter table public.checkin_alunos     enable row level security;
alter table public.checkin_turmas     enable row level security;
alter table public.checkins           enable row level security;
alter table public.checkin_tentativas enable row level security;
revoke all on public.checkin_config, public.checkin_alunos, public.checkin_turmas,
  public.checkins, public.checkin_tentativas from anon, authenticated;

-- telefone só com DDD + número (tira +55 e símbolos)
create or replace function public.checkin_tel(p text) returns text
language sql immutable set search_path = '' as $$
  select case when length(d) in (12, 13) and left(d, 2) = '55' then substr(d, 3) else d end
  from (select regexp_replace(coalesce(p, ''), '\D', '', 'g') as d) x
$$;

-- limite de PINs desconhecidos por rede: 30 a cada 10 minutos
create or replace function public.checkin_bloqueado(p_registrar boolean) returns boolean
language plpgsql volatile security definer set search_path = '' as $$
declare o text; n int;
begin
  o := md5(coalesce(split_part(nullif(current_setting('request.headers', true), '')::json ->> 'x-forwarded-for', ',', 1), '-'));
  if p_registrar then
    delete from public.checkin_tentativas where em < now() - interval '1 day';
    insert into public.checkin_tentativas (origem) values (o);
  end if;
  select count(*) into n from public.checkin_tentativas where origem = o and em > now() - interval '10 minutes';
  return n > 30;
end $$;

-- passo 1: PIN -> primeiro nome e aulas de hoje
create or replace function public.checkin_identificar(p_codigo text, p_pin text) returns json
language plpgsql volatile security definer set search_path = '' as $$
declare
  agora timestamp := now() at time zone 'America/Sao_Paulo';
  al json; tu json;
begin
  if not exists (select 1 from public.checkin_config where codigo = p_codigo) then
    return json_build_object('erro', 'codigo');
  end if;
  if public.checkin_bloqueado(false) then return json_build_object('erro', 'limite'); end if;
  if coalesce(p_pin, '') !~ '^\d{4}$' then return json_build_object('erro', 'pin'); end if;

  select json_agg(json_build_object('id', id, 'nome', nome) order by nome)
    into al from public.checkin_alunos where pin = p_pin and ativo;
  if al is null then perform public.checkin_bloqueado(true); end if;

  select json_agg(json_build_object('id', id, 'nome', nome,
           'inicio', to_char(inicio, 'HH24:MI'), 'fim', to_char(fim, 'HH24:MI'),
           'agora', agora::time >= inicio - least(interval '45 minutes', inicio - time '00:00') and agora::time <= fim)
           order by inicio, nome)
    into tu from public.checkin_turmas
   where dia = extract(dow from agora) and (vigencia_inicio is null or vigencia_inicio <= agora::date);

  return json_build_object('alunos', coalesce(al, '[]'::json), 'turmas', coalesce(tu, '[]'::json));
end $$;

-- passo 2: grava a presença
create or replace function public.checkin_confirmar(
  p_codigo text, p_turma text, p_pin text default null, p_aluno text default null,
  p_nome text default null, p_telefone text default null
) returns json
language plpgsql volatile security definer set search_path = '' as $$
declare
  agora timestamp := now() at time zone 'America/Sao_Paulo';
  t text := public.checkin_tel(p_telefone);
  nm text := nullif(left(trim(coalesce(p_nome, '')), 80), '');
  n int;
begin
  if not exists (select 1 from public.checkin_config where codigo = p_codigo) then
    return json_build_object('erro', 'codigo');
  end if;
  if public.checkin_bloqueado(false) then return json_build_object('erro', 'limite'); end if;
  if p_turma is distinct from 'personal' and not exists (
    select 1 from public.checkin_turmas where id = p_turma and dia = extract(dow from agora)
      and (vigencia_inicio is null or vigencia_inicio <= agora::date)
  ) then return json_build_object('erro', 'turma'); end if;

  if p_aluno is not null then
    if not exists (select 1 from public.checkin_alunos where id = p_aluno and pin = p_pin and ativo) then
      return json_build_object('erro', 'aluno');
    end if;
    nm := null; t := null;
  else
    if nm is null then return json_build_object('erro', 'nome'); end if;
    if length(t) not in (10, 11) then return json_build_object('erro', 'telefone'); end if;
    perform public.checkin_bloqueado(true);
  end if;

  insert into public.checkins (data, hora, aluno_id, nome_informado, telefone_informado, turma_id)
  values (agora::date, date_trunc('minute', agora)::time, p_aluno, nm, t, p_turma)
  on conflict do nothing;
  get diagnostics n = row_count;
  return json_build_object('ok', true, 'repetido', n = 0, 'hora', to_char(agora, 'HH24:MI'));
end $$;

revoke all on function public.checkin_tel(text), public.checkin_bloqueado(boolean) from public, anon, authenticated;
revoke all on function public.checkin_identificar(text, text) from public;
revoke all on function public.checkin_confirmar(text, text, text, text, text, text) from public;
grant execute on function public.checkin_identificar(text, text) to anon, authenticated;
grant execute on function public.checkin_confirmar(text, text, text, text, text, text) to anon, authenticated;
