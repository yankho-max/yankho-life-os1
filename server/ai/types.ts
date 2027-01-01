export type AIProviderId = 'gemini' | 'openai' | 'anthropic';

export type AIErrorCode =
  | 'missing_key'
  | 'invalid_credentials'
  | 'quota_exceeded'
  | 'model_not_found'
  | 'network_error'
  | 'upstream_error';

export type AgentRoleId =
  | 'orchestrator'
  | 'planner'
  | 'academics'
  | 'finance'
  | 'goals_habits'
  | 'projects';

export type ToolSensitivity = 'read' | 'write' | 'sensitive';

export interface AIToolDefinition {
  name: string;
  description: string;
  sensitivity: ToolSensitivity;
  parameters: {
    type: 'object';
    properties: Record<string, { type: string; description: string; enum?: string[] }>;
    required?: string[];
  };
}

export interface ProposedToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
  sensitivity: ToolSensitivity;
  requiresConfirmation: boolean;
  reason: string;
  confirmationId?: string;
  confirmationSignature?: string;
  confirmationExpiresAt?: string;
  requiredRoles?: string[];
}

export interface ChatTurnRequest {
  provider: AIProviderId;
  model?: string;
  agent: AgentRoleId;
  prompt: string;
  contextSnapshot: Record<string, unknown>;
  history?: Array<{ role: 'user' | 'assistant'; text: string }>;
}

export interface ChatTurnResponse {
  provider: AIProviderId;
  model: string;
  agent: AgentRoleId;
  routedAgent?: AgentRoleId;
  runId?: string;
  contextSources?: Array<{
    id: string;
    sourceClass: 'original_source' | 'derived_metric' | 'ai_insight' | 'approved_memory';
    provider: string;
    title: string;
    timestamp: string;
  }>;
  uncertaintyNotes?: string[];
  escalatedToUser?: boolean;
  persistenceMode?: 'supabase' | 'memory';
  text: string;
  toolCalls: ProposedToolCall[];
  executedAt: string;
}

export interface AIProviderAdapter {
  readonly id: AIProviderId;
  readonly defaultModel: string;
  isConfigured(): boolean;
  runTurn(input: {
    systemInstruction: string;
    prompt: string;
    history: Array<{ role: 'user' | 'assistant'; text: string }>;
    tools: AIToolDefinition[];
    model?: string;
  }): Promise<{
    text: string;
    model: string;
    rawCalls: Array<{ id: string; name: string; arguments: Record<string, unknown> }>;
  }>;
}

