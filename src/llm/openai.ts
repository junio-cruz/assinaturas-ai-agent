import type { ChatMessage, LLMClient, LLMResponse, LLMToolSpec } from "./types.js";

const DEFAULT_BASE_URL = "https://api.openai.com/v1";
const DEFAULT_MODEL = "gpt-4o-mini";

interface OpenAIChatMessage {
  role: string;
  content: string | null;
  tool_call_id?: string;
  name?: string;
  tool_calls?: Array<{
    id: string;
    type: "function";
    function: { name: string; arguments: string };
  }>;
}

export class OpenAIClient implements LLMClient {
  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly model: string;

  constructor() {
    this.apiKey = process.env.OPENAI_API_KEY ?? "";
    this.baseUrl = process.env.OPENAI_BASE_URL ?? DEFAULT_BASE_URL;
    this.model = process.env.OPENAI_MODEL ?? DEFAULT_MODEL;
  }

  async chat(messages: ChatMessage[], tools: LLMToolSpec[], traceId: string): Promise<LLMResponse> {
    const body = {
      model: this.model,
      messages: messages.map(toOpenAIMessage),
      tools: tools.map((t) => ({
        type: "function",
        function: { name: t.name, description: t.description, parameters: t.parameters },
      })),
      tool_choice: "auto",
    };

    const response = await fetch(`${this.baseUrl}/chat/completions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${this.apiKey}`,
        "x-trace-id": traceId,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(20_000),
    });

    if (!response.ok) {
      const text = await response.text().catch(() => "");
      throw new Error(`OpenAI API ${response.status}: ${text.slice(0, 300)}`);
    }

    const json = (await response.json()) as {
      choices?: Array<{
        message?: {
          content?: string | null;
          tool_calls?: Array<{
            id: string;
            function: { name: string; arguments: string };
          }>;
        };
      }>;
    };

    const message = json.choices?.[0]?.message;
    const toolCalls = (message?.tool_calls ?? []).map((tc) => ({
      id: tc.id,
      name: tc.function.name,
      arguments: safeParseArgs(tc.function.arguments),
    }));

    return { content: message?.content ?? null, toolCalls };
  }
}

function toOpenAIMessage(m: ChatMessage): OpenAIChatMessage {
  const base: OpenAIChatMessage = { role: m.role, content: m.content };
  if (m.role === "tool") {
    base.tool_call_id = m.tool_call_id;
    base.name = m.name;
  }
  return base;
}

function safeParseArgs(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return {};
  }
}
