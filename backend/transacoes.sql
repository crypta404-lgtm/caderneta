-- Tabela usada por GET /transacoes. Rode no Supabase: SQL Editor > New query > Run.
-- Se você já tem uma tabela "transacoes" da aula, não rode: confira se ela tem as
-- colunas id, usuario_id, tipo, valor, descricao e data (veja spec-transacoes.md).

create table if not exists public.transacoes (
  id          bigint generated always as identity primary key,
  usuario_id  integer       not null,
  tipo        text          not null check (tipo in ('entrada', 'saida')),
  valor       numeric(12,2) not null check (valor > 0),
  descricao   text          not null check (char_length(descricao) between 1 and 120),
  data        date          not null,
  criado_em   timestamptz   not null default now()
);

create index if not exists transacoes_usuario_data_idx on public.transacoes (usuario_id, data);

-- Envios do formulário do Tally (POST /webhooks/tally). O submissionId fica aqui, com ÍNDICE ÚNICO:
-- o próprio banco impede que o mesmo envio vire dois lançamentos (a API usa upsert com onConflict).
-- Se a tabela já existe, estas duas linhas bastam; podem ser rodadas de novo sem problema.
alter table public.transacoes add column if not exists submissao_tally text;
create unique index if not exists transacoes_submissao_tally_key on public.transacoes (submissao_tally);

-- Sem políticas e sem acesso para as chaves públicas: só a chave secreta do servidor
-- (que ignora o RLS) lê e grava. A chave publicável fica sem acesso nenhum.
alter table public.transacoes enable row level security;
revoke all on public.transacoes from anon, authenticated;

-- Tabelas criadas pelo SQL Editor nem sempre dão acesso ao papel da chave secreta (service_role).
-- Sem este GRANT, a API responde 500 e o log mostra "banco respondeu 403 42501" (permissão negada).
grant select, insert, update, delete on public.transacoes to service_role;

-- Dados de exemplo (opcional), para conferir 2025-05.
-- Esperado: entrada 856.74 e saida 341.43. Os outros dois ficam de fora (outro usuário e outro mês).
-- insert into public.transacoes (usuario_id, tipo, valor, descricao, data) values
--   (1, 'saida',   341.43, 'mercado do mes', '2025-05-01'),
--   (1, 'entrada', 856.74, 'salario',        '2025-05-02'),
--   (2, 'saida',    99.90, 'outro usuario',  '2025-05-10'),
--   (1, 'saida',    50.00, 'mes seguinte',   '2025-06-01');
