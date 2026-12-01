"use server";

import { enviarLancamento } from "@/lib/api";

export type EstadoDoEnvio =
  | { situacao: "inicial" }
  | { situacao: "enviado"; valor: number; descricao: string }
  | { situacao: "erro"; mensagem: string; valor: string; descricao: string; data: string };

const MENSAGENS_DOS_CAMPOS: Record<string, string> = {
  valor: "Informe um valor maior que zero, por exemplo 89,05.",
  descricao: "Informe uma descrição com até 120 caracteres.",
  data: "Informe uma data válida.",
};

const MENSAGENS: Record<string, string> = {
  nao_autorizado: "O app não tem permissão para usar a API. Confira a API_KEY.",
  api_nao_configurada: "A API ainda não está configurada neste ambiente.",
  api_indisponivel: "Não foi possível falar com a API. Confira se o back-end está rodando.",
};

export async function registrarLancamento(
  _anterior: EstadoDoEnvio,
  formulario: FormData,
): Promise<EstadoDoEnvio> {
  const valor = String(formulario.get("valor") ?? "");
  const descricao = String(formulario.get("descricao") ?? "");

  const data = String(formulario.get("data") ?? "");

  // Quem valida é a API: a regra fica em um lugar só.
  const resposta = await enviarLancamento(valor, descricao, data);

  if (resposta.ok) {
    return { situacao: "enviado", valor: resposta.valor, descricao: resposta.descricao };
  }

  const mensagemDosCampos = resposta.campos
    ?.map((campo) => MENSAGENS_DOS_CAMPOS[campo])
    .filter(Boolean)
    .join(" ");

  return {
    situacao: "erro",
    mensagem:
      mensagemDosCampos ||
      MENSAGENS[resposta.erro] ||
      "A API respondeu de um jeito inesperado. Tente de novo.",
    valor,
    descricao,
    data,
  };
}
