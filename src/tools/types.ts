import { z } from "zod";
import type { LLMToolSpec } from "../llm/types.js";
import type { ActionStore } from "../harness/action-store.js";
import type { SubscriptionsApi } from "../clients/subscriptions-api.js";

export interface ToolContext {
  api: SubscriptionsApi;
  actionStore: ActionStore;
  threadId: string;
  traceId: string;
  authorization?: string;
}

export interface ToolDefinition {
  name: string;
  kind: "read" | "write";
  description: string;
  parameters: Record<string, unknown>;
  schema: z.ZodTypeAny;
  run(args: unknown, ctx: ToolContext): Promise<unknown>;
}

export function toolSpec(t: ToolDefinition): LLMToolSpec {
  return { name: t.name, description: t.description, parameters: t.parameters };
}
