import type { AIProviderAdapter, AIToolDefinition } from '../types.ts';

function resolveAnthropicKey(): string {
  return (process.env.ANTHROPIC_API_KEY || '').trim();
}

function attachStatusError(message: string, statusCode: number): Error {
  const err = new Error(message) as Error & { statusCode?: number };
  err.statusCode = statusCode;
  return err;
}

export class AnthropicAdapter implements AIProviderAdapter {
  readonly id = 'anthropic' as const;
  readonly defaultModel = 'claude-3-5-sonnet-latest';

  isConfigured(): boolean {
    return resolveAnthropicKey().length > 0;
  }

  async runTurn(input: {
    systemInstruction: string;
    prompt: string;
    history: Array<{ role: 'user' | 'assistant'; text: string }>;
    tools: AIToolDefinition[];
  }) {
    const apiKey = resolveAnthropicKey();
    if (!apiKey) {
      throw attachStatusError(
        'Anthropic API key is not configured on the server (set ANTHROPIC_API_KEY).',
        503
      );
    }

    const messages = [
      ...input.history.slice(-8).map((m) => ({ role: m.role, content: m.text })),
      { role: 'user', content: input.prompt },
    ];

    let response: Response;
    try {
      response = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': apiKey,
          'anthropic-version': '2023-06-01',
        },
        body: JSON.stringify({
          model: this.defaultModel,
          max_tokens: 1024,
          system: input.systemInstruction,
          messages,
          tools: input.tools.map((tool) => ({
            name: tool.name,
            description: tool.description,
            input_schema: tool.parameters,
          })),
        }),
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Network error reaching Anthropic API.';
      throw attachStatusError(`Anthropic connection error: ${msg}`, 502);
    }

    if (!response.ok) {
      const errText = (await response.text()).split(apiKey).join('[REDACTED]').slice(0, 200);
      throw attachStatusError(
        `Anthropic request failed (${response.status}): ${errText}`,
        response.status === 429 ? 429 : 502
      );
    }

    const payload = (await response.json()) as {
      model?: string;
      content?: Array<{
        type?: string;
        text?: string;
        id?: string;
        name?: string;
        input?: Record<string, unknown>;
      }>;
    };

    const textParts: string[] = [];
    const rawCalls: Array<{ id: string; name: string; arguments: Record<string, unknown> }> = [];
    for (const block of payload.content ?? []) {
      if (block.type === 'text' && block.text) textParts.push(block.text);
      if (block.type === 'tool_use' && block.name) {
        rawCalls.push({
          id: block.id ?? crypto.randomUUID(),
          name: block.name,
          arguments: block.input ?? {},
        });
      }
    }

    return {
      text:
        textParts.join('\n').trim() ||
        (rawCalls.length > 0
          ? 'I prepared proposed actions below for your review and confirmation.'
          : 'No response text was returned.'),
      model: payload.model ?? this.defaultModel,
      rawCalls,
    };
  }
}
