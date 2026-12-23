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

    // Resposta vaga do usuário ("quero fazer isso", "sim", "pode ser"): usa o
    // histórico da thread para dar continuidade ao que foi dito por último.
    if (ehAfirmacaoVaga(texto)) {
      const continuacao = respostaDeContinuacao(messages);
      if (continuacao) return textoFinal(continuacao);
    }

    return textoFinal(
      "Ainda não consigo ajudar com isso. Posso consultar assinaturas, cobranças e planos, " +
        "ou preparar cancelamento, reembolso e criação de plano para confirmação. " +
        "Para outras necessidades, avise o suporte."
    );
  }
}

const AFIRMACAO_RE =
  /^\s*(quero|pode|sim|ok|okay|isso|vamos|claro|bora|pode ser|quero fazer|pode fazer|confirmo|manda|vai|pode sim|quero sim|aceito|combinado|fechado|blz|beleza)\b/i;

function ehAfirmacaoVaga(texto: string): boolean {
  const t = texto.trim();
  if (t.length > 80) return false;
  return AFIRMACAO_RE.test(t) || /fazer isso|fazer esse|essa aç|esse pedido|como (falamos|combinamos|dissemos)/i.test(t);
}

function respostaDeContinuacao(messages: ChatMessage[]): string | null {
  // A última mensagem "user" é a atual — o histórico útil está antes dela.
  const idxUltimoUser = messages.map((m) => m.role).lastIndexOf("user");
  const fim = idxUltimoUser === -1 ? messages.length : idxUltimoUser;

  // Se a última tool retornou uma proposta pendente, o usuário provavelmente
  // quer confirmar — mas a execução exige o botão "Confirmar" no painel.
  for (let i = fim - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.role === "tool") {
      try {
        const data = JSON.parse(m.content) as { status?: string };
        if (data.status === "waiting_confirmation") {
          return (
            "Perfeito! A proposta já está criada e aparece como um cartão nesta conversa — " +
            "clique em **Confirmar** para executar ou **Rejeitar** para descartar."
          );
        }
      } catch {
        // conteúdo de tool não-JSON: ignora
      }
      break;
    }
  }

  // Caso contrário, repete a última orientação do assistente (ex.: dados que faltam).
  for (let i = fim - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.role === "assistant" && m.content?.trim()) {
      const ultima = m.content.trim();
      // Se a última resposta falou de proposta/confirmação, orienta o botão do painel.
      if (/confirma|proposta|waiting_confirmation|pendente de aprova/i.test(ultima)) {
        return (
          "A proposta continua pendente — clique em **Confirmar** no cartão desta conversa " +
          "para executar, ou **Rejeitar** para descartar. Se quiser outra coisa, me diga."
        );
      }
      return `Entendi! ${ultima.slice(0, 300)}`;
    }
    if (m.role === "user") break;
  }

  return null;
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
