import { GoogleGenAI } from '@google/genai';
import type { AIProviderAdapter, AIToolDefinition } from '../types.ts';

export class GeminiAdapter implements AIProviderAdapter {
  readonly id = 'gemini' as const;
  readonly defaultModel = 'gemini-helium';

  isConfigured(): boolean {
    return Boolean(process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY.trim().length > 0);
  }

  async runTurn(input: {
    systemInstruction: string;
    prompt: string;
    history: Array<{ role: 'user' | 'assistant'; text: string }>;
    tools: AIToolDefinition[];
  }) {
    if (!this.isConfigured()) {
      throw new Error('Gemini API key is not configured in server secrets (GEMINI_API_KEY).');
    }

    const ai = new GoogleGenAI({
      apiKey: process.env.GEMINI_API_KEY,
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

    const interaction = await ai.interactions.create({
      model: this.defaultModel,
      input: combinedPrompt,
      system_instruction: input.systemInstruction,
      tools: functionTools,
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

    return {
      text,
      model: this.defaultModel,
      rawCalls,
    };
  }
}
