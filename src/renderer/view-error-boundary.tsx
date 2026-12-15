import { Component, type ReactNode } from "react";

/**
 * Keeps a crash in the studio from blanking the whole window. Conversation runners live
 * outside it, so turns, approvals and follow-ups carry on while the view shows the error.
 */
export class ViewErrorBoundary extends Component<
  { children: ReactNode },
  { error: Error | null; attempt: number }
> {
  override state = { error: null as Error | null, attempt: 0 };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  override componentDidCatch(error: Error) {
    console.error("[catkit] The studio view crashed:", error);
  }

  override render() {
    const { error, attempt } = this.state;
    if (!error)
      return (
        <div key={attempt} className="view-error-content">
          {this.props.children}
        </div>
      );
    return (
      <div className="view-error" role="alert">
        <strong>This view hit an error.</strong>
        <span>Conversations keep running. {error.message}</span>
        <button type="button" onClick={() => this.setState({ error: null, attempt: attempt + 1 })}>
          Show the studio again
        </button>
      </div>
    );
  }
}

/**
 * Around one conversation's runner: a crash there must not take the window and every
 * other conversation with it. The runner remounts a second later and picks its session
 * up again from Eve.
 */
export class RunnerErrorBoundary extends Component<
  { name: string; children: ReactNode },
  { failed: boolean; attempt: number }
> {
  override state = { failed: false, attempt: 0 };
  private retry: ReturnType<typeof setTimeout> | undefined;

  static getDerivedStateFromError() {
    return { failed: true };
  }

  override componentDidCatch(error: Error) {
    console.error(`[catkit] The runner for ${this.props.name} crashed; restarting it:`, error);
    clearTimeout(this.retry);
    this.retry = setTimeout(
      () => this.setState(({ attempt }) => ({ failed: false, attempt: attempt + 1 })),
      1000,
    );
  }

  override componentWillUnmount() {
    clearTimeout(this.retry);
  }

  override render() {
    return this.state.failed ? null : (
      <div key={this.state.attempt} className="view-error-content">
        {this.props.children}
      </div>
    );
  }
}
