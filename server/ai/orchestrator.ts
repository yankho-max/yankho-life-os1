import { getAgentDefinition, isToolAllowedForAgent, routeSpecialist } from '../james/agentRegistry.ts';
import { buildUnifiedContext } from '../james/contextEngine.ts';
import { getJamesRepository } from '../james/store.ts';
import { issueConfirmationToken } from './confirmations.ts';
import { classifyToolCall, YANKHO_TOOLS } from './tools.ts';
import { redactKnownSecrets } from '../security/errorHandler.ts';
import {
  DEFAULT_GEMINI_MODEL,
  GeminiAdapter,
  isValidModelId,
  resolveGeminiApiVersion,
} from './adapters/gemini.ts';
import { OpenAIAdapter } from './adapters/openai.ts';
import { AnthropicAdapter } from './adapters/anthropic.ts';
import type {
  AIErrorCode,
  AIProviderAdapter,
  AIProviderId,
  ChatTurnRequest,
  ChatTurnResponse,
  ProposedToolCall,
} from './types.ts';

const adapters = new Map<AIProviderId, AIProviderAdapter>([
  ['gemini', new GeminiAdapter()],
  ['openai', new OpenAIAdapter()],
  ['anthropic', new AnthropicAdapter()],
]);

const UNCERTAINTY_PATTERNS = [
  /\buncertain\b/i,
  /\bnot sure\b/i,
  /\bcannot verify\b/i,
  /\bmissing data\b/i,
  /\binsufficient (?:data|information|context)\b/i,
  /\bplease confirm\b/i,
  /\bneed more information\b/i,
  /\bcould you clarify\b/i,
  /\bdon't have access\b/i,
  /\bno connected\b/i,
];

function detectUncertaintyNotes(params: {
  prompt: string;
  responseText: string;
  hasExternalCalendar: boolean;
  blockedTools: string[];
}): string[] {
  const notes: string[] = [];
  if (UNCERTAINTY_PATTERNS.some((re) => re.test(params.responseText))) {
    notes.push('James flagged uncertainty or missing data and requested user clarification before acting.');
  }
  if (
    /\b(calendar|meeting|schedule|event)\b/i.test(params.prompt) &&
    !params.hasExternalCalendar
  ) {
    notes.push('No synced Google Calendar events were available in unified context (read-only connector not yet connected or empty).');
  }
  if (params.blockedTools.length > 0) {
    notes.push(
      `Permission gateway blocked unauthorized specialist tool request(s): ${params.blockedTools.join(', ')}.`
    );
  }
  return notes;
}

export function getProviderAvailability() {
  return {
    gemini: adapters.get('gemini')?.isConfigured() ?? false,
    openai: adapters.get('openai')?.isConfigured() ?? false,
    anthropic: adapters.get('anthropic')?.isConfigured() ?? false,
  };
}

export function getProviderDiagnostics() {
  const geminiAdapter = adapters.get('gemini') as GeminiAdapter | undefined;
  const openaiAdapter = adapters.get('openai');
  const anthropicAdapter = adapters.get('anthropic');
  return {
    gemini: {
      configured: geminiAdapter?.isConfigured() ?? false,
      envVar: 'GEMINI_API_KEY',
      model: geminiAdapter?.resolveModel() ?? DEFAULT_GEMINI_MODEL,
      models: geminiAdapter?.listSelectableModels() ?? [DEFAULT_GEMINI_MODEL],
      apiVersion: resolveGeminiApiVersion(),
    },
    openai: {
      configured: openaiAdapter?.isConfigured() ?? false,
      envVar: 'OPENAI_API_KEY',
      model: openaiAdapter?.defaultModel ?? 'gpt-4o-mini',
      models: [openaiAdapter?.defaultModel ?? 'gpt-4o-mini'],
      apiVersion: 'v1',
    },
    anthropic: {
      configured: anthropicAdapter?.isConfigured() ?? false,
      envVar: 'ANTHROPIC_API_KEY',
      model: anthropicAdapter?.defaultModel ?? 'claude-3-5-sonnet-latest',
      models: [anthropicAdapter?.defaultModel ?? 'claude-3-5-sonnet-latest'],
      apiVersion: '2023-06-01',
    },
  };
}

export interface LiveProviderTestResult {
  ok: boolean;
  provider: AIProviderId;
  model: string;
  apiVersion: string;
  latencyMs: number;
  errorCode: AIErrorCode | null;
  error: string | null;
  samplePreview: string | null;
  checkedAt: string;
}

export async function runLiveProviderTest(input: {
  provider: AIProviderId;
  model?: string;
}): Promise<LiveProviderTestResult> {
  const startedAt = Date.now();
  const checkedAt = new Date(startedAt).toISOString();
  const adapter = adapters.get(input.provider);
  const geminiAdapter = input.provider === 'gemini' ? (adapter as GeminiAdapter | undefined) : undefined;
  const resolvedModel =
    geminiAdapter
      ? geminiAdapter.resolveModel(input.model)
      : input.model && isValidModelId(input.model)
      ? input.model
      : adapter?.defaultModel ?? DEFAULT_GEMINI_MODEL;
  const apiVersion =
    input.provider === 'gemini'
      ? resolveGeminiApiVersion()
      : input.provider === 'openai'
      ? 'v1'
      : '2023-06-01';

  if (!adapter) {
    return {
      ok: false,
      provider: input.provider,
      model: resolvedModel,
      apiVersion,
      latencyMs: Date.now() - startedAt,
      errorCode: 'upstream_error',
      error: `Unsupported AI provider: ${input.provider}`,
      samplePreview: null,
      checkedAt,
    };
  }

  if (!adapter.isConfigured()) {
    const expectedEnv =
      input.provider === 'gemini'
        ? 'GEMINI_API_KEY'
        : input.provider === 'openai'
        ? 'OPENAI_API_KEY'
        : 'ANTHROPIC_API_KEY';
    return {
      ok: false,
      provider: input.provider,
      model: resolvedModel,
      apiVersion,
      latencyMs: Date.now() - startedAt,
      errorCode: 'missing_key',
      error: `${expectedEnv} is not set in the server runtime environment or Secret Manager. Selecting a build model in AI Studio does not automatically supply a runtime API key.`,
      samplePreview: null,
      checkedAt,
    };
  }

  try {
    const turn = await adapter.runTurn({
      systemInstruction: 'Connectivity check only. Respond briefly with OK.',
      prompt: 'Reply with the single word: OK.',
      history: [],
      tools: [],
      model: resolvedModel,
    });
    return {
      ok: true,
      provider: input.provider,
      model: turn.model,
      apiVersion,
      latencyMs: Date.now() - startedAt,
      errorCode: null,
      error: null,
      samplePreview: turn.text.slice(0, 80),
      checkedAt,
    };
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : 'Live provider test failed.';
    const errorCode: AIErrorCode =
      typeof (err as { errorCode?: unknown })?.errorCode === 'string'
        ? ((err as { errorCode: AIErrorCode }).errorCode)
        : 'upstream_error';
    return {
      ok: false,
      provider: input.provider,
      model: resolvedModel,
      apiVersion,
      latencyMs: Date.now() - startedAt,
      errorCode,
      error: redactKnownSecrets(rawMsg).slice(0, 320),
      samplePreview: null,
      checkedAt,
    };
  }
}

export async function runOrchestratorTurn(
  req: ChatTurnRequest,
  principal: { userId: string; workspaceId: string; role: string }
): Promise<ChatTurnResponse> {
  const startedAt = Date.now();
  const adapter = adapters.get(req.provider);
  if (!adapter) {
    throw new Error(`Unsupported AI provider: ${req.provider}`);
  }
  if (!adapter.isConfigured()) {
    const expectedEnv =
      req.provider === 'gemini'
        ? 'GEMINI_API_KEY'
        : req.provider === 'openai'
        ? 'OPENAI_API_KEY'
        : 'ANTHROPIC_API_KEY';
    const err = new Error(
      `${expectedEnv} is not configured in the server runtime environment or Secret Manager. Selecting a build model in AI Studio does not automatically supply a runtime API key.`
    ) as Error & { statusCode?: number; errorCode?: AIErrorCode };
    err.statusCode = 503;
    err.errorCode = 'missing_key';
    throw err;
  }

  const repo = getJamesRepository();
  const routedAgent = routeSpecialist(req.prompt, req.agent);
  const agentDef = getAgentDefinition(routedAgent);
  const identity = await repo.getIdentity(principal.workspaceId);
  const contextBundle = await buildUnifiedContext({
    workspaceId: principal.workspaceId,
    userId: principal.userId,
    userRole: principal.role,
    snapshot: req.contextSnapshot,
    jamesRepo: repo,
  });

  const allowedToolDefs = YANKHO_TOOLS.filter((t) => agentDef.allowedTools.includes(t.name));
  const serializedContext = JSON.stringify(
    contextBundle.items.map((item) => ({
      sourceClass: item.sourceClass,
      provider: item.provider,
      sourceRef: item.sourceRef,
      title: item.title,
      content: item.content,
      timestamp: item.timestamp,
      confidence: item.confidence,
    })),
    null,
    0
  ).slice(0, 14000);

  const systemInstruction = [
    `Identity: ${identity.displayName} — ${identity.roleSummary}`,
    `Personality traits: ${identity.personalityTraits.join(', ')}. Style: ${identity.communicationStyle}. Autonomy mode: ${identity.autonomyLevel}.`,
    `Active Specialist: ${agentDef.name} (${agentDef.domain}).`,
    agentDef.systemPrompt,
    'Operating Rules:',
    '- Distinguish clearly between original_source records, derived_metric calculations, and approved_memory facts.',
    '- Never invent balances, grades, activity logs, sleep sessions, calendar events, emails, or memories not present in the context below.',
    '- When reporting sleep, study, mood, or activity correlations, describe them strictly as observed patterns — never imply causation or treat self-logged sleep as clinical/medical measurements.',
    '- Never claim or imply historical activity records were modified silently; propose additions via propose_activity_record for explicit confirmation.',
    `- If confidence is below ${identity.escalationConfidenceThreshold} or required data is missing, explicitly state uncertainty and ask the user to clarify.`,
    '- Never claim a state-changing action has already executed; emit the appropriate tool call so the user can review and confirm it.',
    '- To save a durable lesson or user preference for future sessions, emit propose_memory (never assume unapproved observations are facts).',
    '- Keep responses concise, structured, and plain-spoken.',
    `Authorized Unified Context (JSON): ${serializedContext}`,
  ].join('\n');

  const resolvedModel =
    req.provider === 'gemini'
      ? (adapter as GeminiAdapter).resolveModel(req.model)
      : req.model && isValidModelId(req.model)
      ? req.model
      : adapter.defaultModel;

  let result: Awaited<ReturnType<AIProviderAdapter['runTurn']>>;
  try {
    result = await adapter.runTurn({
      systemInstruction,
      prompt: req.prompt.slice(0, 4000),
      history: Array.isArray(req.history) ? req.history : [],
      tools: allowedToolDefs,
      model: resolvedModel,
    });
  } catch (err) {
    await repo.recordAgentRun({
      workspaceId: principal.workspaceId,
      userId: principal.userId,
      agentRole: routedAgent,
      provider: req.provider,
      model: resolvedModel,
      promptSummary: req.prompt.slice(0, 200),
      contextSources: contextBundle.items.slice(0, 20).map((i) => ({
        id: i.id,
        sourceClass: i.sourceClass,
        provider: i.provider,
        title: i.title,
        timestamp: i.timestamp,
      })),
      proposedToolCount: 0,
      uncertaintyNotes: [],
      escalatedToUser: false,
      status: 'error',
      errorMessage: redactKnownSecrets(
        err instanceof Error ? err.message : 'Model adapter failure.'
      ).slice(0, 320),
      durationMs: Date.now() - startedAt,
      completedAt: new Date().toISOString(),
    });
    throw err;
  }

  const permittedCalls = result.rawCalls.filter((call) => isToolAllowedForAgent(routedAgent, call.name));
  const blockedTools = result.rawCalls
    .filter((call) => !isToolAllowedForAgent(routedAgent, call.name))
    .map((c) => c.name);

  const hasExternalCalendar = contextBundle.items.some((i) => i.provider === 'google_calendar');
  const uncertaintyNotes = detectUncertaintyNotes({
    prompt: req.prompt,
    responseText: result.text,
    hasExternalCalendar,
    blockedTools,
  });
  const escalatedToUser = uncertaintyNotes.length > 0;
  const completedAt = new Date().toISOString();
  const contextSources = contextBundle.items.slice(0, 25).map((i) => ({
    id: i.id,
    sourceClass: i.sourceClass,
    provider: i.provider,
    title: i.title,
    timestamp: i.timestamp,
  }));

  // Record agent run FIRST so confirmation rows have a valid FK agent_run_id in Postgres
  const runRecord = await repo.recordAgentRun({
    workspaceId: principal.workspaceId,
    userId: principal.userId,
    agentRole: routedAgent,
    provider: req.provider,
    model: result.model,
    promptSummary: req.prompt.slice(0, 200),
    contextSources,
    proposedToolCount: permittedCalls.length,
    uncertaintyNotes,
    escalatedToUser,
    status: escalatedToUser ? 'escalated' : 'completed',
    errorMessage: null,
    durationMs: Date.now() - startedAt,
    completedAt,
  });

  const toolCalls: ProposedToolCall[] = await Promise.all(
    permittedCalls.map(async (call) => {
      const policy = classifyToolCall(call.name);
      if (policy.requiresConfirmation) {
        const issued = await issueConfirmationToken(
          {
            userId: principal.userId,
            workspaceId: principal.workspaceId,
            toolName: call.name,
            arguments: call.arguments,
            sensitivity: policy.sensitivity,
            agentRunId: runRecord.id,
          },
          repo
        );
        return {
          id: call.id,
          name: call.name,
          arguments: call.arguments,
          sensitivity: policy.sensitivity,
          requiresConfirmation: true,
          reason: policy.reason,
          confirmationId: issued.confirmationId,
          confirmationSignature: issued.signature,
          confirmationExpiresAt: issued.expiresAt,
          requiredRoles: issued.requiredRoles,
        };
      }
      return {
        id: call.id,
        name: call.name,
        arguments: call.arguments,
        sensitivity: policy.sensitivity,
        requiresConfirmation: false,
        reason: policy.reason,
      };
    })
  );

  if (escalatedToUser || toolCalls.some((t) => t.requiresConfirmation)) {
    await repo.recordDecision({
      workspaceId: principal.workspaceId,
      runId: runRecord.id,
      title:
        toolCalls.length > 0
          ? `Proposed ${toolCalls.length} action(s) via ${agentDef.name}`
          : `Escalated uncertainty in ${agentDef.name}`,
      rationale:
        uncertaintyNotes.length > 0
          ? uncertaintyNotes.join(' ')
          : `Model proposed ${toolCalls.map((t) => t.name).join(', ')} pending human confirmation.`,
      confidence: escalatedToUser ? 0.45 : 0.75,
      sourceAttributions: contextSources.slice(0, 8).map((s) => `${s.provider}:${s.title}`),
      status: 'recorded',
      createdBy: principal.userId,
    });
  }

  return {
    provider: req.provider,
    model: result.model,
    agent: req.agent,
    routedAgent,
    runId: runRecord.id,
    contextSources,
    uncertaintyNotes,
    escalatedToUser,
    persistenceMode: repo.persistenceMode,
    text: result.text,
    toolCalls,
    executedAt: completedAt,
  };
}
