// Everything the conversion does to the .pen JSON itself. No OpenPencil imports, so it is cheap to test.

export const KIT_AREA = "ui-kit";

/** Every layer under `nodes`, depth first, including by default the layers instance overrides bring in. */
export function* walk(nodes, { overrides = true } = {}) {
  for (const node of nodes ?? []) {
    yield node;
    yield* walk(node.children, { overrides });
    if (!overrides) continue;
    for (const override of Object.values(node.descendants ?? {})) yield* walk([override]);
  }
}

const label = (node) => `${node.id} (${node.name ?? node.type})`;

/** A component's name as OpenPencil makes a library key of it. Updates pair components by that key. */
const assetKey = ({ name, type }) =>
  (name ?? type).trim().toLowerCase().replace(/[^a-z0-9._:/-]+/g, "-").replace(/^[^a-z0-9]+|-+$/g, "").slice(0, 240) ||
  "component";

/** Splits the top-level items by area. Throws unless the map places every one of them. */
export function splitByArea(doc, map) {
  const problems = [];
  const seen = new Set();
  const areas = new Map(Object.keys(map.areas).map((area) => [area, []]));
  if (!areas.has(KIT_AREA)) problems.push(`the map has no "${KIT_AREA}" area`);
  for (const node of doc.children) {
    if (seen.has(node.id)) problems.push(`${label(node)} appears twice in the design file`);
    seen.add(node.id);
    const entry = Object.hasOwn(map.frames, node.id) ? map.frames[node.id] : undefined;
    if (!entry) problems.push(`${label(node)} is missing from the frame map`);
    else if (entry.action !== "move" && entry.action !== "archive")
      problems.push(`${label(node)} has action "${entry.action}"; use "move" or "archive"`);
    else if (entry.action === "move" && !areas.has(entry.area))
      problems.push(`${label(node)} has unknown area "${entry.area}"`);
    else if (entry.action === "move") areas.get(entry.area).push(node);
  }
  const kit = (areas.get(KIT_AREA) ?? []).filter((node) => node.reusable);
  const keys = new Map();
  for (const node of kit) {
    const key = assetKey(node);
    const same = keys.get(key);
    if (same) problems.push(`${label(node)} and ${label(same)} have the same name to a library, which ignores case and punctuation`);
    else keys.set(key, node);
  }
  const variantsOf = (node) => (node.type === "variants" ? (node.children ?? []).filter((child) => child.reusable) : []);
  const components = new Set(kit.flatMap((node) => [node, ...variantsOf(node)]));
  const kitIds = new Set([...components].map((node) => node.id));
  for (const nodes of areas.values()) {
    for (const node of nodes) {
      for (const layer of walk([node])) {
        if (layer.reusable && !components.has(layer))
          problems.push(`${label(layer)} is a component, so it belongs in "${KIT_AREA}", at the top level`);
        if (layer.ref && !kitIds.has(layer.ref))
          problems.push(`${label(layer)} in ${label(node)} uses component ${layer.ref}, which is not in the kit`);
      }
    }
  }
  if (problems.length > 0) throw new Error(`Frame map does not fit the design file:\n- ${problems.join("\n- ")}`);
  return {
    areas: new Map([...areas].filter(([, nodes]) => nodes.length > 0)),
    stale: Object.keys(map.frames).filter((id) => !seen.has(id)),
  };
}

/** Throws when a layer sets a theme axis other than Mode, since those axes are dropped. */
export function assertOnlyModeThemes(nodes) {
  const found = [];
  for (const top of nodes)
    for (const layer of walk([top]))
      for (const [axis, value] of Object.entries(layer.theme ?? {}))
        if (axis !== "Mode") found.push(`${label(layer)} in ${label(top)} sets ${axis}: ${value}`);
  if (found.length > 0) throw new Error(`These layers use a theme that would be dropped:\n- ${found.join("\n- ")}`);
}

/** A variable's raw value in a full theme: the last entry whose axes all match, as Pencil resolves it. */
export function resolveVariable(definition, theme) {
  if (!Array.isArray(definition.value)) return definition.value;
  let found;
  for (const entry of definition.value)
    if (Object.entries(entry.theme ?? {}).every(([axis, value]) => theme[axis] === value)) found = entry.value;
  return found;
}

/** Each axis at its first value, which is what a layer that sets no theme gets. */
export const defaultTheme = (doc) =>
  Object.fromEntries(Object.entries(doc.themes ?? {}).map(([axis, values]) => [axis, values[0]]));

/** The variables with Mode as their only axis, resolved under the default of every other axis. */
export function modeOnlyVariables(doc) {
  const modes = doc.themes?.Mode;
  if (!modes || modes.join() !== "Light,Dark") throw new Error(`Expected Mode to be Light, Dark; got ${modes}`);
  const base = defaultTheme(doc);
  return Object.fromEntries(
    Object.entries(doc.variables ?? {}).map(([name, definition]) => {
      const [light, dark] = modes.map((Mode) => resolveVariable(definition, { ...base, Mode }));
      if (light === undefined || dark === undefined) throw new Error(`Variable ${name} has no value in Light or Dark`);
      return [name, { type: definition.type, value: [{ value: light }, { value: dark, theme: { Mode: "Dark" } }] }];
    }),
  );
}

const NOTE_TEXT_SUFFIX = "-note-text";

/** A Pencil note as a frame holding its text, because OpenPencil drops what a note says. */
function noteFrame(note) {
  if (typeof note.content !== "string") throw new Error(`Note ${label(note)} has no plain text`);
  return {
    type: "frame",
    id: note.id,
    name: note.name ?? "Note",
    x: note.x,
    y: note.y,
    ...(note.enabled === undefined ? {} : { enabled: note.enabled }),
    width: note.width || 560,
    layout: "vertical",
    padding: 16,
    cornerRadius: 8,
    fill: "#FFF9DB",
    stroke: "#E6D98A",
    strokeWidth: 1,
    children: [
      {
        type: "text",
        id: `${note.id}${NOTE_TEXT_SUFFIX}`,
        name: "Note text",
        width: "fill_container",
        textGrowth: "fixed-width",
        fontFamily: "Inter",
        fontSize: 14,
        lineHeight: 1.5,
        fill: "#3D3A2A",
        content: note.content,
      },
    ],
  };
}

/** The layers with every note turned into a frame, and what each note said. */
export function convertNotes(nodes) {
  const notes = [];
  const convert = (node) => {
    if (node.type === "note") {
      notes.push({ id: node.id, name: node.name ?? "Note", text: node.content });
      return noteFrame(node);
    }
    return node.children ? { ...node, children: node.children.map(convert) } : node;
  };
  const converted = nodes.map(convert);
  const left = [...walk(converted)].find((node) => node.type === "note");
  if (left) throw new Error(`Note ${label(left)} is inside an instance, where its text would be lost`);
  return { nodes: converted, notes };
}

/** Throws unless every note's text is among `texts` (note ID to text) unchanged. */
export function assertNotesKept(notes, texts) {
  const lost = notes.filter((note) => texts.get(note.id) !== note.text);
  if (lost.length > 0) throw new Error(`Note text was lost or changed:\n- ${lost.map(label).join("\n- ")}`);
}

const hugs = (size) => size === undefined || /^(fit|hug)_content/.test(size);
const fills = (size) => typeof size === "string" && size.startsWith("fill_container");
/** A frame is laid out in a row unless it says otherwise; any other layer places its children itself. */
const flowOf = (node) => (node.type === "frame" || node.type === "variants" ? (node.layout ?? "horizontal") : "none");

/**
 * The layers with two layout rules rewritten, because OpenPencil reads them differently from what they say:
 * - A layer that fills its parent along the axis the parent takes from its children has nothing to fill.
 *   OpenPencil gives it 100 px; here it takes the size of its own content.
 * - A row that spreads its children loses its gap. Where one child fills the row there is no room left to
 *   spread, so packing from the start lays the row out the same and keeps the gap.
 */
export function repairLayout(nodes) {
  const repair = (node) => {
    if (!node.children) return node;
    const flow = flowOf(node);
    const main = flow === "vertical" ? "height" : "width";
    const hug = hugs(node[main]);
    const fillsMain = (child) => flow !== "none" && child.layoutPosition !== "absolute" && fills(child[main]);
    const children = node.children.map((child) =>
      repair(hug && fillsMain(child) && child.type !== "text" ? { ...child, [main]: "fit_content" } : child),
    );
    // A hidden layer takes no room, so it leaves the row its room to spread.
    const shown = node.children.filter((child) => child.enabled !== false);
    const packed = !hug && node.justifyContent === "space_between" && node.gap && shown.some(fillsMain);
    return { ...node, ...(packed ? { justifyContent: "start" } : {}), children };
  };
  return nodes.map(repair);
}

/** One area as a complete .pen document. Areas carry the kit's components so their instances resolve. */
export function areaDocument(doc, nodes, kitNodes = []) {
  return {
    version: doc.version,
    themes: { Mode: ["Light", "Dark"] },
    variables: modeOnlyVariables(doc),
    children: [...kitNodes, ...nodes],
  };
}

/** The address of every image paint, wherever a layer or an instance override holds it. */
export function imageUrls(value) {
  if (value === null || typeof value !== "object") return [];
  const own = value.type === "image" && typeof value.url === "string" ? [value.url] : [];
  return [...own, ...Object.values(value).flatMap(imageUrls)];
}

export const unnamedIcons = (nodes) => [...walk(nodes)].filter((n) => n.type === "icon" && !n.icon).map((n) => n.id);
