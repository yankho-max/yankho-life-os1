import type { AIProviderAdapter, AIToolDefinition } from '../types.ts';

function resolveOpenAIKey(): string {
  return (process.env.OPENAI_API_KEY || '').trim();
}

function attachStatusError(message: string, statusCode: number): Error {
  const err = new Error(message) as Error & { statusCode?: number };
  err.statusCode = statusCode;
  return err;
}

export class OpenAIAdapter implements AIProviderAdapter {
  readonly id = 'openai' as const;
  readonly defaultModel = 'gpt-4o-mini';

  isConfigured(): boolean {
    return resolveOpenAIKey().length > 0;
  }

  async runTurn(input: {
    systemInstruction: string;
    prompt: string;
    history: Array<{ role: 'user' | 'assistant'; text: string }>;
    tools: AIToolDefinition[];
  }) {
    const apiKey = resolveOpenAIKey();
    if (!apiKey) {
      throw attachStatusError('OpenAI API key is not configured on the server (set OPENAI_API_KEY).', 503);
    }

    const messages = [
      { role: 'system', content: input.systemInstruction },
      ...input.history.slice(-8).map((m) => ({ role: m.role, content: m.text })),
      { role: 'user', content: input.prompt },
    ];

    let response: Response;
    try {
      response = await fetch('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          model: this.defaultModel,
          messages,
          tools: input.tools.map((tool) => ({
            type: 'function',
            function: {
              name: tool.name,
              description: tool.description,
              parameters: tool.parameters,
            },
          })),
        }),
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Network error reaching OpenAI API.';
      throw attachStatusError(`OpenAI connection error: ${msg}`, 502);
    }

    if (!response.ok) {
      const errText = (await response.text()).split(apiKey).join('[REDACTED]').slice(0, 200);
      throw attachStatusError(
        `OpenAI request failed (${response.status}): ${errText}`,
        response.status === 429 ? 429 : 502
      );
    }

    const payload = (await response.json()) as {
      model?: string;
      choices?: Array<{
        message?: {
          content?: string | null;
          tool_calls?: Array<{
            id?: string;
            function?: { name?: string; arguments?: string };
          }>;
        };
      }>;
    };

    const msg = payload.choices?.[0]?.message;
    const rawCalls = (msg?.tool_calls ?? [])
      .filter((c) => Boolean(c.function?.name))
      .map((c) => {
        let parsed: Record<string, unknown> = {};
        try {
          parsed = c.function?.arguments ? (JSON.parse(c.function.arguments) as Record<string, unknown>) : {};
        } catch {
          parsed = {};
        }
        return {
          id: c.id ?? crypto.randomUUID(),
          name: c.function?.name ?? 'unknown',
          arguments: parsed,
        };
      });

    return {
      text:
        msg?.content?.trim() ||
        (rawCalls.length > 0
          ? 'I prepared proposed actions below for your review and confirmation.'
          : 'No response text was returned.'),
      model: payload.model ?? this.defaultModel,
      rawCalls,
    };
  }
}
