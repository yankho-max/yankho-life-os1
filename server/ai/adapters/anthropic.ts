import type { AIProviderAdapter, AIToolDefinition } from '../types.ts';

export class AnthropicAdapter implements AIProviderAdapter {
  readonly id = 'anthropic' as const;
  readonly defaultModel = 'claude-3-5-sonnet-latest';

  isConfigured(): boolean {
    return Boolean(process.env.ANTHROPIC_API_KEY && process.env.ANTHROPIC_API_KEY.trim().length > 0);
  }

  async runTurn(input: {
    systemInstruction: string;
    prompt: string;
    history: Array<{ role: 'user' | 'assistant'; text: string }>;
    tools: AIToolDefinition[];
  }) {
    if (!this.isConfigured()) {
      throw new Error('Anthropic API key is not configured in server secrets (ANTHROPIC_API_KEY).');
    }

    const messages = [
      ...input.history.slice(-8).map((m) => ({ role: m.role, content: m.text })),
      { role: 'user', content: input.prompt },
    ];

    const response = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': process.env.ANTHROPIC_API_KEY ?? '',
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

    if (!response.ok) {
      const errText = await response.text();
      throw new Error(`Anthropic request failed (${response.status}): ${errText.slice(0, 200)}`);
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
