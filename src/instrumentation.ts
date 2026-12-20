export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    // Startup security check (GitHub issue #559): logs only, never throws,
    // never sets a fallback secret. Must run before any service is loaded.
    const { warnOnInsecureNextAuthSecret } = await import("./lib/secret-check");
    warnOnInsecureNextAuthSecret();
    const { startTaskAssignmentRecovery } = await import("./services/notification-listener");
    startTaskAssignmentRecovery();
    const { startScheduler } = await import("./services/scheduler");
    startScheduler();
    // Daily pending digest (add-pending-actions-view D9): hourly in-process tick,
    // advisory-locked so one instance produces digests.
    const { startPendingDigestScheduler } = await import("./services/pending-digest.service");
    startPendingDigestScheduler();
    const { startDesignPlugins } = await import("./services/design-plugins");
    startDesignPlugins();
    if (process.env.EXTERNAL_COMMS_SLACK_ENABLED === "true") {
      const { startExternalComms } = await import("./services/external-comms");
      startExternalComms();
    }
  }
}
