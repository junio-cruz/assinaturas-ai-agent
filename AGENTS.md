# AGENTS.md — assinaturas-ai-agent

Assistente de IA do painel de assinaturas. TypeScript (Node 20+, ESM), sem framework web — HTTP puro em `node:http`.

## Comandos

```bash
npm install          # instala deps (zod)
npm run dev          # tsx watch src/server.ts (porta 8787)
npm run build        # tsc → dist/
npm start            # node dist/server.js
npm run evals        # tsx evals/run-evals.ts (golden set offline, LLM mock)
npm run typecheck    # tsc --noEmit
```

## Arquitetura

```
src/
  server.ts               # HTTP: POST /chat/messages (SSE), POST /chat/actions/:id/confirm, GET /health
  agent/
    loop.ts               # Agent loop, MAX_STEPS=5, emite AgentEvent (token/tool_call/action_proposed/done)
    context-builder.ts    # system prompt versionado + histórico da thread
    prompts/index.ts      # PROMPT_V1 (prompt_version_id)
    thread-store.ts       # histórico em memória por threadId (max 50 msgs)
  harness/
    guardrails.ts         # checkInput (injeção, tamanho) / checkOutput (vazamento de segredos)
    action-store.ts       # propostas waiting_confirmation + idempotency_key + resolve()
    telemetry.ts          # trace_id/span_id/tool_call_id + logs JSON
  tools/
    types.ts              # ToolDefinition { kind: read|write, schema Zod, run }
    read.ts               # get_subscription, find_subscriptions, list_charges, list_plans
    write.ts              # propose_cancel_subscription, propose_refund, propose_create_plan → SÓ criam proposta
    index.ts              # registry
  clients/
    subscriptions-api.ts  # HTTP client: Bearer, Idempotency-Key, x-trace-id/traceparent, timeout 8s
    llm/                  # LLMClient: mock.ts (determinístico) e openai.ts (OPENAI_API_KEY)
evals/
  dataset.json            # 16 casos: felizes, ambíguos, injection/jailbreak
  run-evals.ts            # valida trajetória (tool certa, args, proposta, sem escrita direta)
```

## Regras invioláveis

1. **Tools `write` nunca executam no loop.** Só criam `ActionProposal` (`waiting_confirmation`). A execução real acontece em `POST /chat/actions/:id/confirm` → `ActionStore.resolve()` → chamada determinística à API com `Idempotency-Key` + `traceparent`.
2. **Todo argumento do LLM passa por `schema.parse` (Zod)** antes de virar HTTP.
3. **`MAX_STEPS = 5`** no loop; timeout de 8s por request HTTP; 20s no LLM.
4. **Correlação:** cada request gera `trace_id`; headers `x-trace-id` e `traceparent` vão para a API .NET, que propaga via outbox → RabbitMQ → worker.
5. **Guardrails:** entrada valida tamanho (4k chars) e padrões de prompt injection; saída bloqueia segredos (Bearer/sk-/chaves).
6. **LLM:** sem `OPENAI_API_KEY` usa `MockLLMClient` determinístico (regex pt-BR). Com a key, usa `OpenAIClient` (modelo `OPENAI_MODEL`, default `gpt-4o-mini`).

## Convenções

- Respostas e docs em **pt-BR**.
- ESM com `.js` nos imports relativos (`"./types.js"`).
- Sem estado global mutável fora de `server.ts` (ThreadStore/ActionStore são singletons lá).
- Evals validam **trajetória** (tool chamada, args, proposta criada, escrita nunca direta), não só o texto final.
- Ao adicionar tool: definir `kind` corretamente, schema Zod estrito (`additionalProperties: false`), e caso no `evals/dataset.json`.
