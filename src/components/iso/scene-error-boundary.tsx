"use client";

import { Component, type ReactNode } from "react";

interface Props {
  children: ReactNode;
  // Called once when the scene throws while rendering; the parent swaps in the flat view.
  onError: (error: unknown) => void;
}

/** Catches render-phase throws from the iso scene so a renderer bug degrades to the flat view instead of blanking the dialog. */
export class SceneErrorBoundary extends Component<Props, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error: unknown) {
    this.props.onError(error);
  }

  render() {
    return this.state.failed ? null : this.props.children;
  }
}
