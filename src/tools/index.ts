export { toolSpec } from "./types.js";
export type { ToolContext, ToolDefinition } from "./types.js";

import { getSubscriptionTool, findSubscriptionsTool, listChargesTool, listPlansTool } from "./read.js";
import { proposeCancelTool, proposeRefundTool, proposeCreatePlanTool } from "./write.js";
import type { ToolDefinition } from "./types.js";

export const tools: ToolDefinition[] = [
  getSubscriptionTool,
  findSubscriptionsTool,
  listChargesTool,
  listPlansTool,
  proposeCancelTool,
  proposeRefundTool,
  proposeCreatePlanTool,
];

export const readTools = tools.filter((t) => t.kind === "read");
export const writeTools = tools.filter((t) => t.kind === "write");

export function findTool(name: string): ToolDefinition | undefined {
  return tools.find((t) => t.name === name);
}
