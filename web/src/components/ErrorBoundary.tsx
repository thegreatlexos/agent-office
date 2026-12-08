import { Component, type ReactNode } from 'react';

interface State {
  error: Error | null;
}

/** Keeps one broken panel (e.g. the office canvas) from blanking the whole app. */
export class ErrorBoundary extends Component<{ label: string; /** Whole-app boundary: offers a reload and shows where it broke. */ full?: boolean; children: ReactNode }, State> {
  override state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  override componentDidCatch(error: Error): void {
    console.error(`[${this.props.label}]`, error);
  }

  override render(): ReactNode {
    if (!this.state.error) return this.props.children;
    return (
      <div className="crash">
        <strong>The {this.props.label} crashed.</strong>
        <code>{this.state.error.message}</code>
        {this.props.full && <pre>{this.state.error.stack?.split('\n').slice(1, 6).join('\n')}</pre>}
        <button onClick={() => this.setState({ error: null })}>Try again</button>
        {this.props.full && <button onClick={() => location.reload()}>Reload the page</button>}
      </div>
    );
  }
}
