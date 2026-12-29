import type { ExternalMessage, MessageRoute, SentMessage } from "../../provider";
import { slackPlatform } from "./platform";
import { isRecord } from "./text";

// Slack splits a long text into messages of "up to about 4,000 characters each", and does not say which of them get the metadata.
const SPLIT_LENGTH = 4_000;
const MAY_SPLIT_LENGTH = 3_500;
/** All parts come from one request, which may not take longer than this. */
export const SPLIT_SPAN_MS = 10_000;

/** Messages that were already sent carry these names, so they cannot change. A notice has no route. */
export function messageMetadata(text: string, sendId: string | undefined, route: MessageRoute | undefined) {
  if (!route && sendId === undefined) return;
  const payload: Record<string, string> = { textLength: String(text.length) };
  if (route) {
    const { agentUuid, entityType = "", entityUuid = "" } = route;
    Object.assign(payload, { agentUuid, entityType, entityUuid });
  }
  if (sendId !== undefined) payload.relayUuid = sendId;
  return { event_type: route ? "chorus_post" : "chorus_notice", event_payload: payload };
}

function sentPayload({ metadata }: Record<string, unknown>): Record<string, unknown> | undefined {
  if (!isRecord(metadata) || (metadata.event_type !== "chorus_post" && metadata.event_type !== "chorus_notice")) return;
  return isRecord(metadata.event_payload) ? metadata.event_payload : undefined;
}

export const hasMetadata = ({ metadata }: Record<string, unknown>) => isRecord(metadata) && Boolean(metadata.event_type);

const isNotice = ({ metadata }: Record<string, unknown>) => isRecord(metadata) && metadata.event_type === "chorus_notice";

/** What our message was sent with. Nothing for a post that is not about an item, as when it is routed from its record. */
export function sentRoute(raw: Record<string, unknown>): Required<MessageRoute> | { sendId: string } | undefined {
  const payload = sentPayload(raw);
  if (!payload) return;
  const { agentUuid, entityType, entityUuid, relayUuid } = payload;
  if (isNotice(raw)) {
    return typeof relayUuid === "string" ? { sendId: relayUuid } : undefined;
  }
  if (typeof agentUuid === "string" && typeof entityType === "string" && typeof entityUuid === "string" && entityType && entityUuid) {
    return { agentUuid, entityType, entityUuid };
  }
}

export const wasSentWith = ({ raw }: ExternalMessage, sendId: string) => sentPayload(raw)?.relayUuid === sendId;

export function isNear(a: ExternalMessage, b: ExternalMessage, ms: number): boolean {
  return Math.abs(+a.originalAt - +b.originalAt) <= ms;
}

/** Messages from older versions do not carry their length. */
const textLength = ({ raw }: ExternalMessage) => sentPayload(raw)?.textLength;

function maySplit(message: ExternalMessage): boolean {
  if (!sentPayload(message.raw)) return false;
  const { text } = message.raw;
  const length = Number(textLength(message) ?? Infinity);
  return length > SPLIT_LENGTH || (length > MAY_SPLIT_LENGTH && typeof text === "string" && length > text.length);
}

/** The messages among `own`, our messages around it, that a part without metadata can belong to. */
function splitSources(part: ExternalMessage, own: ExternalMessage[]): ExternalMessage[] {
  const sources = own.filter(message => maySplit(message) && message.authorName === part.authorName && isNear(message, part, SPLIT_SPAN_MS));
  return [...new Map(sources.map(source => [JSON.stringify(source.raw.metadata), source])).values()];
}

/** The message that a part without metadata belongs to, if that is certain. */
function splitSource(sources: ExternalMessage[]): ExternalMessage | undefined {
  return sources.length === 1 && textLength(sources[0]) !== undefined ? sources[0] : undefined;
}

/** Replies under a notice never approve anything, so a part that may belong to one counts as a part of a notice that nobody knows. */
const UNKNOWN_NOTICE = { sendId: "" };

/** Like `sentRoute`, for a part without metadata. `own` is missing when there are too many messages around it to be sure. */
export function partRoute(part: ExternalMessage, own: ExternalMessage[] | undefined): ReturnType<typeof sentRoute> {
  if (!own) return UNKNOWN_NOTICE;
  const sources = splitSources(part, own);
  const source = splitSource(sources);
  if (source) return sentRoute(source.raw);
  if (sources.some(({ raw }) => isNotice(raw))) return UNKNOWN_NOTICE;
}

/** The IDs of all parts of the message that was sent with this `sendId`, the first part first. */
export function sentParts(sendId: string, own: ExternalMessage[]): string[] {
  const isPart = (message: ExternalMessage) => {
    if (hasMetadata(message.raw)) return wasSentWith(message, sendId);
    const source = splitSource(splitSources(message, own));
    return source !== undefined && wasSentWith(source, sendId);
  };
  return own.filter(isPart).map(({ ts }) => ts).sort();
}

/** The IDs of all parts of a message that was just posted, the first part first. The SDK's types lack the field for a split message. */
export function postedParts(response: object, ts: string): string[] {
  const listed: unknown = "split_message_timestamps" in response ? response.split_message_timestamps : undefined;
  const parts = (Array.isArray(listed) ? listed : [])
    .filter((id): id is string => typeof id === "string" && !slackPlatform.idProblem("message", id));
  return [...new Set([...parts, ts])].sort();
}

/** Parts in a thread share that thread, so only the parts of a top-level message can start one. */
export function sentMessage(channel: string, [ts, ...laterParts]: string[], thread: string | undefined): SentMessage {
  return { channel, ts, ...(!thread && laterParts.length > 0 && { laterParts }) };
}
