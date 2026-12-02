const crypto = require("node:crypto");
const express = require("express");
const { createClient } = require("@supabase/supabase-js");
const { name: NOME, version: VERSAO } = require("./package.json");

// A porta padrão é 3000. Use a variável PORT para trocar (o "next dev" também usa a 3000).
const PORTA = Number(process.env.PORT) || 3000;
// Com API_KEY definida, o POST /lancamentos e o GET /transacoes exigem o cabeçalho "x-api-key".
// O trim() tira espaço e quebra de linha que vêm junto quando a chave é copiada e colada.
const API_KEY = (process.env.API_KEY || "").trim();
const TAMANHO_MAXIMO_DESCRICAO = 120;
const VALOR_MAXIMO = 9999999999.99; // o maior que cabe em numeric(12,2), a coluna "valor" do banco

// Banco (Supabase). Os dois valores existem só no ambiente: nunca no código, no Git nem no front.
// SUPABASE_KEY é a chave SECRETA do servidor (sb_secret_...), não a publicável.
const SUPABASE_URL = (process.env.SUPABASE_URL || "").trim().replace(/\/+$/, "");
const SUPABASE_KEY = (process.env.SUPABASE_KEY || "").trim();
const TABELA = "transacoes";
const COLUNAS = "id,tipo,valor,descricao,data";
const USUARIO_ID = 1; // ainda não há login: a consulta é sempre do usuário 1
const TAMANHO_PAGINA = 1000; // o Supabase corta respostas grandes, então a leitura é em páginas
const MAXIMO_PAGINAS = 10;
const TEMPO_LIMITE_BANCO_MS = 8000;

// Webhook do Tally: o formulário manda este segredo no cabeçalho "x-tally-secret".
const TALLY_SECRET = (process.env.TALLY_SECRET || "").trim();

// Cliente do Supabase, usado para gravar o que chega do Tally. Sem login de usuário: só a chave do servidor.
const supabase =
  SUPABASE_URL && SUPABASE_KEY && URL.canParse(SUPABASE_URL)
    ? createClient(SUPABASE_URL, SUPABASE_KEY, {
        auth: { persistSession: false, autoRefreshToken: false },
        global: {
          fetch: (entrada, opcoes) =>
            fetch(entrada, { ...opcoes, signal: AbortSignal.timeout(TEMPO_LIMITE_BANCO_MS) }),
        },
      })
    : null;

if (!API_KEY && process.env.NODE_ENV === "production") {
  console.error("Defina API_KEY antes de subir em produção.");
  process.exit(1);
}

const app = express();
app.disable("x-powered-by");
app.use((req, res, next) => {
  res.set("X-Content-Type-Options", "nosniff"); // o navegador não "adivinha" outro tipo para o JSON
  next();
});

function resumo(texto) {
  return crypto.createHash("sha256").update(texto).digest();
}

function exigirChave(req, res, next) {
  if (!API_KEY) return next(); // sem chave configurada: liberado, só para uso local

  const enviada = req.get("x-api-key") || "";
  // Comparação em tempo constante, para não vazar a chave pelo tempo de resposta.
  if (!crypto.timingSafeEqual(resumo(enviada), resumo(API_KEY))) {
    return res.status(401).json({ erro: "nao_autorizado" });
  }
  next();
}

// Aceita número, "89", "89.05" ou "89,05": maior que zero, com até 2 casas e que caiba no banco.
// Recusa "1e3", "0x10", ".5", "1.234,56", "1,234" e "89.055". Devolve null se não servir.
function lerValor(bruto) {
  let numero;

  if (typeof bruto === "number") {
    numero = bruto;
  } else if (typeof bruto === "string" && /^\d+(?:[.,]\d{1,2})?$/.test(bruto.trim())) {
    numero = Number(bruto.trim().replace(",", "."));
  } else {
    return null; // sem isto, Number(true) viraria 1 e Number(["5"]) viraria 5
  }

  const centavos = Math.round(numero * 100);
  const temMaisDeDuasCasas = Math.abs(centavos / 100 - numero) > 1e-9;
  if (!Number.isFinite(numero) || temMaisDeDuasCasas) return null;

  const valor = centavos / 100;
  return valor > 0 && valor <= VALOR_MAXIMO ? valor : null;
}

// Devolve o texto sem espaços nas pontas, ou null se estiver vazio ou longo demais.
function lerDescricao(bruta) {
  if (typeof bruta !== "string") return null;

  const texto = bruta.trim();
  return texto.length > 0 && texto.length <= TAMANHO_MAXIMO_DESCRICAO ? texto : null;
}

// Aceita só "AAAA-MM-DD" de um dia que existe. Devolve null no resto.
function lerData(bruta) {
  if (typeof bruta !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(bruta)) return null;

  const dia = new Date(`${bruta}T00:00:00Z`);
  if (Number.isNaN(dia.getTime())) return null;
  // O JavaScript transforma 30/02 em março. Se o texto mudou, o dia não existe.
  return dia.toISOString().slice(0, 10) === bruta ? bruta : null;
}

// Aceita só "AAAA-MM" (anos 1900 a 2099). Devolve { de, ate } com "ate" exclusivo, ou null.
function limitesDoMes(bruto) {
  // Se o mes vier repetido (?mes=a&mes=b), o Express entrega uma lista, e não um texto.
  if (typeof bruto !== "string") return null;

  const partes = /^((?:19|20)\d{2})-(0[1-9]|1[0-2])$/.exec(bruto);
  if (!partes) return null;

  const ano = Number(partes[1]);
  const mes = Number(partes[2]);
  const anoSeguinte = mes === 12 ? ano + 1 : ano;
  const mesSeguinte = mes === 12 ? 1 : mes + 1;

  return {
    de: `${partes[1]}-${partes[2]}-01`,
    ate: `${anoSeguinte}-${String(mesSeguinte).padStart(2, "0")}-01`,
  };
}

// Erro de quem fala com o banco. A mensagem vai só para o log, nunca para quem chamou.
class ErroDoBanco extends Error {}

// Diz que tipo de chave é olhando só o começo. Nunca devolve nem registra o valor.
function tipoDaChave(chave) {
  if (chave.startsWith("sb_secret_")) return "secreta";
  if (chave.startsWith("sb_publishable_")) return "publicavel";

  // Chave antiga: um JWT. O papel (role) fica no meio e não é segredo.
  const partes = chave.split(".");
  if (partes.length === 3) {
    try {
      const { role } = JSON.parse(Buffer.from(partes[1], "base64url").toString());
      if (role === "service_role") return "secreta";
      if (role === "anon") return "publicavel";
    } catch {
      /* não é um JWT legível */
    }
  }
  return "desconhecida";
}

// Um motivo curto para o log. Nunca usa erro.message: ele pode trazer o valor da chave.
function motivoDaFalha(erro) {
  if (erro.name === "TimeoutError" || erro.name === "AbortError") return "tempo esgotado";
  // ex.: ENOTFOUND, ECONNREFUSED, ERR_INVALID_URL. Na falha de rede o código vem numa lista de erros.
  const codigo = erro.cause?.code ?? erro.cause?.errors?.find((e) => e.code)?.code;
  if (codigo) return codigo;
  // Chave copiada mascarada (com "•") ou com acento: não cabe num cabeçalho HTTP.
  if (erro instanceof TypeError && /ByteString|header/i.test(erro.message)) {
    return "SUPABASE_KEY com caractere invalido: recopie a chave inteira";
  }
  return erro.name;
}

async function lerPaginaDoBanco({ de, ate }, deslocamento) {
  const consulta = new URLSearchParams({
    select: COLUNAS,
    usuario_id: `eq.${USUARIO_ID}`,
    order: "data.asc,id.asc",
    limit: String(TAMANHO_PAGINA),
    offset: String(deslocamento),
  });
  consulta.append("data", `gte.${de}`);
  consulta.append("data", `lt.${ate}`);

  let resposta;
  try {
    resposta = await fetch(`${SUPABASE_URL}/rest/v1/${TABELA}?${consulta}`, {
      headers: { apikey: SUPABASE_KEY, Accept: "application/json" },
      signal: AbortSignal.timeout(TEMPO_LIMITE_BANCO_MS),
    });
  } catch (erro) {
    throw new ErroDoBanco(`sem resposta do banco (${motivoDaFalha(erro)})`);
  }

  if (!resposta.ok) {
    // No log entram só o status, o código e uma dica. O corpo pode ter detalhes internos.
    const corpo = await resposta.json().catch(() => null);
    let dica = "";
    if (resposta.status === 401) dica = "(chave recusada: confira a SUPABASE_KEY)";
    if (resposta.status === 403 || corpo?.code === "42501") {
      dica = "(permissão negada: a SUPABASE_KEY precisa ser a chave SECRETA, não a publicável)";
    }
    throw new ErroDoBanco([`banco respondeu ${resposta.status}`, corpo?.code, dica].filter(Boolean).join(" "));
  }

  const linhas = await resposta.json().catch(() => null);
  if (!Array.isArray(linhas)) throw new ErroDoBanco("resposta do banco fora do formato");
  return linhas;
}

function lerLinha(linha) {
  const valor = Number(linha?.valor);
  const valido =
    (linha?.tipo === "entrada" || linha?.tipo === "saida") &&
    Number.isFinite(valor) &&
    valor > 0 &&
    typeof linha.descricao === "string" &&
    typeof linha.data === "string";

  if (!valido) throw new ErroDoBanco("linha do banco fora do formato");
  return { id: linha.id, tipo: linha.tipo, valor, descricao: linha.descricao, data: linha.data };
}

async function buscarTransacoes(limites) {
  const lancamentos = [];

  for (let pagina = 0; pagina < MAXIMO_PAGINAS; pagina++) {
    const linhas = await lerPaginaDoBanco(limites, pagina * TAMANHO_PAGINA);
    lancamentos.push(...linhas.map(lerLinha));
    if (linhas.length < TAMANHO_PAGINA) return lancamentos;
  }

  // Passou do limite: melhor falhar do que devolver um mês cortado e totais errados.
  throw new ErroDoBanco(`mais de ${MAXIMO_PAGINAS * TAMANHO_PAGINA} lançamentos no mês`);
}

// Soma em centavos para não acumular erro de ponto flutuante (0,1 + 0,2).
function somarPorTipo(lancamentos) {
  const centavos = { entrada: 0, saida: 0 };
  for (const { tipo, valor } of lancamentos) centavos[tipo] += Math.round(valor * 100);
  return { entrada: centavos.entrada / 100, saida: centavos.saida / 100 };
}

function responderErroDoBanco(res, mensagem = "Não foi possível consultar as transações agora. Tente de novo em instantes.") {
  res.status(500).json({ erro: "erro_no_banco", mensagem });
}

app.get("/health", (req, res) => {
  res.status(200).json({ servico: NOME, versao: VERSAO });
});

app.get("/status", (req, res) => {
  // A hora sai em UTC, no formato ISO 8601.
  res.status(200).json({ nome: NOME, versao: VERSAO, hora: new Date().toISOString() });
});

// A chave é conferida antes de o corpo do pedido ser lido.
app.post("/lancamentos", exigirChave, express.json({ limit: "10kb" }), (req, res) => {
  // No Express 5, req.body é undefined quando o pedido não vem como JSON.
  const corpo = req.body || {};

  const lancamento = {
    valor: lerValor(corpo.valor),
    descricao: lerDescricao(corpo.descricao),
    data: lerData(corpo.data),
  };

  // Confere tudo antes de responder, para listar todos os campos errados de uma vez.
  const campos = Object.keys(lancamento).filter((campo) => lancamento[campo] === null);
  if (campos.length > 0) {
    return res.status(400).json({ erro: "campos_invalidos", campos });
  }

  // Ainda não grava em banco: apenas confirma o que recebeu.
  res.status(201).json({ criado: true, ...lancamento });
});

app.get("/transacoes", exigirChave, async (req, res) => {
  res.set("Cache-Control", "no-store"); // são dados financeiros: nada de cache no meio do caminho

  const limites = limitesDoMes(req.query.mes);
  if (limites === null) {
    return res.status(400).json({
      erro: "mes_invalido",
      mensagem: "Use mes no formato AAAA-MM, por exemplo 2025-05.",
    });
  }

  if (!SUPABASE_URL || !SUPABASE_KEY) {
    console.error("SUPABASE_URL ou SUPABASE_KEY não estão definidas.");
    return responderErroDoBanco(res);
  }

  try {
    const lancamentos = await buscarTransacoes(limites);
    res.status(200).json({
      mes: req.query.mes,
      usuario: USUARIO_ID,
      lancamentos,
      totais: somarPorTipo(lancamentos),
    });
  } catch (erro) {
    console.error("Falha ao consultar transações:", erro instanceof ErroDoBanco ? erro.message : erro);
    responderErroDoBanco(res);
  }
});

// ---------- Webhook do Tally ----------

// Confere o segredo ANTES de ler o corpo e sem tocar no banco.
function exigirSegredoDoTally(req, res, next) {
  const enviado = (req.get("x-tally-secret") || "").trim(); // tira espaço colado junto
  // Sem TALLY_SECRET configurado, recusa tudo: melhor fechado do que aberto.
  const confere = TALLY_SECRET !== "" && crypto.timingSafeEqual(resumo(enviado), resumo(TALLY_SECRET));
  if (!confere) {
    // Só o motivo e os tamanhos: nunca os valores.
    const motivo =
      TALLY_SECRET === "" ? "TALLY_SECRET não está definido no servidor"
        : enviado === "" ? "o cabeçalho x-tally-secret não chegou (ou veio vazio)"
          : `o segredo não confere (enviado com ${enviado.length} caracteres, esperado ${TALLY_SECRET.length})`;
    console.warn(`Webhook do Tally recusado (401): ${motivo}.`);
    return res.status(401).json({ erro: "nao_autorizado" });
  }
  next();
}

// "Descrição" e " descricao " viram "descricao", para casar o nome do campo sem se importar com acento.
function normalizar(texto) {
  return String(texto ?? "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .trim()
    .toLowerCase();
}

// Lista suspensa: o Tally manda o ID da opção escolhida (["c1354b91-..."]). Troca pelo texto ("entrada").
function valorDoCampo(campo) {
  const valor = campo?.value;
  if (!Array.isArray(valor)) return valor;

  const textos = valor.map((id) => campo.options?.find((opcao) => opcao.id === id)?.text ?? id);
  return textos.length === 1 ? textos[0] : textos;
}

// "entrada" ou "saida" (com ou sem acento). Sem o campo no formulário, vale "saida". Outro texto: null.
function lerTipoDoTally(campos) {
  const bruto = campos["tipo de lancamento"] ?? campos.tipo;
  if (bruto === undefined) return "saida";
  const tipo = normalizar(bruto);
  return tipo === "entrada" || tipo === "saida" ? tipo : null;
}

// Quando o formulário não tem campo de data, vale o dia do envio, no horário de Brasília.
function dataDoEnvio(criadoEm) {
  const momento = new Date(criadoEm);
  if (typeof criadoEm !== "string" || Number.isNaN(momento.getTime())) return null;
  return momento.toLocaleDateString("sv-SE", { timeZone: "America/Sao_Paulo" }); // AAAA-MM-DD
}

// Aceita os dois formatos de "fields": um objeto { valor: "..." } ou a lista { label, value } que o Tally manda.
function lerCamposDoTally(campos) {
  if (Array.isArray(campos)) {
    return Object.fromEntries(campos.map((campo) => [normalizar(campo?.label ?? campo?.key), valorDoCampo(campo)]));
  }
  if (campos && typeof campos === "object") {
    return Object.fromEntries(Object.entries(campos).map(([nome, valor]) => [normalizar(nome), valor]));
  }
  return {};
}

// "1.250,80" vira 1250.8. Também aceita "89,05", "1.250", "R$ 1.250,80" e números. Recusa "1,250.80".
function lerValorDoTally(bruto) {
  if (typeof bruto === "number") return lerValor(bruto);
  if (typeof bruto !== "string") return null;

  let texto = bruto.replace(/^\s*R\$\s*/i, "").trim();
  if (/^\d{1,3}(\.\d{3})*,\d{1,2}$/.test(texto) || /^\d+,\d{1,2}$/.test(texto)) {
    texto = texto.replace(/\./g, "").replace(",", "."); // pontos são milhar, a vírgula é o decimal
  } else if (/^\d{1,3}(\.\d{3})+$/.test(texto)) {
    texto = texto.replace(/\./g, ""); // "1.250" é mil duzentos e cinquenta
  }
  return lerValor(texto); // confere casas, limite e se é maior que zero
}

// "05/05/2025" vira "2025-05-05". Também aceita "2025-05-05". Confere se o dia existe.
function lerDataDoTally(bruta) {
  if (typeof bruta !== "string") return null;

  const texto = bruta.trim();
  const br = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(texto);
  return lerData(br ? `${br[3]}-${br[2]}-${br[1]}` : texto);
}

function lerSubmissionId(bruto) {
  return typeof bruto === "string" && /^[\w-]{1,100}$/.test(bruto) ? bruto : null;
}

app.post("/webhooks/tally", exigirSegredoDoTally, express.json({ limit: "50kb" }), async (req, res) => {
  const dados = req.body?.data;
  const campos = lerCamposDoTally(dados?.fields);

  const lancamento = {
    valor: lerValorDoTally(campos.valor),
    descricao: lerDescricao(campos.descricao),
    data: campos.data === undefined ? dataDoEnvio(dados?.createdAt) : lerDataDoTally(campos.data),
  };
  const tipo = lerTipoDoTally(campos);
  const submissao = lerSubmissionId(dados?.submissionId);

  const invalidos = Object.keys(lancamento).filter((campo) => lancamento[campo] === null);
  if (tipo === null) invalidos.push("tipo");
  if (submissao === null) invalidos.unshift("submissionId");
  if (invalidos.length > 0) {
    return res.status(400).json({ erro: "campos_invalidos", campos: invalidos });
  }

  const mensagem = "Não foi possível salvar o lançamento agora. Tente de novo em instantes.";
  if (!supabase) {
    console.error("SUPABASE_URL ou SUPABASE_KEY não estão definidas (ou a URL é inválida).");
    return responderErroDoBanco(res, mensagem);
  }

  try {
    // Um só comando, atômico: se o submissionId já existe, o banco ignora e não devolve linha.
    // Nada de "select antes do insert": dois envios ao mesmo tempo passariam os dois pela checagem.
    const { data: inseridos, error } = await supabase
      .from(TABELA)
      .upsert(
        { usuario_id: USUARIO_ID, tipo, ...lancamento, submissao_tally: submissao },
        { onConflict: "submissao_tally", ignoreDuplicates: true },
      )
      .select("id");

    if (error || !Array.isArray(inseridos)) {
      // No log entra só o código. A mensagem do banco pode ter detalhe interno.
      const dica = error?.code === "42501" ? " (permissão negada: confira o GRANT para service_role)" : "";
      throw new ErroDoBanco(error?.code ? `banco respondeu ${error.code}${dica}` : "sem resposta do banco");
    }

    const duplicado = inseridos.length === 0;
    res.status(duplicado ? 200 : 201).json({ duplicado });
  } catch (erro) {
    console.error("Falha ao gravar o envio do Tally:", erro instanceof ErroDoBanco ? erro.message : erro);
    responderErroDoBanco(res, mensagem);
  }
});

app.use((req, res) => {
  res.status(404).json({ erro: "rota_nao_encontrada" });
});

// Todo erro sai em JSON, sem stack trace para quem chamou.
app.use((erro, req, res, next) => {
  if (res.headersSent) return next(erro);

  if (erro.type === "entity.parse.failed") {
    return res.status(400).json({ erro: "json_invalido" });
  }
  if (erro.type === "entity.too.large") {
    return res.status(413).json({ erro: "corpo_grande_demais" });
  }
  if (erro.status >= 400 && erro.status < 500) {
    return res.status(erro.status).json({ erro: "pedido_invalido" });
  }

  console.error(erro);
  res.status(500).json({ erro: "erro_interno" });
});

const servidor = app.listen(PORTA, (erro) => {
  if (erro) {
    console.error(`Não foi possível subir na porta ${PORTA}: ${erro.message}`);
    process.exit(1);
  }
  console.log(`financas-claudia ouvindo em http://localhost:${PORTA}`);
  if (!API_KEY) {
    console.warn("Aviso: API_KEY não definida. O POST /lancamentos e o GET /transacoes estão sem proteção.");
  }
  if (!TALLY_SECRET) {
    console.warn("Aviso: TALLY_SECRET não definido. O POST /webhooks/tally vai recusar tudo com 401.");
  }
  if (!SUPABASE_URL || !SUPABASE_KEY) {
    console.warn("Aviso: SUPABASE_URL e SUPABASE_KEY não definidas. O GET /transacoes vai responder 500.");
    return;
  }
  if (!URL.canParse(SUPABASE_URL)) {
    console.warn("Aviso: SUPABASE_URL não é um endereço válido (use https://SEU-PROJETO.supabase.co).");
  }
  if (!/^[\x21-\x7e]+$/.test(SUPABASE_KEY)) {
    // Sem mostrar o valor: só avisa. Acontece quando a chave é copiada mascarada ("sb_secret_••••").
    console.warn("Aviso: SUPABASE_KEY tem caractere fora do padrão. Recopie a chave inteira.");
  }

  const tipo = tipoDaChave(SUPABASE_KEY);
  console.log(`SUPABASE_KEY: chave ${tipo}.`);
  if (tipo === "publicavel") {
    console.warn(
      "Aviso: a SUPABASE_KEY é a chave PUBLICÁVEL (anon). O servidor precisa da chave SECRETA " +
        "(sb_secret_..., ou a service_role): com a publicável o banco responde 403.",
    );
  }
});

// O Railway manda SIGTERM a cada deploy. Termina os pedidos em andamento antes de sair.
function encerrar(sinal) {
  console.log(`${sinal} recebido: encerrando.`);
  servidor.close(() => process.exit(0));
  servidor.closeIdleConnections();
  setTimeout(() => process.exit(0), 10_000).unref(); // não espera para sempre por um pedido travado
}
process.on("SIGTERM", () => encerrar("SIGTERM"));
process.on("SIGINT", () => encerrar("SIGINT"));
