import React from "react";

interface AppErrorBoundaryState {
  failed: boolean;
}

export class AppErrorBoundary extends React.Component<React.PropsWithChildren, AppErrorBoundaryState> {
  state: AppErrorBoundaryState = { failed: false };

  static getDerivedStateFromError(): AppErrorBoundaryState {
    return { failed: true };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo) {
    console.error("ChemVault User Center failed to render", error, info);
  }

  render() {
    if (!this.state.failed) return this.props.children;

    return (
      <main className="gateway">
        <section className="gateway-panel max-w-3xl">
          <p className="label">Recovery</p>
          <h1 className="mt-3 text-4xl font-semibold text-slate-950">The page could not finish loading.</h1>
          <p className="mt-4 max-w-2xl text-base leading-7 text-slate-600">
            A cached or interrupted update may have left this tab in an inconsistent state. Reload the latest version to continue.
          </p>
          <button className="primary-button mt-8" type="button" onClick={() => window.location.reload()}>
            Reload page
          </button>
        </section>
      </main>
    );
  }
}
