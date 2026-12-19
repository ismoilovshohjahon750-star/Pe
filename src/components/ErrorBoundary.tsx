import { Component, type ErrorInfo, type ReactNode } from 'react';
import { LIQUID_MODAL_SHELL, LIQUID_PILL_BTN_PRIMARY } from './liquidGlass.ts';

interface Props {
  children: ReactNode;
}

interface State {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends Component<Props, State> {
  state: State = {
    hasError: false,
    message: '',
  };

  static getDerivedStateFromError(error: Error): State {
    return {
      hasError: true,
      message: error?.message || 'Kutilmagan brauzer xatoligi',
    };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('[UI ErrorBoundary]', error, info.componentStack);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen w-full glass-canvas glass-canvas-cyan text-slate-100 flex items-center justify-center p-6 relative overflow-hidden">
          <div className="glass-grid-overlay fixed inset-0" aria-hidden="true" />
          <div className={`${LIQUID_MODAL_SHELL} max-w-md w-full p-6 text-center space-y-4 z-10`}>
            <h1 className="text-base font-semibold text-white">Sahifa yuklanishida xatolik</h1>
            <p className="text-xs text-white/70 break-words leading-relaxed">{this.state.message}</p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className={`${LIQUID_PILL_BTN_PRIMARY} mx-auto`}
            >
              Sahifani qayta yuklash
            </button>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
