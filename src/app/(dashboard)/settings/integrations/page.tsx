import { listProviderModules } from "@/services/external-comms/registry";
import { listGitHosts } from "@/services/git-hosts/registry";
import { IntegrationsSettings } from "./integrations-settings";

const entry = ({ id, displayName }: { id: string; displayName: string }) => ({ id, displayName });

export default function IntegrationsSettingsPage() {
  return <IntegrationsSettings providers={listProviderModules().map(entry)} gitHosts={listGitHosts().map(entry)} />;
}
