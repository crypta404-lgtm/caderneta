# Spec — `GET /transacoes?mes=AAAA-MM`

A Cláudia quer conferir o mês pelo celular.

## Entrada

| Parâmetro | Onde | Formato | Obrigatório |
|---|---|---|---|
| `mes` | URL (query) | `AAAA-MM`, anos 1900 a 2099. Ex.: `2025-05` | Sim |
| `x-api-key` | Cabeçalho | A chave da API (a mesma do `POST /lancamentos`) | Sim, quando a API tem `API_KEY` |

O usuário é sempre o **1**. Ainda não há login.

## Saída — 200

```json
{
  "mes": "2025-05",
  "usuario": 1,
  "lancamentos": [
    { "id": 7, "tipo": "saida",   "valor": 341.43, "descricao": "mercado do mes", "data": "2025-05-01" },
    { "id": 8, "tipo": "entrada", "valor": 856.74, "descricao": "salario",        "data": "2025-05-02" }
  ],
  "totais": { "entrada": 856.74, "saida": 341.43 }
}
```

- `lancamentos`: só os do usuário 1 com `data` dentro do mês (do dia 1 até o último dia),
  em ordem de data e, no empate, de `id`.
- `totais`: soma de `valor` por `tipo`. Mês sem lançamentos devolve lista vazia e totais `0`.
- `valor` é em reais, com até 2 casas. A soma é feita em centavos para não ter erro de arredondamento.

## Erros

| Situação | Status | Corpo |
|---|---|---|
| `mes` ausente, vazio, repetido ou fora do formato (`2025-5`, `2025-13`, `2025-05-01`, `abc`) | 400 | `{ "erro": "mes_invalido", "mensagem": "..." }` |
| Chave ausente ou errada | 401 | `{ "erro": "nao_autorizado" }` |
| Banco fora do ar, lento, mal configurado ou com resposta fora do formato | 500 | `{ "erro": "erro_no_banco", "mensagem": "Não foi possível consultar as transações agora. Tente de novo em instantes." }` |

Quem chamou **nunca** vê detalhe interno do banco (nome de tabela, endereço, texto do erro).
O detalhe vai só para o log do servidor, e a chave do banco nunca entra no log.

## Banco

Tabela `transacoes` no Supabase (SQL em `transacoes.sql`): `id`, `usuario_id`, `tipo`
(`entrada` ou `saida`), `valor`, `descricao`, `data`.

A API usa a chave **secreta** do Supabase. Ela vive só em variáveis de ambiente:

| Variável | Valor |
|---|---|
| `SUPABASE_URL` | `https://SEU-PROJETO.supabase.co` |
| `SUPABASE_KEY` | a chave secreta (`sb_secret_...`), nunca a publicável |
| `API_KEY` | a chave que protege esta API |

## Como conferir com o painel do Supabase

No **SQL Editor**, para `2025-05`:

```sql
select tipo, sum(valor) as total
from transacoes
where usuario_id = 1
  and data >= '2025-05-01' and data < '2025-06-01'
group by tipo;
```

Os dois totais precisam ser iguais aos de `totais` na resposta da API.

## Fora do escopo

Login por usuário (o usuário 1 é fixo), cadastro e edição de transações, paginação na resposta.
