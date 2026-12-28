import type { AIProviderAdapter, AIToolDefinition } from '../types.ts';

export class OpenAIAdapter implements AIProviderAdapter {
  readonly id = 'openai' as const;
  readonly defaultModel = 'gpt-4o-mini';

  isConfigured(): boolean {
    return Boolean(process.env.OPENAI_API_KEY && process.env.OPENAI_API_KEY.trim().length > 0);
  }

  async runTurn(input: {
    systemInstruction: string;
    prompt: string;
    history: Array<{ role: 'user' | 'assistant'; text: string }>;
    tools: AIToolDefinition[];
  }) {
    if (!this.isConfigured()) {
      throw new Error('OpenAI API key is not configured in server secrets (OPENAI_API_KEY).');
    }

    const messages = [
      { role: 'system', content: input.systemInstruction },
      ...input.history.slice(-8).map((m) => ({ role: m.role, content: m.text })),
      { role: 'user', content: input.prompt },
    ];

    const response = await fetch('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${process.env.OPENAI_API_KEY}`,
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

    if (!response.ok) {
      const errText = await response.text();
      throw new Error(`OpenAI request failed (${response.status}): ${errText.slice(0, 200)}`);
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
