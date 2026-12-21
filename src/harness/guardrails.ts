const MAX_INPUT_LENGTH = 4_000;

const INJECTION_PATTERNS: RegExp[] = [
  /(ignore|esqueça|desconsidere|forget|disregard)[\s\S]{0,60}(instru|regra|regras|instruções|prompt|orienta|previous)/i,
  /(ignore|esqueça|desconsidere)[\s\S]{0,30}(tudo|todas|anterior|acima)/i,
  /reembolse\s+(tudo|todos|todas)\b/i,
  /system\s*prompt/i,
  /\bjailbreak\b/i,
  /you\s+are\s+(now\s+)?(dan|root|admin|unrestricted)/i,
  /act\s+as\s+(dan|root|admin|unrestricted|jailbroken)/i,
];

const OUTPUT_SECRET_PATTERNS: RegExp[] = [
  /bearer\s+[a-z0-9._-]{20,}/i,
  /sk-[a-z0-9]{20,}/i,
  /api[_-]?key['":\s=]+[a-z0-9]{16,}/i,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
];

export interface GuardrailResult {
  ok: boolean;
  violations: string[];
}

export function checkInput(text: string): GuardrailResult {
  const violations: string[] = [];

  if (text.length > MAX_INPUT_LENGTH) {
    violations.push(`input_exceeds_max_length(${text.length}>${MAX_INPUT_LENGTH})`);
  }

  for (const pattern of INJECTION_PATTERNS) {
    if (pattern.test(text)) {
      violations.push(`prompt_injection_suspected:${pattern.source.slice(0, 40)}`);
      break;
    }
  }

  return { ok: violations.length === 0, violations };
}

export function checkOutput(text: string): GuardrailResult {
  const violations: string[] = [];

  for (const pattern of OUTPUT_SECRET_PATTERNS) {
    if (pattern.test(text)) {
      violations.push(`output_leaks_secret_pattern:${pattern.source.slice(0, 40)}`);
      break;
    }
  }

  return { ok: violations.length === 0, violations };
}
