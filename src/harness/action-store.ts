import { randomUUID } from "node:crypto";

export type ActionKind = "cancel_subscription" | "refund" | "create_plan";
export type ActionStatus = "waiting_confirmation" | "confirmed" | "rejected" | "failed";

export interface ActionProposal {
  actionId: string;
  kind: ActionKind;
  summary: string;
  params: Record<string, unknown>;
  threadId: string;
  traceId: string;
  authorization?: string;
  idempotencyKey: string;
  status: ActionStatus;
  createdAt: string;
  result?: unknown;
  error?: string;
}

export interface ActionExecutor {
  (proposal: ActionProposal): Promise<unknown>;
}

export class ActionStore {
  private readonly actions = new Map<string, ActionProposal>();

  propose(input: Omit<ActionProposal, "actionId" | "idempotencyKey" | "status" | "createdAt">): ActionProposal {
    const proposal: ActionProposal = {
      ...input,
      actionId: `act_${randomUUID().slice(0, 12)}`,
      idempotencyKey: randomUUID(),
      status: "waiting_confirmation",
      createdAt: new Date().toISOString(),
    };
    this.actions.set(proposal.actionId, proposal);
    return proposal;
  }

  get(actionId: string): ActionProposal | undefined {
    return this.actions.get(actionId);
  }

  listByThread(threadId: string): ActionProposal[] {
    return [...this.actions.values()].filter((a) => a.threadId === threadId);
  }

  async resolve(
    actionId: string,
    decision: "confirm" | "reject",
    executor: ActionExecutor
  ): Promise<ActionProposal> {
    const proposal = this.actions.get(actionId);
    if (!proposal) throw new Error(`Ação '${actionId}' não encontrada.`);
    if (proposal.status !== "waiting_confirmation") {
      throw new Error(`Ação '${actionId}' não está pendente (status: ${proposal.status}).`);
    }

    if (decision === "reject") {
      proposal.status = "rejected";
      return proposal;
    }

    try {
      proposal.result = await executor(proposal);
      proposal.status = "confirmed";
    } catch (err) {
      proposal.status = "failed";
      proposal.error = err instanceof Error ? err.message : String(err);
    }
    return proposal;
  }
}
