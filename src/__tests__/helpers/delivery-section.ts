// "Deliver to the idea's branch" is one section of the develop skill, the same text in every shipped copy.
export const DELIVERY_HEADING = "## Deliver to the idea's branch";

/** The section's body: from its heading, which must appear once, up to the next section. "" when the heading is missing. */
export function deliverySection(text: string): string {
  const parts = text.split(`${DELIVERY_HEADING}\n`);
  return parts.length === 2 ? parts[1].split(/^## /m)[0] : "";
}
