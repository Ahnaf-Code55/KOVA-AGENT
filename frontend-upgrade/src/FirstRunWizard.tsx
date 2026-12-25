import { useCallback, useEffect, useRef, useState } from 'react';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { EmptyState, LoadingSkeleton } from './UiStates';
import {
  SSE_HEALTH_TIMEOUT_MS,
  SSE_HEALTH_URL,
  WIZARD_DONE_KEY,
  WIZARD_STEPS,
  canGoBack,
  classifySseHealthResponse,
  hasCompletedWizard,
  isLastWizardStep,
  markWizardCompleted,
  nextWizardStep,
  parseCliStatusResponse,
  parseHarnessHomeResponse,
  prevWizardStep,
  resetWizardCompletion,
  wizardProgressPct,
} from './firstRunWizardLogic';
import type {
  CliCheckSummary,
  HarnessHomeResult,
  SseHealthCheck,
  WizardStepIndex,
  WizardStepState,
} from './firstRunWizardLogic';
import './firstRunWizard.css';

export { WIZARD_DONE_KEY, hasCompletedWizard, markWizardCompleted, resetWizardCompletion };

export type FirstRunWizardProps = {
  open: boolean;
  onClose: () => void;
  onComplete: () => void;
};

const FOCUSABLE = [
  'button:not([disabled])',
  '[href]',
  'input:not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(', ');

function statusLabel(state: WizardStepState): string {
  switch (state) {
    case 'running':
      return 'Checking';
    case 'ready':
      return 'Ready';
    case 'warning':
      return 'Attention';
    case 'offline':
      return 'Offline';
    case 'error':
      return 'Failed';
    case 'idle':
    default:
      return 'Pending';
  }
}

function errorMessage(reason: unknown): string {
  if (reason instanceof Error && reason.message) return reason.message;
  return String(reason || 'Unexpected error.');
}

/**
 * 3-step first-run setup wizard for KOVA Agent (Tauri v2):
 * 1) Probe local CLIs via `harness_cli_status`
 * 2) Initialize harness home directory via `ensure_harness_home`
 * 3) Verify loopback SSE health at `http://127.0.0.1:48125/health`
 */
export function FirstRunWizard({ open, onClose, onComplete }: FirstRunWizardProps) {
  const available = isTauri();
  const dialogRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const openRef = useRef(open);
  openRef.current = open;

  const cliRunRef = useRef(0);
  const homeRunRef = useRef(0);
  const sseRunRef = useRef(0);
  const sseAbortRef = useRef<AbortController | null>(null);

  const [step, setStep] = useState<WizardStepIndex>(0);

  const [cliState, setCliState] = useState<WizardStepState>('idle');
  const [cliSummary, setCliSummary] = useState<CliCheckSummary | null>(null);
  const [cliError, setCliError] = useState('');

  const [homeState, setHomeState] = useState<WizardStepState>('idle');
  const [homeResult, setHomeResult] = useState<HarnessHomeResult | null>(null);
  const [homeError, setHomeError] = useState('');

  const [sseState, setSseState] = useState<WizardStepState>('idle');
  const [sseResult, setSseResult] = useState<SseHealthCheck | null>(null);

  const runCliCheck = useCallback(async () => {
    const token = ++cliRunRef.current;
    setCliError('');
    if (!available) {
      setCliSummary(null);
      setCliState('warning');
      return;
    }
    setCliState('running');
    try {
      const raw = await invoke<unknown>('harness_cli_status');
      if (!openRef.current || token !== cliRunRef.current) return;
      const summary = parseCliStatusResponse(raw);
      if (!summary.valid) {
        setCliSummary(null);
        setCliError('Received an unexpected CLI status payload from the desktop runtime.');
        setCliState('error');
        return;
      }
      setCliSummary(summary);
      setCliState(summary.availableCount > 0 ? 'ready' : 'warning');
    } catch (reason) {
      if (!openRef.current || token !== cliRunRef.current) return;
      setCliSummary(null);
      setCliError(errorMessage(reason));
      setCliState('error');
    }
  }, [available]);

  const runHomeInit = useCallback(async () => {
    const token = ++homeRunRef.current;
    setHomeError('');
    if (!available) {
      setHomeResult(null);
      setHomeState('warning');
      return;
    }
    setHomeState('running');
    try {
      const raw = await invoke<unknown>('ensure_harness_home');
      if (!openRef.current || token !== homeRunRef.current) return;
      const parsed = parseHarnessHomeResponse(raw);
      if (!parsed) {
        setHomeResult(null);
        setHomeError('Received an unexpected harness home response from the desktop runtime.');
        setHomeState('error');
        return;
      }
      setHomeResult(parsed);
      setHomeState('ready');
    } catch (reason) {
      if (!openRef.current || token !== homeRunRef.current) return;
      setHomeResult(null);
      setHomeError(errorMessage(reason));
      setHomeState('error');
    }
  }, [available]);

  const runSseCheck = useCallback(async () => {
    const token = ++sseRunRef.current;
    sseAbortRef.current?.abort();
    const controller = new AbortController();
    sseAbortRef.current = controller;
    setSseState('running');
    setSseResult(null);

    const timer = window.setTimeout(() => controller.abort(), SSE_HEALTH_TIMEOUT_MS);
    try {
      const response = await fetch(SSE_HEALTH_URL, {
        method: 'GET',
        cache: 'no-store',
        signal: controller.signal,
      });
      let payload: unknown = null;
      if (response.ok) {
        try {
          payload = await response.json();
        } catch {
          payload = null;
        }
      }
      if (!openRef.current || token !== sseRunRef.current) return;
      const classified = classifySseHealthResponse(response.ok, response.status, payload);
      setSseResult(classified);
      setSseState(classified.state);
    } catch {
      if (!openRef.current || token !== sseRunRef.current) return;
      setSseResult({
        state: 'offline',
        message: 'Could not reach the loopback SSE stream at http://127.0.0.1:48125/health.',
        detail: 'This is expected if the live event server has not started yet. You can finish setup now and start it later from Live dashboard, or retry once it is running.',
        health: null,
      });
      setSseState('offline');
    } finally {
      window.clearTimeout(timer);
      if (sseAbortRef.current === controller) sseAbortRef.current = null;
    }
  }, []);

  // Reset per-session step state each time the dialog opens, and cancel pending fetch on close.
  useEffect(() => {
    if (!open) {
      sseAbortRef.current?.abort();
      sseAbortRef.current = null;
      return;
    }
    setStep(0);
    setCliState('idle');
    setCliSummary(null);
    setCliError('');
    setHomeState('idle');
    setHomeResult(null);
    setHomeError('');
    setSseState('idle');
    setSseResult(null);
    return () => {
      sseAbortRef.current?.abort();
      sseAbortRef.current = null;
    };
  }, [open]);

  // Auto-run each step once when first visited while open.
  useEffect(() => {
    if (!open) return;
    if (step === 0 && cliState === 'idle') void runCliCheck();
    if (step === 1 && homeState === 'idle') void runHomeInit();
    if (step === 2 && sseState === 'idle') void runSseCheck();
  }, [open, step, cliState, homeState, sseState, runCliCheck, runHomeInit, runSseCheck]);

  // Focus management, Tab focus trap, and Escape handling.
  useEffect(() => {
    if (!open) return;
    previousFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    closeRef.current?.focus();

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        onClose();
        return;
      }
      if (event.key !== 'Tab') return;
      const container = dialogRef.current;
      if (!container) return;
      const focusable = Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
        (el) => el.getClientRects().length > 0,
      );
      if (!focusable.length) {
        event.preventDefault();
        container.focus();
        return;
      }
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const active = document.activeElement;
      const inside = active instanceof HTMLElement && container.contains(active);
      if (event.shiftKey) {
        if (!inside || active === first) {
          event.preventDefault();
          last.focus();
        }
      } else if (!inside || active === last) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('keydown', onKeyDown, true);
      const prev = previousFocusRef.current;
      if (prev && prev.isConnected) prev.focus();
    };
  }, [open, onClose]);

  if (!open) return null;

  const currentStep = WIZARD_STEPS[step];
  const stepStates: readonly WizardStepState[] = [cliState, homeState, sseState];
  const currentState = stepStates[step];
  const progress = wizardProgressPct(step);
  const lastStep = isLastWizardStep(step);

  function retryCurrentStep() {
    if (step === 0) void runCliCheck();
    else if (step === 1) void runHomeInit();
    else void runSseCheck();
  }

  function handleSkip() {
    markWizardCompleted();
    onClose();
  }

  function handleFinish() {
    markWizardCompleted();
    onComplete();
  }

  return (
    <div
      className="wizard-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        className="wizard-dialog"
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="wizard-title"
        aria-describedby="wizard-description"
        tabIndex={-1}
      >
        <header className="wizard-header">
          <div>
            <p className="wizard-eyebrow">First-run setup · Step {step + 1} of {WIZARD_STEPS.length}</p>
            <h2 id="wizard-title">Set up KOVA Agent</h2>
            <p id="wizard-description" className="wizard-subtitle">
              Verify your local tools, workspace directory, and live event stream. No cloud sign-in or credentials required.
            </p>
          </div>
          <button
            type="button"
            className="wizard-close"
            ref={closeRef}
            aria-label="Close setup wizard"
            onClick={onClose}
          >
            ×
          </button>
        </header>

        <div
          className="wizard-progress"
          role="progressbar"
          aria-label="Setup progress"
          aria-valuemin={1}
          aria-valuemax={WIZARD_STEPS.length}
          aria-valuenow={step + 1}
        >
          <span className="wizard-progress-fill" style={{ width: `${progress}%` }} />
        </div>

        <ol className="wizard-steps" aria-label="Setup steps">
          {WIZARD_STEPS.map((item) => {
            const state = stepStates[item.index];
            const active = item.index === step;
            return (
              <li key={item.id} className={`wizard-step-tab is-${state}${active ? ' is-active' : ''}`}>
                <button
                  type="button"
                  aria-current={active ? 'step' : undefined}
                  onClick={() => setStep(item.index)}
                >
                  <span className="wizard-step-num" aria-hidden="true">{item.index + 1}</span>
                  <span className="wizard-step-meta">
                    <strong>{item.shortLabel}</strong>
                    <small>{statusLabel(state)}</small>
                  </span>
                </button>
              </li>
            );
          })}
        </ol>

        <section className="wizard-panel" aria-labelledby={`wizard-step-heading-${currentStep.id}`}>
          <div className="wizard-panel-head">
            <div>
              <h3 id={`wizard-step-heading-${currentStep.id}`}>{currentStep.title}</h3>
              <p>{currentStep.description}</p>
            </div>
            <span className={`wizard-badge wizard-badge--${currentState}`} role="status" aria-live="polite">
              {statusLabel(currentState)}
            </span>
          </div>

          <div className="wizard-panel-body">
            {step === 0 && (
              <>
                {cliState === 'running' && (
                  <LoadingSkeleton label="Checking installed local CLIs..." count={4} variant="row" />
                )}
                {cliState === 'warning' && !available && (
                  <EmptyState
                    title="Desktop runtime unavailable"
                    description="Browser preview cannot probe local CLIs. Launch KOVA as a Tauri desktop app to check installed agents and tools, or continue to the next step."
                  />
                )}
                {cliState === 'error' && (
                  <div className="wizard-callout wizard-callout--error" role="alert">
                    <strong>Could not inspect local CLIs</strong>
                    <p>{cliError}</p>
                  </div>
                )}
                {cliSummary && cliSummary.totalCount === 0 && cliState !== 'running' && (
                  <EmptyState
                    title="No CLI entries returned"
                    description="The runtime did not report any local CLI tools. Try checking again or continue with setup."
                  />
                )}
                {cliSummary && cliSummary.totalCount > 0 && cliState !== 'running' && (
                  <div className="wizard-result-block" role="status" aria-live="polite">
                    <p className="wizard-summary-line">
                      Found <strong>{cliSummary.availableCount}</strong> of <strong>{cliSummary.totalCount}</strong> local CLIs ready.
                      {cliSummary.availableCount === 0 && ' Install at least one supported CLI later and re-run this check.'}
                    </p>
                    <ul className="wizard-cli-grid">
                      {cliSummary.items.map((cli) => (
                        <li key={cli.name} className={`wizard-cli-item ${cli.available ? 'is-available' : 'is-missing'}`}>
                          <span className="wizard-cli-name">{cli.name}</span>
                          <span className="wizard-cli-state">{cli.available ? 'Detected' : 'Missing'}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </>
            )}

            {step === 1 && (
              <>
                {homeState === 'running' && (
                  <LoadingSkeleton label="Initializing local harness home directory..." count={2} variant="row" />
                )}
                {homeState === 'warning' && !available && (
                  <EmptyState
                    title="Desktop runtime unavailable"
                    description="Harness home initialization runs inside the Tauri desktop app. You can continue to step 3 or reopen setup once running on desktop."
                  />
                )}
                {homeState === 'error' && (
                  <div className="wizard-callout wizard-callout--error" role="alert">
                    <strong>Could not initialize harness home</strong>
                    <p>{homeError}</p>
                  </div>
                )}
                {homeResult && homeState === 'ready' && (
                  <div className="wizard-callout wizard-callout--success" role="status" aria-live="polite">
                    <strong>{homeResult.created ? 'Harness home created' : 'Harness home verified'}</strong>
                    <p>Workspace directories are ready at:</p>
                    <code className="wizard-path">{homeResult.path}</code>
                  </div>
                )}
              </>
            )}

            {step === 2 && (
              <>
                {sseState === 'running' && (
                  <LoadingSkeleton label="Checking loopback SSE health on 127.0.0.1:48125..." count={2} variant="row" />
                )}
                {sseResult && sseState === 'ready' && (
                  <div className="wizard-callout wizard-callout--success" role="status" aria-live="polite">
                    <strong>{sseResult.message}</strong>
                    <p>{sseResult.detail}</p>
                  </div>
                )}
                {sseResult && sseState === 'offline' && (
                  <div className="wizard-callout wizard-callout--warning" role="status" aria-live="polite">
                    <strong>{sseResult.message}</strong>
                    <p>{sseResult.detail}</p>
                  </div>
                )}
                {sseResult && sseState === 'error' && (
                  <div className="wizard-callout wizard-callout--error" role="alert">
                    <strong>{sseResult.message}</strong>
                    <p>{sseResult.detail}</p>
                  </div>
                )}
              </>
            )}
          </div>
        </section>

        <footer className="wizard-footer">
          <div className="wizard-footer-left">
            <button type="button" className="wizard-btn wizard-btn--ghost" onClick={handleSkip}>
              Skip setup
            </button>
            <button
              type="button"
              className="wizard-btn wizard-btn--secondary"
              disabled={currentState === 'running'}
              onClick={retryCurrentStep}
            >
              Retry step
            </button>
          </div>
          <div className="wizard-footer-right">
            {canGoBack(step) && (
              <button
                type="button"
                className="wizard-btn wizard-btn--secondary"
                onClick={() => setStep((prev) => prevWizardStep(prev))}
              >
                Back
              </button>
            )}
            {lastStep ? (
              <button type="button" className="wizard-btn wizard-btn--primary" onClick={handleFinish}>
                {sseState === 'ready' ? 'Finish setup' : 'Finish anyway'}
              </button>
            ) : (
              <button
                type="button"
                className="wizard-btn wizard-btn--primary"
                onClick={() => setStep((prev) => nextWizardStep(prev))}
              >
                Next step
              </button>
            )}
          </div>
        </footer>
      </div>
    </div>
  );
}

export default FirstRunWizard;
