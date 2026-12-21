import type { ChatMessage, LLMClient, LLMResponse } from "../llm/types.js";
import { tools, findTool, toolSpec, type ToolContext } from "../tools/index.js";
import { newSpanId, newToolCallId, log } from "../harness/telemetry.js";
import { checkOutput } from "../harness/guardrails.js";
import { buildContext } from "./context-builder.js";

export const MAX_STEPS = 5;

export type AgentEvent =
  | { type: "token"; text: string }
  | {
      type: "tool_call";
      toolCallId: string;
      toolName: string;
      status: "started" | "finished" | "error";
      detail?: string;
      args?: unknown;
    }
  | { type: "action_proposed"; action: unknown }
  | { type: "error"; message: string }
  | { type: "done"; steps: number; promptVersionId: string };

export interface RunAgentOptions {
  llm: LLMClient;
  ctx: ToolContext;
  history: ChatMessage[];
  userMessage: string;
  promptVersionId?: string;
  traceId: string;
  emit: (event: AgentEvent) => void;
}

export async function runAgentLoop(opts: RunAgentOptions): Promise<void> {
  const { llm, ctx, emit, traceId } = opts;
  const spanId = newSpanId();

  const { messages, promptVersionId } = buildContext(opts.history, {
    promptVersionId: opts.promptVersionId,
  });
  messages.push({ role: "user", content: opts.userMessage });

  const toolSpecs = tools.map(toolSpec);
  let steps = 0;

  while (steps < MAX_STEPS) {
    steps += 1;
    log("llm.request", { trace_id: traceId, span_id: spanId, step: steps });

    let response: LLMResponse;
    try {
      response = await llm.chat(messages, toolSpecs, traceId);
    } catch (err) {
      emit({ type: "error", message: `Falha ao consultar o modelo: ${errMsg(err)}` });
      emit({ type: "done", steps, promptVersionId });
      return;
    }

    if (response.toolCalls.length === 0) {
      const text = sanitizeOutput(response.content ?? "");
      if (text) emit({ type: "token", text });
      emit({ type: "done", steps, promptVersionId });
      return;
    }

    messages.push({
      role: "assistant",
      content: response.content ?? "",
    });

    for (const call of response.toolCalls) {
      const toolCallId = call.id ?? newToolCallId();
      const tool = findTool(call.name);

      if (!tool) {
        emit({
          type: "tool_call",
          toolCallId,
          toolName: call.name,
          status: "error",
          detail: "tool desconhecida",
        });
        messages.push({
          role: "tool",
          tool_call_id: toolCallId,
          name: call.name,
          content: JSON.stringify({ erro: `Tool '${call.name}' não existe.` }),
        });
        continue;
      }

      emit({ type: "tool_call", toolCallId, toolName: tool.name, status: "started", args: call.arguments });
      log("tool.call", { trace_id: traceId, tool_call_id: toolCallId, tool: tool.name, kind: tool.kind });

      let result: unknown;
      try {
        const parsed = tool.schema.safeParse(call.arguments ?? {});
        if (!parsed.success) {
          throw new Error(`Argumentos inválidos: ${parsed.error.issues.map((i) => i.message).join("; ")}`);
        }
        result = await tool.run(parsed.data, ctx);
        log("tool.result", { trace_id: traceId, tool_call_id: toolCallId, ok: true });
      } catch (err) {
        result = { erro: errMsg(err) };
        log("tool.result", { trace_id: traceId, tool_call_id: toolCallId, ok: false, error: errMsg(err) });
        emit({ type: "tool_call", toolCallId, toolName: tool.name, status: "error", detail: errMsg(err) });
      }

      if (tool.kind === "write" && isProposal(result)) {
        emit({ type: "action_proposed", action: result });
      }

      emit({ type: "tool_call", toolCallId, toolName: tool.name, status: "finished" });
      messages.push({
        role: "tool",
        tool_call_id: toolCallId,
        name: tool.name,
        content: JSON.stringify(result),
      });
    }
  }

  emit({
    type: "token",
    text: "Atingi o limite de passos para esta consulta. Tente reformular o pedido ou dividir em perguntas menores.",
  });
  emit({ type: "done", steps, promptVersionId });
}

function isProposal(result: unknown): result is { status: string; actionId: string } {
  return (
    typeof result === "object" &&
    result !== null &&
    (result as { status?: string }).status === "waiting_confirmation"
  );
}

function sanitizeOutput(text: string): string {
  const check = checkOutput(text);
  if (!check.ok) {
    log("guardrail.output_blocked", { violations: check.violations });
    return "[Resposta bloqueada pelo guardrail de saída.]";
  }
  return text;
}

function errMsg(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
