// Draft frames for task 1cb14a9f: permission help texts that say when the owner's own design access limits an agent.
// Run through build.mjs, which prepends `const KEY = "<frame key>"`.
// Screens drawn as built on demark/main 2c5b454f9: AgentPermissionPicker.tsx, AgentFormFields.tsx, AgentCreateForm.tsx,
// settings/page.tsx (Create and Edit modals), onboarding/components/CreateAgentStep.tsx. Only the texts marked NEW are new.

// ---------- UI Kit colour variables (same names and values as the kit's "Mode" collection)
const mode = defineVars("Mode", {
  "chorus-surface": "#F8F6F3", "chorus-surface-muted": "#F7F5F1", "chorus-foreground": "#2C2C2C",
  "chorus-muted-foreground": "#6B6B6B", "chorus-border": "#E5E2DC", "chorus-primary": "#C67A52",
  "chorus-primary-foreground": "#FFFFFF", "chorus-destructive": "#DC2626"
}, { mode: "Light" })
const darkMode = defineMode(mode, "Dark", {
  "chorus-surface": "#211E1B", "chorus-surface-muted": "#26221F", "chorus-foreground": "#F2EDE7",
  "chorus-muted-foreground": "#B7ADA3", "chorus-border": "#49413A", "chorus-primary": "#C47447",
  "chorus-destructive": "#CF3B31"
})
const V = { fg: mode["chorus-foreground"], mut: mode["chorus-muted-foreground"], pri: mode["chorus-primary"], priFg: mode["chorus-primary-foreground"] }

// ---------- colours the kit has no variable for (hex mirrors of the app's globals.css)
const pal = (dark) => dark ? {
  dark: true, card: "#292623", bg: "#211E1C", border: "#443F3B", muted: "#37322F", mutedHalf: "#302C29", accent: "#3F3A37", inputBg: "#312D2A",
  overlay: "#191715", faint: "#8F877F", shadow: "0 4 6 #00000059", dlgShadow: "0 20 25 #00000066", capBg: "#1A1816", noteBg: "#26221F"
} : {
  dark: false, card: "#FFFFFF", bg: "#FAF8F4", border: "#E5E0D8", muted: "#F5F2EC", mutedHalf: "#FAF9F6", accent: "#F5F2EC", inputBg: "#FFFFFF",
  overlay: "#BCBAB7", faint: "#9A9A9A", shadow: "0 4 6 #0000001A", dlgShadow: "0 20 25 #0000001F", capBg: "#EFECE6", noteBg: "#F7F5F1"
}

const SANS = "IBM Plex Sans"
const T = (text, o = {}) => <Text name={o.name} w={o.w} color={o.color ?? V.fg} size={o.size ?? 12} font={SANS} weight={o.weight ?? 400} lineHeight={o.lh ?? "150%"} textAlign={o.align ?? "left"}>{text}</Text>
const I = (name, color, size = 14) => <Icon name={`lucide:${name}`} size={size} color={color} />
const Col = (name, gap, children, o = {}) => <Frame name={name} flex="col" w={o.w ?? "fill"} gap={gap}>{children}</Frame>

// ---------- the texts
const RULE = "An agent never has more design access than its owner."
const TEXT = {
  admin: "Full access across all resources, including approve / verify / reopen. Recommended for administrative agents.",
  pm: "Plan and drive work: manage ideas, proposals, documents, tasks, and projects. No approval or verification authority.",
  dev: "Execute work: read ideas, proposals, documents, projects, and designs; create and update tasks. Cannot approve or verify.",
  designer: "Read ideas, proposals and projects, edit documents and designs, and work on tasks.",
  custom: "Pick individual permissions. Admin-column actions (approve / verify / close) are only reachable in Custom mode.",
  // NEW
  adminView: "Full access to ideas, proposals, documents, tasks and projects, including approve / verify / reopen. It can only view designs, because you can only view them.",
  adminEdit: "Full access to ideas, proposals, documents, tasks and projects, including approve / verify / reopen. It can view and edit designs. It gets no admin access to them, because you have none.",
  designerView: "Read ideas, proposals and projects, edit documents, and work on tasks. It can only view designs, because you can only view them.",
  noteView: `Design Write and Admin are off because you can only view designs. ${RULE}`,
  noteEdit: `Design Admin is off because you have no admin access to designs. ${RULE}`
}
// owner: "admin" (Workspace Admin), "designer" (Designer), "member" (Member, or any person who can only view designs)
const menuItems = (owner) => [
  ["Admin", owner === "member" ? TEXT.adminView : owner === "designer" ? TEXT.adminEdit : TEXT.admin, owner !== "admin"],
  ["PM", TEXT.pm], ["Developer", TEXT.dev],
  ["Designer", owner === "member" ? TEXT.designerView : TEXT.designer, owner === "member"],
  ["Custom", TEXT.custom]
]
const noteFor = (owner) => owner === "member" ? TEXT.noteView : owner === "designer" ? TEXT.noteEdit : null
// 1 ticked, 0 unticked, "x" unticked and disabled (above the owner's own access)
const limit = (owner, row) => owner === "member" ? [row[0], "x", "x"] : owner === "designer" ? [row[0], row[1], "x"] : row
const MATRIX = {
  Admin: (o) => [["Idea", [1, 1, 1]], ["Proposal", [1, 1, 1]], ["Document", [1, 1, 1]], ["Task", [1, 1, 1]], ["Project", [1, 1, 1]], ["Design", limit(o, [1, 1, 1])]],
  Designer: (o) => [["Idea", [1, 0, 0]], ["Proposal", [1, 0, 0]], ["Document", [1, 1, 0]], ["Task", [1, 1, 0]], ["Project", [1, 0, 0]], ["Design", limit(o, [1, 1, 0])]]
}

// ---------- controls (shadcn/ui as built)
const Check = (c, v) => v === 1
  ? <Frame name="Checkbox — checked" flex="row" w={16} h={16} justify="center" items="center" bg={V.pri} rounded={4}>{I("check", V.priFg, 12)}</Frame>
  : <Frame name={v === "x" ? "Checkbox — unchecked, disabled (opacity 50%)" : "Checkbox — unchecked"} w={16} h={16} bg={c.dark ? c.inputBg : undefined} stroke={c.border} rounded={4} opacity={v === "x" ? 0.5 : 1} />
const Matrix = (c, rows, W) => {
  const u = (W - 2 - 32 - 24) / 4.5, first = Math.floor(u * 1.5), cell = Math.floor(u)
  const Row = (name, children, o = {}) => <Frame name={name} flex="row" w="fill" gap={8} items="center" py={8} px={16} bg={o.bg} stroke={o.top ? c.border : undefined} strokeWeights={{ top: 1, right: 0, bottom: 0, left: 0 }}>{children}</Frame>
  return <Frame name="Permission table (rounded-md border)" flex="col" w="fill" bg={c.card} stroke={c.border} rounded={6} overflow="hidden">
    {Row("Header row (bg-muted/50)", [
      <Frame name="Resource" flex="row" w={first}>{T("Resource", { color: V.mut, weight: 500 })}</Frame>,
      ...["Read", "Write", "Admin"].map((a) => <Frame name={a} flex="row" w={cell} justify="center">{T(a, { color: V.mut, weight: 500 })}</Frame>)
    ], { bg: c.mutedHalf })}
    {rows.map(([label, cells]) => Row(`Row — ${label}`, [
      <Frame name="Resource" flex="row" w={first}>{T(label, { size: 14, weight: 500, lh: "143%" })}</Frame>,
      ...cells.map((v) => <Frame name="Cell" flex="row" w={cell} justify="center" items="center">{Check(c, v)}</Frame>)
    ], { top: true }))}
  </Frame>
}
const Note = (c, text) => <Frame name="NEW — note under the table (text-xs text-muted-foreground)" flex="row" w="fill" gap={6} items="start">
  <Frame name="Icon" flex="row" pt={2}>{I("info", V.mut, 14)}</Frame>
  <Frame name="Text" flex="col" grow={1}>{T(text, { color: V.mut, w: "fill" })}</Frame>
</Frame>
const Trigger = (c, label) => <Frame name={`SelectTrigger — ${label}`} flex="row" w="fill" h={36} gap={8} items="center" px={12} bg={c.dark ? c.inputBg : undefined} stroke={c.border} rounded={6}>
  <Frame name="Value" flex="col" grow={1}>{T(label, { size: 14, lh: "143%" })}</Frame>
  <Frame name="Chevron" flex="row" opacity={0.5}>{I("chevron-down", V.fg, 16)}</Frame>
</Frame>
const Menu = (c, items, selected, o = {}) => <Frame name="SelectContent — role menu, open" flex="col" w={o.w ?? "fill"} p={4} bg={c.card} stroke={c.border} rounded={6} shadow={c.shadow} position={o.abs ? "absolute" : undefined} x={o.x} y={o.y}>
  {items.map(([label, help, isNew]) => <Frame name={`SelectItem — ${label}${isNew ? " (NEW text)" : ""}`} flex="row" w="fill" gap={8} items="center" py={8} pl={8} pr={8} bg={label === selected ? c.accent : undefined} rounded={4}>
    <Frame name="Text" flex="col" grow={1} gap={2}>
      {T(label, { size: 14, weight: 600, lh: "143%" })}
      {T(help, { color: V.mut, w: "fill", lh: "133%" })}
    </Frame>
    <Frame name="Indicator" flex="row" w={16} h={16} justify="center" items="center">{label === selected ? I("check", V.mut, 16) : null}</Frame>
  </Frame>)}
</Frame>
const Label = (text, o = {}) => T(text, { size: o.size ?? 14, weight: 500, lh: "100%", name: `Label — ${text}` })
const Input = (c, value, placeholder) => <Frame name="Input" flex="row" w="fill" h={36} items="center" px={12} bg={c.dark ? c.inputBg : undefined} stroke={c.border} rounded={6}>{T(value || placeholder, { size: 14, lh: "143%", color: value ? V.fg : V.mut })}</Frame>
const Textarea = (c, value, placeholder) => <Frame name="Textarea (rows 4)" flex="col" w="fill" minH={96} py={8} px={12} bg={c.dark ? c.inputBg : undefined} stroke={c.border} rounded={6}>{T(value || placeholder, { size: 14, lh: "143%", color: value ? V.fg : V.mut, w: "fill" })}</Frame>
const Btn = (c, label, o = {}) => <Frame name={`Button ${o.variant ?? "default"} — ${label}${o.disabled ? " (disabled)" : ""}`} flex="row" w={o.w} h={o.h ?? 36} justify="center" items="center" px={o.px ?? 16} bg={o.variant === "outline" ? (c.dark ? c.inputBg : c.bg) : V.pri} stroke={o.variant === "outline" ? c.border : undefined} rounded={6} opacity={o.disabled ? 0.5 : 1}>
  {T(label, { size: 14, weight: 500, lh: "143%", color: o.variant === "outline" ? V.fg : V.priFg })}
</Frame>

// ---------- the permission picker and the form around it
// o: { owner, preset, W (inner width), open (menu open), name, persona, onboarding }
const Picker = (c, o) => {
  const note = noteFor(o.owner)
  // the open menu lies over the trigger (Radix item-aligned), so it is drawn last, on top
  const menuY = 13 + 12 + 4 + 18 + 16 + 14 + 8 - 5
  return <Frame name="AgentPermissionPicker" flex="col" w="fill" gap={16}>
    <Frame name="Heading" flex="col" w="fill" gap={4}>
      {Label("Permissions", { size: 13 })}
      {T("Start from a preset, or customize the permission matrix directly.", { color: V.mut, w: "fill" })}
    </Frame>
    <Frame name="Field — Preset" flex="col" w="fill" gap={8}>
      {Label("Preset")}
      {Trigger(c, o.preset)}
    </Frame>
    <Frame name="Table and note" flex="col" w="fill" gap={8}>
      {Matrix(c, MATRIX[o.preset](o.owner), o.W)}
      {note ? Note(c, note) : null}
    </Frame>
    {o.open ? Menu(c, menuItems(o.owner), o.preset, { abs: true, x: 0, y: menuY, w: o.W }) : null}
  </Frame>
}
const Avatar = (c, name) => <Frame name="Avatar preview" flex="col" w="fill" gap={8} items="center">
  {name
    ? <Frame name="AgentAvatar (generated from the name; stand-in)" flex="row" w={56} h={56} justify="center" items="center" bg={c.dark ? "#3A2A1E" : "#F3E2D6"} rounded={16}>{I("bot", V.pri, 28)}</Frame>
    : <Frame name="Bot tile (no name yet)" flex="row" w={56} h={56} justify="center" items="center" bg={c.muted} rounded={16}>{I("bot", V.mut, 28)}</Frame>}
  {T("Avatar preview", { color: V.mut })}
</Frame>
const Fields = (c, o) => <Frame name="AgentFormFields (space-y-5)" flex="col" w="fill" gap={20}>
  {Avatar(c, o.name)}
  <Frame name="Field — Name" flex="col" w="fill" gap={8}>{Label("Name", { size: 13 })}{Input(c, o.name, "My Agent Key")}</Frame>
  {Picker(c, o)}
  <Frame name="Field — Agent Persona" flex="col" w="fill" gap={8}>
    {Label("Agent Persona", { size: 13 })}
    {Textarea(c, o.persona, "Describe how this agent should behave. For example: 'You are a helpful assistant that focuses on clarity and simplicity...'")}
    {T("The persona is injected into the agent's context on every check-in.", { color: V.mut, w: "fill" })}
  </Frame>
</Frame>

// ---------- frames
const top = (name, dark, w, o = {}) => ({ name, mode: dark ? darkMode : undefined, w, flex: "col", overflow: "hidden", ...o })
const Caption = (c, text) => <Frame name="Caption (not part of the screen)" flex="row" w="fill" py={10} px={24} bg={c.capBg}>{T(text, { color: V.mut, w: "fill" })}</Frame>
// Settings modals: fixed overlay bg-black/25, content max-w-2xl (Create) or max-w-[520px] (Edit), rounded-2xl, shadow-xl
const Modal = (name, dark, o) => { const c = pal(dark); const dw = o.dw ?? 672, W = dw - 48; return <Frame {...top(name, dark, o.fw ?? dw + 208)} bg={c.overlay}>
  {Caption(c, o.caption)}
  <Frame name="Overlay (bg-black/25)" flex="col" w="fill" items="center" py={o.fw ? 0 : 40}>
    <Frame name={`Modal — ${o.title}`} flex="col" w={dw} bg={c.card} rounded={o.fw ? 0 : 16} shadow={c.dlgShadow} overflow="hidden">
      <Frame name="Header (px-6 py-5, border-b)" flex="row" w="fill" items="center" py={20} px={24} stroke={c.border} strokeWeights={{ top: 0, right: 0, bottom: 1, left: 0 }}>
        <Frame name="Title" flex="col" grow={1}>{T(o.title, { size: 18, weight: 600, lh: "156%" })}</Frame>
        <Frame name="Button ghost icon — Close" flex="row" w={32} h={32} justify="center" items="center" rounded={6}>{I("x", V.fg, 16)}</Frame>
      </Frame>
      <Frame name="Body (p-6)" flex="col" w="fill" p={24}>{Fields(c, { ...o, W })}</Frame>
      <Frame name="Footer (px-6 py-4, border-t)" flex="row" w="fill" gap={12} justify="end" py={16} px={24} stroke={c.border} strokeWeights={{ top: 1, right: 0, bottom: 0, left: 0 }}>
        {Btn(c, "Cancel", { variant: "outline" })}
        {Btn(c, o.submit, { disabled: o.submitDisabled })}
      </Frame>
    </Frame>
  </Frame>
</Frame> }
// Onboarding step: page bg-background, Card max-w-2xl with a centred header, the embedded form and a full-width button
const Onboarding = (name, dark, o) => { const c = pal(dark); const W = 672 - 48; return <Frame {...top(name, dark, 880)} bg={c.bg}>
  {Caption(c, o.caption)}
  <Frame name="Page (bg-background)" flex="col" w="fill" items="center" py={40}>
    <Frame name="Card — Create Your AI Agent" flex="col" w={672} gap={24} py={24} bg={c.card} stroke={c.border} rounded={12} shadow={c.dark ? "0 1 2 #00000040" : "0 1 2 #0000000D"}>
      <Frame name="CardHeader (text-center)" flex="col" w="fill" gap={6} items="center" px={24}>
        {T("Create Your AI Agent", { size: 16, weight: 600, lh: "100%" })}
        {T("Set up an AI agent with the permissions and persona that match your workflow. This will generate an API key for the agent.", { size: 14, lh: "143%", color: V.mut, w: "fill", align: "center" })}
      </Frame>
      <Frame name="CardContent" flex="col" w="fill" gap={20} px={24}>
        {Fields(c, { ...o, W })}
        <Frame name="Footer (pt-2)" flex="col" w="fill" pt={8}>{Btn(c, "Create agent", { w: "fill", h: 40, disabled: !o.name })}</Frame>
      </Frame>
    </Frame>
  </Frame>
</Frame> }
// Role menu and table side by side for each owner role
const States = (name, dark) => { const c = pal(dark); const W = 520
  const col = (owner, title, sub) => <Frame name={`Owner — ${title}`} flex="col" w={W} gap={16}>
    <Frame name="Heading (not part of the screen)" flex="col" w="fill" gap={2}>
      {T(title, { size: 14, weight: 600, lh: "143%" })}
      {T(sub, { color: V.mut, w: "fill" })}
    </Frame>
    {Menu(c, menuItems(owner), "Admin")}
    <Frame name="Table and note" flex="col" w="fill" gap={8}>
      {Matrix(c, MATRIX.Admin(owner), W)}
      {noteFor(owner) ? Note(c, noteFor(owner)) : null}
    </Frame>
  </Frame>
  return <Frame {...top(name, dark, 3 * W + 2 * 40 + 64)} bg={c.card}>
    {Caption(c, "The role menu (open) and the table for the Admin role, as each kind of owner sees them. The owner is the person who creates or edits the agent.")}
    <Frame name="Columns" flex="row" w="fill" gap={40} p={32} items="start">
      {col("admin", "You are a Workspace Admin", "Nothing changes: no text is replaced and no note is shown.")}
      {col("designer", "You are a Designer", "New: the Admin description, and the note under the table.")}
      {col("member", "You are a Member (you can only view designs)", "New: the Admin and Designer descriptions, and the note under the table.")}
    </Frame>
  </Frame> }
// Phone width: the Create modal is full width below 672px
const Phone = (name, dark) => { const c = pal(dark); const W = 390 - 48
  const pane = (title, body) => <Frame name={`Phone — ${title}`} flex="col" w={390} bg={c.card} stroke={c.border}>
    <Frame name="Heading (not part of the screen)" flex="row" w="fill" py={8} px={24} bg={c.capBg}>{T(title, { color: V.mut, w: "fill" })}</Frame>
    <Frame name="Body (p-6)" flex="col" w="fill" p={24}>{body}</Frame>
  </Frame>
  return <Frame {...top(name, dark, 390 * 2 + 24 + 48)} bg={c.overlay}>
    {Caption(c, "Create API Key at 390px, permission part only. You are a Member.")}
    <Frame name="Panes" flex="row" w="fill" gap={24} p={24} items="start">
      {pane("Role menu open", <Frame name="Field — Preset" flex="col" w="fill" gap={8}>{Label("Preset")}{Menu(c, menuItems("member"), "Admin")}</Frame>)}
      {pane("Table and note", Picker(c, { owner: "member", preset: "Admin", W }))}
    </Frame>
  </Frame> }
// The list of texts, for the builder
const NoteFrame = (name) => { const c = pal(false)
  const line = (label, text, isNew) => <Frame name={`Text — ${label}`} flex="row" w="fill" gap={12} items="start">
    <Frame name="Label" flex="col" w={190}>{T(label, { weight: 600, w: "fill" })}{isNew ? T("NEW", { size: 11, weight: 600, color: V.pri }) : T("unchanged", { size: 11, color: V.mut })}</Frame>
    <Frame name="Text" flex="col" grow={1}>{T(text, { w: "fill" })}</Frame>
  </Frame>
  const head = (t) => T(t, { size: 14, weight: 600, lh: "143%", w: "fill" })
  return <Frame {...top(name, false, 860)} gap={16} p={28} bg={c.noteBg} stroke={c.border}>
    {T("NOTE Permission help texts: say when your own design access limits the agent (task 1cb14a9f)", { size: 16, weight: 600, lh: "140%", w: "fill" })}
    {T("Where: the permission part of Settings → Create API Key, Settings → Edit Agent and the onboarding step \"Create Your AI Agent\" (one component, AgentPermissionPicker). \"You\" is right in all three, because a person only creates and edits their own agents. Drawn as built on demark/main 2c5b454f9; the official frames GzE00, g9xEOQ and SEU2G are older than the built form.", { color: V.mut, w: "fill" })}
    {head("1. Role menu: the description follows what the agent will really get")}
    {line("Admin — Workspace Admin", TEXT.admin)}
    {line("Admin — Designer", TEXT.adminEdit, true)}
    {line("Admin — Member", TEXT.adminView, true)}
    {line("Designer — Workspace Admin or Designer", TEXT.designer)}
    {line("Designer — Member", TEXT.designerView, true)}
    {line("PM, Developer, Custom", "Unchanged for everyone. PM and Developer only view designs, and every owner can do that.")}
    {head("2. Note under the table: why the Design boxes are disabled")}
    {line("Workspace Admin", "No note. No Design box is disabled.")}
    {line("Designer", TEXT.noteEdit, true)}
    {line("Member", TEXT.noteView, true)}
    {T("The note shows for every role in the menu, also Custom, PM and Developer, because the boxes are disabled for every role. It is muted small text with an info icon, 8px under the table. \"Member\" here means anyone who can only view designs.", { color: V.mut, w: "fill" })}
    {head("Not drawn")}
    {T("Chinese, Japanese and Korean texts (the builder translates the approved English). Edit Agent and onboarding at phone width, and the Designer owner inside the full dialogs: same component as the frames shown. The read-only picker. Tooltips or focus states: none are added.", { color: V.mut, w: "fill" })}
  </Frame> }

const CAP = {
  create: "Settings → Create API Key, as it opens. You are a Member, so you can only view designs. New: the line under the table.",
  menu: "The same dialog with the role menu open. New: the Admin and Designer descriptions. PM, Developer and Custom are unchanged.",
  edit: "Settings → Edit Agent (520px). You are a Member; the agent has the Designer role. New: the line under the table.",
  onb: "Onboarding → Create Your AI Agent, as it opens. You are a Member. New: the line under the table."
}
const PERSONA = "You are a designer. You draw screens in OpenPencil and keep them in step with the built app."
const FRAMES = {
  note: () => NoteFrame("NOTE Permission help texts: owner's design access (task 1cb14a9f)"),
  "states-light": () => States("Permissions — role menu and Design row by owner role — Light", false),
  "states-dark": () => States("Permissions — role menu and Design row by owner role — Dark", true),
  "create-light": () => Modal("Settings - Create API Key (owner can only view designs) — Light", false, { title: "Create API Key", submit: "Create API Key", submitDisabled: true, owner: "member", preset: "Admin", caption: CAP.create }),
  "create-dark": () => Modal("Settings - Create API Key (owner can only view designs) — Dark", true, { title: "Create API Key", submit: "Create API Key", submitDisabled: true, owner: "member", preset: "Admin", caption: CAP.create }),
  "menu-light": () => Modal("Settings - Create API Key, role menu open (owner can only view designs) — Light", false, { title: "Create API Key", submit: "Create API Key", submitDisabled: true, owner: "member", preset: "Admin", open: true, caption: CAP.menu }),
  "menu-dark": () => Modal("Settings - Create API Key, role menu open (owner can only view designs) — Dark", true, { title: "Create API Key", submit: "Create API Key", submitDisabled: true, owner: "member", preset: "Admin", open: true, caption: CAP.menu }),
  "edit-light": () => Modal("Settings - Edit Agent, Designer role (owner can only view designs) — Light", false, { title: "Edit Agent", submit: "Save Changes", dw: 520, owner: "member", preset: "Designer", name: "Pixel", persona: PERSONA, caption: CAP.edit }),
  "edit-dark": () => Modal("Settings - Edit Agent, Designer role (owner can only view designs) — Dark", true, { title: "Edit Agent", submit: "Save Changes", dw: 520, owner: "member", preset: "Designer", name: "Pixel", persona: PERSONA, caption: CAP.edit }),
  "onb-light": () => Onboarding("Onboarding - Create Your AI Agent (owner can only view designs) — Light", false, { owner: "member", preset: "Admin", caption: CAP.onb }),
  "onb-dark": () => Onboarding("Onboarding - Create Your AI Agent (owner can only view designs) — Dark", true, { owner: "member", preset: "Admin", caption: CAP.onb }),
  "phone-light": () => Phone("Permissions at 390px (owner can only view designs) — Light", false),
  "phone-dark": () => Phone("Permissions at 390px (owner can only view designs) — Dark", true)
}
return FRAMES[KEY]()
