# Caderneta da Claudia

Controle financeiro pessoal. Projeto de estudo, não comercial.

| Pasta | O que é | Porta local |
|---|---|---|
| `backend/` | API em Node.js com Express (JavaScript, CommonJS) | 3000 |
| `frontend/` | App em Next.js (App Router, TypeScript) | 3001 |

Ainda não há banco de dados. A lista e o dashboard usam dados de exemplo fixos.
A tela **Novo lançamento** envia para a API, que valida e confirma, mas não salva.

## Como rodar

Em dois terminais, a partir da raiz do projeto.

Back-end:

```bash
cd backend
npm install
npm start
```

Front-end:

```bash
cd frontend
npm install
npm run dev
```

Abra http://localhost:3001. No VS Code, a tarefa **Caderneta: iniciar tudo**
sobe os dois (depois do `npm install`).

## Go Live do VS Code

O Go Live só entrega arquivos parados e não roda o Next.js. Por isso o
`index.html` da raiz é uma porta de entrada: com o app ligado, ele abre
http://localhost:3001; com o app desligado, mostra como ligar e espera.

## Publicação na Vercel

| Projeto | Pasta | Endereço |
|---|---|---|
| `financas-claudia` | `backend/` | https://financas-claudia.vercel.app |
| `caderneta-da-claudia` | `frontend/` | https://caderneta-da-claudia.vercel.app |

O envio para o GitHub **não** publica sozinho. Publique de dentro de cada pasta
com `npx vercel deploy --prod`. Na primeira vez, rode `node definir-chave.js`
na raiz para criar a `API_KEY` nos dois projetos. Sem ela, a API não sobe.

## Como o front fala com o back

O formulário usa uma Server Action: o servidor do Next chama a API.
O navegador não acessa a API diretamente, por isso não é preciso CORS
e a chave de acesso não aparece no código enviado ao navegador.

## Variáveis de ambiente

| Onde | Nome | Para que serve |
|---|---|---|
| backend | `PORT` | Troca a porta (padrão 3000) |
| backend | `API_KEY` | Exige o cabeçalho `x-api-key`. Obrigatória com `NODE_ENV=production` |
| frontend | `API_URL` | Endereço da API. Obrigatória em produção |
| frontend | `API_KEY` | A mesma chave do back-end |

No front, copie `.env.example` para `.env.local`. Nunca envie chaves para o Git.

**Atenção:** o app não tem login. A chave protege a API, mas qualquer pessoa que
abrir o front publicado consegue enviar lançamentos por ele. Coloque um login
antes de gravar dados de verdade.

## Rotas da API

- `GET /health`: devolve `{ "servico": "financas-claudia", "versao": "1.0.0" }`
- `GET /status`: devolve `nome`, `versao` e `hora` (UTC, ISO 8601)
- `POST /lancamentos`: recebe
  `{ "valor": "89,05", "descricao": "padaria", "data": "2026-11-24" }` e
  devolve 201. Erros: `campos_invalidos` (400, com a lista em `campos`),
  `json_invalido` (400), `nao_autorizado` (401), `corpo_grande_demais` (413).
  Regras: `valor` maior que zero, com **até 2 casas** e no máximo
  9.999.999.999,99 (aceita `89`, `89.05`, `89,05`; recusa `1e3`, `0x10`,
  `89.055`, `1.234,56`); `descricao` de 1 a 120 caracteres; `data` em
  `AAAA-MM-DD` de um dia que existe.
- `GET /transacoes?mes=2025-05`: lançamentos do usuário 1 no mês e os totais
  por tipo. Mês fora do formato `AAAA-MM` dá 400 (`mes_invalido`); falha do
  banco dá 500 (`erro_no_banco`) sem detalhe interno. Detalhes em
  `backend/spec-transacoes.md`.

- `POST /webhooks/tally`: recebe as respostas de um formulário do Tally e grava
  cada uma como lançamento de **saída**. Exige o cabeçalho `x-tally-secret`
  (igual a `TALLY_SECRET`); converte `"1.250,80"` em `1250.8` e `"05/05/2025"`
  em `2025-05-05`; o mesmo `submissionId` nunca vira dois lançamentos (201
  `{ "duplicado": false }`, depois 200 `{ "duplicado": true }`). Detalhes em
  `backend/spec-webhook-tally.md`.

## Banco (Supabase) e Railway

`GET /transacoes` lê a tabela `transacoes` (SQL em `backend/transacoes.sql`).
As chaves ficam **só** em variáveis de ambiente, nunca no código nem no Git:

| Variável | Valor |
|---|---|
| `SUPABASE_URL` | `https://SEU-PROJETO.supabase.co` |
| `SUPABASE_KEY` | chave **secreta** do Supabase (`sb_secret_...`) |
| `API_KEY` | chave que protege a API |
| `TALLY_SECRET` | segredo do webhook do Tally (o mesmo valor vai no cabeçalho `x-tally-secret`) |
| `NODE_ENV` | `production` |

Para publicar no Railway: New Project > Deploy from GitHub repo > `caderneta`.
No serviço, em Settings, defina **Root Directory = `backend`** e gere um domínio
em Networking. O Railway define a `PORT` sozinho. Cadastre as variáveis acima
em Variables, sem espaço nem quebra de linha sobrando e **copiando a chave
inteira** (a tela do Supabase mostra a chave mascarada com "••••" até você
revelá-la; copiar assim quebra a chamada ao banco).

Em Settings do serviço, confira **Auto Deploy ligado**: sem isso, enviar ao
GitHub não publica nada.

Para ver erros, abra os logs do deploy. Falhas do banco aparecem como, por
exemplo, `sem resposta do banco (ENOTFOUND)`, sem mostrar a chave.

Para o webhook do Tally, rode também no SQL Editor as duas linhas de
`submissao_tally` do `transacoes.sql` (coluna e índice único). O back-end exige
**Node 22 ou mais** (`@supabase/supabase-js`).

Testes do back-end (usam um Supabase falso, sem chave real): `cd backend; npm test`.

## Testar no Thunder Client

Extensão do VS Code (`rangav.vscode-thunder-client`). Ela faz as chamadas HTTP
no lugar do navegador, com cabeçalhos.

1. Clique no ícone do raio na barra lateral e em **New Request**.
2. Deixe o método em **GET** e cole a URL do back-end:
   `https://SEU-DOMINIO.up.railway.app/transacoes?mes=2025-05`
   (ou `http://localhost:3000/transacoes?mes=2025-05` com o back-end local).
3. Aba **Headers**: nome `x-api-key`, valor = a sua `API_KEY`.
4. Clique em **Send**. À direita aparecem o status, o tempo e o corpo (JSON).

| Chamada | Esperado |
|---|---|
| `GET /health` | 200 |
| `GET /transacoes?mes=2025-05` com a chave | 200, `lancamentos` e `totais` |
| o mesmo, sem o cabeçalho ou com chave errada | 401 `nao_autorizado` |
| `GET /transacoes?mes=2025-13` com a chave | 400 `mes_invalido` |
| `GET /transacoes?mes=2025-05` com o banco quebrado | 500 `erro_no_banco` |

Para o `POST /lancamentos`: método **POST**, aba **Body > JSON** com
`{ "valor": "89,05", "descricao": "padaria", "data": "2025-05-10" }` e o mesmo
cabeçalho `x-api-key`. Dica: em **Env** crie as variáveis `url` e `chave` e use
`{{url}}` e `{{chave}}` nos pedidos, para trocar entre local e publicado.
Nunca salve a chave em uma coleção que você vá enviar ao GitHub.
