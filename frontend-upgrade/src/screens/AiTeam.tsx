import { useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { isTauri } from '@tauri-apps/api/core';
import AiTeamBackend from './AiTeamBackend';
import ThoughtLine from '../components/ThoughtLine';
import { demoThought, type DemoThought } from '../demoThought';
import './work.css';
import './work-v1.css';
import { AgentMark, Icon, type WorkIconName } from './work-icons';
import { Avatar, DemoTag, DemoToast, MenuButton, WorkDialog, useTransientNotice } from './work-ui';
import ahnafLargePhoto from '../assets/avatars/ahnaf-lg.png';

export type Workspace = 'company' | 'personal';
export type AiTeamScreenProps = {
  workspace: Workspace;
  workspaceId?: string | null;
  conversationsOnly?: boolean;
  /** Optional shell hook: called by the "Open in Tasks" buttons. */
  onOpenTasks?: (workspace: Workspace) => void;
};

type AgentKind = 'orchestrator' | 'manager' | 'assistant' | 'employee';
type AgentIcon = WorkIconName | 'brand';
type AgentStatus = 'Ready' | 'In queue' | 'Working';
type AgentTab = 'conversation' | 'tasks' | 'activity' | 'memory';
type Permissions = 'Read-only' | 'Draft only' | 'Edit with approval' | 'Local drafts only';
type Budget = '$1.00' | '$2.00' | '$5.00';
type Approvals = 'Required' | 'Ask first' | 'Not required';

type ChatMessage = {
  id: string;
  sender: 'user' | 'agent';
  text: string;
  time: string;
  thought?: DemoThought;
};

type DelegationStatus = 'Planned' | 'In queue' | 'Ready' | 'Done';
type DelegationRow = {
  id: string;
  agent: string;
  icon: WorkIconName;
  assignment: string;
  status: DelegationStatus;
};

type AgentTask = {
  id: string;
  title: string;
  detail: string;
  status: string;
};

type AgentActivity = {
  id: string;
  actor: string;
  action: string;
  time: string;
  detail?: string;
  kind: 'agent' | 'human' | 'system';
};

type AgentMemory = { id: string; label: string; value: string };

type Agent = {
  id: string;
  name: string;
  role: string;
  kind: AgentKind;
  department: string;
  icon: AgentIcon;
  provider: 'Codex' | 'Claude' | 'Local demo';
  device: string;
  online: boolean;
  status: AgentStatus;
  permissions: Permissions;
  budget: Budget;
  approvals: Approvals;
  actionLabel: string;
  seedMessages: ChatMessage[];
  delegation: DelegationRow[];
  tasks: AgentTask[];
  activity: AgentActivity[];
  memory: AgentMemory[];
  cannedReply: string;
};

type Directory = {
  departments: string[];
  teams: Record<string, Agent[]>;
};

type ReactionState = { thumb: number; check: number; thumbed: boolean; checked: boolean };

const USER = { kind: 'human' as const, name: 'Ahnaf', photo: ahnafLargePhoto };

const TABS: { id: AgentTab; label: string; icon: WorkIconName }[] = [
  { id: 'conversation', label: 'Conversation', icon: 'message' },
  { id: 'tasks', label: 'Tasks', icon: 'check-square' },
  { id: 'activity', label: 'Activity', icon: 'activity' },
  { id: 'memory', label: 'Memory', icon: 'database' },
];

function cloneMessages(messages: ChatMessage[]): ChatMessage[] {
  return messages.map((message) => ({ ...message }));
}

function makeAgent(config: {
  id: string;
  name: string;
  role: string;
  kind: AgentKind;
  department: string;
  icon: AgentIcon;
  provider?: Agent['provider'];
  device?: string;
  online?: boolean;
  status?: AgentStatus;
  permissions?: Permissions;
  budget?: Budget;
  approvals?: Approvals;
  actionLabel?: string;
  messages?: ChatMessage[];
  delegation?: DelegationRow[];
  tasks?: AgentTask[];
  activity?: AgentActivity[];
  memory?: AgentMemory[];
  cannedReply?: string;
}): Agent {
  const messages: ChatMessage[] = config.messages ?? [
    {
      id: `${config.id}-m1`,
      sender: 'user',
      text: `Can you help with the ${config.department.toLowerCase()} work for ${config.name}?`,
      time: 'Today, 10:24 AM',
    },
    {
      id: `${config.id}-m2`,
      sender: 'agent',
      text: `Here's a local demo plan for the ${config.role.toLowerCase()} work. Nothing is shared or executed until you approve it.`,
      time: 'Today, 10:24 AM',
    },
  ];
  const tasks: AgentTask[] = config.tasks ?? [
    { id: `${config.id}-t1`, title: `Prepare ${config.department.toLowerCase()} summary`, detail: 'Draft a short summary for local review.', status: 'Planned' },
    { id: `${config.id}-t2`, title: 'Check open questions', detail: 'List anything that needs a human decision.', status: 'In queue' },
    { id: `${config.id}-t3`, title: 'Confirm next step', detail: 'Wait for approval before any action.', status: 'Ready' },
  ];
  const activity: AgentActivity[] = config.activity ?? [
    {
      id: `${config.id}-a1`,
      actor: `${config.name} (AI)`,
      action: 'prepared a local demo summary',
      time: 'Today, 10:24 AM',
      detail: 'No external action was taken.',
      kind: 'agent',
    },
    {
      id: `${config.id}-a2`,
      actor: 'You',
      action: 'opened the agent panel',
      time: 'Today, 10:18 AM',
      detail: 'Local demo session.',
      kind: 'human',
    },
  ];
  const memory: AgentMemory[] = config.memory ?? [
    { id: `${config.id}-mem1`, label: 'Context', value: `${config.department} demo workspace only.` },
    { id: `${config.id}-mem2`, label: 'Guardrail', value: 'Draft suggestions and wait for explicit approval.' },
  ];
  const delegation: DelegationRow[] = config.delegation ?? [
    { id: `${config.id}-d1`, agent: config.name, icon: config.icon === 'brand' ? 'sparkle' : config.icon, assignment: `Prepare a ${config.department.toLowerCase()} plan`, status: 'Planned' },
    { id: `${config.id}-d2`, agent: 'You', icon: 'user', assignment: 'Review the proposed plan', status: 'In queue' },
    { id: `${config.id}-d3`, agent: 'Approval gate', icon: 'shield', assignment: 'Confirm before any real action', status: 'Ready' },
  ];

  return {
    id: config.id,
    name: config.name,
    role: config.role,
    kind: config.kind,
    department: config.department,
    icon: config.icon,
    provider: config.provider ?? 'Codex',
    device: config.device ?? "Ahnaf's laptop",
    online: config.online ?? true,
    status: config.status ?? 'Ready',
    permissions: config.permissions ?? 'Read-only',
    budget: config.budget ?? '$2.00',
    approvals: config.approvals ?? 'Required',
    actionLabel: config.actionLabel ?? 'Review plan',
    seedMessages: cloneMessages(messages),
    delegation,
    tasks,
    activity,
    memory,
    cannedReply:
      config.cannedReply ??
      `Noted — this is a local demo reply from ${config.name}. Nothing was sent to a real agent or external service.`,
  };
}

function engineeringTeam(): Agent[] {
  const atlas = makeAgent({
    id: 'eng-atlas',
    name: 'Atlas',
    role: 'Engineering orchestrator',
    kind: 'orchestrator',
    department: 'Engineering',
    icon: 'brand',
    actionLabel: 'Review delegation',
    messages: [
      { id: 'atlas-m1', sender: 'user', text: 'Plan the release review for this week.', time: 'Today, 10:24 AM' },
      {
        id: 'atlas-m2',
        sender: 'agent',
        text: "Here's a proposed delegation to run the release review this week.",
        time: 'Today, 10:24 AM',
      },
    ],
    delegation: [
      { id: 'atlas-d1', agent: 'Forge', icon: 'code', assignment: 'Validate API changes', status: 'Planned' },
      { id: 'atlas-d2', agent: 'Nova', icon: 'file-text', assignment: 'Review requirements', status: 'In queue' },
      { id: 'atlas-d3', agent: 'TestPilot', icon: 'flask', assignment: 'Run regression checks', status: 'Ready' },
    ],
    tasks: [
      { id: 'atlas-t1', title: 'Validate API changes', detail: 'Run contract tests and confirm compatibility.', status: 'In progress' },
      { id: 'atlas-t2', title: 'Review requirements', detail: 'Check the v2.4 scope and open questions.', status: 'Planned' },
      { id: 'atlas-t3', title: 'Run regression checks', detail: 'Cover the release candidate once APIs are stable.', status: 'In queue' },
    ],
    activity: [
      { id: 'atlas-a1', actor: 'Atlas (AI)', action: 'prepared a delegation plan', time: 'Today, 10:24 AM', detail: 'Three assignments proposed for the release review.', kind: 'agent' },
      { id: 'atlas-a2', actor: 'Atlas (AI)', action: 'summarized channel context', time: 'Today, 10:18 AM', detail: 'From the #release-planning demo history.', kind: 'agent' },
      { id: 'atlas-a3', actor: 'Ahnaf', action: 'asked Atlas to plan the release review', time: 'Today, 10:14 AM', detail: 'Local demo only.', kind: 'human' },
    ],
    memory: [
      { id: 'atlas-mem1', label: 'Release scope', value: 'v2.4 features, exclusions, and merged changes.' },
      { id: 'atlas-mem2', label: 'Channel', value: '#release-planning (demo reference only)' },
      { id: 'atlas-mem3', label: 'Guardrail', value: 'Draft plans for review; never publish or assign without approval.' },
    ],
  });

  const leadOps = makeAgent({
    id: 'eng-leadops',
    name: 'LeadOps',
    role: 'Release & operations manager',
    kind: 'manager',
    department: 'Engineering',
    icon: 'layers',
    messages: [
      { id: 'leadops-m1', sender: 'user', text: 'Can you check the release readiness checklist?', time: 'Today, 11:02 AM' },
      {
        id: 'leadops-m2',
        sender: 'agent',
        text: "Here's the local demo readiness checklist. I can draft follow-ups for your review, but I won't contact anyone or change a real system.",
        time: 'Today, 11:02 AM',
      },
    ],
    delegation: [
      { id: 'leadops-d1', agent: 'LeadOps', icon: 'layers', assignment: 'Review release readiness checklist', status: 'Planned' },
      { id: 'leadops-d2', agent: 'Forge', icon: 'code', assignment: 'Confirm API validation status', status: 'In queue' },
      { id: 'leadops-d3', agent: 'Ahnaf', icon: 'user', assignment: 'Approve the release checklist', status: 'Ready' },
    ],
    tasks: [
      { id: 'leadops-t1', title: 'Review release readiness checklist', detail: 'Check owners and open release blockers.', status: 'Planned' },
      { id: 'leadops-t2', title: 'Collect validation status', detail: 'Ask Forge for the latest local demo summary.', status: 'In queue' },
    ],
    activity: [
      { id: 'leadops-a1', actor: 'LeadOps (AI)', action: 'reviewed release readiness items', time: 'Today, 11:02 AM', detail: 'Two items still need owner confirmation.', kind: 'agent' },
      { id: 'leadops-a2', actor: 'Atlas (AI)', action: 'shared the release review outline', time: 'Today, 10:30 AM', detail: 'Local demo handoff.', kind: 'agent' },
    ],
    memory: [
      { id: 'leadops-mem1', label: 'Release', value: 'v2.4 readiness checklist and open owners.' },
      { id: 'leadops-mem2', label: 'Guardrail', value: 'No external messages or approvals without a human.' },
    ],
  });

  const forge = makeAgent({
    id: 'eng-forge',
    name: 'Forge',
    role: 'Engineering execution agent',
    kind: 'employee',
    department: 'Engineering',
    icon: 'code',
    messages: [
      { id: 'forge-m1', sender: 'user', text: 'Can you validate the API changes for v2.4?', time: 'Today, 11:04 AM' },
      {
        id: 'forge-m2',
        sender: 'agent',
        text: 'I ran a local demo validation and drafted a summary. All demo checks passed; nothing was executed on a real system.',
        time: 'Today, 11:04 AM',
      },
    ],
    delegation: [
      { id: 'forge-d1', agent: 'Forge', icon: 'code', assignment: 'Validate API changes', status: 'Done' },
      { id: 'forge-d2', agent: 'TestPilot', icon: 'flask', assignment: 'Run regression checks', status: 'In queue' },
      { id: 'forge-d3', agent: 'Ahnaf', icon: 'user', assignment: 'Approve validation report', status: 'Ready' },
    ],
    tasks: [
      { id: 'forge-t1', title: 'Validate API changes', detail: 'Demo checks passed (98/98); report awaits review.', status: 'Done' },
      { id: 'forge-t2', title: 'Run contract and integration tests', detail: 'Local demo run completed.', status: 'Done' },
    ],
    activity: [
      { id: 'forge-a1', actor: 'Forge (AI)', action: 'ran API validation', time: 'Today, 11:04 AM', detail: 'All demo tests passed (98/98).', kind: 'agent' },
      { id: 'forge-a2', actor: 'Ahnaf', action: 'added a review note', time: 'Today, 10:46 AM', detail: 'Please include compatibility summary in the report.', kind: 'human' },
    ],
    memory: [
      { id: 'forge-mem1', label: 'Task', value: 'Validate API changes for v2.4.' },
      { id: 'forge-mem2', label: 'Guardrail', value: 'Report results for review before publishing.' },
    ],
  });

  const nova = makeAgent({
    id: 'eng-nova',
    name: 'Nova',
    role: 'Requirements & planning agent',
    kind: 'employee',
    department: 'Engineering',
    icon: 'file-text',
    messages: [
      { id: 'nova-m1', sender: 'user', text: 'Review the v2.4 requirements and flag gaps.', time: 'Today, 10:10 AM' },
      {
        id: 'nova-m2',
        sender: 'agent',
        text: "Here's a local demo requirements review. I found two clarifications to confirm before the plan is final.",
        time: 'Today, 10:10 AM',
      },
    ],
    delegation: [
      { id: 'nova-d1', agent: 'Nova', icon: 'file-text', assignment: 'Review requirements', status: 'In queue' },
      { id: 'nova-d2', agent: 'Atlas', icon: 'sparkle', assignment: 'Confirm scope decisions', status: 'Planned' },
      { id: 'nova-d3', agent: 'Ahnaf', icon: 'user', assignment: 'Answer two clarification questions', status: 'Ready' },
    ],
    tasks: [
      { id: 'nova-t1', title: 'Review requirements', detail: 'Check v2.4 scope, edge cases, and exclusions.', status: 'In queue' },
      { id: 'nova-t2', title: 'Draft clarification list', detail: 'Two open questions for product and engineering.', status: 'Planned' },
    ],
    activity: [
      { id: 'nova-a1', actor: 'Nova (AI)', action: 'flagged two requirement questions', time: 'Today, 10:12 AM', detail: 'Local demo review.', kind: 'agent' },
      { id: 'nova-a2', actor: 'Atlas (AI)', action: 'assigned a requirements review', time: 'Today, 10:24 AM', detail: 'Demo delegation.', kind: 'agent' },
    ],
    memory: [
      { id: 'nova-mem1', label: 'Scope', value: 'v2.4 release scope and exclusions.' },
      { id: 'nova-mem2', label: 'Guardrail', value: 'No scope edits without explicit approval.' },
    ],
  });

  const testPilot = makeAgent({
    id: 'eng-testpilot',
    name: 'TestPilot',
    role: 'Testing & quality agent',
    kind: 'employee',
    department: 'Engineering',
    icon: 'flask',
    messages: [
      { id: 'testpilot-m1', sender: 'user', text: 'Run regression checks for the release candidate.', time: 'Today, 10:40 AM' },
      {
        id: 'testpilot-m2',
        sender: 'agent',
        text: "Here's a local demo regression checklist. I can show what would be checked, but I won't execute anything until a real runner is connected.",
        time: 'Today, 10:40 AM',
      },
    ],
    delegation: [
      { id: 'testpilot-d1', agent: 'TestPilot', icon: 'flask', assignment: 'Run regression checks', status: 'Ready' },
      { id: 'testpilot-d2', agent: 'Forge', icon: 'code', assignment: 'Confirm API test results', status: 'In queue' },
      { id: 'testpilot-d3', agent: 'Ahnaf', icon: 'user', assignment: 'Approve the test plan', status: 'Planned' },
    ],
    tasks: [
      { id: 'testpilot-t1', title: 'Run regression checks', detail: 'Draft the checklist and wait for approval.', status: 'Ready' },
      { id: 'testpilot-t2', title: 'Summarize coverage gaps', detail: 'List modules without demo checks.', status: 'Planned' },
    ],
    activity: [
      { id: 'testpilot-a1', actor: 'TestPilot (AI)', action: 'prepared a regression checklist', time: 'Today, 10:41 AM', detail: 'Ready for a human review.', kind: 'agent' },
      { id: 'testpilot-a2', actor: 'Atlas (AI)', action: 'queued regression checks', time: 'Today, 10:24 AM', detail: 'Demo delegation.', kind: 'agent' },
    ],
    memory: [
      { id: 'testpilot-mem1', label: 'Plan', value: 'Regression coverage for the v2.4 release candidate.' },
      { id: 'testpilot-mem2', label: 'Guardrail', value: 'Never claim tests ran unless a local demo or runner reported them.' },
    ],
  });

  return [atlas, leadOps, forge, nova, testPilot];
}

function genericTeam(department: string, definitions: { name: string; role: string; kind: AgentKind; icon: AgentIcon }[]): Agent[] {
  return definitions.map((definition, index) =>
    makeAgent({
      id: `${department.toLowerCase()}-${definition.name.toLowerCase()}`,
      name: definition.name,
      role: definition.role,
      kind: definition.kind,
      department,
      icon: definition.icon,
      status: index === 0 ? 'Ready' : 'Ready',
      messages: [
        {
          id: `${department.toLowerCase()}-${index}-m1`,
          sender: 'user',
          text: `What should we focus on in ${department} this week?`,
          time: 'Today, 10:24 AM',
        },
        {
          id: `${department.toLowerCase()}-${index}-m2`,
          sender: 'agent',
          text: `Here's a proposed ${department.toLowerCase()} plan for ${definition.role.toLowerCase()}. It is a local demo proposal and will wait for your approval.`,
          time: 'Today, 10:24 AM',
        },
      ],
      delegation: [
        {
          id: `${department.toLowerCase()}-${index}-d1`,
          agent: definition.name,
          icon: definition.icon === 'brand' ? 'sparkle' : definition.icon,
          assignment: `Outline ${department} priorities`,
          status: 'Planned',
        },
        { id: `${department.toLowerCase()}-${index}-d2`, agent: 'Lead specialist', icon: 'users', assignment: 'Review dependencies', status: 'In queue' },
        { id: `${department.toLowerCase()}-${index}-d3`, agent: 'Ahnaf', icon: 'user', assignment: 'Approve the draft plan', status: 'Ready' },
      ],
      activity: [
        { id: `${department.toLowerCase()}-${index}-a1`, actor: `${definition.name} (AI)`, action: `drafted a ${department} plan`, time: 'Today, 10:24 AM', detail: 'Local demo only.', kind: 'agent' },
        { id: `${department.toLowerCase()}-${index}-a2`, actor: 'Ahnaf', action: 'opened the agent panel', time: 'Today, 10:14 AM', detail: 'No real agent connection.', kind: 'human' },
      ],
      memory: [
        { id: `${department.toLowerCase()}-${index}-mem1`, label: 'Focus', value: `${department} demo workspace notes.` },
        { id: `${department.toLowerCase()}-${index}-mem2`, label: 'Guardrail', value: 'Draft work only; human approval required.' },
      ],
    }),
  );
}

function personalTeam(): Agent[] {
  const personalAtlas = makeAgent({
    id: 'personal-atlas',
    name: 'Atlas',
    role: 'Personal orchestrator',
    kind: 'orchestrator',
    department: 'Personal',
    icon: 'brand',
    actionLabel: 'Review delegation',
    messages: [
      { id: 'patlas-m1', sender: 'user', text: 'Organize my personal priorities for tomorrow.', time: 'Today, 9:20 AM' },
      {
        id: 'patlas-m2',
        sender: 'agent',
        text: "Here's a proposed personal plan for tomorrow. It stays in your personal workspace, and nothing changes until you approve it.",
        time: 'Today, 9:20 AM',
      },
    ],
    delegation: [
      { id: 'patlas-d1', agent: 'Atlas', icon: 'sparkle', assignment: 'Block 9:00–11:00 for personal priorities', status: 'Planned' },
      { id: 'patlas-d2', agent: 'LYRA', icon: 'sparkle', assignment: 'Prepare a private reminder', status: 'In queue' },
      { id: 'patlas-d3', agent: 'You', icon: 'user', assignment: 'Approve the personal plan', status: 'Ready' },
    ],
    tasks: [
      { id: 'patlas-t1', title: 'Block focus time for personal priorities', detail: 'Keep the morning quiet and local-only.', status: 'Planned' },
      { id: 'patlas-t2', title: 'Coordinate with LYRA on reminders', detail: 'Share only personal demo context.', status: 'In queue' },
    ],
    activity: [
      { id: 'patlas-a1', actor: 'Atlas (AI)', action: 'prepared a personal day plan', time: 'Today, 9:20 AM', detail: 'Nothing is shared with the company workspace.', kind: 'agent' },
      { id: 'patlas-a2', actor: 'You', action: 'asked Atlas to organize personal priorities', time: 'Today, 9:14 AM', detail: 'Personal workspace only.', kind: 'human' },
    ],
    memory: [
      { id: 'patlas-mem1', label: 'Workspace', value: 'Personal only — never company channels or data.' },
      { id: 'patlas-mem2', label: 'Guardrail', value: 'Ask before creating reminders or changing plans.' },
    ],
  });

  const lyra = makeAgent({
    id: 'personal-lyra',
    name: 'LYRA',
    role: "Founder's assistant",
    kind: 'assistant',
    department: 'Personal',
    icon: 'sparkle',
    actionLabel: 'Review plan',
    messages: [
      {
        id: 'lyra-m1',
        sender: 'user',
        text: 'Plan a quiet morning for deep work and draft a personal follow-up to the design review.',
        time: 'Today, 10:24 AM',
      },
      {
        id: 'lyra-m2',
        sender: 'agent',
        text: "Here's a proposed personal plan. Nothing is shared with the company workspace, and no message will be sent without your approval.",
        time: 'Today, 10:24 AM',
      },
    ],
    delegation: [
      { id: 'lyra-d1', agent: 'LYRA', icon: 'sparkle', assignment: 'Draft a personal follow-up', status: 'Planned' },
      { id: 'lyra-d2', agent: 'Atlas', icon: 'branch', assignment: 'Block 9:00–11:00 for deep work', status: 'In queue' },
      { id: 'lyra-d3', agent: 'You', icon: 'user', assignment: 'Approve the draft before sending', status: 'Ready' },
    ],
    tasks: [
      { id: 'lyra-t1', title: 'Draft personal follow-up', detail: 'Keep tone friendly and brief; wait for approval.', status: 'In progress' },
      { id: 'lyra-t2', title: 'Plan quiet deep-work block', detail: '9:00–11:00, personal calendar demo only.', status: 'Ready' },
      { id: 'lyra-t3', title: 'Book dentist appointment', detail: 'Present options; book nothing without approval.', status: 'In queue' },
    ],
    activity: [
      { id: 'lyra-a1', actor: 'LYRA (AI)', action: 'drafted a personal follow-up', time: 'Today, 11:10 AM', detail: 'Nothing was sent. Draft is ready for your review.', kind: 'agent' },
      { id: 'lyra-a2', actor: 'You', action: 'added a private note', time: 'Today, 10:52 AM', detail: 'Keep the tone friendly and brief.', kind: 'human' },
      { id: 'lyra-a3', actor: 'Task assigned to LYRA (AI)', action: '', time: 'Today, 9:40 AM', detail: 'By you · personal workspace only', kind: 'system' },
    ],
    memory: [
      { id: 'lyra-mem1', label: 'Role', value: "Founder's personal assistant — separate from the orchestrator." },
      { id: 'lyra-mem2', label: 'Privacy', value: 'Personal workspace only. Nothing is shared with OQVIAN or company agents.' },
      { id: 'lyra-mem3', label: 'Drafts', value: 'Personal follow-up draft awaits approval before sending.' },
    ],
  });

  const forge = makeAgent({
    id: 'personal-forge',
    name: 'Forge',
    role: 'Personal build helper',
    kind: 'employee',
    department: 'Personal',
    icon: 'code',
    messages: [
      { id: 'pforge-m1', sender: 'user', text: 'Check my personal website draft for broken links.', time: 'Today, 9:50 AM' },
      {
        id: 'pforge-m2',
        sender: 'agent',
        text: "Here's a local demo link check for your personal project. No site was crawled or changed; connect a real runner for live checks.",
        time: 'Today, 9:50 AM',
      },
    ],
    tasks: [
      { id: 'pforge-t1', title: 'Review personal website links', detail: 'Draft a checklist of pages to verify.', status: 'Planned' },
      { id: 'pforge-t2', title: 'List backup ideas', detail: 'Keep notes in personal memory only.', status: 'Ready' },
    ],
    activity: [
      { id: 'pforge-a1', actor: 'Forge (AI)', action: 'prepared a personal link checklist', time: 'Today, 9:50 AM', detail: 'Local demo only.', kind: 'agent' },
    ],
    memory: [
      { id: 'pforge-mem1', label: 'Project', value: 'Personal website notes, private to you.' },
      { id: 'pforge-mem2', label: 'Guardrail', value: 'Never connect to company systems from personal mode.' },
    ],
  });

  const scribe = makeAgent({
    id: 'personal-scribe',
    name: 'Scribe',
    role: 'Notes & writing helper',
    kind: 'employee',
    department: 'Personal',
    icon: 'file-text',
    messages: [
      { id: 'scribe-m1', sender: 'user', text: 'Turn my personal notes into a weekly summary.', time: 'Today, 9:55 AM' },
      {
        id: 'scribe-m2',
        sender: 'agent',
        text: "Here's a local demo weekly summary outline from your personal notes. Nothing is saved outside this demo session.",
        time: 'Today, 9:55 AM',
      },
    ],
    tasks: [
      { id: 'scribe-t1', title: 'Draft personal weekly summary', detail: 'Use personal notes only.', status: 'In progress' },
      { id: 'scribe-t2', title: 'Tidy reading list notes', detail: 'Group notes into read, skim, archive.', status: 'Planned' },
    ],
    activity: [
      { id: 'scribe-a1', actor: 'Scribe (AI)', action: 'drafted a personal weekly summary', time: 'Today, 9:56 AM', detail: 'Local demo only.', kind: 'agent' },
    ],
    memory: [
      { id: 'scribe-mem1', label: 'Notes', value: 'Personal writing notes and reading list.' },
      { id: 'scribe-mem2', label: 'Guardrail', value: 'Never access company documents from personal mode.' },
    ],
  });

  const ledger = makeAgent({
    id: 'personal-ledger',
    name: 'Ledger',
    role: 'Budget & admin helper',
    kind: 'employee',
    department: 'Personal',
    icon: 'wallet',
    messages: [
      { id: 'ledger-m1', sender: 'user', text: 'Summarize my personal budget notes for Q4.', time: 'Today, 10:02 AM' },
      {
        id: 'ledger-m2',
        sender: 'agent',
        text: "Here's a local demo budget summary. I won't connect to a bank, pay a bill, or change any real account.",
        time: 'Today, 10:02 AM',
      },
    ],
    tasks: [
      { id: 'ledger-t1', title: 'Review Q4 personal budget notes', detail: 'Check categories and savings target.', status: 'In progress' },
      { id: 'ledger-t2', title: 'List recurring personal costs', detail: 'Keep reminders local to the demo.', status: 'Planned' },
    ],
    activity: [
      { id: 'ledger-a1', actor: 'Ledger (AI)', action: 'summarized personal budget notes', time: 'Today, 10:03 AM', detail: 'No financial account was accessed.', kind: 'agent' },
    ],
    memory: [
      { id: 'ledger-mem1', label: 'Budget', value: 'Personal Q4 categories and savings notes.' },
      { id: 'ledger-mem2', label: 'Guardrail', value: 'Never initiate payments or contact financial services.' },
    ],
  });

  return [personalAtlas, lyra, forge, scribe, ledger];
}

function makeDirectory(workspace: Workspace): Directory {
  if (workspace === 'company') {
    return {
      departments: ['Engineering', 'Product', 'Design', 'Operations'],
      teams: {
        Engineering: engineeringTeam(),
        Product: genericTeam('Product', [
          { name: 'Vela', role: 'Product orchestrator', kind: 'orchestrator', icon: 'brand' },
          { name: 'Mira', role: 'Roadmap & planning manager', kind: 'manager', icon: 'layers' },
          { name: 'Scout', role: 'Research agent', kind: 'employee', icon: 'search' },
          { name: 'Echo', role: 'Feedback synthesis agent', kind: 'employee', icon: 'message' },
        ]),
        Design: genericTeam('Design', [
          { name: 'Iris', role: 'Design orchestrator', kind: 'orchestrator', icon: 'brand' },
          { name: 'Kite', role: 'Design operations manager', kind: 'manager', icon: 'layers' },
          { name: 'Canvas', role: 'Interface design agent', kind: 'employee', icon: 'leaf' },
          { name: 'Glyph', role: 'Content & accessibility agent', kind: 'employee', icon: 'file-text' },
        ]),
        Operations: genericTeam('Operations', [
          { name: 'Orbit', role: 'Operations orchestrator', kind: 'orchestrator', icon: 'brand' },
          { name: 'LeadOps', role: 'Release & operations manager', kind: 'manager', icon: 'layers' },
          { name: 'Relay', role: 'Scheduling agent', kind: 'employee', icon: 'calendar' },
          { name: 'Sentinel', role: 'Compliance agent', kind: 'employee', icon: 'shield' },
        ]),
      },
    };
  }
  return {
    departments: ['Personal'],
    teams: { Personal: personalTeam() },
  };
}

function conversationsFromDirectory(directory: Directory): Record<string, ChatMessage[]> {
  const map: Record<string, ChatMessage[]> = {};
  Object.values(directory.teams).forEach((team) => {
    team.forEach((agent) => {
      map[agent.id] = cloneMessages(agent.seedMessages);
    });
  });
  return map;
}

function reactionsFromDirectory(directory: Directory): Record<string, ReactionState> {
  const map: Record<string, ReactionState> = {};
  Object.values(directory.teams).forEach((team) => {
    team.forEach((agent) => {
      map[agent.id] = { thumb: 5, check: 1, thumbed: false, checked: false };
    });
  });
  return map;
}

function statusClass(status: string) {
  return status.toLowerCase().replace(/\s+/g, '-');
}

function AgentGlyph({
  agent,
  size = 34,
  decorated = true,
}: {
  agent: Pick<Agent, 'kind' | 'icon'>;
  size?: number;
  decorated?: boolean;
}) {
  if (agent.kind === 'orchestrator') {
    return <AgentMark size={size} variant="x" />;
  }
  if (agent.kind === 'assistant') {
    return <AgentMark size={size} variant="assistant" />;
  }
  return (
    <span
      className={`ox-team-glyph ${decorated ? '' : 'ox-team-glyph--plain'}`}
      style={{ width: size, height: size }}
      aria-hidden="true"
    >
      <Icon name={(agent.icon === 'brand' ? 'sparkle' : agent.icon) as WorkIconName} size={Math.round(size * 0.64)} />
    </span>
  );
}

function AgentFormDialog({
  mode,
  workspace,
  department,
  agent,
  onSave,
  onClose,
}: {
  mode: 'create' | 'edit';
  workspace: Workspace;
  department: string;
  agent?: Agent;
  onSave: (patch: { name: string; role: string; provider: Agent['provider']; device: string }) => void;
  onClose: () => void;
}) {
  const [name, setName] = useState(mode === 'edit' && agent ? agent.name : '');
  const [role, setRole] = useState(
    mode === 'edit' && agent
      ? agent.role
      : workspace === 'company'
        ? `${department} specialist agent`
        : 'Personal specialist agent',
  );
  const [provider, setProvider] = useState<Agent['provider']>(agent?.provider ?? 'Codex');
  const [device, setDevice] = useState(agent?.device ?? "Ahnaf's laptop");
  const [error, setError] = useState('');

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!name.trim()) {
      setError('Enter a name for the demo agent.');
      return;
    }
    if (!role.trim()) {
      setError('Enter a role for the demo agent.');
      return;
    }
    onSave({ name: name.trim(), role: role.trim(), provider, device: device.trim() || "Ahnaf's laptop" });
  }

  return (
    <WorkDialog
      title={mode === 'create' ? 'Create agent' : `Edit ${agent?.name ?? 'agent'}`}
      description="Local demo only. Saving this form does not launch, connect, or configure a real agent service."
      onClose={onClose}
    >
      <form className="ox-form" onSubmit={submit} noValidate>
        <div className="ox-field ox-field--full">
          <label htmlFor="ox-agent-name">Display name</label>
          <input
            id="ox-agent-name"
            value={name}
            onChange={(event) => {
              setName(event.target.value);
              if (error) setError('');
            }}
            aria-invalid={Boolean(error)}
            aria-describedby={error ? 'ox-agent-form-error' : undefined}
            placeholder={mode === 'create' ? 'e.g. Scribe' : ''}
            autoComplete="off"
          />
          {error && (
            <p id="ox-agent-form-error" className="ox-field-error" role="alert">
              {error}
            </p>
          )}
        </div>
        <div className="ox-field ox-field--full">
          <label htmlFor="ox-agent-role">Role</label>
          <input
            id="ox-agent-role"
            value={role}
            onChange={(event) => setRole(event.target.value)}
            placeholder="What is this agent responsible for?"
            autoComplete="off"
          />
        </div>
        <div className="ox-field">
          <label htmlFor="ox-agent-provider">Provider label</label>
          <select id="ox-agent-provider" value={provider} onChange={(event) => setProvider(event.target.value as Agent['provider'])}>
            <option>Codex</option>
            <option>Claude</option>
            <option>Local demo</option>
          </select>
        </div>
        <div className="ox-field">
          <label htmlFor="ox-agent-device">Device label</label>
          <input id="ox-agent-device" value={device} onChange={(event) => setDevice(event.target.value)} autoComplete="off" />
        </div>
        <p className="ox-form-note ox-field--full">
          {workspace === 'company'
            ? `Saved under ${department} in the local demo directory. No process is started.`
            : 'Saved in your personal demo directory. Nothing is shared with the company workspace.'}
        </p>
        <div className="ox-form-actions ox-field--full">
          <button type="button" className="ox-btn ox-btn--ghost" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="ox-btn ox-btn--primary">
            {mode === 'create' ? 'Create demo agent' : 'Save demo changes'}
          </button>
        </div>
      </form>
    </WorkDialog>
  );
}

function AiTeamDemo({ workspace, onOpenTasks }: AiTeamScreenProps) {
  const isCompany = workspace === 'company';
  const [directory, setDirectory] = useState<Directory>(() => makeDirectory(workspace));
  const [department, setDepartment] = useState(isCompany ? 'Engineering' : 'Personal');
  const [selectedId, setSelectedId] = useState(isCompany ? 'eng-atlas' : 'personal-lyra');
  const [activeTab, setActiveTab] = useState<AgentTab>('conversation');
  const [conversations, setConversations] = useState<Record<string, ChatMessage[]>>(() =>
    conversationsFromDirectory(makeDirectory(workspace)),
  );
  const [reactions, setReactions] = useState<Record<string, ReactionState>>(() =>
    reactionsFromDirectory(makeDirectory(workspace)),
  );
  const [draft, setDraft] = useState('');
  const [reviewOpen, setReviewOpen] = useState(false);
  const [agentDialog, setAgentDialog] = useState<'create' | 'edit' | null>(null);
  const [notice, setNotice] = useTransientNotice();
  const threadEndRef = useRef<HTMLDivElement>(null);
  const replyTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const replyAgent = useRef<string | null>(null);
  const [pendingAgent, setPendingAgent] = useState<string | null>(null);

  function cancelReply() {
    if (replyTimer.current) clearTimeout(replyTimer.current);
    replyTimer.current = null;
    replyAgent.current = null;
    setPendingAgent(null);
  }

  useEffect(() => () => {
    if (replyTimer.current) clearTimeout(replyTimer.current);
  }, []);
  const tabListRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    cancelReply();
    const next = makeDirectory(workspace);
    setDirectory(next);
    setDepartment(workspace === 'company' ? 'Engineering' : 'Personal');
    setSelectedId(workspace === 'company' ? 'eng-atlas' : 'personal-lyra');
    setConversations(conversationsFromDirectory(next));
    setReactions(reactionsFromDirectory(next));
    setActiveTab('conversation');
    setDraft('');
    setReviewOpen(false);
    setAgentDialog(null);
  }, [workspace]);

  const team = directory.teams[department] ?? [];
  const agent = team.find((entry) => entry.id === selectedId) ?? team[0] ?? null;
  const messages = agent ? conversations[agent.id] ?? agent.seedMessages : [];
  const reaction = agent ? reactions[agent.id] ?? { thumb: 5, check: 1, thumbed: false, checked: false } : null;
  const hasTabs = TABS;

  useEffect(() => {
    if (activeTab !== 'conversation') return;
    threadEndRef.current?.scrollIntoView({ block: 'end' });
  }, [activeTab, messages.length, selectedId]);

  const groups = useMemo(() => {
    if (isCompany) {
      return [
        { id: 'orchestrator', label: 'ORCHESTRATOR', items: team.filter((entry) => entry.kind === 'orchestrator') },
        { id: 'managers', label: 'MANAGERS', items: team.filter((entry) => entry.kind === 'manager') },
        { id: 'employees', label: 'EMPLOYEES', items: team.filter((entry) => entry.kind === 'employee') },
      ];
    }
    return [
      { id: 'orchestrator', label: 'ORCHESTRATOR', items: team.filter((entry) => entry.kind === 'orchestrator') },
      { id: 'assistant', label: 'PERSONAL ASSISTANT', items: team.filter((entry) => entry.kind === 'assistant') },
      { id: 'employees', label: 'SPECIALISTS', items: team.filter((entry) => entry.kind === 'employee') },
    ];
  }, [isCompany, team]);

  function selectAgent(id: string) {
    setSelectedId(id);
    setActiveTab('conversation');
    setDraft('');
  }

  function changeDepartment(nextDepartment: string) {
    setDepartment(nextDepartment);
    const nextTeam = directory.teams[nextDepartment] ?? [];
    const nextOrchestrator = nextTeam.find((entry) => entry.kind === 'orchestrator') ?? nextTeam[0];
    setSelectedId(nextOrchestrator?.id ?? '');
    setActiveTab('conversation');
    setDraft('');
    setNotice(`Showing the ${nextDepartment} demo team.`);
  }

  function updateAgent(agentId: string, patch: Partial<Agent>) {
    setDirectory((current) => {
      const teams: Record<string, Agent[]> = {};
      Object.entries(current.teams).forEach(([key, entries]) => {
        teams[key] = entries.map((entry) => (entry.id === agentId ? { ...entry, ...patch } : entry));
      });
      return { ...current, teams };
    });
  }

  function openTasks() {
    if (onOpenTasks) {
      onOpenTasks(workspace);
    } else {
      setNotice(
        isCompany
          ? 'Demo only: the Company task board is a separate screen in the shell.'
          : 'Demo only: your Personal task board is a separate screen in the shell.',
      );
    }
  }

  function sendMessage(event: FormEvent) {
    event.preventDefault();
    if (!agent || !draft.trim() || replyAgent.current) return;
    const id = agent.id;
    const started = performance.now();
    const nowId = Date.now();
    const userMessage: ChatMessage = { id: `local-user-${nowId}`, sender: 'user', text: draft.trim(), time: 'Just now' };
    const replyId = `local-reply-${nowId}`;
    const replyMessage: ChatMessage = {
      id: replyId, sender: 'agent', text: '', time: 'Just now', thought: demoThought('prepare'),
    };
    const updateReply = (patch: Partial<ChatMessage>) => setConversations(current => ({
      ...current, [id]: (current[id] ?? []).map(message => message.id === replyId ? { ...message, ...patch } : message),
    }));
    replyAgent.current = id;
    setPendingAgent(id);
    setConversations(current => ({ ...current, [id]: [...(current[id] ?? agent.seedMessages), userMessage, replyMessage] }));
    setDraft('');
    replyTimer.current = setTimeout(() => {
      updateReply({ thought: demoThought('format') });
      replyTimer.current = setTimeout(() => {
        updateReply({ text: agent.cannedReply, thought: demoThought('done', (performance.now() - started) / 1000) });
        replyTimer.current = null;
        replyAgent.current = null;
        setPendingAgent(null);
      }, 1100);
    }, 650);
  }

  function resetConversation() {
    if (!agent) return;
    if (replyAgent.current === agent.id) cancelReply();
    setConversations((current) => ({ ...current, [agent.id]: cloneMessages(agent.seedMessages) }));
    setDraft('');
    setNotice(`Reset ${agent.name}'s local demo conversation.`);
  }

  function resetWorkspace() {
    cancelReply();
    const next = makeDirectory(workspace);
    setDirectory(next);
    setDepartment(isCompany ? 'Engineering' : 'Personal');
    setSelectedId(isCompany ? 'eng-atlas' : 'personal-lyra');
    setConversations(conversationsFromDirectory(next));
    setReactions(reactionsFromDirectory(next));
    setActiveTab('conversation');
    setDraft('');
    setReviewOpen(false);
    setAgentDialog(null);
    setNotice('Demo workspace reset to its original sample data.');
  }

  function toggleReaction(kind: 'thumb' | 'check') {
    if (!agent) return;
    setReactions((current) => {
      const base = current[agent.id] ?? { thumb: 5, check: 1, thumbed: false, checked: false };
      if (kind === 'thumb') {
        return {
          ...current,
          [agent.id]: {
            ...base,
            thumb: base.thumbed ? base.thumb - 1 : base.thumb + 1,
            thumbed: !base.thumbed,
          },
        };
      }
      return {
        ...current,
        [agent.id]: {
          ...base,
          check: base.checked ? base.check - 1 : base.check + 1,
          checked: !base.checked,
        },
      };
    });
  }

  function saveAgentForm(patch: { name: string; role: string; provider: Agent['provider']; device: string }) {
    if (agentDialog === 'edit' && agent) {
      updateAgent(agent.id, patch);
      setAgentDialog(null);
      setNotice(`Updated ${patch.name} in the local demo directory. No real agent was changed.`);
      return;
    }
    if (agentDialog === 'create') {
      const id = `local-agent-${Date.now()}`;
      const departmentLabel = isCompany ? department : 'Personal';
      const created = makeAgent({
        id,
        name: patch.name,
        role: patch.role,
        kind: 'employee',
        department: departmentLabel,
        icon: 'sparkle',
        provider: patch.provider,
        device: patch.device,
        messages: [
          {
            id: `${id}-m1`,
            sender: 'user',
            text: `Hi ${patch.name}, what can you help with in this ${isCompany ? department : 'personal'} demo space?`,
            time: 'Today, 10:24 AM',
          },
          {
            id: `${id}-m2`,
            sender: 'agent',
            text: `Hi! I'm ${patch.name}, a new local demo agent. I can draft a proposal for your review, but I won't perform any real action or connect to a service.`,
            time: 'Today, 10:24 AM',
          },
        ],
        actionLabel: 'Review plan',
      });
      setDirectory((current) => ({
        ...current,
        teams: {
          ...current.teams,
          [department]: [...(current.teams[department] ?? []), created],
        },
      }));
      setConversations((current) => ({ ...current, [id]: cloneMessages(created.seedMessages) }));
      setReactions((current) => ({ ...current, [id]: { thumb: 5, check: 1, thumbed: false, checked: false } }));
      setSelectedId(id);
      setActiveTab('conversation');
      setDraft('');
      setAgentDialog(null);
      setNotice(`Created “${patch.name}” locally. No agent process was started.`);
    }
  }

  function onTabKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const currentIndex = hasTabs.findIndex((tab) => tab.id === activeTab);
    let nextIndex = currentIndex;
    if (event.key === 'ArrowRight') nextIndex = (currentIndex + 1) % hasTabs.length;
    else if (event.key === 'ArrowLeft') nextIndex = (currentIndex - 1 + hasTabs.length) % hasTabs.length;
    else if (event.key === 'Home') nextIndex = 0;
    else if (event.key === 'End') nextIndex = hasTabs.length - 1;
    else return;
    event.preventDefault();
    const nextTab = hasTabs[nextIndex];
    setActiveTab(nextTab.id);
    tabListRef.current?.querySelector<HTMLButtonElement>(`#ox-tab-${nextTab.id}`)?.focus();
  }

  function clearMemory() {
    if (!agent) return;
    updateAgent(agent.id, { memory: [] });
    setNotice(`Cleared ${agent.name}'s local demo memory.`);
  }

  const headerMenu = agent
    ? [
        { label: 'Open tasks tab', icon: 'check-square' as WorkIconName, onSelect: () => setActiveTab('tasks') },
        { label: 'Reset demo conversation', icon: 'activity' as WorkIconName, onSelect: resetConversation },
        { label: 'Reset demo workspace', icon: 'trash' as WorkIconName, onSelect: resetWorkspace, danger: true },
      ]
    : [];

  return (
    <div className="ox-screen ox-v1 ox-ai" data-workspace={workspace}>
      <aside className="ox-ai-side" aria-label={isCompany ? 'AI organization directory' : 'Personal AI directory'}>
        <div className="ox-side-head">
          <h1>AI organization</h1>
          <p>{isCompany ? 'Company AI team and agents' : 'Your private AI team and assistant'}</p>
        </div>
        <hr className="ox-rule" />

        {isCompany ? (
          <>
            <h2 className="ox-side-label">DEPARTMENT</h2>
            <label className="ox-dept-select">
              <span className="ox-sr">Department</span>
              <Icon name="code" size={20} />
              <select value={department} onChange={(event) => changeDepartment(event.target.value)}>
                {directory.departments.map((name) => (
                  <option key={name}>{name}</option>
                ))}
              </select>
              <Icon name="chevron-down" size={18} className="ox-select-chevron" />
            </label>
          </>
        ) : (
          <>
            <h2 className="ox-side-label">WORKSPACE</h2>
            <div className="ox-scope-pill">
              <Icon name="user" size={20} />
              <span>Personal workspace</span>
              <span className="ox-scope-private">Private</span>
            </div>
          </>
        )}

        <hr className="ox-rule" />

        {groups.map((group) => (
          <section key={group.id} className="ox-team-group" aria-label={group.label.toLowerCase()}>
            <h2 className="ox-side-label">{group.label}</h2>
            {group.items.length === 0 ? (
              <p className="ox-team-empty">None added yet.</p>
            ) : (
              <div className="ox-team-list">
                {group.items.map((entry) => {
                  const isSelected = entry.id === agent?.id;
                  return (
                    <button
                      key={entry.id}
                      type="button"
                      className={`ox-agent-item ${isSelected ? 'is-active' : ''}`}
                      aria-pressed={isSelected}
                      onClick={() => selectAgent(entry.id)}
                    >
                      <AgentGlyph agent={entry} size={34} />
                      <span className="ox-agent-item-body">
                        <span className="ox-agent-item-name">
                          <strong>{entry.name}</strong>
                          <span className="ox-badge">AI</span>
                        </span>
                        <span className="ox-agent-item-role">{entry.role}</span>
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
            {group.id !== 'employees' && <hr className="ox-rule ox-rule--soft" />}
          </section>
        ))}

        <hr className="ox-rule" />
        <button type="button" className="ox-create-agent" onClick={() => setAgentDialog('create')}>
          <Icon name="plus" size={19} />
          Create agent
        </button>
        <p className="ox-side-note">
          <DemoTag>Demo data</DemoTag>
          Local only · no agents connected
        </p>
      </aside>

      <main className="ox-ai-main">
        {agent ? (
          <>
            <header className="ox-agent-head">
              <AgentGlyph agent={agent} size={54} />
              <div className="ox-agent-title">
                <div className="ox-agent-name-row">
                  <h1>{agent.name}</h1>
                  <span className="ox-badge ox-badge--lg">AI</span>
                </div>
                <p>
                  {agent.role}
                  {!isCompany && agent.kind === 'assistant' ? ' · Personal workspace' : !isCompany ? ' · Personal workspace' : ''}
                </p>
              </div>
              <div className="ox-agent-head-actions">
                <span className={`ox-status ox-status--${statusClass(agent.status)}`}>
                  <span className="ox-status-dot" aria-hidden="true" />
                  {agent.status}
                </span>
                <MenuButton label={`Options for ${agent.name}`} items={headerMenu} />
              </div>
            </header>

            <div className="ox-tabs" role="tablist" aria-label={`${agent.name} views`} ref={tabListRef} onKeyDown={onTabKeyDown}>
              {TABS.map((tab) => {
                const selected = activeTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    id={`ox-tab-${tab.id}`}
                    type="button"
                    role="tab"
                    aria-selected={selected}
                    aria-controls={`ox-panel-${tab.id}`}
                    tabIndex={selected ? 0 : -1}
                    className={`ox-tab ${selected ? 'is-active' : ''}`}
                    onClick={() => setActiveTab(tab.id)}
                  >
                    <Icon name={tab.icon} size={20} />
                    {tab.label}
                  </button>
                );
              })}
            </div>

            <div
              className={`ox-tab-panel ${activeTab === 'conversation' ? 'ox-tab-panel--conversation' : ''}`}
              id={`ox-panel-${activeTab}`}
              role="tabpanel"
              aria-labelledby={`ox-tab-${activeTab}`}
            >
              {activeTab === 'conversation' && (
                <>
                  <div className="ox-thread">
                    {messages.map((message) => {
                      const isUser = message.sender === 'user';
                      return (
                        <div key={message.id} className={`ox-msg ${isUser ? 'ox-msg--user' : 'ox-msg--agent'}`}>
                          {isUser ? (
                            <Avatar actor={USER} size={44} />
                          ) : (
                            <AgentGlyph agent={agent} size={44} />
                          )}
                          <div className="ox-msg-body">
                            <div className="ox-msg-by">
                              <strong>{isUser ? 'Ahnaf' : agent.name}</strong>
                              {!isUser && <span className="ox-badge">AI</span>}
                              <time>{message.time}</time>
                            </div>
                            {message.thought && <ThoughtLine
                              working={message.thought.working} steps={message.thought.steps}
                              elapsed={message.thought.seconds} label="Preparing demo reply…" doneLabel="Thought for"
                              glyph="sparkle" fontSize={16} breathPeriod={1.6} breathDepth={0.45}
                              settleDuration={350} settleBlur={2} collapsible collapseOnSettle showTimer
                              color="var(--muted)" glyphColor="var(--accent)" />}
                            {message.text && <p className="ox-msg-text">{message.text}</p>}
                          </div>
                        </div>
                      );
                    })}

                    <div className="ox-reply-block">
                      <div className="ox-table-wrap">
                        <table className="ox-delegation">
                          <caption className="ox-sr">Proposed assignments for {agent.name}</caption>
                          <thead>
                            <tr>
                              <th scope="col">Agent</th>
                              <th scope="col">Assignment</th>
                              <th scope="col">Status</th>
                            </tr>
                          </thead>
                          <tbody>
                            {agent.delegation.map((row) => (
                              <tr key={row.id}>
                                <td>
                                  <span className="ox-delegation-agent">
                                    <Icon name={row.icon} size={20} />
                                    <strong>{row.agent}</strong>
                                  </span>
                                </td>
                                <td>{row.assignment}</td>
                                <td>
                                  <span className={`ox-dep-chip ox-dep-chip--${statusClass(row.status)}`}>{row.status}</span>
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>

                      <div className="ox-reply-actions">
                        <button type="button" className="ox-btn ox-btn--primary" onClick={() => setReviewOpen(true)}>
                          <Icon name="play" size={18} />
                          {agent.actionLabel}
                        </button>
                        <button type="button" className="ox-btn ox-btn--outline" onClick={openTasks}>
                          <Icon name="external" size={18} />
                          Open in Tasks
                        </button>
                      </div>

                      {reaction && (
                        <div className="ox-reactions" aria-label="Demo reactions">
                          <button
                            type="button"
                            className={`ox-reaction ${reaction.thumbed ? 'is-active' : ''}`}
                            aria-pressed={reaction.thumbed}
                            aria-label={`Thumbs up, ${reaction.thumb}`}
                            onClick={() => toggleReaction('thumb')}
                          >
                            <Icon name="thumb" size={18} className="ox-reaction-thumb" />
                            <span>{reaction.thumb}</span>
                          </button>
                          <button
                            type="button"
                            className={`ox-reaction ${reaction.checked ? 'is-active' : ''}`}
                            aria-pressed={reaction.checked}
                            aria-label={`Acknowledge, ${reaction.check}`}
                            onClick={() => toggleReaction('check')}
                          >
                            <Icon name="check" size={18} className="ox-reaction-check" />
                            <span>{reaction.check}</span>
                          </button>
                        </div>
                      )}
                    </div>
                    <div ref={threadEndRef} />
                  </div>

                  <form className="ox-composer" onSubmit={sendMessage}>
                    <button
                      type="button"
                      className="ox-composer-plus"
                      aria-label="Attach file (demo only)"
                      onClick={() => setNotice('Attachments are a demo control and no files are read.')}
                    >
                      <Icon name="plus" size={21} />
                    </button>
                    <label className="ox-composer-input">
                      <span className="ox-sr">Message {agent.name} (local demo)</span>
                      <input
                        value={draft}
                        onChange={(event) => setDraft(event.target.value)}
                        placeholder={`Message ${agent.name}...`}
                        autoComplete="off"
                      />
                    </label>
                    <button
                      type="button"
                      className="ox-composer-icon"
                      aria-label="Add attachment (demo only)"
                      onClick={() => setNotice('Attachments are a demo control and no files are read.')}
                    >
                      <Icon name="paperclip" size={21} />
                    </button>
                    <button
                      type="submit"
                      className="ox-composer-send"
                      aria-label={`Send demo message to ${agent.name}`}
                      disabled={!draft.trim() || !!pendingAgent}
                    >
                      <Icon name="send" size={20} />
                    </button>
                  </form>
                </>
              )}

              {activeTab === 'tasks' && (
                <div className="ox-tab-content">
                  <div className="ox-tab-head">
                    <div>
                      <h2>Demo tasks for {agent.name}</h2>
                      <p>Local demo assignments only. No real runs are scheduled.</p>
                    </div>
                    <button type="button" className="ox-btn ox-btn--outline" onClick={openTasks}>
                      <Icon name="external" size={17} />
                      Open in Tasks
                    </button>
                  </div>
                  {agent.tasks.length ? (
                    <ul className="ox-agent-tasks">
                      {agent.tasks.map((task) => (
                        <li key={task.id} className="ox-agent-task">
                          <div>
                            <strong>{task.title}</strong>
                            <p>{task.detail}</p>
                          </div>
                          <span className={`ox-dep-chip ox-dep-chip--${statusClass(task.status)}`}>{task.status}</span>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <div className="ox-tab-empty">
                      <Icon name="check-square" size={28} />
                      <h3>No demo tasks assigned</h3>
                      <p>Tasks assigned to {agent.name} will appear here as local demo items.</p>
                    </div>
                  )}
                </div>
              )}

              {activeTab === 'activity' && (
                <div className="ox-tab-content">
                  <div className="ox-tab-head">
                    <div>
                      <h2>Activity for {agent.name}</h2>
                      <p>Local demo history. Times are illustrative and not synced to a service.</p>
                    </div>
                  </div>
                  <ol className="ox-timeline ox-timeline--roomy">
                    {agent.activity.map((item) => (
                      <li key={item.id} className={`ox-timeline-item ox-timeline-item--${item.kind}`}>
                        <span className="ox-timeline-dot" aria-hidden="true" />
                        <div>
                          <p className="ox-activity-title">
                            {item.action ? (
                              <>
                                <strong>{item.actor}</strong> {item.action}
                              </>
                            ) : (
                              <strong>{item.actor}</strong>
                            )}
                          </p>
                          <p className="ox-activity-meta">
                            {item.time}
                            {item.detail ? ` · ${item.detail}` : ''}
                          </p>
                        </div>
                      </li>
                    ))}
                  </ol>
                </div>
              )}

              {activeTab === 'memory' && (
                <div className="ox-tab-content">
                  <div className="ox-tab-head">
                    <div>
                      <h2>Demo memory for {agent.name}</h2>
                      <p>Stored in memory only for this local demo. Nothing is sent or persisted.</p>
                    </div>
                    {agent.memory.length > 0 && (
                      <button type="button" className="ox-btn ox-btn--outline" onClick={clearMemory}>
                        <Icon name="trash" size={16} />
                        Clear demo memory
                      </button>
                    )}
                  </div>
                  {agent.memory.length ? (
                    <dl className="ox-memory-list">
                      {agent.memory.map((item) => (
                        <div key={item.id} className="ox-memory-item">
                          <dt>{item.label}</dt>
                          <dd>{item.value}</dd>
                        </div>
                      ))}
                    </dl>
                  ) : (
                    <div className="ox-tab-empty">
                      <Icon name="database" size={28} />
                      <h3>No demo memory stored</h3>
                      <p>{agent.name} has no demo memory entries right now. Reset the demo workspace to restore samples.</p>
                    </div>
                  )}
                </div>
              )}
            </div>
          </>
        ) : (
          <div className="ox-tab-empty">
            <Icon name="users" size={30} />
            <h2>No agent selected</h2>
            <p>Choose an agent in the left list or create a local demo agent.</p>
          </div>
        )}
      </main>

      <aside className="ox-ai-settings" aria-label="Agent settings">
        {agent && (
          <>
            <div className="ox-settings-head">
              <h2>Agent settings</h2>
              <p>
                Configure {agent.name} for {isCompany ? department : 'personal use'}
              </p>
            </div>
            <hr className="ox-rule" />
            <dl className="ox-settings-list">
              <div className="ox-setting-row">
                <dt>
                  <Icon name="cube" size={21} />
                  Provider
                </dt>
                <dd className="ox-setting-static">{agent.provider}</dd>
              </div>
              <div className="ox-setting-row">
                <dt>
                  <Icon name="laptop" size={21} />
                  Device
                </dt>
                <dd className="ox-setting-device">
                  <span>
                    {agent.device} · <span className="ox-online-dot" aria-hidden="true" /> {agent.online ? 'Online' : 'Offline'}
                  </span>
                </dd>
              </div>
              <div className="ox-setting-row">
                <dt>
                  <Icon name="shield" size={21} />
                  <label htmlFor="ox-permissions">Permissions</label>
                </dt>
                <dd>
                  <span className="ox-setting-select">
                    <select
                      id="ox-permissions"
                      value={agent.permissions}
                      onChange={(event) => {
                        updateAgent(agent.id, { permissions: event.target.value as Permissions });
                        setNotice('Demo setting saved locally. No real agent permissions changed.');
                      }}
                    >
                      <option>Read-only</option>
                      <option>Draft only</option>
                      <option>Edit with approval</option>
                      {!isCompany && <option>Local drafts only</option>}
                    </select>
                    <Icon name="chevron-down" size={17} />
                  </span>
                </dd>
              </div>
              <div className="ox-setting-row">
                <dt>
                  <Icon name="wallet" size={21} />
                  <label htmlFor="ox-budget">Budget per run</label>
                </dt>
                <dd>
                  <span className="ox-setting-select">
                    <select
                      id="ox-budget"
                      value={agent.budget}
                      onChange={(event) => {
                        updateAgent(agent.id, { budget: event.target.value as Budget });
                        setNotice('Demo budget saved locally. No real billing or usage limit changed.');
                      }}
                    >
                      <option>$1.00</option>
                      <option>$2.00</option>
                      <option>$5.00</option>
                    </select>
                    <Icon name="chevron-down" size={17} />
                  </span>
                </dd>
              </div>
              <div className="ox-setting-row">
                <dt>
                  <Icon name="check-circle" size={21} />
                  <label htmlFor="ox-approvals">Approvals</label>
                </dt>
                <dd>
                  <span className="ox-setting-select">
                    <select
                      id="ox-approvals"
                      value={agent.approvals}
                      onChange={(event) => {
                        updateAgent(agent.id, { approvals: event.target.value as Approvals });
                        setNotice('Demo approval setting saved locally. External actions remain unavailable.');
                      }}
                    >
                      <option>Required</option>
                      <option>Ask first</option>
                      <option>Not required</option>
                    </select>
                    <Icon name="chevron-down" size={17} />
                  </span>
                </dd>
              </div>
            </dl>
            <hr className="ox-rule" />
            <button type="button" className="ox-edit-agent" onClick={() => setAgentDialog('edit')}>
              <Icon name="pencil" size={18} />
              Edit agent
            </button>
            <p className="ox-settings-note">
              <DemoTag>Demo</DemoTag>
              Settings are local to this preview and do not configure a real agent.
            </p>
          </>
        )}
      </aside>

      {reviewOpen && agent && (
        <WorkDialog
          title={agent.actionLabel}
          description="Demo review only. Approving does not assign work, send messages, or start a run."
          onClose={() => setReviewOpen(false)}
        >
          <div className="ox-review">
            <ul className="ox-review-list">
              {agent.delegation.map((row) => (
                <li key={row.id}>
                  <span className="ox-review-icon">
                    <Icon name={row.icon} size={18} />
                  </span>
                  <div>
                    <strong>{row.agent}</strong>
                    <p>{row.assignment}</p>
                  </div>
                  <span className={`ox-dep-chip ox-dep-chip--${statusClass(row.status)}`}>{row.status}</span>
                </li>
              ))}
            </ul>
            <p className="ox-form-note">
              This is a visual demo of the approval step. Nothing is sent to {agent.name} or any connected service.
            </p>
            <div className="ox-form-actions">
              <button
                type="button"
                className="ox-btn ox-btn--ghost"
                onClick={() => {
                  setReviewOpen(false);
                  setNotice('Demo plan left in review. No changes were sent.');
                }}
              >
                Request changes
              </button>
              <button
                type="button"
                className="ox-btn ox-btn--primary"
                onClick={() => {
                  setReviewOpen(false);
                  setNotice('Demo plan approved locally. No work was assigned or executed.');
                }}
              >
                Approve demo plan
              </button>
            </div>
          </div>
        </WorkDialog>
      )}

      {agentDialog && (
        <AgentFormDialog
          mode={agentDialog}
          workspace={workspace}
          department={isCompany ? department : 'Personal'}
          agent={agentDialog === 'edit' ? agent ?? undefined : undefined}
          onSave={saveAgentForm}
          onClose={() => setAgentDialog(null)}
        />
      )}

      <DemoToast message={notice} onDismiss={() => setNotice('')} />
    </div>
  );
}

export default function AiTeam(props: AiTeamScreenProps) {
  return isTauri()
    ? (
        <AiTeamBackend
          workspace={props.workspace}
          workspaceId={props.workspaceId ?? null}
          onOpenTasks={props.onOpenTasks}
          conversationsOnly={props.conversationsOnly}
        />
      )
    : <AiTeamDemo {...props} />;
}

export function demoGroupAgents(workspace: Workspace) {
  return Object.values(makeDirectory(workspace).teams).flat().map(agent => ({
    id: agent.id, name: agent.name, kind: 'agent' as const,
  }));
}
