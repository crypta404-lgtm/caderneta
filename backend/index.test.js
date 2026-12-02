// Roda com:  npm test
// Sobe a API de verdade (node index.js) e um "Supabase falso" local. Nenhuma chave real é usada.

const { test, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");

const CHAVE_DA_API = "chave-da-api-so-de-teste";
const CHAVE_DO_BANCO = "chave-do-banco-so-de-teste";
const SEGREDO_INTERNO = "tabela_secreta host=db.interno.exemplo";
const SEGREDO_TALLY = "segredo-do-tally-so-de-teste";

const BASE = [
  { id: 1, usuario_id: 1, tipo: "saida", valor: 341.43, descricao: "mercado do mes", data: "2025-05-01" },
  { id: 2, usuario_id: 1, tipo: "entrada", valor: 856.74, descricao: "salario", data: "2025-05-02" },
  { id: 3, usuario_id: 2, tipo: "saida", valor: 99.9, descricao: "outro usuario", data: "2025-05-10" },
  { id: 4, usuario_id: 1, tipo: "saida", valor: 50, descricao: "mes seguinte", data: "2025-06-01" },
  { id: 5, usuario_id: 1, tipo: "saida", valor: 20, descricao: "mes anterior", data: "2025-04-30" },
];

// ---------- banco falso (imita o PostgREST do Supabase) ----------

let modo = "normal";
let linhas = [];
let pedidos = [];
let banco;
let portaDoBanco;

function criarBancoFalso() {
  return http.createServer((req, res) => {
    const url = new URL(req.url, "http://banco.falso");
    const pedido = { metodo: req.method, chave: req.headers.apikey, consulta: url.search, prefer: req.headers.prefer };
    pedidos.push(pedido);

    const json = (status, corpo) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(typeof corpo === "string" ? corpo : JSON.stringify(corpo));
    };

    if (modo === "derruba") return req.socket.destroy();
    if (modo === "lento") return; // nunca responde
    if (modo === "erro") return json(500, { code: "XX000", message: SEGREDO_INTERNO });
    if (modo === "lixo") return json(200, "isto nao e json");
    if (modo === "formato") return json(200, { nao: "e uma lista" });
    if (modo === "linha-ruim") return json(200, [{ id: 1, tipo: "outro", valor: "x", descricao: 1, data: null }]);
    // A chave publicável é do papel "anon", que não tem acesso à tabela: o Postgres nega com 42501.
    if (String(req.headers.apikey).startsWith("sb_publishable_")) {
      return json(403, { code: "42501", message: SEGREDO_INTERNO });
    }
    if (req.headers.apikey !== CHAVE_DO_BANCO) return json(401, { message: "Invalid API key" });

    if (req.method === "POST") {
      // Imita o upsert do PostgREST: o índice único em submissao_tally é decidido pelo banco, de uma vez só.
      let texto = "";
      req.on("data", (parte) => (texto += parte));
      req.on("end", () => {
        const novo = JSON.parse(texto);
        pedido.corpo = novo;

        const ignorar =
          String(req.headers.prefer).includes("resolution=ignore-duplicates") &&
          url.searchParams.get("on_conflict") === "submissao_tally";
        const jaExiste = linhas.some((l) => l.submissao_tally && l.submissao_tally === novo.submissao_tally);

        if (jaExiste) return ignorar ? json(201, []) : json(409, { code: "23505", message: SEGREDO_INTERNO });

        const id = Math.max(0, ...linhas.map((l) => l.id)) + 1;
        linhas.push({ id, ...novo });
        json(201, [{ id }]);
      });
      return;
    }

    const usuario = url.searchParams.get("usuario_id");
    const [gte, lt] = url.searchParams.getAll("data").map((filtro) => filtro.split(".")[1]);
    const limite = Number(url.searchParams.get("limit"));
    const deslocamento = Number(url.searchParams.get("offset"));

    const resultado = linhas
      .filter((l) => `eq.${l.usuario_id}` === usuario && l.data >= gte && l.data < lt)
      .sort((a, b) => (a.data === b.data ? a.id - b.id : a.data < b.data ? -1 : 1))
      .slice(deslocamento, deslocamento + limite)
      .map(({ id, tipo, valor, descricao, data }) => ({ id, tipo, valor, descricao, data }));

    json(200, resultado);
  });
}

// ---------- a API de verdade ----------

function portaLivre() {
  return new Promise((resolve) => {
    const servidor = http.createServer().listen(0, "127.0.0.1", () => {
      const { port } = servidor.address();
      servidor.close(() => resolve(port));
    });
  });
}

async function subirApi(ambiente) {
  const porta = await portaLivre();
  const env = { ...process.env };
  for (const nome of ["API_KEY", "SUPABASE_URL", "SUPABASE_KEY", "NODE_ENV"]) delete env[nome];

  const filho = spawn(process.execPath, [path.join(__dirname, "index.js")], {
    env: { ...env, PORT: String(porta), ...ambiente },
    stdio: ["ignore", "pipe", "pipe"],
  });

  const api = { url: `http://127.0.0.1:${porta}`, log: "", parar: () => filho.kill() };
  filho.stdout.on("data", (parte) => (api.log += parte));
  filho.stderr.on("data", (parte) => (api.log += parte));

  for (let tentativa = 0; tentativa < 150; tentativa++) {
    try {
      await fetch(`${api.url}/health`);
      return api;
    } catch {
      await new Promise((r) => setTimeout(r, 100));
    }
  }
  filho.kill();
  throw new Error(`a API não subiu:\n${api.log}`);
}

let api;
let semBanco;

before(async () => {
  banco = criarBancoFalso();
  await new Promise((r) => banco.listen(0, "127.0.0.1", r));
  portaDoBanco = banco.address().port;

  api = await subirApi({
    API_KEY: CHAVE_DA_API,
    TALLY_SECRET: SEGREDO_TALLY,
    SUPABASE_URL: `http://127.0.0.1:${portaDoBanco}`,
    SUPABASE_KEY: CHAVE_DO_BANCO,
  });
  semBanco = await subirApi({ API_KEY: CHAVE_DA_API, TALLY_SECRET: SEGREDO_TALLY });
});

after(() => {
  api?.parar();
  semBanco?.parar();
  banco?.closeAllConnections();
  banco?.close();
});

beforeEach(() => {
  modo = "normal";
  linhas = [...BASE];
  pedidos = [];
});

async function consultar(consulta, cabecalhos = { "x-api-key": CHAVE_DA_API }, servidor = api) {
  const resposta = await fetch(`${servidor.url}/transacoes${consulta}`, { headers: cabecalhos });
  return { status: resposta.status, cabecalhos: resposta.headers, corpo: await resposta.json() };
}

function linhasDe(ano, mes, quantidade, tipo = "entrada", valor = 1) {
  const data = `${ano}-${mes}-15`;
  return Array.from({ length: quantidade }, (_, i) => ({
    id: 1000 + i, usuario_id: 1, tipo, valor, descricao: `lancamento ${i}`, data,
  }));
}

// ---------- casos ----------

test("mês válido: só o usuário 1, só o mês, em ordem, com totais por tipo", async () => {
  const { status, cabecalhos, corpo } = await consultar("?mes=2025-05");

  assert.equal(status, 200);
  assert.equal(cabecalhos.get("cache-control"), "no-store");
  assert.equal(corpo.mes, "2025-05");
  assert.equal(corpo.usuario, 1);
  assert.deepEqual(corpo.lancamentos.map((l) => l.id), [1, 2]);
  assert.deepEqual(corpo.totais, { entrada: 856.74, saida: 341.43 });
  assert.deepEqual(Object.keys(corpo.lancamentos[0]).sort(), ["data", "descricao", "id", "tipo", "valor"]);
  assert.equal(pedidos[0].chave, CHAVE_DO_BANCO);
});

test("virada de ano: dezembro inclui o dia 31 e deixa de fora 1º de janeiro", async () => {
  linhas = [
    { id: 1, usuario_id: 1, tipo: "saida", valor: 10, descricao: "ultimo dia", data: "2025-12-31" },
    { id: 2, usuario_id: 1, tipo: "saida", valor: 20, descricao: "ano novo", data: "2026-01-01" },
  ];
  const { corpo } = await consultar("?mes=2025-12");
  assert.deepEqual(corpo.lancamentos.map((l) => l.id), [1]);
});

test("a soma não acumula erro de ponto flutuante (1,15 + 2,30)", async () => {
  // No JavaScript, 1.15 + 2.3 dá 3.4499999999999997. Somando em centavos dá 3.45.
  linhas = [
    { id: 1, usuario_id: 1, tipo: "entrada", valor: 1.15, descricao: "a", data: "2025-07-01" },
    { id: 2, usuario_id: 1, tipo: "entrada", valor: 2.3, descricao: "b", data: "2025-07-02" },
  ];
  const { corpo } = await consultar("?mes=2025-07");
  assert.equal(corpo.totais.entrada, 3.45);
});

test("mês sem lançamentos: 200 com lista vazia e totais zero", async () => {
  const { status, corpo } = await consultar("?mes=2024-01");
  assert.equal(status, 200);
  assert.deepEqual(corpo.lancamentos, []);
  assert.deepEqual(corpo.totais, { entrada: 0, saida: 0 });
});

test("mês inválido responde 400 e nem chega ao banco", async () => {
  const invalidos = [
    "", "?mes=", "?mes=2025-5", "?mes=2025-13", "?mes=2025-00", "?mes=abc", "?mes=2025-05-01",
    "?mes=0000-01", "?mes=2100-01", "?mes=%202025-05", "?mes=2025-05%20", "?mes=2025-05&mes=2025-06",
    "?mes[x]=1", "?mes=2025/05",
  ];

  for (const consulta of invalidos) {
    const { status, corpo } = await consultar(consulta);
    assert.equal(status, 400, `esperava 400 para "${consulta}"`);
    assert.equal(corpo.erro, "mes_invalido", `esperava mes_invalido para "${consulta}"`);
  }
  assert.equal(pedidos.length, 0);
});

test("sem chave ou com chave errada: 401, sem consultar o banco", async () => {
  assert.equal((await consultar("?mes=2025-05", {})).status, 401);
  assert.equal((await consultar("?mes=2025-05", { "x-api-key": "errada" })).status, 401);
  assert.equal((await consultar("?mes=abc", {})).status, 401);
  assert.equal(pedidos.length, 0);
});

test("erro do banco vira 500 com mensagem própria, sem vazar detalhe nem chave", async () => {
  modo = "erro";
  const { status, corpo } = await consultar("?mes=2025-05");

  assert.equal(status, 500);
  assert.equal(corpo.erro, "erro_no_banco");
  assert.match(corpo.mensagem, /Não foi possível consultar/);

  const texto = JSON.stringify(corpo);
  for (const proibido of [SEGREDO_INTERNO, "XX000", CHAVE_DO_BANCO, "127.0.0.1", String(portaDoBanco)]) {
    assert.ok(!texto.includes(proibido), `a resposta vazou "${proibido}"`);
  }

  // O log do servidor tem o status e o código, mas nem o texto interno nem a chave.
  assert.ok(api.log.includes("500"));
  assert.ok(!api.log.includes(SEGREDO_INTERNO));
  assert.ok(!api.log.includes(CHAVE_DO_BANCO));
});

test("banco fora do ar, resposta quebrada ou linha fora do formato: sempre 500 próprio", async () => {
  for (const defeito of ["derruba", "lixo", "formato", "linha-ruim"]) {
    modo = defeito;
    const { status, corpo } = await consultar("?mes=2025-05");
    assert.equal(status, 500, `defeito "${defeito}"`);
    assert.equal(corpo.erro, "erro_no_banco", `defeito "${defeito}"`);
  }
});

test("banco que não responde: 500 depois do tempo limite, sem ficar pendurado", { timeout: 20000 }, async () => {
  modo = "lento";
  const inicio = Date.now();
  const { status, corpo } = await consultar("?mes=2025-05");

  assert.equal(status, 500);
  assert.equal(corpo.erro, "erro_no_banco");
  assert.ok(Date.now() - inicio < 12000);
});

test("mais de 1000 lançamentos no mês: lê todas as páginas, sem cortar", async () => {
  linhas = linhasDe("2025", "08", 2500, "entrada", 2);
  const { status, corpo } = await consultar("?mes=2025-08");

  assert.equal(status, 200);
  assert.equal(corpo.lancamentos.length, 2500);
  assert.equal(corpo.totais.entrada, 5000);
  assert.equal(pedidos.length, 3);
});

test("passou do limite de leitura: falha em vez de devolver um mês cortado", async () => {
  linhas = linhasDe("2025", "09", 10050);
  const { status, corpo } = await consultar("?mes=2025-09");

  assert.equal(status, 500);
  assert.equal(corpo.erro, "erro_no_banco");
});

test("sem SUPABASE_URL/SUPABASE_KEY: mês válido dá 500 próprio, mês inválido continua 400", async () => {
  const valido = await consultar("?mes=2025-05", { "x-api-key": CHAVE_DA_API }, semBanco);
  assert.equal(valido.status, 500);
  assert.equal(valido.corpo.erro, "erro_no_banco");

  const invalido = await consultar("?mes=abc", { "x-api-key": CHAVE_DA_API }, semBanco);
  assert.equal(invalido.status, 400);
});

test("chaves coladas com espaço ou quebra de linha no fim funcionam", async () => {
  const colado = await subirApi({
    API_KEY: `${CHAVE_DA_API} `,
    SUPABASE_URL: ` http://127.0.0.1:${portaDoBanco}/ `,
    SUPABASE_KEY: `${CHAVE_DO_BANCO}\n`,
  });

  try {
    const { status, corpo } = await consultar("?mes=2025-05", { "x-api-key": CHAVE_DA_API }, colado);
    assert.equal(status, 200);
    assert.deepEqual(corpo.lancamentos.map((l) => l.id), [1, 2]);
  } finally {
    colado.parar();
  }
});

test("chave copiada mascarada: avisa ao subir, explica no log e não vaza a chave", async () => {
  const mascarada = "sb_secret_UIGT9••••";
  const api2 = await subirApi({
    API_KEY: CHAVE_DA_API,
    SUPABASE_URL: `http://127.0.0.1:${portaDoBanco}`,
    SUPABASE_KEY: mascarada,
  });

  try {
    const { status, corpo } = await consultar("?mes=2025-05", { "x-api-key": CHAVE_DA_API }, api2);
    assert.equal(status, 500);
    assert.equal(corpo.erro, "erro_no_banco");
    assert.match(api2.log, /SUPABASE_KEY tem caractere fora do padrão/);
    assert.match(api2.log, /SUPABASE_KEY com caractere invalido/);
    assert.ok(!api2.log.includes("UIGT9"));
  } finally {
    api2.parar();
  }
});

test("banco inalcançável: o log diz o motivo, sem vazar a chave", async () => {
  const chave = "chave-do-banco-so-de-teste-2";
  const portaFechada = await portaLivre(); // a porta 1 não serve: o fetch bloqueia ("bad port")
  const fora = await subirApi({
    API_KEY: CHAVE_DA_API,
    SUPABASE_URL: `http://127.0.0.1:${portaFechada}`,
    SUPABASE_KEY: chave,
  });

  try {
    const { status, corpo } = await consultar("?mes=2025-05", { "x-api-key": CHAVE_DA_API }, fora);
    assert.equal(status, 500);
    assert.equal(corpo.erro, "erro_no_banco");
    assert.match(fora.log, /sem resposta do banco \(ECONNREFUSED\)/);
    assert.ok(!fora.log.includes(chave));
  } finally {
    fora.parar();
  }
});

// ---------- tipo da chave do banco ----------

function jwtDeTeste(role) {
  const parte = (objeto) => Buffer.from(JSON.stringify(objeto)).toString("base64url");
  return `${parte({ alg: "HS256" })}.${parte({ role })}.assinatura-falsa`;
}

test("chave publicável: avisa ao subir e o 403 do banco vira dica no log, sem vazar a chave", async () => {
  const publicavel = ["sb_", "publishable_ChaveSoDeTeste123"].join(""); // falsa, só para o teste
  const api3 = await subirApi({
    API_KEY: CHAVE_DA_API,
    SUPABASE_URL: `http://127.0.0.1:${portaDoBanco}`,
    SUPABASE_KEY: publicavel,
  });

  try {
    const { status, corpo } = await consultar("?mes=2025-05", { "x-api-key": CHAVE_DA_API }, api3);
    assert.equal(status, 500);
    assert.equal(corpo.erro, "erro_no_banco");
    assert.match(api3.log, /SUPABASE_KEY: chave publicavel/);
    assert.match(api3.log, /é a chave PUBLICÁVEL/);
    assert.match(api3.log, /banco respondeu 403 42501 \(permissão negada: a SUPABASE_KEY precisa ser a chave SECRETA/);
    assert.ok(!api3.log.includes("ChaveSoDeTeste123"));
    assert.ok(!api3.log.includes(SEGREDO_INTERNO));
    assert.ok(!JSON.stringify(corpo).includes(SEGREDO_INTERNO));
  } finally {
    api3.parar();
  }
});

test("tipo da chave: secreta não gera aviso; JWT antigo é reconhecido pelo papel", async () => {
  const casos = [
    [["sb_", "secret_ChaveSoDeTeste123"].join(""), "secreta", false], // falsa, só para o teste
    [jwtDeTeste("service_role"), "secreta", false],
    [jwtDeTeste("anon"), "publicavel", true],
    ["qualquer-coisa-sem-formato", "desconhecida", false],
  ];

  for (const [chave, tipo, avisa] of casos) {
    const servidor = await subirApi({
      API_KEY: CHAVE_DA_API,
      SUPABASE_URL: `http://127.0.0.1:${portaDoBanco}`,
      SUPABASE_KEY: chave,
    });
    try {
      assert.match(servidor.log, new RegExp(`SUPABASE_KEY: chave ${tipo}\\.`), tipo);
      assert.equal(servidor.log.includes("é a chave PUBLICÁVEL"), avisa, tipo);
      assert.ok(!servidor.log.includes(chave), "o log não pode trazer a chave");
    } finally {
      servidor.parar();
    }
  }
});

// ---------- POST /lancamentos ----------

async function postar(corpo, cabecalhos = {}, servidor = api) {
  const resposta = await fetch(`${servidor.url}/lancamentos`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-api-key": CHAVE_DA_API, ...cabecalhos },
    body: typeof corpo === "string" ? corpo : JSON.stringify(corpo),
  });
  return { status: resposta.status, corpo: await resposta.json() };
}

const valido = { valor: "89,05", descricao: "padaria", data: "2025-05-10" };

test("POST: aceita valor em número ou texto, com ponto ou vírgula, até 2 casas", async () => {
  const aceitos = [
    ["89.05", 89.05], ["89,05", 89.05], [89.05, 89.05], ["89", 89], [1, 1], ["0,5", 0.5],
    ["0.01", 0.01], [" 12,30 ", 12.3], ["0.57", 0.57], [9999999999.99, 9999999999.99],
  ];

  for (const [entrada, esperado] of aceitos) {
    const { status, corpo } = await postar({ ...valido, valor: entrada });
    assert.equal(status, 201, `valor ${JSON.stringify(entrada)}`);
    assert.equal(corpo.valor, esperado, `valor ${JSON.stringify(entrada)}`);
  }
});

test("POST: recusa valor que não é dinheiro (zero, negativo, 1e3, 0x10, 3 casas, gigante)", async () => {
  const recusados = [
    0, -1, "0", "0,00", "-5", "abc", "", " ", "1e3", "0x10", ".5", "5.", "1.234,56", "1,234", "89.055",
    89.055, true, null, [5], { a: 1 }, 1e21, "99999999999", 10000000000, "Infinity",
  ];

  for (const entrada of recusados) {
    const { status, corpo } = await postar({ ...valido, valor: entrada });
    assert.equal(status, 400, `valor ${JSON.stringify(entrada)}`);
    assert.deepEqual(corpo.campos, ["valor"], `valor ${JSON.stringify(entrada)}`);
  }
});

test("POST: descrição sem espaços nas pontas, de 1 a 120 caracteres", async () => {
  const ok = await postar({ ...valido, descricao: "  padaria  " });
  assert.equal(ok.corpo.descricao, "padaria");
  assert.equal((await postar({ ...valido, descricao: "a".repeat(120) })).status, 201);

  for (const descricao of ["", "   ", "a".repeat(121), 5, null, ["x"]]) {
    const { status, corpo } = await postar({ ...valido, descricao });
    assert.equal(status, 400);
    assert.deepEqual(corpo.campos, ["descricao"]);
  }
});

test("POST: data tem que ser AAAA-MM-DD de um dia que existe", async () => {
  for (const data of ["2025-02-28", "2024-02-29", "2025-12-31"]) {
    assert.equal((await postar({ ...valido, data })).status, 201, data);
  }
  for (const data of ["2025-02-30", "2025-02-29", "2025-13-01", "25-01-01", "2025-1-1", 20250101, null, ""]) {
    const { status, corpo } = await postar({ ...valido, data });
    assert.equal(status, 400, String(data));
    assert.deepEqual(corpo.campos, ["data"], String(data));
  }
});

test("POST: lista todos os campos errados de uma vez, na mesma ordem", async () => {
  const { status, corpo } = await postar({});
  assert.equal(status, 400);
  assert.equal(corpo.erro, "campos_invalidos");
  assert.deepEqual(corpo.campos, ["valor", "descricao", "data"]);
});

test("POST: JSON quebrado, corpo grande, sem corpo e sem chave", async () => {
  const quebrado = await postar("{quebrado");
  assert.equal(quebrado.status, 400);
  assert.equal(quebrado.corpo.erro, "json_invalido");

  const grande = await postar({ ...valido, descricao: "a".repeat(20000) });
  assert.equal(grande.status, 413);
  assert.equal(grande.corpo.erro, "corpo_grande_demais");

  const semCorpo = await fetch(`${api.url}/lancamentos`, { method: "POST", headers: { "x-api-key": CHAVE_DA_API } });
  assert.equal(semCorpo.status, 400);
  assert.deepEqual((await semCorpo.json()).campos, ["valor", "descricao", "data"]);

  assert.equal((await postar(valido, { "x-api-key": "errada" })).status, 401);
  assert.equal((await postar("{quebrado", { "x-api-key": "errada" })).status, 401); // a chave vem antes do corpo
});

// ---------- rotas simples e cabeçalhos ----------

test("/health, /status, 404 em JSON e cabeçalhos de segurança", async () => {
  const saude = await fetch(`${api.url}/health`);
  assert.deepEqual(await saude.json(), { servico: "financas-claudia", versao: "1.0.0" });
  assert.equal(saude.headers.get("x-content-type-options"), "nosniff");
  assert.equal(saude.headers.get("x-powered-by"), null);

  const status = await (await fetch(`${api.url}/status`)).json();
  assert.equal(status.nome, "financas-claudia");
  assert.equal(status.hora, new Date(status.hora).toISOString()); // ISO 8601, em UTC
  assert.ok(Math.abs(Date.now() - new Date(status.hora)) < 5000);

  const naoExiste = await fetch(`${api.url}/nao-existe`);
  assert.equal(naoExiste.status, 404);
  assert.deepEqual(await naoExiste.json(), { erro: "rota_nao_encontrada" });
});

test("SIGTERM: o servidor termina sozinho com código 0, sem travar", { timeout: 15000 }, async () => {
  // O Windows não manda SIGTERM de verdade: um arquivo carregado antes dispara o sinal dentro do processo.
  const gatilho = path.join(os.tmpdir(), `gatilho-sigterm-${process.pid}.js`);
  fs.writeFileSync(gatilho, "setTimeout(() => process.emit('SIGTERM'), 1500);");

  const env = { ...process.env, PORT: String(await portaLivre()) };
  for (const nome of ["API_KEY", "SUPABASE_URL", "SUPABASE_KEY", "NODE_ENV"]) delete env[nome];

  const filho = spawn(process.execPath, ["--require", gatilho, path.join(__dirname, "index.js")], {
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let log = "";
  filho.stdout.on("data", (parte) => (log += parte));

  try {
    const codigo = await new Promise((resolve) => {
      filho.on("exit", resolve);
      setTimeout(() => resolve("travou"), 10000);
    });
    assert.equal(codigo, 0);
    assert.match(log, /SIGTERM recebido/);
  } finally {
    filho.kill();
    fs.rmSync(gatilho, { force: true });
  }
});

// ---------- POST /webhooks/tally ----------

async function enviarTally(corpo, cabecalhos = { "x-tally-secret": SEGREDO_TALLY }, servidor = api) {
  const resposta = await fetch(`${servidor.url}/webhooks/tally`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...cabecalhos },
    body: typeof corpo === "string" ? corpo : JSON.stringify(corpo),
  });
  return { status: resposta.status, corpo: await resposta.json() };
}

let contadorDeEnvios = 0;
// O envio do pedido: submissionId e os campos do formulário. Cada chamada usa um submissionId novo,
// a não ser que o teste passe um.
function envioTally(campos = {}, submissionId = `sub_teste_${++contadorDeEnvios}`) {
  return {
    data: {
      submissionId,
      fields: { email: "claudia@exemplo.com.br", valor: "1.250,80", data: "05/05/2025", descricao: "mercado do mes", ...campos },
    },
  };
}

test("Tally: sem o segredo certo é 401, antes de ler o corpo e sem tocar no banco", async () => {
  const cabecalhosErrados = [
    {},
    { "x-tally-secret": "" },
    { "x-tally-secret": "x".repeat(SEGREDO_TALLY.length) }, // mesmo tamanho, outro conteúdo
    { "x-tally-secret": `${SEGREDO_TALLY}a` },
    { "x-tally-secret": SEGREDO_TALLY.slice(0, -1) },
    { "x-api-key": CHAVE_DA_API }, // a chave da API não vale para o webhook
  ];

  for (const cabecalhos of cabecalhosErrados) {
    const { status, corpo } = await enviarTally(envioTally(), cabecalhos);
    assert.equal(status, 401, JSON.stringify(cabecalhos));
    assert.deepEqual(corpo, { erro: "nao_autorizado" });
  }
  assert.equal((await enviarTally("{quebrado", {})).status, 401); // o segredo vem antes do JSON
  assert.equal(pedidos.length, 0);
});

test("Tally: sem TALLY_SECRET configurado, o webhook fica aberto (e avisa no log)", async () => {
  const semSegredo = await subirApi({
    API_KEY: CHAVE_DA_API,
    SUPABASE_URL: `http://127.0.0.1:${portaDoBanco}`,
    SUPABASE_KEY: CHAVE_DO_BANCO,
  });

  try {
    for (const cabecalhos of [{ "x-tally-secret": "qualquer" }, {}]) {
      const { status, corpo } = await enviarTally(envioTally(), cabecalhos, semSegredo);
      assert.deepEqual([status, corpo], [201, { duplicado: false }]);
    }
    assert.match(semSegredo.log, /TALLY_SECRET não definido.*ABERTO/);
  } finally {
    semSegredo.parar();
  }
});

test("Tally: o envio do pedido vira um lançamento de saída, com valor e data convertidos", async () => {
  const { status, corpo } = await enviarTally(envioTally({}, "sub_7f3a9c12"));

  assert.equal(status, 201);
  assert.deepEqual(corpo, { duplicado: false });
  assert.equal(pedidos.length, 1);

  const [pedido] = pedidos;
  assert.equal(pedido.metodo, "POST");
  assert.match(pedido.consulta, /on_conflict=submissao_tally/);
  assert.match(pedido.prefer, /resolution=ignore-duplicates/);
  // O e-mail não é gravado: a tabela não tem essa coluna.
  assert.deepEqual(pedido.corpo, {
    usuario_id: 1,
    tipo: "saida",
    valor: 1250.8,
    descricao: "mercado do mes",
    data: "2025-05-05",
    submissao_tally: "sub_7f3a9c12",
  });
  assert.ok(!api.log.includes("claudia@exemplo"), "o e-mail não pode ir para o log");
});

test("Tally: o mesmo submissionId nunca vira dois lançamentos, e nunca há select antes do insert", async () => {
  const envio = envioTally({}, "sub_reenvio");

  const primeiro = await enviarTally(envio);
  const segundo = await enviarTally(envio);
  const terceiro = await enviarTally(envio);

  assert.deepEqual([primeiro.status, primeiro.corpo], [201, { duplicado: false }]);
  assert.deepEqual([segundo.status, segundo.corpo], [200, { duplicado: true }]);
  assert.deepEqual([terceiro.status, terceiro.corpo], [200, { duplicado: true }]);

  assert.equal(linhas.filter((l) => l.submissao_tally === "sub_reenvio").length, 1);
  assert.equal(pedidos.length, 3);
  assert.ok(pedidos.every((p) => p.metodo === "POST"), "só gravações: nenhuma consulta antes");
});

test("Tally: seis envios ao mesmo tempo do mesmo submissionId geram um só lançamento", async () => {
  const envio = envioTally({}, "sub_corrida");
  const respostas = await Promise.all(Array.from({ length: 6 }, () => enviarTally(envio)));

  assert.equal(respostas.filter((r) => r.corpo.duplicado === false).length, 1);
  assert.equal(respostas.filter((r) => r.corpo.duplicado === true).length, 5);
  assert.equal(linhas.filter((l) => l.submissao_tally === "sub_corrida").length, 1);
});

test("Tally: submissionIds diferentes viram lançamentos diferentes", async () => {
  await enviarTally(envioTally({}, "sub_a"));
  await enviarTally(envioTally({}, "sub_b"));
  assert.equal(linhas.filter((l) => l.submissao_tally).length, 2);
});

test("Tally: aceita o formato real, em que fields é uma lista com label e value", async () => {
  const { status, corpo } = await enviarTally({
    eventType: "FORM_RESPONSE",
    data: {
      submissionId: "sub_formato_real",
      fields: [
        { key: "question_a", label: "E-mail", type: "INPUT_EMAIL", value: "claudia@exemplo.com.br" },
        { key: "question_b", label: "Valor", type: "INPUT_NUMBER", value: 1250.8 },
        { key: "question_c", label: "Data", type: "INPUT_DATE", value: "2025-05-05" },
        { key: "question_d", label: "Descrição", type: "INPUT_TEXT", value: "mercado do mes" },
      ],
    },
  });

  assert.deepEqual([status, corpo], [201, { duplicado: false }]);
  assert.deepEqual(pedidos[0].corpo.valor, 1250.8);
  assert.equal(pedidos[0].corpo.data, "2025-05-05");
  assert.equal(pedidos[0].corpo.descricao, "mercado do mes");
});

test("Tally: o JSON real do formulário (sem data, tipo em lista suspensa) é gravado", async () => {
  const real = {
    eventType: "FORM_RESPONSE",
    data: {
      submissionId: "rDX8EgM",
      createdAt: "2026-12-02T00:50:19.000Z", // 21h50 de 01/12 em Brasília
      fields: [
        { key: "q1", label: "email", type: "INPUT_EMAIL", value: "kaueleo61@gmail.com" },
        {
          key: "q2", label: "tipo de lançamento", type: "DROPDOWN", value: ["id-entrada"],
          options: [{ id: "id-entrada", text: "entrada" }, { id: "id-saida", text: "saida" }],
        },
        { key: "q3", label: "valor", type: "INPUT_NUMBER", value: 1000 },
        { key: "q4", label: "descriçao", type: "INPUT_TEXT", value: "ganhei " },
      ],
    },
  };

  const { status, corpo } = await enviarTally(real);
  assert.deepEqual([status, corpo], [201, { duplicado: false }]);
  assert.deepEqual(pedidos[0].corpo, {
    usuario_id: 1, tipo: "entrada", valor: 1000, descricao: "ganhei", data: "2026-12-01", submissao_tally: "rDX8EgM",
  });

  real.data.fields[1].value = ["id-saida"];
  real.data.submissionId = "rDX8EgN";
  await enviarTally(real);
  assert.equal(pedidos[1].corpo.tipo, "saida");

  real.data.fields[1].value = ["id-que-nao-existe"];
  real.data.submissionId = "rDX8EgO";
  const invalido = await enviarTally(real);
  assert.deepEqual([invalido.status, invalido.corpo.campos], [400, ["tipo"]]);
});

test("Tally: conversão do valor ('1.250,80' vira 1250.8) e recusa de formatos ambíguos", async () => {
  const aceitos = [
    ["1.250,80", 1250.8], ["89,05", 89.05], ["1250,80", 1250.8], ["R$ 1.250,80", 1250.8], ["1.250", 1250],
    ["10", 10], ["0,5", 0.5], ["1.250.000,00", 1250000], [1250.8, 1250.8], ["89.05", 89.05],
  ];
  for (const [entrada, esperado] of aceitos) {
    const { status } = await enviarTally(envioTally({ valor: entrada }));
    assert.equal(status, 201, `valor ${JSON.stringify(entrada)}`);
    assert.equal(pedidos.at(-1).corpo.valor, esperado, `valor ${JSON.stringify(entrada)}`);
  }

  pedidos = [];
  for (const entrada of ["1,250.80", "abc", "0,00", "", "1.25.0", "1.250,805", "-5", "1e3", null, true, ["1"]]) {
    const { status, corpo } = await enviarTally(envioTally({ valor: entrada }));
    assert.equal(status, 400, `valor ${JSON.stringify(entrada)}`);
    assert.deepEqual(corpo.campos, ["valor"], `valor ${JSON.stringify(entrada)}`);
  }
  assert.equal(pedidos.length, 0);
});

test("Tally: conversão da data ('05/05/2025' vira 2025-05-05) e recusa de dias que não existem", async () => {
  for (const [entrada, esperado] of [["05/05/2025", "2025-05-05"], ["29/02/2024", "2024-02-29"], ["2025-05-05", "2025-05-05"]]) {
    const { status } = await enviarTally(envioTally({ data: entrada }));
    assert.equal(status, 201, entrada);
    assert.equal(pedidos.at(-1).corpo.data, esperado, entrada);
  }

  pedidos = [];
  for (const entrada of ["31/04/2025", "29/02/2025", "5/5/2025", "2025/05/05", "05-05-2025", "32/01/2025", "", 20250505, null]) {
    const { status, corpo } = await enviarTally(envioTally({ data: entrada }));
    assert.equal(status, 400, `data ${JSON.stringify(entrada)}`);
    assert.deepEqual(corpo.campos, ["data"], `data ${JSON.stringify(entrada)}`);
  }
  assert.equal(pedidos.length, 0);
});

test("Tally: descrição e submissionId inválidos dão 400 e não chegam ao banco", async () => {
  const semDescricao = await enviarTally(envioTally({ descricao: "" }));
  assert.deepEqual([semDescricao.status, semDescricao.corpo.campos], [400, ["descricao"]]);

  for (const submissionId of [undefined, "", "sub com espaço", "a".repeat(101), 123, null, "sub;drop"]) {
    const envio = envioTally();
    if (submissionId === undefined) delete envio.data.submissionId; // o padrão do helper geraria um id válido
    else envio.data.submissionId = submissionId;

    const { status, corpo } = await enviarTally(envio);
    assert.equal(status, 400, `submissionId ${JSON.stringify(submissionId)}`);
    assert.deepEqual(corpo.campos, ["submissionId"], `submissionId ${JSON.stringify(submissionId)}`);
  }

  const tudoErrado = await enviarTally({ data: { fields: {} } });
  assert.deepEqual(tudoErrado.corpo.campos, ["submissionId", "valor", "descricao", "data"]);
  assert.equal((await enviarTally({})).status, 400);
  assert.equal(pedidos.length, 0);
});

test("Tally: JSON quebrado e corpo grande com o segredo certo", async () => {
  const quebrado = await enviarTally("{quebrado");
  assert.deepEqual([quebrado.status, quebrado.corpo.erro], [400, "json_invalido"]);

  const grande = await enviarTally(envioTally({ descricao: "a".repeat(80000) }));
  assert.deepEqual([grande.status, grande.corpo.erro], [413, "corpo_grande_demais"]);
  assert.equal(pedidos.length, 0);
});

test("Tally: falha do banco vira 500 com mensagem própria, sem vazar detalhe nem chave", async () => {
  for (const defeito of ["erro", "derruba", "lixo"]) {
    modo = defeito;
    const { status, corpo } = await enviarTally(envioTally());
    assert.equal(status, 500, defeito);
    assert.equal(corpo.erro, "erro_no_banco", defeito);

    const texto = JSON.stringify(corpo);
    for (const proibido of [SEGREDO_INTERNO, "XX000", CHAVE_DO_BANCO, "127.0.0.1", String(portaDoBanco)]) {
      assert.ok(!texto.includes(proibido), `${defeito}: a resposta vazou "${proibido}"`);
    }
  }

  assert.match(api.log, /Falha ao gravar o envio do Tally: banco respondeu XX000/);
  assert.ok(!api.log.includes(SEGREDO_INTERNO));
  assert.ok(!api.log.includes(CHAVE_DO_BANCO));
});

test("Tally: sem SUPABASE_URL/SUPABASE_KEY dá 500 próprio, mas o 401 e o 400 continuam", async () => {
  const sem = await subirApi({ API_KEY: CHAVE_DA_API, TALLY_SECRET: SEGREDO_TALLY });

  try {
    assert.equal((await enviarTally(envioTally(), { "x-tally-secret": SEGREDO_TALLY }, sem)).status, 500);
    assert.equal((await enviarTally(envioTally({ valor: "abc" }), { "x-tally-secret": SEGREDO_TALLY }, sem)).status, 400);
    assert.equal((await enviarTally(envioTally(), {}, sem)).status, 401);
  } finally {
    sem.parar();
  }
});

test("Tally: o lançamento gravado aparece no GET /transacoes do mês, com o total de saída somado", async () => {
  await enviarTally(envioTally({}, "sub_ponta_a_ponta"));

  const { status, corpo } = await consultar("?mes=2025-05");
  assert.equal(status, 200);
  assert.ok(corpo.lancamentos.some((l) => l.descricao === "mercado do mes" && l.valor === 1250.8 && l.data === "2025-05-05"));
  assert.equal(corpo.totais.saida, 1592.23); // 341,43 que já existiam + 1.250,80 do Tally
});
