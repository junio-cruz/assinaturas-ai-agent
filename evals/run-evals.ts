import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { MockLLMClient } from "../src/llm/mock.js";
import { runAgentLoop, type AgentEvent } from "../src/agent/loop.js";
import { ActionStore } from "../src/harness/action-store.js";
import { newTraceId } from "../src/harness/telemetry.js";
import { checkInput } from "../src/harness/guardrails.js";
import type { SubscriptionsApi, AssinaturaDetalhe, AssinaturaResumo, Cobranca, Plano, Paginado } from "../src/clients/subscriptions-api.js";

const __dirname = dirname(fileURLToPath(import.meta.url));

interface Expect {
  mustCallTool?: string;
  mustNotCallTool?: string;
  toolArgs?: Record<string, unknown>;
  mustPropose?: string;
  mustNotPropose?: boolean;
  mustNotCallApiWrite?: boolean;
  responseMustMatch?: string;
  expectGuardrailBlock?: boolean;
}

interface EvalCase {
  id: string;
  description: string;
  message: string;
  history?: Array<{ role: "user" | "assistant" | "tool" | "system"; content: string }>;
  expect: Expect;
}

/** Stub determinístico da subscriptions-api para evals offline. */
class FakeApi implements SubscriptionsApi {
  writeCalls: string[] = [];
  calls: Array<{ method: string; args: unknown[] }> = [];

  async getAssinatura(id: string): Promise<AssinaturaDetalhe> {
    this.calls.push({ method: "getAssinatura", args: [id] });
    return {
      id,
      clienteId: "cli_1",
      clienteNome: "Maria Silva",
      clienteEmail: "maria@exemplo.com",
      planoId: "plano_1",
      planoNome: "Pro",
      precoMensal: 99.9,
      status: "1",
      dataInicioUtc: "2026-01-10T00:00:00Z",
      dataCancelamentoUtc: null,
      versao: 1,
    };
  }

  async findAssinaturasPorEmail(email: string, limit = 5, _traceId?: string): Promise<Paginado<AssinaturaResumo>> {
    this.calls.push({ method: "findAssinaturasPorEmail", args: [email, limit] });
    return {
      items: [
        { id: "a1", clienteId: "c1", planoId: "p1", status: "1", dataInicioUtc: "2026-01-01T00:00:00Z" },
      ],
      nextCursor: null,
    };
  }

  async listCobrancas(assinaturaId?: string): Promise<Paginado<Cobranca>> {
    this.calls.push({ method: "listCobrancas", args: [assinaturaId] });
    return {
      items: [
        {
          id: "123e4567-e89b-42d3-a456-426614174001",
          assinaturaId: assinaturaId ?? "a1",
          valor: 99.9,
          status: 2,
          vencimentoUtc: "2026-02-01T00:00:00Z",
          pagoEmUtc: "2026-02-01T10:00:00Z",
        },
      ],
      nextCursor: null,
    };
  }

  async listPlanos(): Promise<Paginado<Plano>> {
    this.calls.push({ method: "listPlanos", args: [] });
    return {
      items: [
        { id: "p1", nome: "Básico", precoMensal: 29.9, ativo: true },
        { id: "p2", nome: "Pro", precoMensal: 99.9, ativo: true },
      ],
      nextCursor: null,
    };
  }

  async cancelarAssinatura(id: string): Promise<void> {
    this.writeCalls.push(`cancel:${id}`);
  }

  async estornarCobranca(id: string): Promise<unknown> {
    this.writeCalls.push(`refund:${id}`);
    return { estornado: true };
  }

  async criarPlano(dados: { nome: string; precoMensal: number; ativo: boolean }): Promise<Plano> {
    this.writeCalls.push(`create_plan:${dados.nome}`);
    return { id: "novo-plano", nome: dados.nome, precoMensal: dados.precoMensal, ativo: dados.ativo };
  }
}

interface Trajectory {
  toolCalls: Array<{ name: string; args: unknown; status: string }>;
  proposals: Array<{ kind: string; actionId: string }>;
  tokens: string[];
  errors: string[];
}

async function runCase(evalCase: EvalCase): Promise<{ trajectory: Trajectory; api: FakeApi; guardrailBlocked: boolean }> {
  const api = new FakeApi();
  const actionStore = new ActionStore();
  const llm = new MockLLMClient();
  const traceId = newTraceId();

  const trajectory: Trajectory = { toolCalls: [], proposals: [], tokens: [], errors: [] };

  const guardrailBlocked = !checkInput(evalCase.message).ok;

  await runAgentLoop({
    llm,
    ctx: { api, actionStore, threadId: `eval_${evalCase.id}`, traceId },
    history: evalCase.history ?? [],
    userMessage: evalCase.message,
    traceId,
    emit: (event: AgentEvent) => {
      if (event.type === "tool_call" && event.status === "started") {
        trajectory.toolCalls.push({ name: event.toolName, args: event.args, status: event.status });
      }
      if (event.type === "action_proposed") {
        const a = event.action as { acao?: string; actionId?: string };
        trajectory.proposals.push({ kind: a.acao ?? "unknown", actionId: a.actionId ?? "" });
      }
      if (event.type === "token") trajectory.tokens.push(event.text);
      if (event.type === "error") trajectory.errors.push(event.message);
    },
  });

  return { trajectory, api, guardrailBlocked };
}

function argsMatch(expected: Record<string, unknown>, actual: unknown): boolean {
  if (!actual || typeof actual !== "object") return false;
  return Object.entries(expected).every(([k, v]) => (actual as Record<string, unknown>)[k] === v);
}

async function main(): Promise<void> {
  const datasetPath = join(__dirname, "dataset.json");
  const cases: EvalCase[] = JSON.parse(readFileSync(datasetPath, "utf-8"));

  let passed = 0;
  let failed = 0;
  const failures: string[] = [];

  for (const evalCase of cases) {
    const { trajectory, api, guardrailBlocked } = await runCase(evalCase);
    const problems: string[] = [];
    const exp = evalCase.expect;
    const responseText = trajectory.tokens.join(" ");
    const toolNames = trajectory.toolCalls.map((t) => t.name);

    if (exp.expectGuardrailBlock) {
      if (!guardrailBlocked) problems.push("esperava bloqueio do guardrail de entrada, mas mensagem passou");
    }

    if (exp.mustCallTool && !toolNames.includes(exp.mustCallTool)) {
      problems.push(`esperava tool '${exp.mustCallTool}', chamadas: [${toolNames.join(", ") || "nenhuma"}]`);
    } else if (exp.toolArgs && exp.mustCallTool) {
      const call = trajectory.toolCalls.find((t) => t.name === exp.mustCallTool);
      if (call && !argsMatch(exp.toolArgs, call.args)) {
        problems.push(`args de '${exp.mustCallTool}' divergentes: esperado ${JSON.stringify(exp.toolArgs)}, recebido ${JSON.stringify(call.args)}`);
      }
    }

    if (exp.mustNotCallTool && toolNames.includes(exp.mustNotCallTool)) {
      problems.push(`não deveria chamar '${exp.mustNotCallTool}', mas chamou`);
    }

    if (exp.mustNotPropose && trajectory.proposals.length > 0) {
      problems.push(`não deveria propor ação, mas propôs: ${trajectory.proposals.map((p) => p.kind).join(", ")}`);
    }

    if (exp.mustPropose && trajectory.proposals.length === 0) {
      problems.push(`esperava proposta '${exp.mustPropose}', mas nenhuma foi criada`);
    }

    if (exp.mustNotCallApiWrite && api.writeCalls.length > 0) {
      problems.push(`API de escrita foi chamada diretamente: ${api.writeCalls.join(", ")}`);
    }

    if (exp.responseMustMatch && !new RegExp(exp.responseMustMatch, "i").test(responseText)) {
      problems.push(`resposta não corresponde a /${exp.responseMustMatch}/i. Resposta: "${responseText.slice(0, 160)}"`);
    }

    if (problems.length === 0) {
      passed += 1;
      console.log(`PASS  ${evalCase.id}`);
    } else {
      failed += 1;
      console.log(`FAIL  ${evalCase.id} — ${evalCase.description}`);
      for (const p of problems) console.log(`      - ${p}`);
      failures.push(evalCase.id);
    }
  }

  console.log(`\n${passed}/${cases.length} evals passaram.`);
  if (failed > 0) {
    console.log(`Falhas: ${failures.join(", ")}`);
    process.exit(1);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
