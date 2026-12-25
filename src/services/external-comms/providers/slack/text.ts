type SlackObject = Record<string, unknown>;

export function isRecord(value: unknown): value is SlackObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function object(value: unknown): SlackObject {
  return isRecord(value) ? value : {};
}

function objects(value: unknown): SlackObject[] {
  return Array.isArray(value) ? value.filter(isRecord) : [];
}

function string(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function lines(parts: string[]): string {
  return parts.filter(part => part.trim()).join("\n");
}

// Rich text is not mrkdwn, so a literal "<" would read as the start of a link. Existing entities stay as they are.
function escapeMrkdwn(text: string): string {
  return text.replace(/&(?!(?:amp|lt|gt);)/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function link(url: string, label: string): string {
  // Without a scheme, "!channel" or "@U1" in angle brackets would be a mention.
  if (!/^[a-z][a-z0-9+.-]*:/i.test(url)) return label || escapeMrkdwn(url);
  const target = url.replace(/[<>|]/g, encodeURIComponent);
  return label ? `<${target}|${label}>` : `<${target}>`;
}

function richTextInline(element: SlackObject): string {
  const plain = (key: string) => escapeMrkdwn(string(element[key]));
  switch (element.type) {
    case "text": return object(element.style).code === true ? `\`${plain("text")}\`` : plain("text");
    case "link": return link(string(element.url), plain("text"));
    case "emoji": return `:${plain("name")}:`;
    case "user": return `<@${plain("user_id")}>`;
    case "usergroup": return `<!subteam^${plain("usergroup_id")}>`;
    case "channel": return `<#${plain("channel_id")}>`;
    case "broadcast": return `<!${plain("range")}>`;
    case "date": return link(string(element.url), plain("fallback"));
    default: return plain("text");
  }
}

function richTextLine(element: SlackObject): string {
  return objects(element.elements).map(richTextInline).join("").replace(/\n$/, "");
}

function richText(element: SlackObject): string {
  if (element.type !== "rich_text_list") return richTextLine(element);
  // Clamped so that one malformed post cannot fail the whole page.
  const indent = "  ".repeat(typeof element.indent === "number" ? Math.min(Math.max(element.indent, 0), 8) : 0);
  const first = typeof element.offset === "number" ? element.offset + 1 : 1;
  return objects(element.elements)
    .map((item, index) => `${indent}${element.style === "ordered" ? `${first + index}.` : "•"} ${richTextLine(item)}`)
    .join("\n");
}

function textObject(value: unknown): string {
  const { type, text } = object(value);
  return type === "plain_text" ? escapeMrkdwn(string(text)) : string(text);
}

function blockText(block: SlackObject): string {
  switch (block.type) {
    case "header": return textObject(block.text);
    case "section": return lines([textObject(block.text), ...objects(block.fields).map(textObject)]);
    case "context": return objects(block.elements).map(textObject).filter(Boolean).join(" ");
    case "rich_text": return lines(objects(block.elements).map(richText));
    default: return "";
  }
}

function attachmentText(attachment: SlackObject): string {
  const title = escapeMrkdwn(string(attachment.title));
  const titleLink = string(attachment.title_link);
  const text = lines([
    string(attachment.pretext),
    title.trim() && link(titleLink, title),
    string(attachment.text),
    ...objects(attachment.fields).map(field => lines([escapeMrkdwn(string(field.title)), string(field.value)])),
    ...objects(attachment.blocks).map(blockText),
  ]);
  // Jenkins repeats the whole post in fallback, links included, so it is a last resort and is not escaped.
  return text || string(attachment.fallback);
}

/** Returns the text of a Slack message's blocks, then its attachments, as mrkdwn with links as `<url|label>`. */
export function slackRichText(raw: SlackObject): string {
  const blocks = lines(objects(raw.blocks).map(blockText)).trim();
  const attachments = lines(objects(raw.attachments).map(attachmentText)).trim();
  // Some apps send their blocks a second time as attachments.
  return attachments === blocks ? blocks : lines([blocks, attachments]);
}
