// Rode você mesmo, na raiz do projeto:  node definir-chave.js
//
// Gera uma API_KEY nova, grava nos dois projetos da Vercel, publica os dois de novo
// e testa a API. A chave não aparece na tela nem é salva em arquivo.
// Precisa da CLI da Vercel já logada. Rodar de novo troca a chave.

const crypto = require("node:crypto");
const path = require("node:path");
const { execSync } = require("node:child_process");

const EQUIPE = "cry-pta";
const URL_DA_API = "https://financas-claudia.vercel.app";
const PASTAS = ["backend", "frontend"]; // a API vai primeiro

const chave = crypto.randomBytes(32).toString("base64url");

function vercel(argumentos, pasta, entrada) {
  execSync(`npx --yes vercel@latest ${argumentos} --scope ${EQUIPE}`, {
    cwd: path.join(__dirname, pasta),
    input: entrada, // a chave vai pela entrada padrão, não pela linha de comando
    stdio: ["pipe", "inherit", "inherit"],
  });
}

async function principal() {
  for (const pasta of PASTAS) {
    console.log(`\n== Gravando a API_KEY em: ${pasta}`);
    vercel("env add API_KEY production --sensitive --force --yes", pasta, chave);
  }

  for (const pasta of PASTAS) {
    console.log(`\n== Publicando: ${pasta}`);
    vercel("deploy --prod --yes", pasta);
  }

  console.log("\n== Testando a API publicada");
  const saude = await fetch(`${URL_DA_API}/health`);
  console.log(`GET /health: ${saude.status} (esperado 200)`);

  const lancamento = { valor: "1", descricao: "teste", data: "2026-01-01" };
  const comum = { method: "POST", body: JSON.stringify(lancamento) };
  const semChave = await fetch(`${URL_DA_API}/lancamentos`, {
    ...comum,
    headers: { "Content-Type": "application/json" },
  });
  console.log(`POST sem chave: ${semChave.status} (esperado 401)`);

  const comChave = await fetch(`${URL_DA_API}/lancamentos`, {
    ...comum,
    headers: { "Content-Type": "application/json", "x-api-key": chave },
  });
  console.log(`POST com chave: ${comChave.status} (esperado 201)`);

  const certo = saude.status === 200 && semChave.status === 401 && comChave.status === 201;
  console.log(certo ? "\nTudo certo." : "\nAlgo não bateu. Copie a saída acima para investigar.");
  process.exitCode = certo ? 0 : 1;
}

principal().catch((erro) => {
  console.error(`\nFalhou: ${erro.message}`);
  process.exit(1);
});
