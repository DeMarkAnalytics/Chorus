const MAX_REPEATED_LENGTH = 60;
/** What Markdown reads as another block, which ends a table. Four spaces before a row make it code. */
const OTHER_BLOCK = /^(?: {0,3}(?:#{1,6}[ \t]|>|[-*+][ \t]|\d{1,9}[.)][ \t])| {4}| {0,3}\t)/;
/** Inline code, or other fixed text, that was taken out: its index in the list of codes. */
export const CODE = /\uE000(\d+)\uE000/g;
/** Marks where a cell or column name ends until bold is converted, so that asterisks in two of them do not pair. */
export const CELL_END = "\uE001";

/** The cells of a table row. Undefined for a line that cannot be one. */
function cellsOf(line: string | undefined): string[] | undefined {
  if (!line || OTHER_BLOCK.test(line)) return;
  const row = line.trim();
  const inner = row.replace(/^\|/, "").replace(/(?<!\\)\|$/, "");
  const cells = inner.split(/(?<!\\)\|/).map(cell => cell.trim().replace(/\\\|/g, "|"));
  if (cells.length > 1 || inner !== row) return cells;
}

/**
 * A column name is repeated in every row, so a long one is cut and shown without its markup.
 * It goes to `codes`, because what is left is fixed text.
 */
function columnName(cell: string, codes: string[], withoutMarkup: (text: string) => string): string {
  if (cell.replace(CODE, (_, index: string) => codes[Number(index)]).length <= MAX_REPEATED_LENGTH) return cell;
  const shown = withoutMarkup(cell).replace(/^\*([^*]+)\*$/, "$1")
    .replace(CODE, (_, index: string) => codes[Number(index)].replace(/^`+|(?<!`)`+$/g, "")).trim();
  const cut = shown.length <= MAX_REPEATED_LENGTH ? shown
    : shown.slice(0, MAX_REPEATED_LENGTH - 1).replace(/[\uD800-\uDBFF]$/, "").trimEnd() + "…";
  return cut && `\uE000${codes.push(cut) - 1}\uE000`;
}

/**
 * Turns Markdown tables into lists with one line per row, because Slack shows a table as it was typed.
 * Inline code is already replaced as in `CODE`. `withoutMarkup` removes links, mentions and bold.
 * A table stays as typed when `isKept` accepts its first line.
 */
export function tablesToLists(
  markdown: string, codes: string[], withoutMarkup: (text: string) => string, isKept: (header: string) => boolean,
): string {
  if (!markdown.includes("|")) return markdown;
  const lines = markdown.split("\n");
  const converted: string[] = [];
  let index = 0;
  while (index < lines.length) {
    const header = cellsOf(lines[index]);
    const separator = header && cellsOf(lines[index + 1]);
    if (!header || separator?.length !== header.length || !separator.every(cell => /^:?-+:?$/.test(cell)) || !cellsOf(lines[index + 2])) {
      converted.push(lines[index++]);
      continue;
    }
    if (isKept(lines[index])) {
      while (cellsOf(lines[index])) converted.push(lines[index++]);
      continue;
    }
    // A pipe in the code of a cell is escaped too.
    const unescapeCode = (cell: string) => {
      for (const [, code] of cell.matchAll(CODE)) codes[Number(code)] = codes[Number(code)].replace(/\\\|/g, "|");
    };
    header.forEach(unescapeCode);
    const names = header.map(cell => columnName(cell, codes, withoutMarkup));
    const indent = /^ */.exec(lines[index])![0];
    index += 2;
    for (let cells = cellsOf(lines[index]); cells; cells = cellsOf(lines[++index])) {
      cells.forEach(unescapeCode);
      const shown = cells.flatMap((cell, column) => {
        if (!cell) return [];
        // Bold cannot nest. Other asterisks, as in a path pattern, are part of the value.
        if (column === 0) return [cell.includes("*") ? cell : "**" + cell + "**"];
        return [names[column] ? names[column] + CELL_END + ": " + cell : cell];
      });
      if (shown.length) converted.push(indent + "• " + shown.join(CELL_END + " · "));
    }
  }
  return converted.join("\n");
}
