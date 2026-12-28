import type { ToolSensitivity } from '../ai/types.ts';

export type AutonomyLevel = 'advisory' | 'assisted' | 'delegated_safe';
export type CommunicationStyle = 'concise_structured' | 'conversational' | 'executive_brief' | 'coaching';

export type MemoryCategory =
  | 'profile_preference'
  | 'historical_fact'
  | 'goal_commitment'
  | 'decision'
  | 'ongoing_project'
  | 'approved_pattern'
  | 'contextual_observation';

export type MemoryProvenanceType =
  | 'user_stated'
  | 'life_os_record'
  | 'integration_record'
  | 'agent_observation';

export type MemoryApprovalStatus = 'proposed' | 'approved' | 'rejected' | 'archived';

export interface JamesIdentity {
  workspaceId: string;
  displayName: string;
  roleSummary: string;
  personalityTraits: string[];
  communicationStyle: CommunicationStyle;
  autonomyLevel: AutonomyLevel;
  escalationConfidenceThreshold: number;
  proactiveBriefingEnabled: boolean;
  proactiveBriefingTime: string;
  updatedAt: string;
}

export interface JamesMemory {
  id: string;
  workspaceId: string;
  category: MemoryCategory;
  title: string;
  content: string;
  provenanceType: MemoryProvenanceType;
  provenanceRef: string | null;
  provenanceLabel: string;
  confidence: number;
  approvalStatus: MemoryApprovalStatus;
  approvedBy: string | null;
  approvedAt: string | null;
  supersededBy: string | null;
  expiresAt: string | null;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export type ContextSourceClass =
  | 'original_source'
  | 'derived_metric'
  | 'ai_insight'
  | 'approved_memory';

export interface ContextItem {
  id: string;
  sourceClass: ContextSourceClass;
  provider: string;
  sourceRef: string;
  title: string;
  content: string;
  timestamp: string;
  confidence: number;
}

export interface UnifiedContextBundle {
  workspaceId: string;
  generatedAt: string;
  items: ContextItem[];
  sourceCounts: {
    lifeOsRecords: number;
    approvedMemories: number;
    externalRecords: number;
    derivedMetrics: number;
  };
}

export interface AgentRunRecord {
  id: string;
  workspaceId: string;
  userId: string;
  agentRole: string;
  provider: string;
  model: string;
  promptSummary: string;
  contextSources: Array<{ sourceClass: ContextSourceClass; provider: string; title: string; timestamp: string }>;
  proposedToolCount: number;
  uncertaintyNotes: string[];
  escalatedToUser: boolean;
  status: 'completed' | 'awaiting_confirmation' | 'escalated' | 'error';
  errorMessage: string | null;
  durationMs: number | null;
  createdAt: string;
  completedAt: string | null;
}

export interface JamesDecisionRecord {
  id: string;
  workspaceId: string;
  runId: string | null;
  title: string;
  rationale: string;
  confidence: number;
  sourceAttributions: string[];
  status: 'recorded' | 'approved' | 'rejected' | 'superseded';
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export type ActionExecutionStatus = 'not_executed' | 'executing' | 'succeeded' | 'failed';

export interface PersistentConfirmationRecord {
  confirmationId: string;
  workspaceId: string;
  userId: string;
  agentRunId: string | null;
  toolName: string;
  arguments: Record<string, unknown>;
  argumentsHash: string;
  sensitivity: ToolSensitivity;
  requiredRoles: string[];
  signature: string;
  status: 'pending' | 'approved' | 'rejected' | 'expired';
  executionStatus: ActionExecutionStatus;
  executionResult: Record<string, unknown> | null;
  executionError: string | null;
  expiresAtMs: number;
  resolvedAt: string | null;
  executedAt: string | null;
  createdAt: string;
}
