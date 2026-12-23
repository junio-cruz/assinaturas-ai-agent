import type { ChatMessage, LLMClient, LLMResponse, LLMToolSpec } from "./types.js";
import { log } from "../harness/telemetry.js";

/**
 * Wrapper que tenta o LLM primário (ex.: OpenAI) e, em caso de falha de rede,
 * timeout ou erro da API, delega para o LLM secundário (MockLLMClient).
 * Ativado por LLM_FALLBACK_TO_MOCK=true — útil em dev local sem internet.
 */
export class FallbackLLMClient implements LLMClient {
  constructor(
    private readonly primary: LLMClient,
    private readonly fallback: LLMClient
  ) {}

  async chat(messages: ChatMessage[], tools: LLMToolSpec[], traceId: string): Promise<LLMResponse> {
    try {
      return await this.primary.chat(messages, tools, traceId);
    } catch (err) {
      log("llm.fallback", {
        trace_id: traceId,
        primary: this.primary.constructor.name,
        fallback: this.fallback.constructor.name,
        error: err instanceof Error ? err.message : String(err),
      });
      return this.fallback.chat(messages, tools, traceId);
    }
  }
}
