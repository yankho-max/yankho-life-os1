import { afterEach, describe, expect, it, vi } from 'vitest';

const interactionsCreateMock = vi.fn();
const generateContentMock = vi.fn();
const ctorOptionsSpy = vi.fn();

vi.mock('@google/genai', () => {
  return {
    GoogleGenAI: class MockGoogleGenAI {
      interactions = { create: interactionsCreateMock };
      models = { generateContent: generateContentMock };
      constructor(opts: unknown) {
        ctorOptionsSpy(opts);
      }
    },
  };
});

import {
  DEFAULT_GEMINI_MODEL,
  GeminiAdapter,
  resolveGeminiApiVersion,
} from '../server/ai/adapters/gemini.ts';

describe('GeminiAdapter Helium alignment, model forwarding & error classification', () => {
  const originalEnv = { ...process.env };

  afterEach(() => {
    process.env = { ...originalEnv };
    interactionsCreateMock.mockReset();
    generateContentMock.mockReset();
    ctorOptionsSpy.mockReset();
  });

  it('defaults to gemini-helium and explicit v1beta apiVersion and honours env and request overrides', () => {
    delete process.env.GEMINI_MODEL;
    delete process.env.GEMINI_API_VERSION;

    const adapter = new GeminiAdapter();
    expect(DEFAULT_GEMINI_MODEL).toBe('gemini-helium');
    expect(adapter.defaultModel).toBe('gemini-helium');
    expect(adapter.resolveModel()).toBe('gemini-helium');
    expect(resolveGeminiApiVersion()).toBe('v1beta');

    process.env.GEMINI_MODEL = 'gemini-4-hydrogen';
    process.env.GEMINI_API_VERSION = 'v1alpha';
    expect(adapter.resolveModel()).toBe('gemini-4-hydrogen');
    expect(adapter.resolveModel('gemini-3.5-flash-lite')).toBe('gemini-3.5-flash-lite');
    expect(resolveGeminiApiVersion()).toBe('v1alpha');
  });

  it('fails cleanly with 503 missing_key when GEMINI_API_KEY is absent', async () => {
    delete process.env.GEMINI_API_KEY;
    delete process.env.GOOGLE_API_KEY;
    const adapter = new GeminiAdapter();
    expect(adapter.isConfigured()).toBe(false);

    await expect(
      adapter.runTurn({ systemInstruction: 'sys', prompt: 'hello', history: [], tools: [] })
    ).rejects.toMatchObject({ statusCode: 503, errorCode: 'missing_key' });
  });

  it('uses Interactions API primary path with v1beta + aistudio-build User-Agent and extracts function calls', async () => {
    process.env.GEMINI_API_KEY = 'AIzaTestSecretValue12345';
    delete process.env.GEMINI_API_VERSION;
    delete process.env.GEMINI_MODEL;
    interactionsCreateMock.mockResolvedValue({
      output_text: 'Proposed a task for you.',
      steps: [
        {
          type: 'function_call',
          id: 'call_1',
          name: 'create_task',
          arguments: { title: 'Review budget' },
        },
      ],
    });

    const adapter = new GeminiAdapter();
    const res = await adapter.runTurn({
      systemInstruction: 'Assist user',
      prompt: 'Add a task',
      history: [{ role: 'user', text: 'Hi' }],
      tools: [
        {
          name: 'create_task',
          description: 'Create a task',
          sensitivity: 'write',
          parameters: {
            type: 'object',
            properties: { title: { type: 'string', description: 'Task title' } },
          },
        },
      ],
    });

    expect(ctorOptionsSpy).toHaveBeenCalledWith({
      apiKey: 'AIzaTestSecretValue12345',
      apiVersion: 'v1beta',
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
    expect(interactionsCreateMock).toHaveBeenCalledTimes(1);
    expect(generateContentMock).not.toHaveBeenCalled();
    expect(res.model).toBe('gemini-helium');
    expect(res.text).toBe('Proposed a task for you.');
    expect(res.rawCalls).toEqual([
      { id: 'call_1', name: 'create_task', arguments: { title: 'Review budget' } },
    ]);
  });

  it('falls back to models.generateContent only on 404 NOT_FOUND for /interactions endpoint', async () => {
    process.env.GEMINI_API_KEY = 'AIzaTestSecretValue12345';
    const err404 = Object.assign(new Error('404 NOT_FOUND on /interactions'), { status: 404 });
    interactionsCreateMock.mockRejectedValue(err404);
    generateContentMock.mockResolvedValue({
      text: 'Fallback response text.',
      functionCalls: [
        {
          id: 'fc_1',
          name: 'create_task',
          args: { title: 'Fallback task' },
        },
      ],
    });

    const adapter = new GeminiAdapter();
    const res = await adapter.runTurn({
      systemInstruction: 'sys',
      prompt: 'Do something',
      history: [],
      tools: [
        {
          name: 'create_task',
          description: 'Create task',
          sensitivity: 'write',
          parameters: {
            type: 'object',
            properties: { title: { type: 'string', description: 'Task title' } },
          },
        },
      ],
    });

    expect(interactionsCreateMock).toHaveBeenCalledTimes(1);
    expect(generateContentMock).toHaveBeenCalledTimes(1);
    expect(res.text).toBe('Fallback response text.');
    expect(res.rawCalls[0]).toEqual({
      id: 'fc_1',
      name: 'create_task',
      arguments: { title: 'Fallback task' },
    });
  });

  it('classifies and redacts GEMINI_API_KEY on 401/429/404 model failures without falling back', async () => {
    process.env.GEMINI_API_KEY = 'AIzaTopSecretKey9999';
    const adapter = new GeminiAdapter();

    interactionsCreateMock.mockRejectedValueOnce(
      Object.assign(new Error('Quota exceeded for key AIzaTopSecretKey9999'), { status: 429 })
    );
    await expect(
      adapter.runTurn({ systemInstruction: 'sys', prompt: 'hi', history: [], tools: [] })
    ).rejects.toMatchObject({ statusCode: 429, errorCode: 'quota_exceeded' });

    interactionsCreateMock.mockRejectedValueOnce(
      Object.assign(new Error('API_KEY_INVALID AIzaTopSecretKey9999'), { status: 403 })
    );
    let caughtAuth: (Error & { statusCode?: number; errorCode?: string }) | null = null;
    try {
      await adapter.runTurn({ systemInstruction: 'sys', prompt: 'hi', history: [], tools: [] });
    } catch (e) {
      caughtAuth = e as Error & { statusCode?: number; errorCode?: string };
    }
    expect(caughtAuth?.errorCode).toBe('invalid_credentials');
    expect(caughtAuth?.message).not.toContain('AIzaTopSecretKey9999');
    expect(caughtAuth?.message).toContain('[REDACTED]');

    interactionsCreateMock.mockRejectedValueOnce(
      Object.assign(new Error('Model not found'), { status: 404 })
    );
    await expect(
      adapter.runTurn({
        systemInstruction: 'sys',
        prompt: 'hi',
        history: [],
        tools: [],
        model: 'gemini-helium',
      })
    ).rejects.toMatchObject({ statusCode: 404, errorCode: 'model_not_found' });

    expect(generateContentMock).not.toHaveBeenCalled();
  });
});
