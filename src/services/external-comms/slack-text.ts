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
  return label ? `<${url}|${label}>` : `<${url}>`;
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

function richText(element: SlackObject): string {
  const children = objects(element.elements);
  if (element.type !== "rich_text_list") return children.map(richTextInline).join("");
  const indent = "  ".repeat(typeof element.indent === "number" ? element.indent : 0);
  const first = typeof element.offset === "number" ? element.offset + 1 : 1;
  return children
    .map((item, index) => `${indent}${element.style === "ordered" ? `${first + index}.` : "•"} ${richText(item)}`)
    .join("\n");
}

function blockText(block: SlackObject): string {
  const textOf = (value: unknown) => string(object(value).text);
  switch (block.type) {
    case "header": return textOf(block.text);
    case "section": return lines([textOf(block.text), ...objects(block.fields).map(textOf)]);
    case "context": return objects(block.elements).map(textOf).filter(Boolean).join(" ");
    case "rich_text": return lines(objects(block.elements).map(richText));
    default: return "";
  }
}

function attachmentText(attachment: SlackObject): string {
  const title = string(attachment.title);
  const titleLink = string(attachment.title_link);
  const text = lines([
    string(attachment.pretext),
    titleLink ? link(titleLink, title) : title,
    string(attachment.text),
    ...objects(attachment.fields).map(field => lines([string(field.title), string(field.value)])),
    ...objects(attachment.blocks).map(blockText),
  ]);
  // Jenkins repeats the whole post in fallback, so it is only a last resort.
  return text || string(attachment.fallback);
}

/** Returns the text of a Slack message's blocks, then its attachments, as mrkdwn with links as `<url|label>`. */
export function slackRichText(raw: SlackObject): string {
  const parts = [...objects(raw.blocks).map(blockText), ...objects(raw.attachments).map(attachmentText)];
  return lines([...new Set(parts.map(part => part.trim()))]);
}
