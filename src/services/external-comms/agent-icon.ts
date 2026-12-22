import { createHash } from "node:crypto";
import type { SendRequest } from "./provider";

const AGENT_EMOJI = [
  ":robot_face:", ":rocket:", ":mushroom:", ":doughnut:", ":clipboard:", ":owl:",
  ":octopus:", ":penguin:", ":turtle:", ":bee:", ":cactus:", ":four_leaf_clover:",
  ":crystal_ball:", ":telescope:", ":satellite:", ":whale:", ":tiger:", ":koala:",
  ":sunflower:", ":maple_leaf:", ":pineapple:", ":guitar:", ":snowflake:", ":gem:",
];

/** Slack fetches image icons itself, so without an HTTPS Chorus URL use an emoji picked from the agent's name. */
export function agentIcon(name: string): Pick<SendRequest, "iconUrl" | "iconEmoji"> {
  const origin = process.env.NEXTAUTH_URL;
  if (origin && URL.canParse(origin) && new URL(origin).protocol === "https:") {
    const icon = new URL("/api/external-comms/avatar.png", origin);
    icon.searchParams.set("seed", name);
    return { iconUrl: icon.href };
  }
  const hash = createHash("sha256").update(name).digest().readUInt32BE(0);
  return { iconEmoji: AGENT_EMOJI[hash % AGENT_EMOJI.length] };
}
