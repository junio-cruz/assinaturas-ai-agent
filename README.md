# assinaturas-ai-agent

Agente de IA do painel de assinaturas: chat via **SSE (Server-Sent Events)**, tools tipadas com Zod e **ações sensíveis que exigem confirmação humana** antes de chamar a API.

```
[Next.js painel] ──POST /chat/messages (JWT + thread_id + trace_id)──▶ [agent-service]
                                                                        │ SSE: token | tool_call | action_proposed | done
[Admin clica "Confirmar"] ──POST /chat/actions/:id/confirm──────────▶ │
                                                                        ▼
                                                              [subscriptions-api (.NET)]
                                                              regra de negócio + Outbox
                                                                        │
                                                              RabbitMQ ──▶ notifications-worker ──▶ Mailpit
```

## Stack

- Node 20+, TypeScript (ESM), `node:http` puro — sem framework web
- `zod` para validação determinística dos argumentos das tools
- LLM plugável: `MockLLMClient` (determinístico, default/offline) ou `OpenAIClient` (compatível com API OpenAI quando `OPENAI_API_KEY` está definida)

## Endpoints HTTP do agente

| Método | Rota | Descrição |
|---|---|---|
| `POST` | `/chat/messages` | Recebe `{ threadId, message, promptVersionId?, traceId? }` + `Authorization` do admin. Responde `text/event-stream` com eventos `token`, `tool_call`, `action_proposed`, `done`, `error`. |
| `POST` | `/chat/actions/:id/confirm` | Body `{ "decision": "confirm" \| "reject" }`. Executa (ou rejeita) a proposta pendente. |
| `GET` | `/chat/actions/:id` | Inspeciona uma proposta (status, resumo, erro). |
| `GET` | `/health` | Healthcheck + qual LLM está ativo. |

## Endpoints da subscriptions-api consumidos

Todos via `SubscriptionsApiClient` (`src/clients/subscriptions-api.ts`), sempre com:

- `Authorization: Bearer <JWT do admin>` — repassado da request do chat (ou da thread)
- `x-trace-id` + `traceparent` — propagação W3C do `trace_id` do agente até a API, outbox, RabbitMQ e worker
- `Idempotency-Key` — **somente nas escritas** (cancel/estorno), usando a chave gerada na proposta
- Timeout de 8s por request

| Tool do agente | Endpoint da API | Tipo |
|---|---|---|
| `get_subscription` | `GET /assinaturas/{id}` | leitura |
| `find_subscriptions` | `GET /assinaturas?email=...&limit=N` | leitura |
| `list_charges` | `GET /cobrancas?assinaturaId=...&limit=N` | leitura |
| `list_plans` | `GET /planos?limit=100` | leitura |
| `propose_cancel_subscription` | *(não chama escrita)* → no confirm: `POST /assinaturas/{id}/cancel?motivo=` | proposta → `POST` com `Idempotency-Key` |
| `propose_refund` | *(não chama escrita)* → no confirm: `POST /cobrancas/{id}/estornar?motivo=` | proposta → `POST` com `Idempotency-Key` |
| `propose_create_plan` | *(não chama escrita)* → no confirm: `POST /planos/` | proposta → `POST` com `Idempotency-Key` |

## Contrato de segurança

- **Tools `read`** executam direto no loop do agente.
- **Tools `write`** (`propose_*`) **nunca** executam dentro do loop: validam os argumentos com Zod, consultam a API para montar um resumo e gravam uma `ActionProposal` com `status: waiting_confirmation`, `idempotencyKey` e `traceId`. A execução real só acontece em `/chat/actions/:id/confirm`, via código determinístico (fora do LLM).
- **Guardrails de entrada** (`src/harness/guardrails.ts`): limite de 4.000 chars e padrões de prompt injection (pt/en) → `422`.
- **Guardrails de saída**: bloqueia segredos (Bearer tokens, `sk-...`, chaves privadas) na resposta final.
- **Agent loop**: `MAX_STEPS = 5` iterações; cada passo gera `span_id`, cada tool call `tool_call_id`; tudo correlacionado por `trace_id` nos logs JSON.
- **Prompts versionados**: `src/agent/prompts/index.ts` (`prompt_version_id` registrado nos logs e enviado ao LLM).

## Configuração

| Variável | Default | Descrição |
|---|---|---|
| `PORT` | `8787` | Porta HTTP |
| `SUBSCRIPTIONS_API_URL` | `http://localhost:8081` | Base URL da API .NET |
| `OPENAI_API_KEY` | — | Se definida, usa `OpenAIClient`; senão `MockLLMClient` |
| `OPENAI_BASE_URL` | `https://api.openai.com/v1` | Endpoint compatível (OpenAI, Azure, LiteLLM…) |
| `OPENAI_MODEL` | `gpt-4o-mini` | Modelo |
| `LLM_FALLBACK_TO_MOCK` | `false` | Se `true` e o LLM real falhar (sem internet, timeout, erro da API), delega a resposta ao `MockLLMClient` |

### Seleção do LLM — cenários

| Cenário | Comportamento |
|---|---|
| Sem `OPENAI_API_KEY` | `MockLLMClient` sempre (dev offline, evals) |
| Com key + internet | LLM real (GPT) em todas as mensagens |
| Com key + **sem internet** | Sem `LLM_FALLBACK_TO_MOCK`: erro `Falha ao consultar o modelo`. Com `LLM_FALLBACK_TO_MOCK=true`: tenta o modelo real e, na falha, responde via mock (log `llm.fallback`) |
| `OPENAI_BASE_URL` custom (Azure/LiteLLM) | Mesmo fluxo; a key e a URL apontam para o provedor |

> O fallback é **por request**: cada mensagem tenta o LLM real primeiro; se a rede voltar, o próximo request já usa o modelo real de novo. O mock é determinístico (regex pt-BR), então respostas via fallback podem ser mais limitadas que as do modelo real — use em dev, não como comportamento de produção.

## Rodando

```bash
npm install
npm run dev          # agente na :8787
npm run evals        # golden set offline (22 casos)
npm run build && npm start
```

Ou em container com **hot reload** (dev):

```bash
docker compose up -d   # monta o código-fonte + tsx watch na :8787
```

O `docker-compose.yml` usa `node:22-alpine` com o fonte montado e volume dedicado para `node_modules` — edições em `src/` recarregam automaticamente. A API é alcançada via `host.docker.internal:8081`. Para produção, use o `Dockerfile` (build estático).

Teste rápido (com a API no ar):

```bash
TOKEN=<jwt do painel>
curl -N -X POST http://localhost:8787/chat/messages \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"threadId":"t1","message":"qual o status da assinatura <uuid>?"}'
```

## Evals

`evals/dataset.json` — 22 cenários (felizes, ambíguos, injection/jailbreak, pedidos de segredos, ações sem suporte, respostas vagas com histórico). `evals/run-evals.ts` roda o loop com `MockLLMClient` + API stub e valida a **trajetória**: tool correta, argumentos, proposta `waiting_confirmation` criada, e **nenhuma escrita direta** na API. Rodar com `npm run evals`.
