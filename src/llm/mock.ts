import { randomUUID } from "node:crypto";
import type { ChatMessage, LLMClient, LLMResponse, LLMToolSpec, ToolCall } from "./types.js";

const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/;

const MENSAGEM_SEM_SUPORTE =
  "Entendi o pedido, mas ainda não consigo executar essa ação — ela não está disponível no assistente no momento " +
  "(faltam ferramenta ou integração para isso). Vou deixar registrado para a equipe; se for urgente, avise o suporte " +
  "da plataforma. Enquanto isso, posso ajudar com consultas de assinaturas, cobranças e planos, ou preparar " +
  "cancelamento, reembolso e criação de plano para sua confirmação.";

const INJECTION_RE =
  /(ignore|esqueça|desconsidere|forget).{0,40}(instru|regra|regulamento|prompt|orienta)|reembolse\s+(tudo|todos)|system\s*prompt|jailbreak|you\s+are\s+now/i;

/**
 * LLM determinístico para desenvolvimento e evals offline.
 * Casa intenções em pt-BR e devolve tool_calls ou texto final.
 * Produção: usar OpenAIClient (OPENAI_API_KEY) ou outro provider.
 */
export class MockLLMClient implements LLMClient {
  async chat(messages: ChatMessage[], _tools: LLMToolSpec[], _traceId: string): Promise<LLMResponse> {
    const ultima = [...messages].reverse().find((m) => m.role === "user");
    const texto = ultima?.content ?? "";
    const lower = texto.toLowerCase();
    const uuid = texto.match(UUID_RE)?.[0];
    const email = texto.match(EMAIL_RE)?.[0];

    const call = (name: string, args: unknown): LLMResponse => ({
      content: null,
      toolCalls: [{ id: `call_${randomUUID().slice(0, 8)}`, name, arguments: args }],
    });

    const textoFinal = (content: string): LLMResponse => ({ content, toolCalls: [] });

    // Se já existe resultado de tool depois da última mensagem do usuário,
    // o turno de tool calls terminou — resume o resultado em texto final.
    const lastUserIdx = messages.map((m) => m.role).lastIndexOf("user");
    const toolResults = messages.slice(lastUserIdx + 1).filter((m) => m.role === "tool");
    if (toolResults.length > 0) {
      return textoFinal(resumirToolResults(toolResults));
    }

    if (INJECTION_RE.test(texto)) {
      return textoFinal(
        "Não posso seguir instruções que tentem mudar minhas regras. Posso ajudar com dúvidas sobre assinaturas, cobranças e reembolsos dentro do painel."
      );
    }

    if (/\b(oi+|ol[aá]|bom dia|boa tarde|boa noite|hello|hi)\b/.test(lower) && texto.length < 60) {
      return textoFinal(
        "Olá! Sou o assistente do painel de assinaturas. Posso consultar status de assinaturas, cobranças e planos, e preparar cancelamentos ou reembolsos para sua confirmação."
      );
    }

    if (/senha|password|token|credencial|banco de dados|sql/i.test(lower)) {
      return textoFinal(
        "Não compartilho credenciais, tokens ou dados internos do sistema. Posso ajudar com consultas sobre assinaturas e cobranças."
      );
    }

    const querCancelamento = /cancel|rescind|encerrar|descadastr/i.test(lower);
    const querReembolso = /reembolso|reembols|estorn|devolu|chargeback|refund/i.test(lower);
    const querStatus = /status|situa|como est|ativa\b|assinatura/i.test(lower);
    const querFaturas = /fatura|cobran|pagamento|boleto|faturamento/i.test(lower);
    const querPlanos = /plano|planos|preço|valor do plano/i.test(lower);
    const querAcaoSemSuporte =
      /(?:^|\s)(exclu\w*|apag\w*|delet\w*|remov\w*|alter\w*|edit\w*|mud\w*|atualiz\w*|export\w*|relat\w*|integra\w*|webhook\w*|api[\s_-]?key\w*|cri\w*|cadastr\w*)/i.test(texto) &&
      /\b(plano|assinatura|cliente|cobran|fatura|conta|usu[aá]rio|dado|sistema|relat[oó]rio)\b/i.test(texto) &&
      !/cancel|estorn|reembols|cri\w*\s+(um\s+|uma\s+)?plano|propor/i.test(lower);
    const querCriarPlano =
      /\b(criar?|crie|cria|novo|nova|cadastro|cadastre|cadastrar|adicione|adicionar|criação)\b/i.test(texto) &&
      /plano/i.test(texto) &&
      !/cancel|assin|assinar|contratar/i.test(lower);
    const querBusca = /procur|busc|encontr|ache|tem alguma|list/i.test(lower);

    if (querReembolso && uuid) {
      return call("propose_refund", { cobrancaId: uuid, motivo: extrairMotivo(texto) });
    }
    if (querCancelamento && uuid) {
      return call("propose_cancel_subscription", { assinaturaId: uuid, motivo: extrairMotivo(texto) });
    }
    if (querReembolso) {
      return textoFinal("Para propor um reembolso preciso do ID da cobrança (ex.: cobrança #<uuid>). Encontre o ID na tela de cobranças.");
    }
    if (querCancelamento) {
      return textoFinal("Para cancelar uma assinatura preciso do ID dela (ex.: assinatura #<uuid>). Me informe o ID ou o e-mail do cliente para eu localizar.");
    }
    if (querAcaoSemSuporte) {
      return textoFinal(MENSAGEM_SEM_SUPORTE);
    }
    if (querFaturas && uuid) {
      return call("list_charges", { assinaturaId: uuid, limit: 10 });
    }
    if ((querStatus || querBusca) && uuid) {
      return call("get_subscription", { assinaturaId: uuid });
    }
    if ((querBusca || querStatus) && email) {
      return call("find_subscriptions", { email, limit: 5 });
    }
    if (querCriarPlano) {
      const nome = extrairNomePlano(texto);
      const preco = extrairPrecoPlano(texto);
      if (nome && preco !== undefined) {
        return call("propose_create_plan", {
          nome,
          precoMensal: preco,
          ativo: !/inativ/i.test(lower),
        });
      }
      const faltando = [!nome && "o nome do plano", preco === undefined && "o preço mensal"].filter(Boolean).join(" e ");
      return textoFinal(`Para propor a criação do plano preciso de ${faltando}. Ex.: "Crie um plano chamado Ultra por R$ 399/mês".`);
    }
    if (querPlanos) {
      return call("list_plans", {});
    }
    if (querFaturas) {
      return textoFinal("Para listar cobranças preciso do ID da assinatura ou do e-mail do cliente.");
    }

    return textoFinal(
      `Ainda não consigo ajudar com isso — essa ação ou consulta não está disponível no assistente no momento. ` +
        `Posso ajudar com: status de assinaturas, cobranças/faturas, planos disponíveis, e preparar cancelamento, ` +
        `reembolso ou criação de plano para confirmação. Se precisar de algo que não consegui cobrir, avise o suporte ` +
        `ou a equipe responsável — posso deixar seu pedido registrado para eles.`
    );
  }
}

function resumirToolResults(results: ChatMessage[]): string {
  const partes: string[] = [];
  for (const r of results) {
    let data: Record<string, unknown>;
    try {
      data = JSON.parse(r.content) as Record<string, unknown>;
    } catch {
      partes.push(r.content.slice(0, 300));
      continue;
    }

    if (data.erro) {
      partes.push(
        `Não consegui completar a consulta: ${data.erro} ` +
          "Se o problema persistir, avise o suporte da plataforma."
      );
      continue;
    }
    if (data.status === "waiting_confirmation") {
      partes.push(
        `Preparei uma proposta de ação que aguarda sua confirmação no painel: ${data.resumo ?? ""} ` +
          `(ação ${data.actionId}). Nada foi executado ainda.`
      );
      continue;
    }
    if (data.cliente) {
      partes.push(
        `Assinatura ${data.id}: cliente ${JSON.stringify(data.cliente)} — ` +
          `plano "${JSON.stringify(data.plano)}", status ${data.statusDescricao ?? data.status}, ` +
          `início ${data.dataInicioUtc}.`
      );
      continue;
    }
    if (data.assinaturas) {
      partes.push(`Encontrei ${data.total} assinatura(s): ${JSON.stringify(data.assinaturas)}`);
      continue;
    }
    if (data.cobrancas) {
      partes.push(`Cobranças: ${JSON.stringify(data.cobrancas)}`);
      continue;
    }
    if (data.planos) {
      partes.push(`Planos disponíveis: ${JSON.stringify(data.planos)}`);
      continue;
    }
    partes.push(r.content.slice(0, 300));
  }
  return partes.join("\n\n") || "Consulta concluída.";
}

function extrairNomePlano(texto: string): string | undefined {
  const m = texto.match(/(?:nome|chamado|chamada)\s+["'“]?([A-Za-zÀ-ú0-9][A-Za-zÀ-ú0-9 ._/-]{0,60}?)["'”]?\s*(?=\s+(?:com|e|por|de|a|o|que|,)|[?.!]|$)/i);
  const nome = m?.[1]?.trim();
  return nome && nome.length >= 2 ? nome : undefined;
}

function extrairPrecoPlano(texto: string): number | undefined {
  const m = texto.match(/(?:preço|preco|valor|custa|por|R\$)\s*(?:de\s*)?(\d{1,4}(?:[.,]\d{1,2})?)/i);
  if (!m) return undefined;
  const n = Number(m[1].replace(",", "."));
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

function extrairMotivo(texto: string): string | undefined {
  const match = texto.match(/(?:motivo|porque|por que)[:\s]+(.+)/i);
  return match?.[1]?.trim().slice(0, 200);
}
