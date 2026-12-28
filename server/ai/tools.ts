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
    name: 'propose_memory',
    description: 'Propose saving a structured long-term memory for James. Requires explicit user approval before becoming permanent.',
    sensitivity: 'write',
    parameters: {
      type: 'object',
      properties: {
        category: {
          type: 'string',
          description: 'Structured memory category',
          enum: [
            'profile_preference',
            'historical_fact',
            'goal_commitment',
            'decision',
            'ongoing_project',
            'approved_pattern',
            'contextual_observation',
          ],
        },
        title: { type: 'string', description: 'Short memory title' },
        content: { type: 'string', description: 'Concise factual statement to remember' },
        provenanceLabel: { type: 'string', description: 'Where this fact came from' },
        confidence: { type: 'number', description: 'Confidence score between 0.0 and 1.0' },
      },
      required: ['category', 'title', 'content'],
    },
  },
  {
    name: 'create_calendar_event',
    description: 'Propose creating a Google Calendar event. Requires explicit confirmation AND separate calendar.write permission.',
    sensitivity: 'sensitive',
    parameters: {
      type: 'object',
      properties: {
        summary: { type: 'string', description: 'Event title' },
        startIso: { type: 'string', description: 'ISO 8601 start timestamp with timezone' },
        endIso: { type: 'string', description: 'ISO 8601 end timestamp with timezone' },
        location: { type: 'string', description: 'Optional event location' },
        description: { type: 'string', description: 'Optional event description' },
      },
      required: ['summary', 'startIso', 'endIso'],
    },
  },
  {
    name: 'propose_activity_record',
    description: 'Propose logging a completed activity record (sleep, study, focus, break, exercise, reading, personal, custom). Requires user confirmation and never overwrites historical records silently.',
    sensitivity: 'write',
    parameters: {
      type: 'object',
      properties: {
        activityType: {
          type: 'string',
          description: 'Activity category',
          enum: ['sleep', 'study', 'focus', 'break', 'exercise', 'reading', 'personal', 'custom'],
        },
        title: { type: 'string', description: 'Short descriptive activity title' },
        startedAt: { type: 'string', description: 'ISO 8601 UTC start timestamp' },
        endedAt: { type: 'string', description: 'ISO 8601 UTC end timestamp' },
        qualityRating: { type: 'integer', description: 'Optional self-reported rating 1-5' },
        notes: { type: 'string', description: 'Optional notes or uncertainty context' },
      },
      required: ['activityType', 'title', 'startedAt', 'endedAt'],
    },
  },
  {
    name: 'delete_record',
    description: 'Propose permanently deleting a record. Always requires explicit owner/admin confirmation.',
    sensitivity: 'sensitive',
    parameters: {
      type: 'object',
      properties: {
        entityType: {
          type: 'string',
          description: 'Entity collection name',
          enum: ['task', 'goal', 'habit', 'transaction', 'course', 'project', 'note'],
        },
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
  if (sensitivity === 'sensitive') {
    return {
      sensitivity: 'sensitive',
      requiresConfirmation: true,
      reason: 'Sensitive financial, destructive, or external commitment requires explicit user confirmation.',
    };
  }
  if (sensitivity === 'write') {
    return {
      sensitivity: 'write',
      requiresConfirmation: true,
      reason: 'State-changing action requires explicit user review and confirmation before execution.',
    };
  }
  return {
    sensitivity: 'read',
    requiresConfirmation: false,
    reason: 'Read-only inspection.',
  };
}
