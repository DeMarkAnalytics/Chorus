import { Hash, MessageSquare, type LucideIcon } from "lucide-react";

const ICONS: Record<string, LucideIcon> = { slack: Hash };

/** Add a provider's icon here. One without its own gets a general one. */
export const providerIcon = (provider: string): LucideIcon => ICONS[provider] ?? MessageSquare;
