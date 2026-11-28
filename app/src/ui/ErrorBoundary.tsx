// Catches render errors so one broken panel doesn't blank the whole window.
// Wrap the app once with scope="window" and each major panel on its own; the
// fallback names the panel, shows the error and offers to remount it.
import { Component, Fragment, type ErrorInfo, type ReactNode } from "react";
import "./errorBoundary.css";

interface Props {
  /** What the user calls this part of the window, e.g. "Chat panel". */
  name: string;
  /** "window" adds a Reload window action and covers the whole window. */
  scope?: "panel" | "window";
  /** Extra class on the fallback so it fills its slot in the layout. */
  fallbackClassName?: string;
  children: ReactNode;
}

interface State {
  error: Error | null;
  /** Bumped by Reload panel; the children's key, so they remount fresh. */
  attempt: number;
}

function toError(e: unknown): Error {
  return e instanceof Error ? e : new Error(String(e));
}

export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null, attempt: 0 };

  static getDerivedStateFromError(error: unknown): Partial<State> {
    return { error: toError(error) };
  }

  componentDidCatch(error: unknown, info: ErrorInfo): void {
    console.error(`[${this.props.name}] crashed:`, error, `\nComponent stack:${info.componentStack ?? " (none)"}`);
  }

  private reset = () => this.setState((s) => ({ error: null, attempt: s.attempt + 1 }));

  render(): ReactNode {
    const { error, attempt } = this.state;
    const { name, scope = "panel", fallbackClassName, children } = this.props;
    if (!error) return <Fragment key={attempt}>{children}</Fragment>;
    const isWindow = scope === "window";
    return (
      <div className={`error-boundary ${scope}${fallbackClassName ? ` ${fallbackClassName}` : ""}`} role="alert">
        <div className="error-boundary-card">
          <h2 className="error-boundary-title">{name} stopped working</h2>
          <p className="error-boundary-hint">
            {isWindow
              ? "Reloading the window discards unsaved changes to the topology."
              : "The rest of the window still works."}
          </p>
          <pre className="error-boundary-message">{error.message || error.name}</pre>
          <div className="error-boundary-actions">
            <button className={isWindow ? "btn" : "btn primary"} onClick={this.reset}>
              {isWindow ? "Try again" : "Reload panel"}
            </button>
            {isWindow && (
              <button className="btn primary" onClick={() => window.location.reload()}>
                Reload window
              </button>
            )}
          </div>
        </div>
      </div>
    );
  }
}
