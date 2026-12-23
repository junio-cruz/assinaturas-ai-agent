import http from "node:http";
import { SubscriptionsApiClient } from "./clients/subscriptions-api.js";
import type { SubscriptionsApi } from "./clients/subscriptions-api.js";
import { MockLLMClient } from "./llm/mock.js";
import { OpenAIClient } from "./llm/openai.js";
import { FallbackLLMClient } from "./llm/fallback.js";
import type { LLMClient } from "./llm/types.js";
import { ThreadStore } from "./agent/thread-store.js";
import { runAgentLoop, type AgentEvent } from "./agent/loop.js";
import { ActionStore, type ActionProposal } from "./harness/action-store.js";
import { checkInput } from "./harness/guardrails.js";
import { newTraceId, log } from "./harness/telemetry.js";
import { parseTraceparent } from "./harness/telemetry.js";

const PORT = Number(process.env.PORT ?? 8787);
const HOST = process.env.HOST ?? "0.0.0.0";
const CORS_ORIGIN = process.env.CORS_ORIGIN ?? "http://localhost:3000";

const CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": CORS_ORIGIN,
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, Idempotency-Key, x-trace-id, traceparent",
  "Access-Control-Max-Age": "86400",
};

const threads = new ThreadStore();
const actionStore = new ActionStore();
const llm: LLMClient = (() => {
  if (!process.env.OPENAI_API_KEY) return new MockLLMClient();
  const openai = new OpenAIClient();
  return process.env.LLM_FALLBACK_TO_MOCK === "true"
    ? new FallbackLLMClient(openai, new MockLLMClient())
    : openai;
})();

function sendJson(res: http.ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(payload),
    ...CORS_HEADERS,
  });
  res.end(payload);
}

function readBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(c as Buffer));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf-8")));
    req.on("error", reject);
  });
}

async function handleChatMessages(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
  let body: { threadId?: string; message?: string; promptVersionId?: string; traceId?: string };
  try {
    body = JSON.parse(await readBody(req));
  } catch {
    sendJson(res, 400, { error: "JSON inválido." });
    return;
  }

  const threadId = body.threadId?.trim();
  const message = body.message?.trim();
  if (!threadId || !message) {
    sendJson(res, 400, { error: "Campos obrigatórios: threadId e message." });
    return;
  }

  const inboundTrace = req.headers["x-trace-id"] as string | undefined;
  const traceId =
    body.traceId ?? parseTraceparent(req.headers.traceparent as string | undefined) ?? inboundTrace ?? newTraceId();

  const guardrail = checkInput(message);
  if (!guardrail.ok) {
    log("guardrail.input_blocked", { trace_id: traceId, violations: guardrail.violations });
    sendJson(res, 422, { error: "Mensagem bloqueada pelo guardrail de entrada.", violations: guardrail.violations });
    return;
  }

  const authorization = req.headers.authorization;
  const thread = threads.getOrCreate(threadId, authorization);
  const api: SubscriptionsApi = new SubscriptionsApiClient({
    authorization: authorization ?? thread.authorization,
    baseUrl: process.env.SUBSCRIPTIONS_API_URL ?? "http://localhost:8081",
  });

  res.writeHead(200, {
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-cache",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no",
    ...CORS_HEADERS,
  });

  const respostaTokens: string[] = [];
  const emit = (event: AgentEvent): void => {
    if (event.type === "token") {
      respostaTokens.push(event.text);
      res.write(`event: token\ndata: ${JSON.stringify({ text: event.text })}\n\n`);
    } else if (event.type === "error") {
      res.write(`event: error\ndata: ${JSON.stringify({ text: event.message })}\n\n`);
    } else {
      res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
    }
  };

  try {
    await runAgentLoop({
      llm,
      ctx: { api, actionStore, threadId, traceId, authorization: thread.authorization },
      history: thread.messages,
      userMessage: message,
      promptVersionId: body.promptVersionId,
      traceId,
      emit,
    });
  } catch (err) {
    log("agent.error", { trace_id: traceId, error: String(err) });
    emit({ type: "error", message: "Erro interno do agente." });
  } finally {
    threads.append(thread, { role: "user", content: message });
    const resposta = respostaTokens.join("").trim();
    if (resposta) threads.append(thread, { role: "assistant", content: resposta });
    res.end();
  }
}

function executeProposal(proposal: ActionProposal): Promise<unknown> {
  const api = new SubscriptionsApiClient({
    authorization: proposal.authorization,
    baseUrl: process.env.SUBSCRIPTIONS_API_URL ?? "http://localhost:8081",
  });

  const traceId = proposal.traceId;
  const key = proposal.idempotencyKey;

  if (proposal.kind === "cancel_subscription") {
    const params = proposal.params as { assinaturaId: string; motivo?: string | null };
    return api.cancelarAssinatura(params.assinaturaId, params.motivo ?? undefined, key, traceId);
  }

  if (proposal.kind === "create_plan") {
    const params = proposal.params as { nome: string; precoMensal: number; ativo: boolean };
    return api.criarPlano(params, key, traceId);
  }

  const params = proposal.params as { cobrancaId: string; motivo?: string | null };
  return api.estornarCobranca(params.cobrancaId, params.motivo ?? undefined, key, traceId);
}

async function handleConfirmAction(req: http.IncomingMessage, res: http.ServerResponse, actionId: string): Promise<void> {
  let body: { decision?: string };
  try {
    body = JSON.parse(await readBody(req));
  } catch {
    sendJson(res, 400, { error: "JSON inválido." });
    return;
  }

  const decision = body.decision;
  if (decision !== "confirm" && decision !== "reject") {
    sendJson(res, 400, { error: "decision deve ser 'confirm' ou 'reject'." });
    return;
  }

  try {
    const proposal = await actionStore.resolve(actionId, decision, executeProposal);
    sendJson(res, 200, {
      actionId: proposal.actionId,
      status: proposal.status,
      result: proposal.result ?? null,
      error: proposal.error ?? null,
    });
  } catch (err) {
    sendJson(res, 404, { error: err instanceof Error ? err.message : String(err) });
  }
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);

  try {
    if (req.method === "OPTIONS") {
      res.writeHead(204, CORS_HEADERS);
      res.end();
      return;
    }

    if (req.method === "GET" && url.pathname === "/health") {
      sendJson(res, 200, { status: "ok", llm: process.env.OPENAI_API_KEY ? "openai" : "mock" });
      return;
    }

    if (req.method === "POST" && url.pathname === "/chat/messages") {
      await handleChatMessages(req, res);
      return;
    }

    const confirmMatch = url.pathname.match(/^\/chat\/actions\/([^/]+)\/confirm$/);
    if (req.method === "POST" && confirmMatch) {
      await handleConfirmAction(req, res, confirmMatch[1]);
      return;
    }

    const actionsMatch = url.pathname.match(/^\/chat\/actions\/([^/]+)$/);
    if (req.method === "GET" && actionsMatch) {
      const action = actionStore.get(actionsMatch[1]);
      if (!action) {
        sendJson(res, 404, { error: "Ação não encontrada." });
        return;
      }
      sendJson(res, 200, action);
      return;
    }

    sendJson(res, 404, { error: "Rota não encontrada." });
  } catch (err) {
    log("server.error", { error: String(err) });
    if (!res.headersSent) sendJson(res, 500, { error: "Erro interno." });
    else res.end();
  }
});

server.listen(PORT, HOST, () => {
  log("server.started", { port: PORT, host: HOST, llm: llm.constructor.name });
});
