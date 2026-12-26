import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { isTauri } from '@tauri-apps/api/core';
import TasksBackend from './TasksBackend';
import type { ReportTask } from '../reportTasks';
import './work.css';
import './work-v1.css';
import { Icon, type WorkIconName } from './work-icons';
import {
  Avatar,
  DemoTag,
  DemoToast,
  MenuButton,
  WorkDialog,
  useTransientNotice,
  type WorkActor,
} from './work-ui';
import ahnafPhoto from '../assets/avatars/ahnaf.png';
import mayaPhoto from '../assets/avatars/maya.png';
import karanPhoto from '../assets/avatars/karan.png';
import elenaPhoto from '../assets/avatars/elena.png';
import rafiPhoto from '../assets/avatars/rafi.png';

export type Workspace = 'company' | 'personal';
export type TasksScreenProps = { workspace: Workspace; workspaceId?: string | null; onPreviewTasksChange?: (tasks: ReportTask[]) => void };

type Status = 'todo' | 'progress' | 'review' | 'done';
type ProgressItem = { id: string; label: string; done: boolean };
type ActivityItem = {
  id: string;
  actor: string;
  action: string;
  time: string;
  detail?: string;
  kind: 'agent' | 'human' | 'system';
};
type Task = {
  id: string;
  title: string;
  description: string;
  area: string;
  status: Status;
  assignee: WorkActor;
  supervisor: WorkActor;
  due: string;
  completed?: string;
  progress: ProgressItem[];
  activity: ActivityItem[];
};

const COLUMNS: { id: Status; label: string }[] = [
  { id: 'todo', label: 'To do' },
  { id: 'progress', label: 'In progress' },
  { id: 'review', label: 'Needs review' },
  { id: 'done', label: 'Done' },
];

const AREA_ICONS: Record<string, WorkIconName> = {
  Engineering: 'code',
  Product: 'cube',
  Design: 'leaf',
  Operations: 'gear',
  Personal: 'user',
  Home: 'home',
  Health: 'check-circle',
  Finance: 'wallet',
  Learning: 'file-text',
};

const COMPANY_AREAS = ['Engineering', 'Product', 'Design', 'Operations'];
const PERSONAL_AREAS = ['Personal', 'Home', 'Health', 'Finance', 'Learning'];

const ACTORS = {
  ahnaf: { kind: 'human', name: 'Ahnaf', photo: ahnafPhoto } as WorkActor,
  maya: { kind: 'human', name: 'Maya', photo: mayaPhoto } as WorkActor,
  karan: { kind: 'human', name: 'Karan', photo: karanPhoto } as WorkActor,
  elena: { kind: 'human', name: 'Elena', photo: elenaPhoto } as WorkActor,
  rafi: { kind: 'human', name: 'Rafi', photo: rafiPhoto } as WorkActor,
  you: { kind: 'human', name: 'You', photo: ahnafPhoto } as WorkActor,
  atlas: { kind: 'agent', name: 'Atlas' } as WorkActor,
  forge: { kind: 'agent', name: 'Forge' } as WorkActor,
  lyra: { kind: 'assistant', name: 'LYRA' } as WorkActor,
};

const COMPANY_TASKS: Task[] = [
  {
    id: 'finalize-scope',
    title: 'Finalize release scope (v2.4)',
    description: 'Confirm features, changes, and exclusions for v2.4.',
    area: 'Engineering',
    status: 'todo',
    assignee: ACTORS.maya,
    supervisor: ACTORS.ahnaf,
    due: 'Due Jan 29',
    progress: [
      { id: 'scope-1', label: 'Collect proposed features', done: true },
      { id: 'scope-2', label: 'Confirm exclusions with product', done: true },
      { id: 'scope-3', label: 'Review scope with engineering', done: false },
      { id: 'scope-4', label: 'Publish final scope summary', done: false },
    ],
    activity: [
      { id: 'scope-a1', actor: 'Ahnaf', action: 'assigned the task to Maya', time: 'Today, 8:42 AM', detail: 'Scope review for v2.4.', kind: 'system' },
      { id: 'scope-a2', actor: 'Maya', action: 'added the draft scope', time: 'Yesterday, 4:18 PM', detail: 'Draft includes 6 features and 2 exclusions.', kind: 'human' },
    ],
  },
  {
    id: 'draft-notes',
    title: 'Draft release notes (v2.4)',
    description: 'Write user-facing release notes and change log.',
    area: 'Product',
    status: 'todo',
    assignee: ACTORS.atlas,
    supervisor: ACTORS.ahnaf,
    due: 'Due Jan 30',
    progress: [
      { id: 'notes-1', label: 'Collect merged changes', done: true },
      { id: 'notes-2', label: 'Group changes by audience', done: true },
      { id: 'notes-3', label: 'Draft user-facing summary', done: false },
      { id: 'notes-4', label: 'Request editorial review', done: false },
    ],
    activity: [
      { id: 'notes-a1', actor: 'Atlas (AI)', action: 'started a draft outline', time: 'Today, 9:15 AM', detail: 'Uses the v2.4 scope and merged changes.', kind: 'agent' },
      { id: 'notes-a2', actor: 'Ahnaf', action: 'assigned the task to Atlas (AI)', time: 'Today, 9:02 AM', detail: 'By Ahnaf', kind: 'system' },
    ],
  },
  {
    id: 'api-validation',
    title: 'Validate API changes',
    description: 'Verify updated APIs, run contract tests, and confirm backward compatibility.',
    area: 'Engineering',
    status: 'progress',
    assignee: ACTORS.forge,
    supervisor: ACTORS.ahnaf,
    due: 'Due Jan 29',
    progress: [
      { id: 'api-1', label: 'Review API change specifications', done: true },
      { id: 'api-2', label: 'Run contract and integration tests', done: true },
      { id: 'api-3', label: 'Validate backward compatibility', done: true },
      { id: 'api-4', label: 'Publish validation report to company (governance)', done: false },
    ],
    activity: [
      { id: 'api-a1', actor: 'Forge (AI)', action: 'ran API validation', time: 'Today, 11:04 AM', detail: 'All tests passed (98/98)', kind: 'agent' },
      { id: 'api-a2', actor: 'Ahnaf', action: 'added a review note', time: 'Today, 10:46 AM', detail: 'Please include compatibility summary in the report.', kind: 'human' },
      { id: 'api-a3', actor: 'Task assigned to Forge (AI)', action: '', time: 'Today, 9:58 AM', detail: 'By Ahnaf', kind: 'system' },
    ],
  },
  {
    id: 'qa-test-plan',
    title: 'Set up QA test plan (v2.4)',
    description: 'Prepare test scenarios, coverage, and environments for the release.',
    area: 'Operations',
    status: 'progress',
    assignee: ACTORS.karan,
    supervisor: ACTORS.ahnaf,
    due: 'Due Jan 29',
    progress: [
      { id: 'qa-1', label: 'List affected modules', done: true },
      { id: 'qa-2', label: 'Draft regression scenarios', done: true },
      { id: 'qa-3', label: 'Reserve test environments', done: false },
      { id: 'qa-4', label: 'Share test plan for review', done: false },
    ],
    activity: [
      { id: 'qa-a1', actor: 'Karan', action: 'updated the test plan draft', time: 'Today, 10:20 AM', detail: 'Added 18 regression scenarios.', kind: 'human' },
      { id: 'qa-a2', actor: 'Ahnaf', action: 'assigned the task to Karan', time: 'Today, 9:30 AM', detail: 'Owner: Karan', kind: 'system' },
    ],
  },
  {
    id: 'review-scope',
    title: 'Review release scope',
    description: 'Check scope, dependencies, and impact for final approval.',
    area: 'Engineering',
    status: 'review',
    assignee: ACTORS.ahnaf,
    supervisor: ACTORS.maya,
    due: 'Due Today',
    progress: [
      { id: 'rs-1', label: 'Check open dependencies', done: true },
      { id: 'rs-2', label: 'Compare scope with capacity', done: true },
      { id: 'rs-3', label: 'Confirm rollout impact', done: false },
      { id: 'rs-4', label: 'Approve or return for changes', done: false },
    ],
    activity: [
      { id: 'rs-a1', actor: 'Maya', action: 'requested a final review', time: 'Today, 9:40 AM', detail: 'Scope is ready for approval.', kind: 'human' },
      { id: 'rs-a2', actor: 'Task assigned to Ahnaf', action: '', time: 'Today, 9:36 AM', detail: 'Due today', kind: 'system' },
    ],
  },
  {
    id: 'review-notes',
    title: 'Review release notes',
    description: 'Validate accuracy, clarity, and compliance for v2.4.',
    area: 'Product',
    status: 'review',
    assignee: ACTORS.elena,
    supervisor: ACTORS.ahnaf,
    due: 'Due Jan 30',
    progress: [
      { id: 'rn-1', label: 'Check feature wording', done: true },
      { id: 'rn-2', label: 'Verify linked issues', done: true },
      { id: 'rn-3', label: 'Confirm compliance note', done: false },
      { id: 'rn-4', label: 'Approve final copy', done: false },
    ],
    activity: [
      { id: 'rn-a1', actor: 'Elena', action: 'left editorial feedback', time: 'Today, 10:05 AM', detail: 'Clarify the upgrade note in section 2.', kind: 'human' },
      { id: 'rn-a2', actor: 'Ahnaf', action: 'assigned the task to Elena', time: 'Today, 9:12 AM', detail: 'Owner: Elena', kind: 'system' },
    ],
  },
  {
    id: 'complete-api',
    title: 'Complete API validation (v2.3)',
    description: 'Validate all endpoints and close issues from QA.',
    area: 'Engineering',
    status: 'done',
    assignee: ACTORS.rafi,
    supervisor: ACTORS.ahnaf,
    due: 'Completed Jan 27',
    completed: 'Completed Jan 27',
    progress: [
      { id: 'ca-1', label: 'Validate all endpoints', done: true },
      { id: 'ca-2', label: 'Close QA issues', done: true },
      { id: 'ca-3', label: 'Attach validation summary', done: true },
      { id: 'ca-4', label: 'Archive the report', done: true },
    ],
    activity: [
      { id: 'ca-a1', actor: 'Rafi', action: 'completed API validation', time: 'Jan 27, 3:20 PM', detail: 'All QA issues closed.', kind: 'human' },
      { id: 'ca-a2', actor: 'Task assigned to Rafi', action: '', time: 'Jan 24, 11:05 AM', detail: 'By Ahnaf', kind: 'system' },
    ],
  },
  {
    id: 'qa-regression',
    title: 'QA regression testing (v2.3)',
    description: 'Run full regression suite and report results.',
    area: 'Operations',
    status: 'done',
    assignee: ACTORS.atlas,
    supervisor: ACTORS.ahnaf,
    due: 'Completed Jan 27',
    completed: 'Completed Jan 27',
    progress: [
      { id: 'qr-1', label: 'Run full regression suite', done: true },
      { id: 'qr-2', label: 'Report failures', done: true },
      { id: 'qr-3', label: 'Confirm retest', done: true },
      { id: 'qr-4', label: 'Share final results', done: true },
    ],
    activity: [
      { id: 'qr-a1', actor: 'Atlas (AI)', action: 'shared regression results', time: 'Jan 27, 1:10 PM', detail: '412 checks passed, 0 failed.', kind: 'agent' },
      { id: 'qr-a2', actor: 'Task assigned to Atlas (AI)', action: '', time: 'Jan 24, 10:50 AM', detail: 'By Ahnaf', kind: 'system' },
    ],
  },
];

const PERSONAL_TASKS: Task[] = [
  {
    id: 'weekly-review',
    title: 'Plan weekly review (Dec 24)',
    description: 'Pick three priorities and block focus time for next week.',
    area: 'Personal',
    status: 'todo',
    assignee: ACTORS.you,
    supervisor: ACTORS.ahnaf,
    due: 'Due Dec 24',
    progress: [
      { id: 'pw-1', label: 'List open personal items', done: true },
      { id: 'pw-2', label: 'Choose three priorities', done: false },
      { id: 'pw-3', label: 'Block focus time', done: false },
    ],
    activity: [
      { id: 'pw-a1', actor: 'You', action: 'created this private task', time: 'Today, 8:10 AM', detail: 'Only visible in your personal workspace.', kind: 'system' },
    ],
  },
  {
    id: 'dentist',
    title: 'Book dentist appointment',
    description: 'Find a morning slot and confirm insurance details.',
    area: 'Health',
    status: 'todo',
    assignee: ACTORS.lyra,
    supervisor: ACTORS.ahnaf,
    due: 'Due Dec 28',
    progress: [
      { id: 'de-1', label: 'Check available mornings', done: true },
      { id: 'de-2', label: 'Confirm insurance details', done: false },
      { id: 'de-3', label: 'Approve the appointment slot', done: false },
    ],
    activity: [
      { id: 'de-a1', actor: 'LYRA (AI)', action: 'collected three appointment options', time: 'Today, 9:22 AM', detail: 'Nothing was booked. Waiting for your approval.', kind: 'agent' },
      { id: 'de-a2', actor: 'You', action: 'assigned the task to LYRA (AI)', time: 'Today, 9:05 AM', detail: 'Local demo only', kind: 'system' },
    ],
  },
  {
    id: 'follow-up',
    title: 'Draft follow-up to design review',
    description: 'Summarize your running personal notes and draft a follow-up message for approval.',
    area: 'Personal',
    status: 'progress',
    assignee: ACTORS.lyra,
    supervisor: ACTORS.ahnaf,
    due: 'Due Today',
    progress: [
      { id: 'fu-1', label: 'Collect notes from design review', done: true },
      { id: 'fu-2', label: 'Draft concise follow-up', done: true },
      { id: 'fu-3', label: 'Check names and dates', done: true },
      { id: 'fu-4', label: 'Approve before anything is sent (local demo)', done: false },
    ],
    activity: [
      { id: 'fu-a1', actor: 'LYRA (AI)', action: 'drafted a personal follow-up', time: 'Today, 11:10 AM', detail: 'Nothing was sent. Draft is ready for your review.', kind: 'agent' },
      { id: 'fu-a2', actor: 'You', action: 'added a private note', time: 'Today, 10:52 AM', detail: 'Keep the tone friendly and brief.', kind: 'human' },
      { id: 'fu-a3', actor: 'Task assigned to LYRA (AI)', action: '', time: 'Today, 9:40 AM', detail: 'By you', kind: 'system' },
    ],
  },
  {
    id: 'internet-plans',
    title: 'Compare home internet plans',
    description: 'Check speeds, contract terms, and monthly cost.',
    area: 'Home',
    status: 'progress',
    assignee: ACTORS.you,
    supervisor: ACTORS.ahnaf,
    due: 'Due Jan 2',
    progress: [
      { id: 'in-1', label: 'List current plan details', done: true },
      { id: 'in-2', label: 'Compare two alternatives', done: true },
      { id: 'in-3', label: 'Check contract end date', done: false },
      { id: 'in-4', label: 'Decide whether to switch', done: false },
    ],
    activity: [
      { id: 'in-a1', actor: 'You', action: 'compared two plans', time: 'Yesterday, 7:30 PM', detail: 'Faster plan is $12 more per month.', kind: 'human' },
    ],
  },
  {
    id: 'budget-notes',
    title: 'Review Q4 budget notes',
    description: 'Check categories, recurring costs, and savings target.',
    area: 'Finance',
    status: 'review',
    assignee: ACTORS.you,
    supervisor: ACTORS.ahnaf,
    due: 'Due Jan 3',
    progress: [
      { id: 'bn-1', label: 'Total fixed monthly costs', done: true },
      { id: 'bn-2', label: 'Review variable spending', done: true },
      { id: 'bn-3', label: 'Confirm savings target', done: false },
      { id: 'bn-4', label: 'Archive the final notes', done: false },
    ],
    activity: [
      { id: 'bn-a1', actor: 'You', action: 'updated the Q4 categories', time: 'Today, 8:55 AM', detail: 'Local notes only.', kind: 'human' },
    ],
  },
  {
    id: 'travel-dates',
    title: 'Check travel dates for January',
    description: 'Confirm dates, personal budget, and booking window.',
    area: 'Personal',
    status: 'review',
    assignee: ACTORS.atlas,
    supervisor: ACTORS.ahnaf,
    due: 'Due Jan 5',
    progress: [
      { id: 'td-1', label: 'Confirm preferred travel week', done: true },
      { id: 'td-2', label: 'Compare fares in a local summary', done: true },
      { id: 'td-3', label: 'Check calendar conflicts', done: false },
      { id: 'td-4', label: 'Approve any booking action', done: false },
    ],
    activity: [
      { id: 'td-a1', actor: 'Atlas (AI)', action: 'prepared a local fare summary', time: 'Today, 9:48 AM', detail: 'No booking or external request was made.', kind: 'agent' },
      { id: 'td-a2', actor: 'You', action: 'assigned the task to Atlas (AI)', time: 'Today, 9:30 AM', detail: 'Personal workspace only', kind: 'system' },
    ],
  },
  {
    id: 'library',
    title: 'Renew library membership',
    description: 'Update card details and save the confirmation.',
    area: 'Learning',
    status: 'done',
    assignee: ACTORS.you,
    supervisor: ACTORS.ahnaf,
    due: 'Completed Dec 21',
    completed: 'Completed Dec 21',
    progress: [
      { id: 'li-1', label: 'Confirm renewal fee', done: true },
      { id: 'li-2', label: 'Update card details', done: true },
      { id: 'li-3', label: 'Save confirmation locally', done: true },
    ],
    activity: [
      { id: 'li-a1', actor: 'You', action: 'marked the task complete', time: 'Dec 21, 5:12 PM', detail: 'Demo record only.', kind: 'human' },
    ],
  },
  {
    id: 'reading-list',
    title: 'Organize reading list',
    description: 'Sort saved articles into read, skim, and archive.',
    area: 'Learning',
    status: 'done',
    assignee: ACTORS.lyra,
    supervisor: ACTORS.ahnaf,
    due: 'Completed Dec 20',
    completed: 'Completed Dec 20',
    progress: [
      { id: 'rl-1', label: 'Group saved articles', done: true },
      { id: 'rl-2', label: 'Pick three to read next', done: true },
      { id: 'rl-3', label: 'Archive the rest', done: true },
    ],
    activity: [
      { id: 'rl-a1', actor: 'LYRA (AI)', action: 'organized 24 saved items', time: 'Dec 20, 2:40 PM', detail: 'Stored in local demo memory only.', kind: 'agent' },
    ],
  },
];

function makeTasks(workspace: Workspace): Task[] {
  const source = workspace === 'company' ? COMPANY_TASKS : PERSONAL_TASKS;
  return source.map((task) => ({
    ...task,
    assignee: { ...task.assignee },
    supervisor: { ...task.supervisor },
    progress: task.progress.map((item) => ({ ...item })),
    activity: task.activity.map((item) => ({ ...item })),
  }));
}

function defaultSelectedId(workspace: Workspace) {
  return workspace === 'company' ? 'api-validation' : 'follow-up';
}

function formatDateInput(value: string): string {
  if (!value) return 'No due date';
  const [year, month, day] = value.split('-').map(Number);
  if (!year || !month || !day) return 'No due date';
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return `Due ${months[month - 1]} ${day}`;
}

function statusLabel(status: Status) {
  return COLUMNS.find((column) => column.id === status)?.label ?? status;
}

function actorBadge(actor: WorkActor) {
  if (actor.kind === 'agent') return 'AI';
  if (actor.kind === 'assistant') return 'Assistant';
  return '';
}

function TaskCreateDialog({
  workspace,
  initialStatus,
  onCreate,
  onClose,
}: {
  workspace: Workspace;
  initialStatus: Status;
  onCreate: (task: Task) => void;
  onClose: () => void;
}) {
  const areas = workspace === 'company' ? COMPANY_AREAS : PERSONAL_AREAS;
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [area, setArea] = useState(areas[0]);
  const [status, setStatus] = useState<Status>(initialStatus);
  const [assigneeKey, setAssigneeKey] = useState(workspace === 'company' ? 'maya' : 'you');
  const [due, setDue] = useState('2027-01-29');
  const [error, setError] = useState('');

  const assignees: { key: string; actor: WorkActor }[] =
    workspace === 'company'
      ? [
          { key: 'maya', actor: ACTORS.maya },
          { key: 'ahnaf', actor: ACTORS.ahnaf },
          { key: 'karan', actor: ACTORS.karan },
          { key: 'elena', actor: ACTORS.elena },
          { key: 'rafi', actor: ACTORS.rafi },
          { key: 'atlas', actor: ACTORS.atlas },
          { key: 'forge', actor: ACTORS.forge },
        ]
      : [
          { key: 'you', actor: ACTORS.you },
          { key: 'lyra', actor: ACTORS.lyra },
          { key: 'atlas', actor: ACTORS.atlas },
        ];

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!title.trim()) {
      setError('Enter a task title before creating the task.');
      return;
    }
    const selectedAssignee = assignees.find((entry) => entry.key === assigneeKey)?.actor ?? assignees[0].actor;
    const task: Task = {
      id: `local-task-${Date.now()}`,
      title: title.trim(),
      description: description.trim() || 'No description added yet.',
      area,
      status,
      assignee: { ...selectedAssignee },
      supervisor: { ...(workspace === 'company' ? ACTORS.ahnaf : ACTORS.ahnaf) },
      due: formatDateInput(due),
      completed: status === 'done' ? 'Completed today' : undefined,
      progress: [{ id: 'new-progress-1', label: 'Define the next concrete step', done: false }],
      activity: [
        {
          id: 'new-activity-1',
          actor: 'You',
          action: 'created this task in the local demo',
          time: 'Just now',
          detail: 'No backend or external service received it.',
          kind: 'system',
        },
      ],
    };
    onCreate(task);
  }

  return (
    <WorkDialog
      title="New task"
      description="Local demo only. This task stays in memory and is not sent to a real service."
      onClose={onClose}
    >
      <form className="ox-form" onSubmit={submit} noValidate>
        <div className="ox-field ox-field--full">
          <label htmlFor="ox-task-title">Task title</label>
          <input
            id="ox-task-title"
            value={title}
            onChange={(event) => {
              setTitle(event.target.value);
              if (error) setError('');
            }}
            aria-invalid={Boolean(error)}
            aria-describedby={error ? 'ox-task-title-error' : undefined}
            placeholder="e.g. Prepare release checklist"
            autoComplete="off"
          />
          {error && (
            <p id="ox-task-title-error" className="ox-field-error" role="alert">
              {error}
            </p>
          )}
        </div>
        <div className="ox-field ox-field--full">
          <label htmlFor="ox-task-description">Description</label>
          <textarea
            id="ox-task-description"
            rows={3}
            value={description}
            onChange={(event) => setDescription(event.target.value)}
            placeholder="What needs to happen?"
          />
        </div>
        <div className="ox-field">
          <label htmlFor="ox-task-area">{workspace === 'company' ? 'Department' : 'Area'}</label>
          <select id="ox-task-area" value={area} onChange={(event) => setArea(event.target.value)}>
            {areas.map((option) => (
              <option key={option}>{option}</option>
            ))}
          </select>
        </div>
        <div className="ox-field">
          <label htmlFor="ox-task-status">Status</label>
          <select id="ox-task-status" value={status} onChange={(event) => setStatus(event.target.value as Status)}>
            {COLUMNS.map((column) => (
              <option key={column.id} value={column.id}>
                {column.label}
              </option>
            ))}
          </select>
        </div>
        <div className="ox-field">
          <label htmlFor="ox-task-assignee">Assignee</label>
          <select id="ox-task-assignee" value={assigneeKey} onChange={(event) => setAssigneeKey(event.target.value)}>
            {assignees.map((entry) => (
              <option key={entry.key} value={entry.key}>
                {entry.actor.name}
                {entry.actor.kind !== 'human' ? ' (AI)' : ''}
              </option>
            ))}
          </select>
        </div>
        <div className="ox-field">
          <label htmlFor="ox-task-due">Due date</label>
          <input id="ox-task-due" type="date" value={due} onChange={(event) => setDue(event.target.value)} />
        </div>
        <div className="ox-form-actions ox-field--full">
          <button type="button" className="ox-btn ox-btn--ghost" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="ox-btn ox-btn--primary">
            <Icon name="plus" size={17} />
            Create demo task
          </button>
        </div>
      </form>
    </WorkDialog>
  );
}

function TasksDemo({ workspace, onPreviewTasksChange }: TasksScreenProps) {
  const isCompany = workspace === 'company';
  const areas = isCompany ? COMPANY_AREAS : PERSONAL_AREAS;
  const areaHeading = isCompany ? 'DEPARTMENTS' : 'LISTS';
  const allAreasLabel = isCompany ? 'All departments' : 'All areas';
  const areaFieldLabel = isCompany ? 'Department' : 'Area';
  const title = isCompany ? 'Company task board' : 'Personal task board';
  const subtitle = isCompany ? 'Track assignments across departments' : 'Track your own private tasks and reminders';

  const [tasks, setTasks] = useState<Task[]>(() => makeTasks(workspace));
  useEffect(() => { onPreviewTasksChange?.(tasks); }, [tasks, onPreviewTasksChange]);
  const [view, setView] = useState<'board' | 'list'>('board');
  const [filterArea, setFilterArea] = useState('all');
  const [filterAssignee, setFilterAssignee] = useState('all');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [createDialog, setCreateDialog] = useState<{ open: boolean; status: Status }>({ open: false, status: 'todo' });
  const [runOpen, setRunOpen] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [notice, setNotice] = useTransientNotice();

  useEffect(() => {
    setTasks(makeTasks(workspace));
    setFilterArea('all');
    setFilterAssignee('all');
    setSelectedId(null);
    setView('board');
    setCreateDialog({ open: false, status: 'todo' });
    setRunOpen(false);
    setSyncing(false);
  }, [workspace]);

  const filtered = useMemo(
    () =>
      tasks.filter(
        (task) =>
          (filterArea === 'all' || task.area === filterArea) &&
          (filterAssignee === 'all' || task.assignee.name === filterAssignee),
      ),
    [tasks, filterArea, filterAssignee],
  );

  useEffect(() => {
    if (selectedId && !filtered.some((task) => task.id === selectedId)) {
      setSelectedId(null);
    }
  }, [filtered, selectedId]);

  const selected = filtered.find((task) => task.id === selectedId) ?? null;
  const assigneeOptions = useMemo(() => {
    const seen: string[] = [];
    tasks.forEach((task) => {
      if (!seen.includes(task.assignee.name)) seen.push(task.assignee.name);
    });
    return seen;
  }, [tasks]);
  const myAssignmentsName = isCompany ? 'Ahnaf' : 'You';
  const hasFilters = filterArea !== 'all' || filterAssignee !== 'all';

  function clearFilters() {
    setFilterArea('all');
    setFilterAssignee('all');
  }

  function selectTask(id: string) {
    setSelectedId(id);
  }

  function toggleProgress(taskId: string, itemId: string) {
    let nextDone = false;
    let itemLabel = '';
    setTasks((current) =>
      current.map((task) => {
        if (task.id !== taskId) return task;
        const progress = task.progress.map((item) => {
          if (item.id !== itemId) return item;
          nextDone = !item.done;
          itemLabel = item.label;
          return { ...item, done: nextDone };
        });
        return {
          ...task,
          progress,
          activity: [
            {
              id: `local-activity-${Date.now()}`,
              actor: 'You',
              action: 'updated task progress',
              time: 'Just now',
              detail: `${itemLabel} marked ${nextDone ? 'complete' : 'not complete'}. Local demo only.`,
              kind: 'human',
            },
            ...task.activity,
          ],
        };
      }),
    );
    setNotice('Progress updated locally. No external service was notified.');
  }

  function moveTask(taskId: string, status: Status) {
    const label = statusLabel(status);
    setTasks((current) =>
      current.map((task) => {
        if (task.id !== taskId) return task;
        return {
          ...task,
          status,
          completed: status === 'done' ? 'Completed today' : undefined,
          due: status === 'done' ? 'Completed today' : task.due.startsWith('Completed') ? 'Due Jan 29' : task.due,
          activity: [
            {
              id: `local-move-${Date.now()}`,
              actor: 'You',
              action: `moved the task to ${label}`,
              time: 'Just now',
              detail: 'Local demo only. No real workflow was triggered.',
              kind: 'human',
            },
            ...task.activity,
          ],
        };
      }),
    );
    setNotice(`Moved task to ${label} locally.`);
  }

  function duplicateTask(taskId: string) {
    const source = tasks.find((task) => task.id === taskId);
    if (!source) return;
    const copy: Task = {
      ...source,
      id: `local-copy-${Date.now()}`,
      title: `${source.title} (copy)`,
      status: 'todo',
      completed: undefined,
      due: source.completed ? 'No due date' : source.due,
      progress: source.progress.map((item, index) => ({ ...item, id: `${taskId}-copy-${index}` })),
      activity: [
        {
          id: `local-copy-activity-${Date.now()}`,
          actor: 'You',
          action: 'duplicated this task in the local demo',
          time: 'Just now',
          detail: `Copied from ${source.title}.`,
          kind: 'system',
        },
      ],
    };
    setTasks((current) => [copy, ...current]);
    setFilterArea('all');
    setFilterAssignee('all');
    setSelectedId(copy.id);
    setNotice('Demo task duplicated locally.');
  }

  function resetDemoData() {
    setTasks(makeTasks(workspace));
    setFilterArea('all');
    setFilterAssignee('all');
    setSelectedId(defaultSelectedId(workspace));
    setNotice('Demo tasks reset to the original sample data.');
  }

  function addTask(task: Task) {
    setTasks((current) => [task, ...current]);
    setFilterArea('all');
    setFilterAssignee('all');
    setSelectedId(task.id);
    setCreateDialog({ open: false, status: 'todo' });
    setNotice(`Added “${task.title}” to local demo tasks.`);
  }

  function simulateSync() {
    if (syncing) return;
    setSyncing(true);
    setNotice('Loading state: refreshing local demo data…');
    window.setTimeout(() => {
      setSyncing(false);
      setNotice('Local demo data refreshed. No remote system was contacted.');
    }, 520);
  }

  const detailMenuItems = selected
    ? [
        ...COLUMNS.filter((column) => column.id !== selected.status).map((column) => ({
          label: `Move to ${column.label}`,
          icon: (column.id === 'done' ? 'check-circle' : 'flag') as WorkIconName,
          onSelect: () => moveTask(selected.id, column.id),
        })),
        { label: 'Duplicate task (demo)', icon: 'file-text' as WorkIconName, onSelect: () => duplicateTask(selected.id) },
        { label: 'Refresh demo data', icon: 'activity' as WorkIconName, onSelect: simulateSync },
        { label: 'Reset demo data', icon: 'trash' as WorkIconName, onSelect: resetDemoData, danger: true },
      ]
    : [];

  return (
    <div className="ox-screen ox-v1 ox-tasks" data-workspace={workspace} data-has-detail={selected ? 'true' : undefined}>
      <aside className="ox-tasks-side" aria-label={isCompany ? 'Company departments' : 'Personal lists'}>
        <div className="ox-side-head">
          <h1>Tasks</h1>
          <p>Task filters</p>
        </div>
        <hr className="ox-rule" />
        <h2 className="ox-side-label">{areaHeading}</h2>
        <nav className="ox-side-nav" aria-label={isCompany ? 'Filter tasks by department' : 'Filter tasks by list'}>
          <button
            type="button"
            className={`ox-side-item ${filterArea === 'all' && filterAssignee === 'all' ? 'is-active' : ''}`}
            aria-pressed={filterArea === 'all' && filterAssignee === 'all'}
            onClick={() => {
              setFilterArea('all');
              setFilterAssignee('all');
            }}
          >
            <Icon name="layers" size={21} />
            <span>{allAreasLabel}</span>
          </button>
          {areas.map((area) => (
            <button
              key={area}
              type="button"
              className={`ox-side-item ${filterArea === area && filterAssignee === 'all' ? 'is-active' : ''}`}
              aria-pressed={filterArea === area && filterAssignee === 'all'}
              onClick={() => {
                setFilterArea(area);
                setFilterAssignee('all');
              }}
            >
              <Icon name={AREA_ICONS[area] ?? 'folder'} size={21} />
              <span>{area}</span>
            </button>
          ))}
        </nav>
        <hr className="ox-rule" />
        <button
          type="button"
          className={`ox-mine ${filterAssignee === myAssignmentsName ? 'is-active' : ''}`}
          aria-pressed={filterAssignee === myAssignmentsName}
          onClick={() => {
            setFilterAssignee(filterAssignee === myAssignmentsName ? 'all' : myAssignmentsName);
            setFilterArea('all');
          }}
        >
          <Icon name="user" size={21} />
          <span>{isCompany ? 'My assignments' : 'My tasks'}</span>
        </button>
        <p className="ox-side-note">
          <DemoTag>Demo data</DemoTag>
          Local only · nothing is sent
        </p>
      </aside>

      <main className="ox-tasks-main">
        <header className="ox-page-head">
          <div>
            <h1>{title}</h1>
            <p>{subtitle}</p>
          </div>
        </header>

        <div className="ox-toolbar" role="group" aria-label="Task board controls">
          <div className="ox-segment" role="group" aria-label="Task view">
            <button
              type="button"
              className={view === 'board' ? 'is-active' : ''}
              aria-pressed={view === 'board'}
              onClick={() => setView('board')}
            >
              <Icon name="board" size={19} />
              Board
            </button>
            <button
              type="button"
              className={view === 'list' ? 'is-active' : ''}
              aria-pressed={view === 'list'}
              onClick={() => setView('list')}
            >
              <Icon name="list" size={19} />
              List
            </button>
          </div>

          <div className="ox-filters">
            <label className="ox-select">
              <span className="ox-sr">Filter by {areaFieldLabel.toLowerCase()}</span>
              <Icon name="layers" size={19} />
              <select
                value={filterArea}
                onChange={(event) => {
                  setFilterArea(event.target.value);
                  setFilterAssignee('all');
                }}
              >
                <option value="all">{allAreasLabel}</option>
                {areas.map((area) => (
                  <option key={area} value={area}>
                    {area}
                  </option>
                ))}
              </select>
              <Icon name="chevron-down" size={17} className="ox-select-chevron" />
            </label>

            <label className="ox-select">
              <span className="ox-sr">Filter by assignee</span>
              <Icon name="users" size={19} />
              <select value={filterAssignee} onChange={(event) => setFilterAssignee(event.target.value)}>
                <option value="all">Assignee: all</option>
                {assigneeOptions.map((name) => (
                  <option key={name} value={name}>
                    {name}
                  </option>
                ))}
              </select>
              <Icon name="chevron-down" size={17} className="ox-select-chevron" />
            </label>
          </div>

          <button
            type="button"
            className="ox-btn ox-btn--primary ox-new-task"
            onClick={() => setCreateDialog({ open: true, status: 'todo' })}
          >
            <Icon name="plus" size={19} />
            New task
          </button>
        </div>

        {syncing && (
          <div className="ox-loading" role="status" aria-live="polite">
            <span className="ox-spinner" aria-hidden="true" />
            Refreshing local demo tasks…
          </div>
        )}

        {filtered.length === 0 ? (
          <div className="ox-empty" role="status">
            <Icon name="folder" size={30} />
            <h2>No tasks match these filters</h2>
            <p>
              {isCompany
                ? 'Try another department or assignee, or clear the filters to see all demo tasks.'
                : 'Try another list or assignee, or clear the filters to see all your demo tasks.'}
            </p>
            <button type="button" className="ox-btn ox-btn--outline" onClick={clearFilters}>
              Clear filters
            </button>
          </div>
        ) : view === 'board' ? (
          <div className="ox-board" role="group" aria-label={title}>
            {COLUMNS.map((column) => {
              const columnTasks = filtered.filter((task) => task.status === column.id);
              return (
                <section
                  key={column.id}
                  className={`ox-col ${column.id === 'progress' ? 'is-tinted' : ''}`}
                  aria-labelledby={`ox-col-${column.id}`}
                >
                  <header className="ox-col-head">
                    <div className="ox-col-title">
                      <h2 id={`ox-col-${column.id}`}>{column.label}</h2>
                      <span className="ox-count" aria-label={`${columnTasks.length} tasks`}>
                        {columnTasks.length}
                      </span>
                    </div>
                    <MenuButton
                      label={`Options for ${column.label}`}
                      align="right"
                      items={[
                        {
                          label: `Add task to ${column.label}`,
                          icon: 'plus',
                          onSelect: () => setCreateDialog({ open: true, status: column.id }),
                        },
                        {
                          label: 'Switch to list view',
                          icon: 'list',
                          onSelect: () => setView('list'),
                        },
                        ...(hasFilters
                          ? [{ label: 'Clear filters', icon: 'close' as WorkIconName, onSelect: clearFilters }]
                          : []),
                      ]}
                    />
                  </header>
                  <div className="ox-col-cards">
                    {columnTasks.map((task) => {
                      const isSelected = task.id === selectedId;
                      const agent = task.assignee.kind !== 'human';
                      const badge = actorBadge(task.assignee);
                      return (
                        <article key={task.id} className={`ox-card ${isSelected ? 'is-selected' : ''}`}>
                          <button
                            type="button"
                            className="ox-card-button"
                            aria-pressed={isSelected}
                            onClick={() => selectTask(task.id)}
                          >
                            <span className="ox-card-title">{task.title}</span>
                            <span className="ox-card-desc">{task.description}</span>
                            <span className={`ox-chip ${agent ? 'ox-chip--agent' : ''}`}>{task.area}</span>
                            <span className="ox-card-foot">
                              <span className="ox-card-person">
                                <Avatar actor={task.assignee} size={18} />
                                <span className="ox-card-name">{task.assignee.name}</span>
                                {badge && <span className="ox-badge">{badge}</span>}
                              </span>
                              <span className={`ox-card-due ${task.status === 'done' ? 'is-done' : ''}`}>
                                <Icon name={task.status === 'done' ? 'check-circle' : 'calendar'} size={12} />
                                <span>{task.due.replace(/^Due /, '').replace(/^Completed /, '')}</span>
                              </span>
                            </span>
                          </button>
                        </article>
                      );
                    })}
                    {columnTasks.length === 0 && <p className="ox-col-empty">No matching tasks in this column.</p>}
                  </div>
                </section>
              );
            })}
          </div>
        ) : (
          <div className="ox-list-wrap">
            <table className="ox-table">
              <caption className="ox-sr">{title} in list view</caption>
              <thead>
                <tr>
                  <th scope="col">Task</th>
                  <th scope="col">Status</th>
                  <th scope="col">Assignee</th>
                  <th scope="col">{areaFieldLabel}</th>
                  <th scope="col">Due</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((task) => {
                  const isSelected = task.id === selectedId;
                  const badge = actorBadge(task.assignee);
                  return (
                    <tr key={task.id} className={isSelected ? 'is-selected' : ''}>
                      <td>
                        <button
                          type="button"
                          className="ox-row-title"
                          aria-pressed={isSelected}
                          onClick={() => selectTask(task.id)}
                        >
                          <span>{task.title}</span>
                          <small>{task.description}</small>
                        </button>
                      </td>
                      <td>
                        <span className={`ox-status-chip ox-status-chip--${task.status}`}>{statusLabel(task.status)}</span>
                      </td>
                      <td>
                        <span className="ox-table-person">
                          <Avatar actor={task.assignee} size={26} />
                          <span>{task.assignee.name}</span>
                          {badge && <span className="ox-badge">{badge}</span>}
                        </span>
                      </td>
                      <td>
                        <span className="ox-chip">{task.area}</span>
                      </td>
                      <td className={task.status === 'done' ? 'ox-done-date' : ''}>{task.due}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </main>

      <aside className="ox-tasks-detail" aria-label="Selected task details">
        {selected ? (
          <>
            <header className="ox-detail-head">
              <div>
                <span className="ox-detail-kicker">TASK</span>
                <h2>{selected.title}</h2>
                <p>{selected.description}</p>
              </div>
              <div className="ox-detail-actions">
                <MenuButton label={`Options for ${selected.title}`} items={detailMenuItems} align="right" />
                <button
                  type="button"
                  className="ox-detail-close"
                  aria-label="Close task details"
                  onClick={() => setSelectedId(null)}
                >
                  <Icon name="close" size={14} />
                </button>
              </div>
            </header>
            <hr className="ox-rule" />
            <dl className="ox-meta">
              <div className="ox-meta-row">
                <dt>
                  <Icon name="users" size={19} />
                  Assignee
                </dt>
                <dd>
                  <Avatar actor={selected.assignee} size={30} />
                  <span>{selected.assignee.name}</span>
                  {actorBadge(selected.assignee) && <span className="ox-badge">{actorBadge(selected.assignee)}</span>}
                </dd>
              </div>
              <div className="ox-meta-row">
                <dt>
                  <Icon name="users" size={19} />
                  Supervisor
                </dt>
                <dd>
                  <Avatar actor={selected.supervisor} size={30} />
                  <span>{selected.supervisor.name}</span>
                </dd>
              </div>
              <div className="ox-meta-row">
                <dt>
                  <Icon name="layers" size={19} />
                  {areaFieldLabel}
                </dt>
                <dd>
                  <span className="ox-chip">{selected.area}</span>
                </dd>
              </div>
            </dl>
            <hr className="ox-rule" />

            <section className="ox-progress" aria-labelledby="ox-progress-heading">
              <div className="ox-section-head">
                <h3 id="ox-progress-heading">Progress</h3>
                <span>
                  {selected.progress.filter((item) => item.done).length} of {selected.progress.length} completed
                </span>
              </div>
              {selected.progress.length ? (
                <ul className="ox-checklist">
                  {selected.progress.map((item) => (
                    <li key={item.id}>
                      <label className="ox-check">
                        <input
                          type="checkbox"
                          checked={item.done}
                          onChange={() => toggleProgress(selected.id, item.id)}
                        />
                        <span className="ox-check-box" aria-hidden="true">
                          <Icon name="check" size={13} strokeWidth={2.6} />
                        </span>
                        <span>{item.label}</span>
                      </label>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="ox-muted-note">No checklist items yet.</p>
              )}
            </section>

            <hr className="ox-rule" />

            <section className="ox-activity" aria-labelledby="ox-activity-heading">
              <div className="ox-section-head">
                <h3 id="ox-activity-heading">Activity log</h3>
              </div>
              <ol className="ox-timeline">
                {selected.activity.map((item) => (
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
            </section>

            <button type="button" className="ox-run-btn" onClick={() => setRunOpen(true)}>
              <Icon name="play" size={18} />
              View run
            </button>
          </>
        ) : (
          <div className="ox-detail-empty">
            <span className="ox-detail-kicker">TASK</span>
            <h2>No task selected</h2>
            <p>Choose a task from the board or clear the filters to inspect its owner, progress, and activity.</p>
            {hasFilters && (
              <button type="button" className="ox-btn ox-btn--outline" onClick={clearFilters}>
                Clear filters
              </button>
            )}
          </div>
        )}
      </aside>

      {createDialog.open && (
        <TaskCreateDialog
          workspace={workspace}
          initialStatus={createDialog.status}
          onCreate={addTask}
          onClose={() => setCreateDialog({ open: false, status: 'todo' })}
        />
      )}

      {runOpen && selected && (
        <WorkDialog
          title="Demo run preview"
          description="Visual demo only. No commands were executed and no external service was contacted."
          onClose={() => setRunOpen(false)}
        >
          <div className="ox-run">
            <div className="ox-run-head">
              <Avatar actor={selected.assignee} size={34} />
              <div>
                <strong>{selected.assignee.name}</strong>
                <span>
                  {selected.title} · {statusLabel(selected.status)}
                </span>
              </div>
            </div>
            <ul className="ox-run-log">
              <li>
                <Icon name="check-circle" size={17} />
                <span>Prepared local demo context for “{selected.title}”. Nothing left this device.</span>
              </li>
              <li>
                <Icon name="check-circle" size={17} />
                <span>
                  Progress: {selected.progress.filter((item) => item.done).length} of {selected.progress.length}{' '}
                  checklist items completed.
                </span>
              </li>
              <li>
                <Icon name="flag" size={17} />
                <span>Next step requires your approval before any real action.</span>
              </li>
            </ul>
            <div className="ox-form-actions">
              <button type="button" className="ox-btn ox-btn--primary" onClick={() => setRunOpen(false)}>
                Close preview
              </button>
            </div>
          </div>
        </WorkDialog>
      )}

      <DemoToast message={notice} onDismiss={() => setNotice('')} />
    </div>
  );
}

export default function Tasks(props: TasksScreenProps) {
  return isTauri()
    ? <TasksBackend workspace={props.workspace} workspaceId={props.workspaceId ?? null} />
    : <TasksDemo {...props} />;
}
