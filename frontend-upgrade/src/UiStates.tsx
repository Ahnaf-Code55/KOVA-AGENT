import type { ReactNode } from 'react';
import { skeletonKeys } from './uiStateHelpers.ts';
import type { SkeletonVariant } from './uiStateHelpers.ts';
import './uiStates.css';

export { skeletonKeys };
export type { SkeletonVariant };

export type LoadingSkeletonProps = {
  label: string;
  count?: number;
  variant?: SkeletonVariant;
  className?: string;
};

/** Theme-aware loading placeholder with an accessible status label. */
export function LoadingSkeleton({
  label,
  count = 3,
  variant = 'row',
  className = '',
}: LoadingSkeletonProps) {
  return (
    <div className={`ui-skeleton-group ${className}`.trim()} role="status" aria-live="polite" data-ui-state="loading">
      <p className="ui-state-label">{label}</p>
      <div className="ui-skeleton-items" aria-hidden="true">
        {skeletonKeys(count).map((index) => (
          <span className={`ui-skeleton ui-skeleton--${variant}`} key={index} />
        ))}
      </div>
    </div>
  );
}

export type EmptyStateProps = {
  title: string;
  description?: string;
  icon?: ReactNode;
  action?: ReactNode;
  className?: string;
};

/** Theme-aware empty state with optional icon and action slot. */
export function EmptyState({
  title,
  description,
  icon,
  action,
  className = '',
}: EmptyStateProps) {
  return (
    <div className={`ui-empty-state ${className}`.trim()} role="status" data-ui-state="empty">
      {icon && <span className="ui-empty-state-icon" aria-hidden="true">{icon}</span>}
      <div className="ui-empty-state-body">
        <strong>{title}</strong>
        {description && <p>{description}</p>}
        {action && <div className="ui-empty-state-action">{action}</div>}
      </div>
    </div>
  );
}
