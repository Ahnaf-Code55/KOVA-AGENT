import type { FormEvent } from 'react';
import { Icon, type WorkIconName } from './screens/work-icons';

export type Workspace = 'company' | 'personal';
export type ChannelMessage = { author: string; text: string };

type WorkspaceHomeProps = {
  workspace: Workspace;
  department: string;
  onDepartmentChange: (department: string) => void;
  channel: string;
  onChannelChange: (channel: string) => void;
  messages: ChannelMessage[];
  draft: string;
  onDraftChange: (value: string) => void;
  onSend: (event: FormEvent<HTMLFormElement>) => void;
  onNavigate: (section: string) => void;
  onNotice: (message: string) => void;
};

const DEPARTMENTS: Record<Workspace, { name: string; icon: WorkIconName }[]> = {
  company: [
    { name: 'Engineering', icon: 'code' },
    { name: 'Product', icon: 'board' },
    { name: 'Design', icon: 'sparkle' },
    { name: 'Operations', icon: 'gear' },
  ],
  personal: [{ name: 'Personal', icon: 'user' }],
};

const CHANNELS: Record<Workspace, { name: string; count: string }[]> = {
  company: [
    { name: 'release-planning', count: '12' },
    { name: 'engineering', count: '8' },
    { name: 'reviews', count: '5' },
  ],
  personal: [
    { name: 'notes', count: '1' },
    { name: 'projects', count: '2' },
    { name: 'ideas', count: '3' },
  ],
};

const TEAM_STRUCTURE = [
  { id: 'orchestrator', label: 'Orchestrator', count: 1 },
  { id: 'managers', label: 'Managers', count: 1 },
  { id: 'employees', label: 'Employees', count: 8 },
];

/** Workspaces home: department/channel rail, conversation and team inspector. */
export default function WorkspaceHome({
  workspace,
  department,
  onDepartmentChange,
  channel,
  onChannelChange,
  messages,
  draft,
  onDraftChange,
  onSend,
  onNavigate,
  onNotice,
}: WorkspaceHomeProps) {
  const isCompany = workspace === 'company';
  const departments = DEPARTMENTS[workspace];
  const channels = CHANNELS[workspace];
  const channelLabel = channel.replaceAll('-', ' ');
  const activeMembers = channels.find((item) => item.name === channel)?.count ?? '0';
  const channelSubtitle = isCompany && channel === 'release-planning'
    ? `Plan and align the next release · ${activeMembers} members`
    : isCompany
      ? `Company channel · ${activeMembers} members`
      : 'Private workspace channel';

  return (
    <div className={`workspace-home ${isCompany ? 'workspace-home--with-inspector' : ''}`}>
      <aside className="workspace-rail" aria-label="Workspace departments and channels">
        <div className="workspace-rail-head">
          <span className="workspace-eyebrow">{isCompany ? 'Company' : 'Personal'}</span>
          <h2>{isCompany ? 'OQVIAN workspace' : 'Private workspace'}</h2>
          <p>{isCompany ? 'Departments, channels and active work' : 'A private local demo space'}</p>
        </div>

        <nav className="workspace-rail-section" aria-label={isCompany ? 'Departments' : 'Personal spaces'}>
          <h3 className="workspace-rail-label">{isCompany ? 'Departments' : 'Spaces'}</h3>
          <div className="workspace-rail-list">
            {departments.map((item) => (
              <button
                key={item.name}
                type="button"
                className={`workspace-rail-item ${department === item.name ? 'is-active' : ''}`}
                aria-current={department === item.name ? 'page' : undefined}
                onClick={() => onDepartmentChange(item.name)}
              >
                <span className="workspace-rail-icon" aria-hidden="true"><Icon name={item.icon} size={17} /></span>
                <span>{item.name}</span>
              </button>
            ))}
          </div>
        </nav>

        <nav className="workspace-rail-section" aria-label="Work channels">
          <h3 className="workspace-rail-label">Work channels</h3>
          <div className="workspace-rail-list">
            {channels.map((item) => (
              <button
                key={item.name}
                type="button"
                className={`workspace-rail-item workspace-rail-channel ${channel === item.name ? 'is-active' : ''}`}
                aria-current={channel === item.name ? 'page' : undefined}
                onClick={() => onChannelChange(item.name)}
              >
                <span className="workspace-channel-hash" aria-hidden="true">#</span>
                <span className="workspace-channel-name">{item.name}</span>
                <span className="workspace-channel-count" aria-hidden="true">{item.count}</span>
              </button>
            ))}
          </div>
        </nav>

        <div className="workspace-rail-foot">
          <span className="workspace-status-dot" aria-hidden="true" />
          <span>{isCompany ? 'Department desk synced' : 'Local demo data'}</span>
        </div>
      </aside>

      <main className="workspace-main">
        <header className="workspace-heading">
          <div>
            <span className="workspace-eyebrow">{department}</span>
            <h1>{department} workspace</h1>
            <p>People, agents and active work in one calm operational view.</p>
          </div>
          <button type="button" className="workspace-primary-btn" onClick={() => onNavigate('Tasks')}>
            <Icon name="plus" size={17} />
            New task
          </button>
        </header>

        <section className="workspace-stats" aria-label="Workspace totals">
          <article className="workspace-stat">
            <span className="workspace-stat-icon" aria-hidden="true"><Icon name="users" size={19} /></span>
            <div>
              <strong>{isCompany ? '8 people' : '1 person'}</strong>
              <span>{isCompany ? 'Engineers, leads and contributors' : 'Personal workspace'}</span>
            </div>
          </article>
          <article className="workspace-stat">
            <span className="workspace-stat-icon" aria-hidden="true"><Icon name="sparkle" size={19} /></span>
            <div>
              <strong>{isCompany ? '4 AI agents' : '2 AI agents'}</strong>
              <span>{isCompany ? 'Atlas, CodeOps, TestPilot, Docu' : 'Atlas (orchestrator), LYRA (assistant)'}</span>
            </div>
          </article>
          <article className="workspace-stat">
            <span className="workspace-stat-icon" aria-hidden="true"><Icon name="check-square" size={19} /></span>
            <div>
              <strong>{isCompany ? '6 active tasks' : 'Personal tasks'}</strong>
              <span>{isCompany ? 'Across release, development and quality' : 'Local demo work'}</span>
            </div>
          </article>
        </section>

        <section className="workspace-conversation" aria-label={`#${channelLabel} channel`}>
          <header className="workspace-conv-head">
            <div className="workspace-conv-title">
              <span className="workspace-channel-badge" aria-hidden="true">#</span>
              <div>
                <h2>{channelLabel}</h2>
                <p>{channelSubtitle}</p>
              </div>
            </div>
            <div className="workspace-conv-actions">
              <button type="button" aria-label="Pin channel" title="Pin channel" onClick={() => onNotice('Channel pinning is a demo feature.')}>
                <Icon name="flag" size={17} />
              </button>
              <button type="button" aria-label="Channel notifications" title="Channel notifications" onClick={() => onNotice('Notification settings are not connected.')}>
                <Icon name="bell" size={17} />
              </button>
              <button type="button" aria-label="More channel options" title="More channel options" onClick={() => onNotice('More channel options are coming.')}>
                <Icon name="ellipsis" size={17} />
              </button>
            </div>
          </header>

          <div className="workspace-thread">
            {messages.map((message, index) => (
              <article className="workspace-message" key={`${message.author}-${index}`}>
                <span className="workspace-avatar" aria-hidden="true">{message.author.slice(0, 1)}</span>
                <div className="workspace-message-body">
                  <header>
                    <strong>{message.author}</strong>
                    <time>{index === 0 ? 'Today, 10:14 AM' : 'Today, 10:18 AM'}</time>
                  </header>
                  <p>{message.text}</p>
                </div>
              </article>
            ))}

            {isCompany && channel === 'release-planning' && (
              <article className="workspace-agent-message">
                <span className="workspace-agent-mark" aria-hidden="true"><Icon name="sparkle" size={20} /></span>
                <div className="workspace-agent-body">
                  <header>
                    <strong>Atlas</strong>
                    <span className="workspace-badge">AI</span>
                    <span className="workspace-pill">Coordinator</span>
                    <time>Today, 10:20 AM</time>
                  </header>
                  <p>Here’s a proposed release plan based on the current scope, merged changes and open items.</p>
                  <div className="workspace-table-wrap">
                    <table className="workspace-table">
                      <thead>
                        <tr>
                          <th scope="col">Task</th>
                          <th scope="col">Owner</th>
                          <th scope="col">Status</th>
                          <th scope="col">Target</th>
                        </tr>
                      </thead>
                      <tbody>
                        {[
                          ['Review scope', 'Maya', 'Planned', 'Today, 4:00 PM'],
                          ['Validate changes', 'Engineering', 'Planned', 'Jan 29'],
                          ['Prepare release notes', 'Atlas (AI)', 'Planned', 'Jan 30'],
                        ].map((row) => (
                          <tr key={row[0]}>
                            <td><span className="workspace-table-task"><Icon name="check-square" size={16} />{row[0]}</span></td>
                            <td>{row[1]}</td>
                            <td><span className="workspace-badge">{row[2]}</span></td>
                            <td>{row[3]}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  <div className="workspace-agent-actions">
                    <button type="button" className="workspace-primary-btn workspace-primary-btn--sm" onClick={() => onNotice('Demo plan selected for review.')}>
                      <Icon name="play" size={15} />
                      Review plan
                    </button>
                    <button type="button" className="workspace-ghost-btn" onClick={() => onNavigate('Tasks')}>
                      <Icon name="external" size={15} />
                      Open in Tasks
                    </button>
                  </div>
                </div>
              </article>
            )}
          </div>

          <form className="workspace-composer" onSubmit={onSend}>
            <button type="button" className="workspace-composer-icon" aria-label="Attach file" title="Attach file" onClick={() => onNotice('Attachments are not connected.')}>
              <Icon name="paperclip" size={18} />
            </button>
            <input
              aria-label="Message"
              placeholder={`Message #${channel}…`}
              value={draft}
              onChange={(event) => onDraftChange(event.target.value)}
            />
            <button type="submit" className="workspace-composer-send" aria-label="Send demo message" title="Send demo message">
              <Icon name="send" size={17} />
            </button>
          </form>
        </section>
      </main>

      {isCompany && (
        <aside className="workspace-inspector" aria-label="Team structure and attention">
          <section className="workspace-inspector-section">
            <div className="workspace-inspector-head">
              <div>
                <span className="workspace-eyebrow">Team</span>
                <h2>Team structure</h2>
              </div>
              <button type="button" className="workspace-link-btn" onClick={() => onNavigate('People')}>
                View all
              </button>
            </div>
            <p className="workspace-inspector-sub">Reporting structure for {department}</p>

            <div className="workspace-team-block">
              <h3><Icon name="sparkle" size={15} /> Orchestrator <span className="workspace-count">{TEAM_STRUCTURE[0].count}</span></h3>
              <div className="workspace-person">
                <span className="workspace-agent-mark workspace-agent-mark--sm" aria-hidden="true"><Icon name="sparkle" size={15} /></span>
                <div>
                  <strong>Atlas <span className="workspace-badge">AI</span></strong>
                  <small>{department} orchestrator</small>
                </div>
              </div>
            </div>

            <div className="workspace-team-block">
              <h3><Icon name="user" size={15} /> Managers <span className="workspace-count">{TEAM_STRUCTURE[1].count}</span></h3>
              <div className="workspace-person">
                <span className="workspace-avatar workspace-avatar--sm" aria-hidden="true">A</span>
                <div>
                  <strong>Ahnaf <span className="workspace-pill">Manager</span></strong>
                  <small>{department} Manager</small>
                </div>
              </div>
            </div>

            <div className="workspace-team-block">
              <h3><Icon name="users" size={15} /> Employees <span className="workspace-count">{TEAM_STRUCTURE[2].count}</span></h3>
              {['Maya', 'Rafi', 'Elena', 'Karan'].map((name, index) => (
                <div className="workspace-person" key={name}>
                  <span className="workspace-avatar workspace-avatar--sm" aria-hidden="true">{name.slice(0, 1)}</span>
                  <div>
                    <strong>{name}</strong>
                    <small>{index === 0 ? 'Senior Software Engineer' : index === 3 ? 'QA Engineer' : 'Software Engineer'}</small>
                  </div>
                </div>
              ))}
              <button type="button" className="workspace-link-btn workspace-link-btn--more" onClick={() => onNavigate('People')}>
                + 4 more people
              </button>
            </div>
          </section>

          <section className="workspace-inspector-section">
            <div className="workspace-inspector-head">
              <div>
                <span className="workspace-eyebrow">Queue</span>
                <h2>Needs attention</h2>
              </div>
              <span className="workspace-count">1</span>
            </div>
            <button type="button" className="workspace-attention" onClick={() => onNotice('Approval is available as a demo only.')}>
              <span className="workspace-attention-icon" aria-hidden="true"><Icon name="flag" size={16} /></span>
              <span>
                <strong>Approval: Release v2.4 scope</strong>
                <small>From Atlas · Due today, 6:00 PM</small>
              </span>
              <Icon name="external" size={15} />
            </button>
          </section>
        </aside>
      )}
    </div>
  );
}
