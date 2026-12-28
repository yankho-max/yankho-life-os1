import { issueConfirmationToken } from './confirmations.ts';
import { GeminiAdapter } from './adapters/gemini.ts';
import { OpenAIAdapter } from './adapters/openai.ts';
import { AnthropicAdapter } from './adapters/anthropic.ts';
import { classifyToolCall, YANKHO_TOOLS } from './tools.ts';
import type {
  AgentRoleId,
  AIProviderAdapter,
  AIProviderId,
  ChatTurnRequest,
  ChatTurnResponse,
} from './types.ts';

const adapters = new Map<AIProviderId, AIProviderAdapter>([
  ['gemini', new GeminiAdapter()],
  ['openai', new OpenAIAdapter()],
  ['anthropic', new AnthropicAdapter()],
]);

const AGENT_PROMPTS: Record<AgentRoleId, string> = {
  orchestrator:
    'You are Yankho Intelligence, the executive orchestrator inside Yankho Life OS. Give grounded, concise, practical guidance using ONLY the real workspace records provided below.',
  planner:
    'You are the Daily Planner specialist inside Yankho Life OS. Prioritize high-leverage tasks, realistic time-blocking, and deadline risk using ONLY the supplied records.',
  academics:
    'You are the Academics specialist inside Yankho Life OS. Analyze courses, credits, weighted assessments, GPA trends, and upcoming deadlines using ONLY the supplied records.',
  finance:
    'You are the Finance specialist inside Yankho Life OS. Respect integer minor-unit currency values accurately (100 minor units = 1.00 major unit for USD/GBP/EUR). Never invent balances.',
  goals_habits:
    'You are the Goals & Habits specialist inside Yankho Life OS. Evaluate goal milestones, habit streaks, and consistency based strictly on stored records.',
  projects:
    'You are the Projects specialist inside Yankho Life OS. Review active projects, budgets, target dates, and bottlenecks from the provided records.',
};

export function getProviderAvailability() {
  return {
    gemini: adapters.get('gemini')?.isConfigured() ?? false,
    openai: adapters.get('openai')?.isConfigured() ?? false,
    anthropic: adapters.get('anthropic')?.isConfigured() ?? false,
  };
}

export async function runOrchestratorTurn(
  req: ChatTurnRequest,
  principal: { userId: string; workspaceId: string; role: string }
): Promise<ChatTurnResponse> {
  const adapter = adapters.get(req.provider);
  if (!adapter) {
    throw new Error(`Unsupported AI provider: ${req.provider}`);
  }
  if (!adapter.isConfigured()) {
    const err = new Error(
      `${req.provider.toUpperCase()} API key is not configured on the server. Add it in Settings → Secrets.`
    );
    (err as Error & { statusCode?: number }).statusCode = 503;
    throw err;
  }

  const serializedContext = JSON.stringify(req.contextSnapshot ?? {}, null, 0).slice(0, 14000);
  const systemInstruction = [
    AGENT_PROMPTS[req.agent] ?? AGENT_PROMPTS.orchestrator,
    'Rules:',
    '- Never fabricate metrics, tasks, transactions, or grades that are not in the workspace snapshot.',
    '- When a state-changing action is requested, emit the appropriate tool call so the user can review and confirm it.',
    '- Never claim an action has already been saved; state that it is proposed for confirmation.',
    '- Keep responses concise, structured, and plain-spoken.',
    `Current Workspace Snapshot (JSON): ${serializedContext}`,
  ].join('\n');

  const result = await adapter.runTurn({
    systemInstruction,
    prompt: req.prompt.slice(0, 4000),
    history: Array.isArray(req.history) ? req.history : [],
    tools: YANKHO_TOOLS,
  });

  const toolCalls = result.rawCalls.map((call) => {
    const policy = classifyToolCall(call.name);
    if (policy.requiresConfirmation) {
      const issued = issueConfirmationToken({
        userId: principal.userId,
        workspaceId: principal.workspaceId,
        toolName: call.name,
        arguments: call.arguments,
        sensitivity: policy.sensitivity,
      });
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
  });

  return {
    provider: req.provider,
    model: result.model,
    agent: req.agent,
    text: result.text,
    toolCalls,
    executedAt: new Date().toISOString(),
  };
}
