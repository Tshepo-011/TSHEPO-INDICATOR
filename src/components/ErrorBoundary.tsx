import { Component, type ErrorInfo, type ReactNode } from 'react';

interface Props {
  children: ReactNode;
}

interface State {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends Component<Props, State> {
  state: State = { hasError: false, message: '' };

  static getDerivedStateFromError(error: Error): State {
    return { hasError: true, message: error.message || 'Unexpected terminal error' };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('ErrorBoundary caught error:', error, info);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen bg-black text-[#D7FFE4] flex items-center justify-center p-6">
          <div className="terminal-card max-w-md w-full p-6 space-y-4">
            <h1 className="text-lg font-bold tracking-wide text-[#00FF55]">
              TSHEPO INDICATOR
            </h1>
            <p className="text-sm font-sans text-[#69A87F]">
              The terminal encountered an unexpected interface error. Reload to restore live feeds.
            </p>
            <div className="p-3 rounded-lg bg-black border border-[#07351B] text-xs text-[#FF3B4E] break-all">
              {this.state.message}
            </div>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="w-full py-2.5 px-4 rounded-lg bg-[#00FF55] text-black font-bold text-xs tracking-wider neon-glow cursor-pointer"
            >
              RELOAD TERMINAL
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
