import { z } from "zod";
import type { ToolDefinition } from "./types.js";
import type { ActionProposal } from "../harness/action-store.js";
import type { ApiRequestError } from "../clients/subscriptions-api.js";

export const proposeCancelTool: ToolDefinition = {
  name: "propose_cancel_subscription",
  kind: "write",
  description:
    "PROPÕE o cancelamento de uma assinatura. NÃO executa — cria uma proposta que exige confirmação do administrador antes de chamar a API.",
  parameters: {
    type: "object",
    properties: {
      assinaturaId: { type: "string", description: "UUID da assinatura" },
      motivo: { type: "string", description: "Motivo informado pelo cliente (opcional)" },
    },
    required: ["assinaturaId"],
    additionalProperties: false,
  },
  schema: z.object({
    assinaturaId: z.string().uuid(),
    motivo: z.string().max(500).optional(),
  }),
  async run(args, ctx) {
    const { assinaturaId, motivo } = args as { assinaturaId: string; motivo?: string };

    let detalhe;
    try {
      detalhe = await ctx.api.getAssinatura(assinaturaId, ctx.traceId);
    } catch (err) {
      const status = (err as ApiRequestError).status;
      if (status === 404) {
        return { erro: `Assinatura '${assinaturaId}' não encontrada.` };
      }
      throw err;
    }

    if (detalhe.status === "2") {
      return { erro: "A assinatura já está cancelada." };
    }

    const proposal = ctx.actionStore.propose({
      kind: "cancel_subscription",
      threadId: ctx.threadId,
      traceId: ctx.traceId,
      authorization: ctx.authorization,
      summary:
        `Cancelar assinatura de ${detalhe.clienteNome} (${detalhe.clienteEmail}) ` +
        `— plano "${detalhe.planoNome}" R$ ${detalhe.precoMensal.toFixed(2)}/mês. ` +
        (motivo ? `Motivo: ${motivo}` : "Sem motivo informado."),
      params: { assinaturaId, motivo: motivo ?? null, clienteNome: detalhe.clienteNome },
    });

    return formatProposal(proposal);
  },
};

export const proposeRefundTool: ToolDefinition = {
  name: "propose_refund",
  kind: "write",
  description:
    "PROPÕE o estorno de uma cobrança paga. NÃO executa — cria uma proposta que exige confirmação do administrador antes de chamar a API.",
  parameters: {
    type: "object",
    properties: {
      cobrancaId: { type: "string", description: "UUID da cobrança" },
      motivo: { type: "string", description: "Motivo do estorno (opcional)" },
    },
    required: ["cobrancaId"],
    additionalProperties: false,
  },
  schema: z.object({
    cobrancaId: z.string().uuid(),
    motivo: z.string().max(500).optional(),
  }),
  async run(args, ctx) {
    const { cobrancaId, motivo } = args as { cobrancaId: string; motivo?: string };

    const pagina = await ctx.api.listCobrancas(undefined, 100, ctx.traceId);
    const cobranca = pagina.items.find((c) => c.id === cobrancaId);
    if (!cobranca) {
      return { erro: `Cobrança '${cobrancaId}' não encontrada.` };
    }
    if (cobranca.status !== 2) {
      return { erro: "Somente cobranças pagas (status 'Paga') podem ser estornadas." };
    }

    let assinatura;
    try {
      assinatura = await ctx.api.getAssinatura(cobranca.assinaturaId, ctx.traceId);
    } catch {
      assinatura = { clienteNome: cobranca.assinaturaId, clienteEmail: "", planoNome: "", precoMensal: 0 };
    }

    const proposal = ctx.actionStore.propose({
      kind: "refund",
      threadId: ctx.threadId,
      traceId: ctx.traceId,
      authorization: ctx.authorization,
      summary:
        `Estornar cobrança de R$ ${cobranca.valor.toFixed(2)} ` +
        `de ${assinatura.clienteNome} (${assinatura.clienteEmail || "e-mail desconhecido"}). ` +
        (motivo ? `Motivo: ${motivo}` : "Sem motivo informado."),
      params: {
        cobrancaId,
        motivo: motivo ?? null,
        clienteNome: assinatura.clienteNome,
        valor: cobranca.valor,
      },
    });

    return formatProposal(proposal);
  },
};

export const proposeCreatePlanTool: ToolDefinition = {
  name: "propose_create_plan",
  kind: "write",
  description:
    "PROPÕE a criação de um novo plano de assinatura. NÃO executa — cria uma proposta que exige confirmação do administrador antes de chamar a API.",
  parameters: {
    type: "object",
    properties: {
      nome: { type: "string", description: "Nome do plano (ex.: 'Ultra')" },
      precoMensal: { type: "number", description: "Preço mensal em reais (ex.: 399.90)" },
      ativo: { type: "boolean", description: "Se o plano fica ativo para venda (default true)" },
    },
    required: ["nome", "precoMensal"],
    additionalProperties: false,
  },
  schema: z.object({
    nome: z.string().min(2).max(120),
    precoMensal: z.number().positive(),
    ativo: z.boolean().optional(),
  }),
  async run(args, ctx) {
    const { nome, precoMensal, ativo } = args as { nome: string; precoMensal: number; ativo?: boolean };

    const proposal = ctx.actionStore.propose({
      kind: "create_plan",
      threadId: ctx.threadId,
      traceId: ctx.traceId,
      authorization: ctx.authorization,
      summary:
        `Criar plano "${nome.trim()}" por R$ ${precoMensal.toFixed(2)}/mês ` +
        `(${ativo === false ? "inativo" : "ativo"}).`,
      params: { nome: nome.trim(), precoMensal, ativo: ativo ?? true },
    });

    return formatProposal(proposal);
  },
};

function formatProposal(p: ActionProposal) {
  return {
    status: "waiting_confirmation",
    acao: p.kind,
    actionId: p.actionId,
    idempotencyKey: p.idempotencyKey,
    resumo: p.summary,
    instrucao:
      "A proposta foi criada e aguarda confirmação do administrador. " +
      "NÃO execute a ação — informe ao usuário que ela está pendente de aprovação.",
  };
}
