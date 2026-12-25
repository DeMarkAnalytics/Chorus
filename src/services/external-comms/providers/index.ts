import type { ExternalProviderModule } from "../provider";
import { slackModule } from "./slack";

// One line per provider. The order is the order in which Chorus prefers them.
export const providerModules: ExternalProviderModule[] = [
  slackModule,
];
