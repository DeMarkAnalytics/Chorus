/** The agent's avatar. The platform fetches it itself, so there is none without an HTTPS Chorus URL. */
export function agentIconUrl(name: string): string | undefined {
  const origin = process.env.NEXTAUTH_URL;
  if (!origin || !URL.canParse(origin) || new URL(origin).protocol !== "https:") return;
  const icon = new URL("/api/external-comms/avatar.png", origin);
  icon.searchParams.set("seed", name);
  return icon.href;
}
