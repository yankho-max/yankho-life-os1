import { GoogleGenAI, type FunctionDeclaration } from '@google/genai';
import type { AIErrorCode, AIProviderAdapter, AIToolDefinition } from '../types.ts';

export const DEFAULT_GEMINI_MODEL = 'gemini-helium';

export const SUPPORTED_GEMINI_MODELS = [
  'gemini-helium',
  'gemini-4-hydrogen',
  'gemini-3.5-flash-lite',
  'gemini-4-neon',
  'gemini-4-carbon',
  'gemini-2.5-flash',
] as const;

const GEMINI_NO_THINKING_BUDGET_MODELS = new Set([
  'gemini-helium',
  'gemini-4-hydrogen',
  'gemini-4-neon',
  'gemini-4-argon',
  'gemini-4-carbon',
]);

function resolveGeminiApiKey(): string {
  return (process.env.GEMINI_API_KEY || '').trim();
}

export function resolveGeminiApiVersion(): string {
  return (process.env.GEMINI_API_VERSION || '').trim() || 'v1beta';
}

export function isValidModelId(model: string): boolean {
  return /^[a-zA-Z0-9._-]{2,80}$/.test(model);
}

function sanitizeErrorMessage(message: string, secret: string): string {
  if (!secret) return message;
  return message.split(secret).join('[REDACTED]');
}

function createClassifiedError(
  message: string,
  statusCode: number,
  errorCode: AIErrorCode
): Error & { statusCode: number; errorCode: AIErrorCode } {
  const err = new Error(message) as Error & { statusCode: number; errorCode: AIErrorCode };
  err.statusCode = statusCode;
  err.errorCode = errorCode;
  return err;
}

function extractUpstreamStatus(rawErr: unknown): number {
  const status =
    (rawErr as { status?: unknown; statusCode?: unknown })?.status ??
    (rawErr as { statusCode?: unknown })?.statusCode;
  return typeof status === 'number' ? status : 502;
}

function isNotFoundError(rawErr: unknown, rawMsg: string): boolean {
  const status = extractUpstreamStatus(rawErr);
  return status === 404 || /\b404\b|NOT_FOUND/i.test(rawMsg);
}

function isNetworkError(rawMsg: string): boolean {
  return /fetch failed|ECONNREFUSED|ENOTFOUND|ETIMEDOUT|EAI_AGAIN|network error|socket hang up/i.test(
    rawMsg
  );
}

function mapGeminiUpstreamError(rawErr: unknown, apiKey: string, model: string): Error {
  const upstreamStatus = extractUpstreamStatus(rawErr);
  const rawMsg = rawErr instanceof Error ? rawErr.message : 'Gemini request failed.';
  const safeMsg = sanitizeErrorMessage(rawMsg, apiKey).slice(0, 260);

  if (isNetworkError(safeMsg)) {
    return createClassifiedError(
      `Network failure reaching the Gemini API for model "${model}": ${safeMsg}`,
      502,
      'network_error'
    );
  }
  if (upstreamStatus === 429 || /RESOURCE_EXHAUSTED|quota/i.test(safeMsg)) {
    return createClassifiedError(
      `Gemini quota exceeded or rate limited for model "${model}": ${safeMsg}`,
      429,
      'quota_exceeded'
    );
  }
  if (
    upstreamStatus === 401 ||
    upstreamStatus === 403 ||
    /API_KEY_INVALID|PERMISSION_DENIED|invalid api key/i.test(safeMsg)
  ) {
    return createClassifiedError(
      `Gemini authentication failed (${upstreamStatus}): verify GEMINI_API_KEY in the server environment or Secret Manager. ${safeMsg}`,
      502,
      'invalid_credentials'
    );
  }
  if (isNotFoundError(rawErr, safeMsg)) {
    return createClassifiedError(
      `Gemini model "${model}" was not found or is unsupported on API version "${resolveGeminiApiVersion()}". Set GEMINI_MODEL to a valid model ID (default: ${DEFAULT_GEMINI_MODEL}). ${safeMsg}`,
      404,
      'model_not_found'
    );
  }
  return createClassifiedError(
    `Gemini provider error (${upstreamStatus}) for model "${model}": ${safeMsg}`,
    502,
    'upstream_error'
  );
}

function createGeminiClient(apiKey: string, apiVersion: string): GoogleGenAI {
  return new GoogleGenAI({
    apiKey,
    apiVersion,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

export class GeminiAdapter implements AIProviderAdapter {
  readonly id = 'gemini' as const;
  readonly defaultModel = DEFAULT_GEMINI_MODEL;

  isConfigured(): boolean {
    return resolveGeminiApiKey().length > 0;
  }

  resolveModel(requestedModel?: string): string {
    const candidate = (requestedModel || '').trim();
    if (candidate && isValidModelId(candidate)) {
      return candidate;
    }
    const envModel = (process.env.GEMINI_MODEL || '').trim();
    if (envModel && isValidModelId(envModel)) {
      return envModel;
    }
    return this.defaultModel;
  }

  listSelectableModels(): string[] {
    const envModel = (process.env.GEMINI_MODEL || '').trim();
    const list: string[] = [...SUPPORTED_GEMINI_MODELS];
    if (envModel && isValidModelId(envModel) && !list.includes(envModel)) {
      list.unshift(envModel);
    }
    return list;
  }

  async runTurn(input: {
    systemInstruction: string;
    prompt: string;
    history: Array<{ role: 'user' | 'assistant'; text: string }>;
    tools: AIToolDefinition[];
    model?: string;
  }) {
    const apiKey = resolveGeminiApiKey();
    if (!apiKey) {
      throw createClassifiedError(
        'GEMINI_API_KEY is not configured in the server runtime environment or Secret Manager. Selecting a build model in AI Studio does not automatically supply a runtime API key.',
        503,
        'missing_key'
      );
    }

    const model = this.resolveModel(input.model);
    const apiVersion = resolveGeminiApiVersion();
    const ai = createGeminiClient(apiKey, apiVersion);

    const formattedHistory = input.history
      .slice(-8)
      .map((turn) => `${turn.role === 'user' ? 'User' : 'Assistant'}: ${turn.text}`)
      .join('\n\n');

    const combinedPrompt = formattedHistory
      ? `Recent conversation:\n${formattedHistory}\n\nLatest request:\n${input.prompt}`
      : input.prompt;

    const functionTools = input.tools.map((tool) => ({
      type: 'function' as const,
      name: tool.name,
      description: tool.description,
      parameters: tool.parameters,
    }));

    // Primary path: @google/genai Interactions API on explicit v1beta endpoint
    try {
      const interaction = await ai.interactions.create({
        model,
        input: combinedPrompt,
        system_instruction: input.systemInstruction,
        ...(functionTools.length > 0 ? { tools: functionTools } : {}),
        store: false,
      });

      const rawCalls: Array<{ id: string; name: string; arguments: Record<string, unknown> }> = [];
      for (const step of interaction.steps ?? []) {
        if (step.type === 'function_call') {
          rawCalls.push({
            id: step.id ?? crypto.randomUUID(),
            name: step.name,
            arguments:
              step.arguments && typeof step.arguments === 'object'
                ? (step.arguments as Record<string, unknown>)
                : {},
          });
        }
      }

      const text =
        interaction.output_text?.trim() ||
        (rawCalls.length > 0
          ? 'I prepared proposed actions below for your review and confirmation.'
          : 'No response text was returned by the model.');

      return { text, model, rawCalls };
    } catch (interactionErr) {
      const msg = interactionErr instanceof Error ? interactionErr.message : '';
      // Only try models.generateContent fallback if the Interactions route/endpoint returns 404 NOT_FOUND
      if (!isNotFoundError(interactionErr, msg)) {
        throw mapGeminiUpstreamError(interactionErr, apiKey, model);
      }
      // For Gemini 4 / Helium models, do not silently switch models — only retry same model on generateContent
      if (GEMINI_NO_THINKING_BUDGET_MODELS.has(model) && !/\/interactions/i.test(msg)) {
        throw mapGeminiUpstreamError(interactionErr, apiKey, model);
      }
    }

    // Fallback path: standard generateContent API on the same model when /interactions route is unavailable
    try {
      const functionDeclarations: FunctionDeclaration[] = input.tools.map((tool) => ({
        name: tool.name,
        description: tool.description,
        parametersJsonSchema: tool.parameters,
      }));

      const generated = await ai.models.generateContent({
        model,
        contents: combinedPrompt,
        config: {
          systemInstruction: input.systemInstruction,
          ...(functionDeclarations.length > 0
            ? { tools: [{ functionDeclarations }] }
            : {}),
        },
      });

      const rawCalls: Array<{ id: string; name: string; arguments: Record<string, unknown> }> = [];
      for (const fc of generated.functionCalls ?? []) {
        if (!fc.name) continue;
        rawCalls.push({
          id: fc.id ?? crypto.randomUUID(),
          name: fc.name,
          arguments:
            fc.args && typeof fc.args === 'object'
              ? (fc.args as Record<string, unknown>)
              : {},
        });
      }

      const text =
        generated.text?.trim() ||
        (rawCalls.length > 0
          ? 'I prepared proposed actions below for your review and confirmation.'
          : 'No response text was returned by the model.');

      return { text, model, rawCalls };
    } catch (fallbackErr) {
      throw mapGeminiUpstreamError(fallbackErr, apiKey, model);
    }
  }
}
