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
  const target = url.replace(/[<>|]/g, encodeURIComponent);
  return label ? `<${target}|${label}>` : `<${target}>`;
}

function richTextInline(element: SlackObject): string {
  const text = escapeMrkdwn(string(element.text));
  switch (element.type) {
    case "text": return object(element.style).code === true ? `\`${text}\`` : text;
    case "link": return link(string(element.url), text);
    case "emoji": return `:${string(element.name)}:`;
    case "user": return `<@${string(element.user_id)}>`;
    case "usergroup": return `<!subteam^${string(element.usergroup_id)}>`;
    case "channel": return `<#${string(element.channel_id)}>`;
    case "broadcast": return `<!${string(element.range)}>`;
    case "date": return escapeMrkdwn(string(element.fallback));
    default: return text;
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
    title && titleLink ? link(titleLink, title) : title,
    string(attachment.text),
    ...objects(attachment.fields).map(field => lines([string(field.title), string(field.value)])),
    ...objects(attachment.blocks).map(blockText),
  ]);
  // Jenkins repeats the whole post in fallback, so it is only a last resort.
  return text || string(attachment.fallback);
}

/** Returns the text of a Slack message's blocks, then its attachments, as mrkdwn with links as `<url|label>`. */
export function slackRichText(raw: SlackObject): string {
  const blocks = lines(objects(raw.blocks).map(blockText)).trim();
  // Some apps send their blocks a second time as an attachment.
  const attachments = objects(raw.attachments).map(attachmentText).filter(text => text.trim() !== blocks);
  return lines([blocks, ...attachments]).trim();
}
