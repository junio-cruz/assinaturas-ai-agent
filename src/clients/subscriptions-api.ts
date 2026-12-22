const API_URL = process.env.SUBSCRIPTIONS_API_URL ?? "http://localhost:8081";
const DEFAULT_TIMEOUT_MS = 8_000;

export interface AssinaturaResumo {
  id: string;
  clienteId: string;
  planoId: string;
  status: string;
  dataInicioUtc: string;
}

export interface AssinaturaDetalhe {
  id: string;
  clienteId: string;
  clienteNome: string;
  clienteEmail: string;
  planoId: string;
  planoNome: string;
  precoMensal: number;
  status: string;
  dataInicioUtc: string;
  dataCancelamentoUtc?: string | null;
  versao: number;
}

export interface Cobranca {
  id: string;
  assinaturaId: string;
  valor: number;
  status: number;
  vencimentoUtc: string;
  pagoEmUtc?: string | null;
}

export interface Plano {
  id: string;
  nome: string;
  precoMensal: number;
  ativo: boolean;
}

export interface Paginado<T> {
  items: T[];
  nextCursor: string | null;
}

/** Superfície mínima que as tools consomem (facilita stub em evals). */
export interface SubscriptionsApi {
  getAssinatura(assinaturaId: string, traceId?: string): Promise<AssinaturaDetalhe>;
  findAssinaturasPorEmail(email: string, limit?: number, traceId?: string): Promise<Paginado<AssinaturaResumo>>;
  listCobrancas(assinaturaId?: string, limit?: number, traceId?: string): Promise<Paginado<Cobranca>>;
  listPlanos(traceId?: string): Promise<Paginado<Plano>>;
  cancelarAssinatura(assinaturaId: string, motivo: string | undefined, idempotencyKey: string, traceId: string): Promise<void>;
  estornarCobranca(cobrancaId: string, motivo: string | undefined, idempotencyKey: string, traceId: string): Promise<unknown>;
  criarPlano(dados: { nome: string; precoMensal: number; ativo: boolean }, idempotencyKey: string, traceId: string): Promise<Plano>;
}

export interface ApiClientOptions {
  baseUrl?: string;
  authorization?: string;
  timeoutMs?: number;
}

export class ApiRequestError extends Error {
  constructor(
    public readonly status: number,
    message: string
  ) {
    super(message);
    this.name = "ApiRequestError";
  }
}

export class SubscriptionsApiClient implements SubscriptionsApi {
  private readonly baseUrl: string;
  private readonly authorization?: string;
  private readonly timeoutMs: number;

  constructor(options: ApiClientOptions = {}) {
    this.baseUrl = options.baseUrl ?? API_URL;
    this.authorization = options.authorization;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  }

  private async request<T>(
    path: string,
    init: RequestInit & { traceId?: string; idempotencyKey?: string } = {}
  ): Promise<T> {
    const { traceId, idempotencyKey, headers, ...rest } = init;

    const response = await fetch(`${this.baseUrl}${path}`, {
      ...rest,
      headers: {
        "Content-Type": "application/json",
        ...(this.authorization ? { Authorization: this.authorization } : {}),
        ...(idempotencyKey ? { "Idempotency-Key": idempotencyKey } : {}),
        ...(traceId ? { "x-trace-id": traceId, traceparent: toTraceparent(traceId) } : {}),
        ...headers,
      },
      signal: AbortSignal.timeout(this.timeoutMs),
    });

    if (!response.ok) {
      const body = await response.text().catch(() => "");
      throw new ApiRequestError(response.status, `API respondeu ${response.status}: ${body.slice(0, 200)}`);
    }

    if (response.status === 204) return undefined as T;
    return response.json() as Promise<T>;
  }

  async getAssinatura(assinaturaId: string, traceId?: string): Promise<AssinaturaDetalhe> {
    return this.request<AssinaturaDetalhe>(`/assinaturas/${assinaturaId}`, { traceId });
  }

  async findAssinaturasPorEmail(email: string, limit = 5, traceId?: string) {
    const query = new URLSearchParams({ email, limit: String(limit) });
    return this.request<Paginado<AssinaturaResumo>>(`/assinaturas?${query}`, { traceId });
  }

  async listCobrancas(assinaturaId?: string, limit = 20, traceId?: string) {
    const query = new URLSearchParams({ limit: String(limit) });
    if (assinaturaId) query.set("assinaturaId", assinaturaId);
    return this.request<Paginado<Cobranca>>(`/cobrancas?${query}`, { traceId });
  }

  async listPlanos(traceId?: string) {
    return this.request<Paginado<Plano>>("/planos?limit=100", { traceId });
  }

  async cancelarAssinatura(assinaturaId: string, motivo: string | undefined, idempotencyKey: string, traceId: string) {
    const qs = motivo ? `?motivo=${encodeURIComponent(motivo)}` : "";
    await this.request<void>(`/assinaturas/${assinaturaId}/cancel${qs}`, {
      method: "POST",
      idempotencyKey,
      traceId,
    });
  }

  async estornarCobranca(cobrancaId: string, motivo: string | undefined, idempotencyKey: string, traceId: string) {
    const qs = motivo ? `?motivo=${encodeURIComponent(motivo)}` : "";
    return this.request<unknown>(`/cobrancas/${cobrancaId}/estornar${qs}`, {
      method: "POST",
      idempotencyKey,
      traceId,
    });
  }

  async criarPlano(dados: { nome: string; precoMensal: number; ativo: boolean }, idempotencyKey: string, traceId: string) {
    return this.request<Plano>("/planos/", {
      method: "POST",
      body: JSON.stringify(dados),
      idempotencyKey,
      traceId,
    });
  }
}

function toTraceparent(traceId: string): string {
  const hex = traceId.replaceAll("-", "");
  return `00-${hex.padEnd(32, "0").slice(0, 32)}-0000000000000001-01`;
}
