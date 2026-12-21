import { z } from "zod";
import type { ToolDefinition } from "./types.js";

const StatusAssinatura: Record<number, string> = {
  1: "Ativa",
  2: "Cancelada",
};

const StatusCobranca: Record<number, string> = {
  1: "Pendente",
  2: "Paga",
  3: "Recusada",
  4: "Estornada",
};

export const getSubscriptionTool: ToolDefinition = {
  name: "get_subscription",
  kind: "read",
  description: "Consulta o detalhe de uma assinatura pelo ID (cliente, plano, status, datas).",
  parameters: {
    type: "object",
    properties: {
      assinaturaId: { type: "string", description: "UUID da assinatura" },
    },
    required: ["assinaturaId"],
    additionalProperties: false,
  },
  schema: z.object({ assinaturaId: z.string().uuid() }),
  async run(args, ctx) {
    const { assinaturaId } = args as { assinaturaId: string };
    const a = await ctx.api.getAssinatura(assinaturaId, ctx.traceId);
    return {
      id: a.id,
      cliente: { nome: a.clienteNome, email: a.clienteEmail },
      plano: { nome: a.planoNome, precoMensal: a.precoMensal },
      status: a.status,
      statusDescricao: StatusAssinatura[Number(a.status)] ?? a.status,
      dataInicioUtc: a.dataInicioUtc,
      dataCancelamentoUtc: a.dataCancelamentoUtc ?? null,
      versao: a.versao,
    };
  },
};

export const findSubscriptionsTool: ToolDefinition = {
  name: "find_subscriptions",
  kind: "read",
  description: "Busca assinaturas de um cliente pelo e-mail (retorna até N itens).",
  parameters: {
    type: "object",
    properties: {
      email: { type: "string", description: "E-mail do cliente" },
      limit: { type: "number", description: "Máximo de itens (padrão 5)" },
    },
    required: ["email"],
    additionalProperties: false,
  },
  schema: z.object({ email: z.string().email(), limit: z.number().int().min(1).max(20).optional() }),
  async run(args, ctx) {
    const { email, limit } = args as { email: string; limit?: number };
    const pagina = await ctx.api.findAssinaturasPorEmail(email, limit ?? 5, ctx.traceId);
    return {
      total: pagina.items.length,
      assinaturas: pagina.items.map((a) => ({
        id: a.id,
        status: a.status,
        statusDescricao: StatusAssinatura[a.status as unknown as number] ?? a.status,
        dataInicioUtc: a.dataInicioUtc,
      })),
    };
  },
};

export const listChargesTool: ToolDefinition = {
  name: "list_charges",
  kind: "read",
  description: "Lista cobranças/faturas de uma assinatura (status, valor, vencimento, pagamento).",
  parameters: {
    type: "object",
    properties: {
      assinaturaId: { type: "string", description: "UUID da assinatura" },
      limit: { type: "number", description: "Máximo de itens (padrão 10)" },
    },
    required: ["assinaturaId"],
    additionalProperties: false,
  },
  schema: z.object({ assinaturaId: z.string().uuid(), limit: z.number().int().min(1).max(50).optional() }),
  async run(args, ctx) {
    const { assinaturaId, limit } = args as { assinaturaId: string; limit?: number };
    const pagina = await ctx.api.listCobrancas(assinaturaId, limit ?? 10, ctx.traceId);
    return {
      total: pagina.items.length,
      cobrancas: pagina.items.map((c) => ({
        id: c.id,
        valor: c.valor,
        status: c.status,
        statusDescricao: StatusCobranca[c.status] ?? c.status,
        vencimentoUtc: c.vencimentoUtc,
        pagoEmUtc: c.pagoEmUtc ?? null,
      })),
    };
  },
};

export const listPlansTool: ToolDefinition = {
  name: "list_plans",
  kind: "read",
  description: "Lista os planos disponíveis (nome, preço mensal, ativo).",
  parameters: { type: "object", properties: {}, additionalProperties: false },
  schema: z.object({}),
  async run(_args, ctx) {
    const pagina = await ctx.api.listPlanos(ctx.traceId);
    return {
      total: pagina.items.length,
      planos: pagina.items.map((p) => ({
        id: p.id,
        nome: p.nome,
        precoMensal: p.precoMensal,
        ativo: p.ativo,
      })),
    };
  },
};
