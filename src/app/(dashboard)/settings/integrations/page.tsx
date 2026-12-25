import { listProviderModules } from "@/services/external-comms/registry";
import { IntegrationsSettings } from "./integrations-settings";

export default function IntegrationsSettingsPage() {
  return <IntegrationsSettings providers={listProviderModules().map(({ id, displayName }) => ({ id, displayName }))} />;
}
