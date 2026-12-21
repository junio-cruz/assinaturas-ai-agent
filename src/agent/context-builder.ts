import type { ChatMessage } from "../llm/types.js";
import { getPrompt, PROMPT_V1 } from "./prompts/index.js";

export interface BuiltContext {
  messages: ChatMessage[];
  promptVersionId: string;
}

/**
 * Monta o contexto do LLM: system prompt versionado + histórico da thread.
 * Dados externos (retornos de tools) entram como mensagens role=tool,
 * claramente separados das instruções do sistema.
 */
export function buildContext(
  history: ChatMessage[],
  opts: { promptVersionId?: string } = {}
): BuiltContext {
  const prompt = getPrompt(opts.promptVersionId ?? PROMPT_V1.id);

  const messages: ChatMessage[] = [
    { role: "system", content: prompt.content },
    { role: "system", content: `prompt_version_id: ${prompt.id}` },
    ...history,
  ];

  return { messages, promptVersionId: prompt.id };
}
