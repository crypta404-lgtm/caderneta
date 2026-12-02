# Spec — `POST /webhooks/tally`

Recebe, por webhook, as respostas de um formulário do Tally e grava cada uma como um lançamento de **saída**.

## Entrada

| Onde | O quê |
|---|---|
| Cabeçalho `x-tally-secret` | Igual à variável `TALLY_SECRET` do servidor. Se `TALLY_SECRET` não existir, o webhook fica aberto (sem checagem) |
| Corpo (JSON) | `{ "data": { "submissionId": "sub_7f3a9c12", "fields": { ... } } }` |

`fields` pode ser um objeto (`{ "valor": "1.250,80", ... }`) ou a lista que o Tally de fato manda
(`[{ "label": "Valor", "value": "1.250,80" }, ...]`). O nome do campo é comparado sem acento e sem
diferença entre maiúsculas e minúsculas: `Descrição` casa com `descricao`.

| Campo | Regra | Exemplo → resultado |
|---|---|---|
| `valor` | Formato brasileiro. Maior que zero, até 2 casas | `"1.250,80"` → `1250.8`; `"89,05"` → `89.05`; `"R$ 1.250"` → `1250` |
| `data` | `DD/MM/AAAA` (ou `AAAA-MM-DD`) de um dia que existe | `"05/05/2025"` → `"2025-05-05"` |
| `descricao` | 1 a 120 caracteres | `"mercado do mes"` |
| `email` | Ignorado: não é gravado nem registrado no log | |

## O que grava

Uma linha em `transacoes`: `usuario_id = 1`, `tipo = 'saida'`, `valor`, `descricao`, `data` e
`submissao_tally = submissionId`.

**Idempotência:** é um único `upsert` com `onConflict: "submissao_tally"` e `ignoreDuplicates`, apoiado no
índice único da coluna. Não há `select` antes do `insert`: dois envios simultâneos do mesmo
`submissionId` não conseguem passar os dois pela checagem, porque quem decide é o banco.

## Respostas

| Situação | Status | Corpo |
|---|---|---|
| Gravou | 201 | `{ "duplicado": false }` |
| Reenvio do mesmo `submissionId` | 200 | `{ "duplicado": true }` |
| Segredo ausente ou errado (só quando `TALLY_SECRET` existe) | 401 | `{ "erro": "nao_autorizado" }` |
| Campo fora do formato (`submissionId`, `valor`, `descricao`, `data`) | 400 | `{ "erro": "campos_invalidos", "campos": [...] }` |
| JSON quebrado / corpo maior que 50 KB | 400 / 413 | `json_invalido` / `corpo_grande_demais` |
| Banco fora do ar, lento ou recusando | 500 | `{ "erro": "erro_no_banco", "mensagem": "..." }`, sem detalhe interno |

O reenvio responde **200** (e não 201) porque nada foi criado; para o Tally, qualquer 2xx basta e ele
não tenta de novo. O 401 é conferido **antes** de ler o corpo e sem tocar no banco.

## Configuração

| Variável | Para quê |
|---|---|
| `TALLY_SECRET` | Segredo que o Tally manda no cabeçalho `x-tally-secret` |
| `SUPABASE_URL`, `SUPABASE_KEY` | As mesmas de `GET /transacoes` (chave **secreta**) |

No Tally: formulário > **Integrations** > **Webhooks** > endereço
`https://SEU-DOMINIO/webhooks/tally` e, em cabeçalhos, `x-tally-secret` com o mesmo valor de `TALLY_SECRET`.
No banco: rode as duas linhas de `submissao_tally` em `transacoes.sql`.
