export function newTraceId(): string {
  return crypto.randomUUID();
}

export function newSpanId(): string {
  return crypto.randomUUID().replaceAll("-", "").slice(0, 16);
}

export function newToolCallId(): string {
  return `tool_${crypto.randomUUID().slice(0, 12)}`;
}

export function parseTraceparent(header: string | undefined): string | null {
  if (!header) return null;
  const partes = header.split("-");
  if (partes.length >= 4 && partes[1].length === 32) {
    const t = partes[1];
    return `${t.slice(0, 8)}-${t.slice(8, 12)}-${t.slice(12, 16)}-${t.slice(16, 20)}-${t.slice(20)}`;
  }
  return null;
}

export function toTraceparent(traceId: string, spanId = "0000000000000001"): string {
  const hex = traceId.replaceAll("-", "");
  return `00-${hex.padEnd(32, "0").slice(0, 32)}-${spanId.padEnd(16, "0").slice(0, 16)}-01`;
}

export function log(event: string, fields: Record<string, unknown> = {}): void {
  console.log(JSON.stringify({ ts: new Date().toISOString(), event, ...fields }));
}
