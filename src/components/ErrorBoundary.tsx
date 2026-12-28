import React from 'react';
import { ConnectionScreen } from './ConnectionScreen';
import { isNetworkErrorText } from '../services/connection';
import { noteIssue } from '../services/diag';

interface ErrorBoundaryProps {
  children: React.ReactNode;
}

interface ErrorBoundaryState {
  error: Error | null;
}

/**
 * Last safety net. Never shows raw error text to people:
 * - a page that could not load because of the network -> the "Connecting to Echat..." screen (reloads when back online)
 * - anything else -> a plain "Something went wrong" card with a Reload button.
 */
export class ErrorBoundary extends React.Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo): void {
    console.error('[Echat] Uncaught UI error:', error, info.componentStack);
    noteIssue({ feature: 'app', op: 'screen-crash', outcome: 'crash', category: isNetworkErrorText(error.message) ? 'network' : error.name || 'Error', detail: error.message });
  }

  componentDidMount(): void {
    window.addEventListener('online', this.reloadIfNetworkError);
  }

  componentWillUnmount(): void {
    window.removeEventListener('online', this.reloadIfNetworkError);
  }

  private isNetworkError = () => Boolean(this.state.error && (isNetworkErrorText(this.state.error.message) || navigator.onLine === false));

  /** Back online after a page failed to download: load it again, same address (same page). */
  private reloadIfNetworkError = () => {
    if (this.isNetworkError()) window.location.reload();
  };

  render(): React.ReactNode {
    if (!this.state.error) return this.props.children;
    if (this.isNetworkError()) {
      return <ConnectionScreen forced onRetry={() => { if (navigator.onLine !== false) window.location.reload(); }} />;
    }
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#F0F2F5] p-4" style={{ colorScheme: 'light' }}>
        <div className="w-full max-w-sm rounded-lg border border-[#DADDE1] bg-white p-6 text-center">
          <h1 className="text-xl font-bold text-[#1A1A1A]">Something went wrong</h1>
          <p className="mt-2 text-sm text-[#65676B]">Echat could not open this page. Reloading usually fixes it.</p>
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="mt-5 h-11 w-full rounded-lg bg-[#0B5C3F] text-[15px] font-semibold text-white transition hover:bg-[#094A33]"
          >
            Reload Echat
          </button>
        </div>
      </div>
    );
  }
}
