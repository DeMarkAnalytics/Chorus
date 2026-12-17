import type { ExternalAudit } from "./outbound";

export function writeExternalAudit(action: string, agentUuid: string | null, audit: ExternalAudit, ok: boolean): void {
  process.stdout.write(JSON.stringify({
    event: "external_comms_audit", agentUuid, action, ...audit, time: new Date().toISOString(), ok,
  }) + "\n");
}
