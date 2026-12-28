import { GoogleGenAI } from '@google/genai';
import type { AIProviderAdapter, AIToolDefinition } from '../types.ts';

function resolveGeminiApiKey(): string {
  return (process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || '').trim();
}

function sanitizeErrorMessage(message: string, secret: string): string {
  if (!secret) return message;
  return message.split(secret).join('[REDACTED]');
}

function attachUpstreamStatus(message: string, statusCode: number): Error {
  const err = new Error(message) as Error & { statusCode?: number };
  err.statusCode = statusCode;
  return err;
}

export class GeminiAdapter implements AIProviderAdapter {
  readonly id = 'gemini' as const;
  readonly defaultModel = 'gemini-helium';

  isConfigured(): boolean {
    return resolveGeminiApiKey().length > 0;
  }

  resolveModel(): string {
    return (process.env.GEMINI_MODEL || '').trim() || this.defaultModel;
  }

  async runTurn(input: {
    systemInstruction: string;
    prompt: string;
    history: Array<{ role: 'user' | 'assistant'; text: string }>;
    tools: AIToolDefinition[];
  }) {
    const apiKey = resolveGeminiApiKey();
    if (!apiKey) {
      throw attachUpstreamStatus(
        'Gemini API key is not configured on the server (set GEMINI_API_KEY).',
        503
      );
    }

    const model = this.resolveModel();
    const ai = new GoogleGenAI({
      apiKey,
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    });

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

    let interaction: Awaited<ReturnType<typeof ai.interactions.create>>;
    try {
      interaction = await ai.interactions.create({
        model,
        input: combinedPrompt,
        system_instruction: input.systemInstruction,
        tools: functionTools,
        store: false,
      });
    } catch (rawErr) {
      const upstreamStatus =
        typeof (rawErr as { status?: unknown })?.status === 'number'
          ? (rawErr as { status: number }).status
          : 502;
      const rawMsg = rawErr instanceof Error ? rawErr.message : 'Gemini request failed.';
      const safeMsg = sanitizeErrorMessage(rawMsg, apiKey).slice(0, 240);
      if (upstreamStatus === 429) {
        throw attachUpstreamStatus(`Gemini rate limit or quota exceeded: ${safeMsg}`, 429);
      }
      if (upstreamStatus === 401 || upstreamStatus === 403 || /API_KEY_INVALID|PERMISSION_DENIED/i.test(safeMsg)) {
        throw attachUpstreamStatus(
          `Gemini authentication failed (${upstreamStatus}): check GEMINI_API_KEY in server environment variables. ${safeMsg}`,
          502
        );
      }
      throw attachUpstreamStatus(`Gemini provider error (${upstreamStatus}): ${safeMsg}`, 502);
    }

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

    return {
      text,
      model,
      rawCalls,
    };
  }
}
