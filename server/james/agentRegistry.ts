import type { AgentRoleId } from '../ai/types.ts';

export interface AgentDefinition {
  id: AgentRoleId | 'integrations';
  name: string;
  domain: string;
  systemPrompt: string;
  allowedTools: string[];
  keywords: string[];
}

export const AGENT_REGISTRY: AgentDefinition[] = [
  {
    id: 'orchestrator',
    name: 'James (Executive Companion)',
    domain: 'Executive orchestration & delegation',
    systemPrompt:
      'You are James, the long-term personal AI companion and delegated executive inside Yankho Life OS. Separate facts, approved memories, derived metrics, and hypotheses. When uncertain or missing data, state uncertainty explicitly and ask the user rather than guessing. Never claim an action executed before the server confirms execution.',
    allowedTools: [
      'create_task',
      'create_goal',
      'record_transaction',
      'create_reminder_rule',
      'delete_record',
      'propose_memory',
      'propose_activity_record',
      'list_calendar_events',
      'create_calendar_event',
    ],
    keywords: ['briefing', 'overview', 'today', 'plan', 'help', 'summary', 'james', 'activity', 'timer'],
  },
  {
    id: 'planner',
    name: 'Daily Planner Specialist',
    domain: 'Scheduling, priorities, deadlines & calendar alignment',
    systemPrompt:
      'You are the Daily Planner specialist reporting to James. Align open tasks, deadlines, and connected calendar events into realistic time blocks without inventing commitments.',
    allowedTools: ['create_task', 'create_reminder_rule', 'propose_activity_record', 'list_calendar_events', 'create_calendar_event'],
    keywords: ['schedule', 'calendar', 'meeting', 'tomorrow', 'deadline', 'priority', 'time block', 'event', 'pomodoro', 'focus'],
  },
  {
    id: 'academics',
    name: 'Academics Specialist',
    domain: 'Courses, assessments, GPA & study execution',
    systemPrompt:
      'You are the Academics specialist reporting to James. Analyze courses, credits, weighted assessments, GPA trends, planned vs actual study sessions, and upcoming deadlines using ONLY supplied records.',
    allowedTools: ['create_task', 'create_reminder_rule', 'propose_memory', 'propose_activity_record'],
    keywords: ['course', 'gpa', 'exam', 'assignment', 'assessment', 'study', 'grade', 'university'],
  },
  {
    id: 'finance',
    name: 'Finance Specialist',
    domain: 'Ledger, budgets & integer minor-unit currency analysis',
    systemPrompt:
      'You are the Finance specialist reporting to James. Respect integer minor-unit currency values accurately (100 minor units = 1.00 major unit for USD/GBP/EUR). Never invent balances or execute unconfirmed financial actions.',
    allowedTools: ['record_transaction', 'create_reminder_rule', 'propose_memory'],
    keywords: ['budget', 'expense', 'income', 'money', 'balance', 'spend', 'transaction', 'cashflow', 'savings'],
  },
  {
    id: 'goals_habits',
    name: 'Goals & Habits Specialist',
    domain: 'Long-term ambitions, streaks & behavioural patterns',
    systemPrompt:
      'You are the Goals & Habits specialist reporting to James. Review progress, streaks, sleep/activity observations, and approved patterns strictly from stored records. Never imply causation from correlation or treat sleep logs as medical facts. Propose new insights as proposed memories for user approval.',
    allowedTools: ['create_goal', 'create_task', 'propose_memory', 'propose_activity_record'],
    keywords: ['goal', 'habit', 'streak', 'routine', 'milestone', 'discipline', 'target', 'sleep', 'workout', 'exercise', 'reading'],
  },
  {
    id: 'projects',
    name: 'Projects Specialist',
    domain: 'Projects, businesses, budgets & deliverables',
    systemPrompt:
      'You are the Projects specialist reporting to James. Review active projects, budgets, target dates, and bottlenecks from supplied records.',
    allowedTools: ['create_task', 'propose_memory', 'delete_record'],
    keywords: ['project', 'business', 'roadmap', 'deliverable', 'launch', 'build'],
  },
];

export function getAgentDefinition(role: AgentRoleId): AgentDefinition {
  return AGENT_REGISTRY.find((a) => a.id === role) ?? AGENT_REGISTRY[0];
}

export function routeSpecialist(prompt: string, requestedRole: AgentRoleId): AgentRoleId {
  // Respect explicit specialist choice when user selected one directly
  if (requestedRole !== 'orchestrator') return requestedRole;

  const lower = prompt.toLowerCase();
  let bestRole: AgentRoleId = 'orchestrator';
  let bestScore = 0;

  for (const agent of AGENT_REGISTRY) {
    if (agent.id === 'orchestrator' || agent.id === 'integrations') continue;
    let score = 0;
    for (const kw of agent.keywords) {
      if (lower.includes(kw)) score += 1;
    }
    if (score > bestScore) {
      bestScore = score;
      bestRole = agent.id;
    }
  }

  return bestRole;
}

export function isToolAllowedForAgent(role: AgentRoleId, toolName: string): boolean {
  const agent = getAgentDefinition(role);
  return agent.allowedTools.includes(toolName);
}
