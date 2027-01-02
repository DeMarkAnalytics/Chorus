// The task graphs are drawn by @xyflow/react. Its style sheet is not in a cascade
// layer, so it wins over a class on its own elements, and its dark theme brings
// grays of its own. The library reads these custom properties first, so a frame
// with this class gives its pane and its zoom buttons the color roles.
export const FLOW_ROLE_COLORS =
  "[--xy-background-color:var(--background)] [--xy-controls-button-background-color:var(--card)] [--xy-controls-button-background-color-hover:var(--accent)] [--xy-controls-button-color:var(--foreground)] [--xy-controls-button-color-hover:var(--foreground)] [--xy-controls-button-border-color:var(--border)]";
