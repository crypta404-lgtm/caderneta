// Roda com:  npm test
// Sobe a API de verdade (node index.js) e um "Supabase falso" local. Nenhuma chave real é usada.

const { test, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const path = require("node:path");
const { spawn } = require("node:child_process");

const CHAVE_DA_API = "chave-da-api-so-de-teste";
const CHAVE_DO_BANCO = "chave-do-banco-so-de-teste";
const SEGREDO_INTERNO = "tabela_secreta host=db.interno.exemplo";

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
    pedidos.push({ chave: req.headers.apikey, consulta: url.search });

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
    if (req.headers.apikey !== CHAVE_DO_BANCO) return json(401, { message: "Invalid API key" });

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
    SUPABASE_URL: `http://127.0.0.1:${portaDoBanco}`,
    SUPABASE_KEY: CHAVE_DO_BANCO,
  });
  semBanco = await subirApi({ API_KEY: CHAVE_DA_API });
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
