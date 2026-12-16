const retiredSlackAgentUuid = "779eb532-996c-41b8-880e-38a9014aed20";

export function isLegacySlackMention(mention: { type: string; uuid: string }): boolean {
  const legacyAgentUuid = process.env.EXTERNAL_COMMS_SLACK_LEGACY_AGENT_UUID || retiredSlackAgentUuid;
  return mention.type === "agent" && mention.uuid.toLowerCase() === legacyAgentUuid.toLowerCase();
}
