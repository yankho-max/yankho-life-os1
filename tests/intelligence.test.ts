import { describe, expect, it } from 'vitest';
import { classifyToolCall, YANKHO_TOOLS } from '../server/ai/tools.ts';

describe('Yankho Intelligence permission gates', () => {
  it('requires explicit confirmation for every write and sensitive tool', () => {
    for (const tool of YANKHO_TOOLS) {
      const policy = classifyToolCall(tool.name);
      expect(policy.requiresConfirmation).toBe(true);
    }
  });

  it('classifies financial recording and permanent deletion as sensitive', () => {
    expect(classifyToolCall('record_transaction').sensitivity).toBe('sensitive');
    expect(classifyToolCall('delete_record').sensitivity).toBe('sensitive');
    expect(classifyToolCall('unknown_future_tool').sensitivity).toBe('sensitive');
  });
});
