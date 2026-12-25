import { Icon, type WorkIconName } from './work-icons';

export type OpsCapability = {
  icon: WorkIconName;
  title: string;
  description: string;
  command: string;
};

export default function OpsPreviewGrid({
  message,
  capabilities,
  note,
}: {
  message: string;
  capabilities: OpsCapability[];
  note?: string;
}) {
  return (
    <div className="ops-preview-wrap">
      <div className="ops-preview-banner" role="status">
        <span className="ops-preview-dot" aria-hidden="true" />
        <div className="ops-preview-copy">
          <strong>Desktop runtime required</strong>
          <span>{message}</span>
        </div>
        <span className="ops-preview-tag">Preview</span>
      </div>

      {note && (
        <div className="ops-info-banner">
          <Icon name="shield" size={14} strokeWidth={1.7} />
          <p>{note}</p>
        </div>
      )}

      <div className="ops-cap-head-row">
        <span className="ops-cap-section-label">Available in Tauri desktop app</span>
        <span className="ops-cap-count">{capabilities.length} modules</span>
      </div>

      <div className="ops-cap-grid" data-count={capabilities.length}>
        {capabilities.map((cap, idx) => (
          <article
            key={cap.title}
            className="ops-cap-card"
            style={{ animationDelay: `${Math.min(idx * 40, 240)}ms` }}
          >
            <div className="ops-cap-card-top">
              <span className="ops-cap-icon" aria-hidden="true">
                <Icon name={cap.icon} size={15} strokeWidth={1.65} />
              </span>
              <code className="ops-cap-cmd">{cap.command}</code>
            </div>
            <h3>{cap.title}</h3>
            <p>{cap.description}</p>
          </article>
        ))}
      </div>
    </div>
  );
}
