import type { AIToolDefinition, ToolSensitivity } from './types.ts';

export const YANKHO_TOOLS: AIToolDefinition[] = [
  {
    name: 'create_task',
    description: 'Propose creating a new task in the Command Centre.',
    sensitivity: 'write',
    parameters: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Concise actionable task title' },
        priority: { type: 'string', description: 'Task priority level', enum: ['low', 'medium', 'high', 'critical'] },
        dueDate: { type: 'string', description: 'Optional ISO date YYYY-MM-DD' },
        category: { type: 'string', description: 'Category such as Academics, Finance, Project, Personal' },
      },
      required: ['title', 'priority'],
    },
  },
  {
    name: 'create_goal',
    description: 'Propose creating a new goal with a target date.',
    sensitivity: 'write',
    parameters: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Goal title' },
        category: { type: 'string', description: 'Goal domain category' },
        targetDate: { type: 'string', description: 'Target ISO date YYYY-MM-DD' },
      },
      required: ['title', 'category'],
    },
  },
  {
    name: 'record_transaction',
    description: 'Propose recording an income or expense transaction in integer minor units (e.g., 1250 = 12.50).',
    sensitivity: 'sensitive',
    parameters: {
      type: 'object',
      properties: {
        txType: { type: 'string', description: 'Transaction type', enum: ['income', 'expense', 'transfer'] },
        category: { type: 'string', description: 'Category such as Food, Transport, Tuition, Salary' },
        description: { type: 'string', description: 'Short transaction description' },
        amountMinor: { type: 'integer', description: 'Positive integer amount in minor currency units' },
        currency: { type: 'string', description: 'ISO 4217 currency code such as USD, GBP, MWK, EUR' },
        occurredOn: { type: 'string', description: 'ISO date YYYY-MM-DD' },
      },
      required: ['txType', 'category', 'description', 'amountMinor', 'currency'],
    },
  },
  {
    name: 'create_reminder_rule',
    description: 'Propose creating an automation or reminder rule.',
    sensitivity: 'write',
    parameters: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Rule name' },
        triggerEvent: { type: 'string', description: 'Trigger event description' },
        actionSummary: { type: 'string', description: 'Action summary' },
      },
      required: ['name', 'triggerEvent', 'actionSummary'],
    },
  },
  {
    name: 'delete_record',
    description: 'Propose permanently deleting a record. Always requires explicit user confirmation.',
    sensitivity: 'sensitive',
    parameters: {
      type: 'object',
      properties: {
        entityType: { type: 'string', description: 'Entity collection name', enum: ['task', 'goal', 'habit', 'transaction', 'course', 'project', 'note'] },
        recordId: { type: 'string', description: 'Record ID to delete' },
        reason: { type: 'string', description: 'Short reason for deletion' },
      },
      required: ['entityType', 'recordId'],
    },
  },
];

const SENSITIVITY_MAP = new Map<string, ToolSensitivity>(
  YANKHO_TOOLS.map((t) => [t.name, t.sensitivity])
);

export function classifyToolCall(name: string): {
  sensitivity: ToolSensitivity;
  requiresConfirmation: boolean;
  reason: string;
} {
  const sensitivity = SENSITIVITY_MAP.get(name) ?? 'sensitive';
  // Enforce human-in-the-loop confirmation on every state-changing AI action
  // and flag sensitive/destructive actions explicitly.
  if (sensitivity === 'sensitive') {
    return {
      sensitivity: 'sensitive',
      requiresConfirmation: true,
      reason: 'Sensitive financial, destructive, or external action requires explicit user confirmation.',
    };
  }
  if (sensitivity === 'write') {
    return {
      sensitivity: 'write',
      requiresConfirmation: true,
      reason: 'Review proposed workspace change before committing it.',
    };
  }
  return {
    sensitivity: 'read',
    requiresConfirmation: false,
    reason: 'Read-only inspection.',
  };
}
