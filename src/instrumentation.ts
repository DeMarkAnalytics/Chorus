export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    // Startup security check (GitHub issue #559): logs only, never throws,
    // never sets a fallback secret. Must run before any service is loaded.
    const { warnOnInsecureNextAuthSecret } = await import("./lib/secret-check");
    warnOnInsecureNextAuthSecret();
    // Says once that NEXTAUTH_URL needs http:// or https://. Logs only, as the check above.
    const { warnOnMalformedNextAuthUrl } = await import("./lib/public-url-check");
    warnOnMalformedNextAuthUrl();
    // Before recovery and the scheduler, so the events they publish at startup are handled.
    const { startNotificationListener, startTaskAssignmentRecovery } = await import("./services/notification-listener");
    startNotificationListener();
    startTaskAssignmentRecovery();
    const { startScheduler } = await import("./services/scheduler");
    startScheduler();
    // Daily pending digest (add-pending-actions-view D9): hourly in-process tick,
    // advisory-locked so one instance produces digests.
    const { startPendingDigestScheduler } = await import("./services/pending-digest.service");
    startPendingDigestScheduler();
    const { startDesignPlugins } = await import("./services/design-plugins");
    startDesignPlugins();
    const { startPullRequestRefresh } = await import("./services/idea-branches/refresh");
    startPullRequestRefresh();
    const { reportEnvironmentTokens } = await import("./services/git-hosts/environment");
    void reportEnvironmentTokens();
    // Always run: stored settings (Settings → Integrations) can enable a provider without the env flag.
    const { startExternalCommsConfigSync } = await import("./services/external-comms/config/sync");
    void startExternalCommsConfigSync().catch(() => {});
    // Swarm sweeper (add-swarm-run-single-agent §3.2): 15 s in-process tick,
    // advisory-locked so one instance sweeps per tick; drives attempt timeouts,
    // retries, dispatch and the completion outbox with no client open.
    const { SWARM_ENABLED } = await import("./lib/swarm-enabled");
    if (SWARM_ENABLED) {
      const { startSwarmSweeper } = await import("./services/swarm-dispatch.service");
      startSwarmSweeper();
    }
  }
}
