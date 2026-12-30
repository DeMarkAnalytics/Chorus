#!/usr/bin/env node
// OpenPencil end-to-end check. See README.md. Usage: run.mjs up | check | down
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as sleep } from "node:timers/promises";
import { openTab, privateDir } from "../../../cli/design-tab/browser.mjs";
import { openPencil } from "../../../cli/design-tab/openpencil.mjs";
import sharp from "sharp";
import { accounts, caFile, compose, http, ok, readState, remove, signIn, start, until, workDir } from "./stack.mjs";

const cli = fileURLToPath(new URL("../../../chorus.mjs", import.meta.url));
const icon = readFileSync(new URL("../../../public/brand/search-result-96.png", import.meta.url)).toString("base64");
const out = resolve(process.env.E2E_OUT ?? "openpencil-e2e-results");
const BLUE = "#2563EB", GREEN = "#16A34A", ORANGE = "#EA580C";

const files = ["1-both-accounts-editing.png", "2-frame-picker.png", "3-live-preview-before.png", "4-live-preview-after-edit.png",
  "5-last-edit-and-pin.png", "6-pinned-on-submit.png", "7-unsaved-edit-and-pin.png", "8-server-stopped.png",
  "approved-frame.jsx", "approved-tokens.json", "results.json"];

const checks = [];
const began = Date.now();
function check(label, condition, detail = "") {
  checks.push({ label, passed: !!condition, detail, seconds: Math.round((Date.now() - began) / 1000) });
  console.log(`${condition ? "PASS" : "FAIL"} ${label}${detail ? `: ${detail}` : ""}`);
  return condition;
}

// Every response an agent receives from Chorus, for the secret scan at the end.
const agentResponses = [];

async function rpc(url, token, method, params) {
  const response = await http(url, {
    method: "POST", body: { jsonrpc: "2.0", id: 1, method, params },
    headers: { Authorization: `Bearer ${token}`, Accept: "application/json, text/event-stream" },
  });
  const text = response.bytes.toString("utf8");
  const data = text.match(/^data: (.*)$/m)?.[1] ?? text;
  return { ...response, text, message: data ? JSON.parse(data) : null };
}

function chorusAgent({ chorus }, agent) {
  const headers = { Authorization: `Bearer ${agent.key}` };
  const record = (call, text) => agentResponses.push({ agent: agent.name, call, text });
  return {
    async mcp(name, args = {}) {
      const { text, message } = await rpc(chorus + "/api/mcp", agent.key, "tools/call", { name, arguments: args });
      record(`mcp ${name}`, text);
      const body = message.result?.content?.[0]?.text ?? message.error?.message ?? "";
      let value;
      try { value = JSON.parse(body); } catch { value = body; }
      return { failed: !!message.error || !!message.result?.isError, value };
    },
    async must(name, args) {
      const { failed, value } = await this.mcp(name, args);
      assert(!failed, `${name} failed: ${JSON.stringify(value)}`);
      return value;
    },
    async tools() {
      const { text, message } = await rpc(chorus + "/api/mcp", agent.key, "tools/list", {});
      record("mcp tools/list", text);
      return message.result.tools.map(tool => tool.name);
    },
    async rest(method, path, body) {
      const response = await http(chorus + path, { method, body, headers });
      record(`${method} ${path}`, response.bytes.toString("latin1"));
      return response;
    },
  };
}

// OpenPencil answers a failed tool with HTTP 200 and isError.
function canvas({ cloud }, account, documentId) {
  return async (name, args = {}) => {
    const { message } = await rpc(cloud + "/mcp", account.token, "tools/call", { name, arguments: { document_id: documentId, ...args } });
    const result = message.result;
    assert(result && !result.isError, `OpenPencil ${name} failed: ${JSON.stringify(result ?? message.error).slice(0, 300)}`);
    const image = result.content.find(item => item.type === "image");
    if (image) return Buffer.from(image.data, "base64");
    return result.structuredContent ?? JSON.parse(result.content[0].text);
  };
}

function designTab(...args) {
  const began = Date.now();
  return new Promise(done => {
    const child = spawn(process.execPath, [cli, "design-tab", ...args], { stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    child.stdout.on("data", chunk => { output += chunk; });
    child.stderr.on("data", chunk => { output += chunk; });
    child.on("close", code => done({ code, output: output.trim(), began, detail: `${output.trim()} ${((Date.now() - began) / 1000).toFixed(1)} s` }));
  });
}

// The person's Chrome trusts the private authority through a disposable profile.
async function personBrowser(state, url, cookie) {
  const { person } = state.cloudUsers;
  let page;
  const tab = await openTab({
    url, runtime: privateDir(join(workDir, "chrome")), caFile, email: person.email, passwordFile: person.passwordFile,
  }, async (opened, options) => {
    page = opened;
    await page.setViewportSize({ width: 1440, height: 900 });
    // OpenPencil lets the tab with the lowest random room ID save for everyone. Make it this one,
    // so the agent's save always has to wait for someone else's tab.
    await page.addInitScript(() => {
      const random = crypto.getRandomValues.bind(crypto);
      crypto.getRandomValues = array => {
        random(array);
        if (array instanceof Uint32Array && array.length === 1) array[0] >>>= 12;
        return array;
      };
    });
    return openPencil(page, options);
  }, () => {});
  const context = page.context();
  context.setDefaultTimeout(15_000);
  const [name, value] = cookie.split(";").find(part => part.includes("user_session=")).trim().split("=");
  await context.addCookies([{ name, value, url: state.chorus }]);
  return { page, context, close: tab.close };
}

const rgb = hex => [1, 3, 5].map(at => parseInt(hex.slice(at, at + 2), 16));

// The card's colour, from a point in its top padding.
async function shade(png) {
  const { data, info } = await sharp(png).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const at = (Math.floor(info.height * 0.03) * info.width + Math.floor(info.width / 2)) * 3;
  return "#" + data.subarray(at, at + 3).toString("hex").toUpperCase();
}

// Whether a screenshot has a visible area of one colour.
async function shows(png, hex) {
  const data = await sharp(png).removeAlpha().raw().toBuffer(), wanted = rgb(hex);
  let count = 0;
  for (let i = 0; i < data.length; i += 3) {
    if (wanted.reduce((sum, part, at) => sum + Math.abs(data[i + at] - part), 0) < 12) count++;
  }
  return count > 50;
}

async function sideBySide(context, file, images) {
  const page = await context.newPage();
  const cells = images.map(([label, png]) =>
    `<figure><figcaption>${label}</figcaption><img src="data:image/png;base64,${png.toString("base64")}"></figure>`);
  await page.setContent(`<style>body{display:flex;gap:24px;margin:24px;font:16px sans-serif;background:#e5e7eb}
    figure{margin:0}figcaption{margin-bottom:8px;max-width:360px}img{width:360px}</style>${cells.join("")}`);
  await page.setViewportSize({ width: images.length * 384 + 24, height: 420 });
  await page.screenshot({ path: join(out, file) });
  await page.close();
}

async function runChecks(state) {
  const { cloud, chorus, cloudUsers, chorusUsers } = state;
  const cookie = await signIn(chorus, chorusUsers.person.login);
  const designer = chorusAgent(state, chorusUsers.designer);
  const planner = chorusAgent(state, chorusUsers.planner);
  const builder = chorusAgent(state, chorusUsers.builder);
  const asPerson = (method, path, body) =>
    http(chorus + path, { method, body, headers: { Cookie: cookie } });
  const tokenPath = "/api/design/credentials/openpencil";
  const tokenBody = account => ({ token: account.token, scope: "write", expectedBaseUrl: cloud });
  const setPermissions = permissions => asPerson("PATCH", `/api/agents/${chorusUsers.designer.uuid}`, { permissions });
  const effective = async () => (await asPerson("GET", `/api/agents/${chorusUsers.designer.uuid}`)).json.data.effectivePermissions
    .filter(permission => permission.startsWith("design:")).sort().join(" ");

  const proposal = async title => {
    const source = await planner.must("chorus_pm_create_document", {
      projectUuid: chorusUsers.project, type: "prd", title: `Source for ${title}`, content: "Input for the end-to-end check.",
    });
    const { uuid } = await planner.must("chorus_pm_create_proposal", {
      projectUuid: chorusUsers.project, title, inputType: "document", inputUuids: [source.uuid],
    });
    await planner.must("chorus_pm_add_document_draft", {
      proposalUuid: uuid, type: "tech_design", title: "Design", content: "The linked frames hold the agreed design. ".repeat(4),
    });
    await planner.must("chorus_pm_add_task_draft", {
      proposalUuid: uuid, title: "Build the frames", description: "Match the pinned design.", kind: "implementation",
      acceptanceCriteriaItems: [{ description: "The page matches the pinned frames" }],
    });
    return uuid;
  };
  const linkFor = (rows, frame) => rows.find(link => link.externalId.endsWith(frame.id));
  const links = async proposalUuid => (await builder.must("chorus_design_list_links", { proposalUuid })).links;
  const pinned = (proposalUuid, trigger, count) => until(`${trigger} pins`, async () => {
    const rows = await links(proposalUuid);
    return rows.length === count && rows.every(link => link.latestSnapshot?.trigger === trigger) && rows;
  }, 130);
  const imageOf = async snapshot => (await builder.rest("GET", snapshot.imageUrl)).bytes;

  // Setup: server, tokens and proposals.
  await ok(chorus + "/api/design/config/openpencil", {
    method: "PUT", headers: { Cookie: cookie },
    body: { enabled: true, config: { baseUrl: cloud, workspaceId: cloudUsers.workspaceId } },
  });
  const refused = await designer.rest("PUT", tokenPath, tokenBody(cloudUsers.designer));
  await setPermissions(["design:admin"]);
  const stored = await designer.rest("PUT", tokenPath, tokenBody(cloudUsers.designer));
  await setPermissions([]);
  const again = await designer.rest("PUT", tokenPath, tokenBody(cloudUsers.designer));
  check("designer stores its token only while it has design:admin",
    refused.status === 403 && stored.status === 200 && again.status === 403, `${refused.status}, ${stored.status}, ${again.status}`);
  check("designer is back to design:write alone", await effective() === "design:read design:write", await effective());
  assert((await asPerson("PUT", tokenPath, tokenBody(cloudUsers.person))).status === 200);
  const [mainProposal, unsavedProposal, offlineProposal] = await Promise.all(
    ["Checkout", "Unsaved edit", "Server stopped"].map(proposal));

  // Create from the proposal, then open the agent's tab.
  const { link: file } = await designer.must("chorus_design_create", {
    providerId: "openpencil", title: "Checkout design", proposalUuid: mainProposal,
  });
  const documentId = file.externalId, url = `${cloud}/documents/${documentId}`;
  const tabArgs = ["start", "--url", url, "--email", cloudUsers.designer.email,
    "--password-file", cloudUsers.designer.passwordFile, "--ca-file", caFile];
  let person;
  try {
    const opened = await designTab(...tabArgs);
    if (!check("design-tab start", opened.code === 0, opened.detail)) throw new Error("No agent tab");
    const draw = canvas(state, cloudUsers.designer, documentId);

    // A component instance, an image fill, auto-sized text and a variable.
    const theme = await draw("create_collection", { name: "Theme" });
    await draw("create_variable", { name: "Accent", type: "COLOR", collection_id: theme.id, value: BLUE });
    const card = await draw("render", { x: 0, y: 0, jsx: `<Frame name="Checkout card" w={360} h={260} bg="${BLUE}" flex="col" p={24} gap={12}>
      <Text name="Heading" size={24} weight="bold" color="#FFFFFF">First draft</Text>
      <Rectangle name="Photo" w={96} h={96} bg="#FFFFFF" />
      <Text name="Note" w="fill" size={14} color="#FFFFFF">Text that wraps and sizes itself to its content.</Text></Frame>` });
    const confirm = await draw("render", { x: 420, y: 0, jsx: `<Frame name="Confirmation" w={360} h={260} bg="#F3F4F6" flex="col" p={24} gap={12}>
      <Text name="Confirmation heading" size={24} color="#111827">Order placed</Text></Frame>` });
    const button = (name, x, bg) => draw("render", { x, y: 320, jsx: `<Frame name="Button/${name}" w="hug" h="hug" flex="row" p={12} rounded={8} bg="${bg}">
      <Text size={14} color="#FFFFFF">Continue</Text></Frame>` });
    const buttons = [await button("Primary", 0, "#111827"), await button("Secondary", 120, "#6B7280")];
    const [{ id: component }, other] = (await draw("convert_to_components", { ids: buttons.map(node => node.id) })).converted;
    await draw("combine_as_variants", { ids: [component, other.id] });
    const texts = async () => (await draw("find_nodes", { type: "TEXT" })).nodes.map(node => node.id);
    const mainTexts = await texts();
    const instance = await draw("create_instance", { component_id: component });
    const instanceText = (await texts()).find(id => !mainTexts.includes(id));
    await draw("reparent_node", { id: instance.id, parent_id: confirm.id });
    const layer = async name => (await draw("find_nodes", { name })).nodes.find(node => node.name === name).id;
    const heading = await layer("Heading");
    await draw("set_image_fill", { id: await layer("Photo"), image_data: icon });
    const accent = (await draw("list_variables", { query: "Accent" })).variables[0];
    await draw("add_comment", { node: heading, text: "Comments must not stop a save." });
    const recolor = async (color, text) => {
      await draw("set_fill", { id: card.id, color });
      await draw("set_text", { id: heading, text });
    };

    // The first save, before anyone else opens the document.
    const firstSave = await designTab("save", "--url", url);
    check("save verifies an image fill, auto-sized text, a variant set, an instance, a variable and a comment", firstSave.code === 0, firstSave.detail);

    // Two accounts edit at once: the person draws with the mouse while the agent changes text.
    person = await personBrowser(state, url, cookie);
    await person.page.bringToFront();
    await person.page.keyboard.press("Shift+1");
    await sleep(500);
    const before = new Set((await draw("find_nodes", { type: "RECTANGLE" })).nodes.map(node => node.id));
    await Promise.all([
      (async () => {
        await person.page.keyboard.press("r");
        await person.page.mouse.move(620, 640);
        await person.page.mouse.down();
        await person.page.mouse.move(780, 720, { steps: 25 });
        await person.page.mouse.up();
      })(),
      (async () => { for (let i = 1; i <= 5; i++) await recolor(BLUE, `Agent edit ${i}`); })(),
    ]);
    const drawn = await until("the person's rectangle in the agent's tab", async () =>
      (await draw("find_nodes", { type: "RECTANGLE" })).nodes.find(node => !before.has(node.id)), 15);
    const seen = await until("the agent's text in the person's tab", () => person.page.evaluate(id =>
      window.openPencil.getStore().graph.getNode(id)?.text === "Agent edit 5", heading), 15);
    check("both accounts' edits reach each other live", drawn && seen, `person drew ${drawn?.id}, agent text "Agent edit 5"`);
    await sleep(500);
    await person.page.screenshot({ path: join(out, "1-both-accounts-editing.png") });

    const personSaves = await person.page.evaluate(() => window.openPencil.getStore().state.autosaveEnabled);
    check("the person's tab saves for the document", personSaves);
    const richSave = await designTab("save", "--url", url, "--expect", drawn.id);
    check("save waits for the person's tab and verifies both accounts' edits", richSave.code === 0,
      richSave.detail);
    // The person leaves, so the agent's tab takes over saving. The next save can wait about 30 s for that.
    await person.page.goto("about:blank");

    // One frame linked by the agent and one by the person through the picker.
    await designer.must("chorus_design_link", { providerId: "openpencil", urlOrId: `${url}#node=${card.id}`, proposalUuid: mainProposal });
    const review = await person.context.newPage();
    await review.setViewportSize({ width: 1440, height: 1400 });
    await review.goto(`${chorus}/projects/${chorusUsers.project}/proposals/${mainProposal}`);
    const fileCard = review.getByTestId("design-link").filter({ has: review.getByRole("button", { name: "Add frames" }) });
    await fileCard.getByRole("button", { name: "Add frames" }).click();
    const picker = review.getByRole("dialog");
    await picker.getByRole("checkbox", { name: "Confirmation" }).click();
    await review.screenshot({ path: join(out, "2-frame-picker.png") });
    await picker.getByRole("button", { name: "Link selected" }).click();
    await picker.waitFor({ state: "detached" });
    const linked = await links(mainProposal);
    check("one frame linked by the agent and one through the picker",
      linkFor(linked, card)?.createdByUuid === chorusUsers.designer.uuid &&
      ![undefined, chorusUsers.designer.uuid].includes(linkFor(linked, confirm)?.createdByUuid));
    check("linked frames show their own names", linkFor(linked, card)?.title === "Checkout card" &&
      linkFor(linked, confirm)?.title === "Confirmation", linked.map(link => link.title).join(" | "));

    // Live preview: share it once, then change the design and watch the frame.
    await fileCard.getByRole("button", { name: "Share a view-only link for 90 days" }).click();
    const preview = fileCard.locator("iframe");
    await preview.scrollIntoViewIfNeeded();
    const shareSecret = new URL(await preview.getAttribute("src")).hash.slice(1);
    const previewShows = async color => shows(await preview.screenshot(), color);
    await until("the live preview", () => previewShows(BLUE), 45, 1000);
    await fileCard.screenshot({ path: join(out, "3-live-preview-before.png") });
    const revision = async () =>
      (await ok(`${cloud}/api/documents/${documentId}`, { headers: cloudUsers.person.headers })).json.document.revisionId;
    const savedRevision = await revision();
    await recolor(ORANGE, "Seen live");
    const live = await until("the edit in the live preview", () => previewShows(ORANGE), 20);
    await fileCard.screenshot({ path: join(out, "4-live-preview-after-edit.png") });
    check("the Chorus preview follows an unsaved edit", live && await revision() === savedRevision);

    // The last edit, a save, and a submit by a different agent straight away.
    const earlier = await designer.must("chorus_design_snapshot", { linkUuid: linkFor(linked, card).uuid });
    const earlierImage = await imageOf(earlier.snapshot);
    await recolor(GREEN, "Final version");
    await draw("set_variable", { id: accent.id, mode: Object.keys(accent.valuesByMode)[0], value: GREEN });
    const liveImage = await draw("export_image", { ids: [card.id], scale: 2 });
    const save = await designTab("save", "--url", url, "--expect", card.id);
    const saveEnded = Date.now();
    check("save before submit", save.code === 0, save.detail);
    check("the designer role can't submit", (await designer.mcp("chorus_pm_submit_proposal", { proposalUuid: mainProposal })).failed);
    await planner.must("chorus_pm_submit_proposal", { proposalUuid: mainProposal });
    const submitted = await pinned(mainProposal, "proposal_submit", 3);
    const cardLink = linkFor(submitted, card);
    const pin = cardLink.pinnedSnapshot;
    const pinnedImage = await imageOf(pin);
    const shades = await Promise.all([earlierImage, liveImage, pinnedImage].map(shade));
    check("the submitted pin has the last edit", shades[2] === GREEN && shades[1] === GREEN && shades[0] !== GREEN, shades.join(" → "));
    await sideBySide(person.context, "5-last-edit-and-pin.png", [
      ["Snapshot before the last edit", earlierImage], ["Agent's canvas after the last edit", liveImage], ["Pinned at submit", pinnedImage]]);
    const current = (await ok(`${cloud}/api/documents/${documentId}`, { headers: cloudUsers.person.headers })).json.document;
    const stored = await fetch(current.download.url, { headers: current.download.headers });
    await stored.body.cancel();
    const savedAt = new Date(stored.headers.get("last-modified")).toISOString();
    check("the pin's saved time is the last save", pin.sourceSavedAt === savedAt && pin.sourceRevision === current.revisionId &&
      save.output.includes(pin.sourceRevision) && Date.parse(savedAt) >= save.began - 2000 && Date.parse(savedAt) <= saveEnded + 1000,
      `${pin.sourceSavedAt}, revision ${pin.sourceRevision}`);
    check("all pins succeeded", submitted.every(link => !link.latestSnapshot.error), submitted.map(link => link.latestSnapshot.error).filter(Boolean).join());
    await review.reload();
    await review.getByTestId("pin-badge").first().waitFor();
    const shownTimes = await review.getByTestId("design-link").locator("time").evaluateAll(times => times.map(time => time.dateTime));
    check("the card shows the last save", shownTimes.length >= 3 && shownTimes.every(time => time === savedAt), [...new Set(shownTimes)].join());
    const pins = review.getByTestId("design-link").locator("img");
    await until("the pinned images", () => pins.evaluateAll(images =>
      images.length === 2 && images.every(image => image.complete && image.naturalWidth > 0)), 15);
    await until("the live preview of the submitted design", () => previewShows(GREEN), 45, 1000);
    await review.screenshot({ path: join(out, "6-pinned-on-submit.png"), fullPage: true });

    // Approval, then the build agent reads the approved frame.
    assert((await asPerson("POST", `/api/proposals/${mainProposal}/approve`, {})).status === 200);
    const approved = (await pinned(mainProposal, "proposal_approve", 3)).find(link => link.externalId === cardLink.externalId).pinnedSnapshot;
    const artifact = (await builder.rest("GET", `/api/design/snapshots/${approved.uuid}`)).json.data.snapshot;
    const approvedImage = await imageOf(approved);
    check("the build agent reads the pinned image, tokens and code",
      await shade(approvedImage) === GREEN && new RegExp(`"Accent".*"${GREEN}"`, "i").test(JSON.stringify(artifact.tokens)) && artifact.code.includes("Final version"),
      `${approvedImage.length} byte PNG, ${JSON.stringify(artifact.tokens).length} byte tokens, ${artifact.code.length} characters of code`);
    writeFileSync(join(out, "approved-frame.jsx"), artifact.code);
    writeFileSync(join(out, "approved-tokens.json"), JSON.stringify(artifact.tokens, null, 2));

    // Agents never receive the preview address, and read access can't write.
    const session = await designer.must("chorus_design_open_session", { linkUuid: file.uuid });
    const restSession = await designer.rest("POST", `/api/design/links/${file.uuid}/session`);
    check("the designer opens a session with design:write, without the preview address",
      session.embedAvailable && session.embedUrl === null && restSession.status === 200 && restSession.json.data.embedUrl === null);
    const agentPreview = await designer.rest("GET", `/api/design/links/${file.uuid}/preview`);
    check("the preview route refuses agents", agentPreview.status === 403, String(agentPreview.status));
    const tools = await builder.tools();
    const denied = await Promise.all([
      builder.mcp("chorus_design_link", { providerId: "openpencil", urlOrId: url, proposalUuid: unsavedProposal }).then(result => result.failed),
      builder.mcp("chorus_design_snapshot", { linkUuid: file.uuid }).then(result => result.failed),
      builder.mcp("chorus_design_open_session", { linkUuid: file.uuid }).then(result => result.failed),
      builder.rest("POST", "/api/design/links", { providerId: "openpencil", url, proposalUuid: unsavedProposal }).then(result => result.status === 403),
      builder.rest("POST", `/api/design/links/${file.uuid}/snapshot`).then(result => result.status === 403),
      builder.rest("POST", `/api/design/links/${file.uuid}/session`).then(result => result.status === 403),
    ]);
    check("an agent without design:write can't link, snapshot or open a session",
      denied.every(Boolean) && !["link", "snapshot", "open_session"].some(name => tools.includes(`chorus_design_${name}`)), denied.join());

    // Submit while an edit is still only in the live room.
    const frame = `${url}#node=${card.id}`;
    await designer.must("chorus_design_link", { providerId: "openpencil", urlOrId: frame, proposalUuid: unsavedProposal });
    await recolor(ORANGE, "Not saved yet");
    const unsavedImage = await draw("export_image", { ids: [card.id], scale: 2 });
    await planner.must("chorus_pm_submit_proposal", { proposalUuid: unsavedProposal });
    const [stale] = await pinned(unsavedProposal, "proposal_submit", 1);
    const staleImage = await imageOf(stale.pinnedSnapshot);
    const [liveShade, staleShade] = await Promise.all([unsavedImage, staleImage].map(shade));
    check("a pin taken before the save has the earlier design and time",
      liveShade === ORANGE && staleShade === GREEN && stale.pinnedSnapshot.sourceSavedAt === savedAt,
      `canvas ${liveShade}, pin ${staleShade}, saved ${stale.pinnedSnapshot.sourceSavedAt}`);
    await sideBySide(person.context, "7-unsaved-edit-and-pin.png", [
      ["Agent's canvas, not saved", unsavedImage], [`Pinned at submit, saved ${savedAt}`, staleImage]]);
    const finalSave = await designTab("save", "--url", url, "--expect", instanceText);
    check("save after the early pin finds a layer inside a component instance", finalSave.code === 0, finalSave.detail);

    // Stop OpenPencil, then submit and approve.
    await designer.must("chorus_design_link", { providerId: "openpencil", urlOrId: frame, proposalUuid: offlineProposal });
    await compose(state.env, "stop", "-t", "5", "cloud");
    try {
      await planner.must("chorus_pm_submit_proposal", { proposalUuid: offlineProposal });
      const [atSubmit] = await pinned(offlineProposal, "proposal_submit", 1);
      const approval = await asPerson("POST", `/api/proposals/${offlineProposal}/approve`, {});
      const [atApproval] = await pinned(offlineProposal, "proposal_approve", 1);
      const { json } = await asPerson("GET", `/api/projects/${chorusUsers.project}/activity?pageSize=50`);
      const recorded = json.data.filter(entry => entry.action === "design_snapshot_failed" && entry.targetUuid === offlineProposal).length;
      check("with OpenPencil stopped, submit and approve succeed and record the failure",
        approval.status === 200 && atSubmit.latestSnapshot.error && atApproval.latestSnapshot.error && recorded === 2,
        `${atSubmit.latestSnapshot.error}; ${recorded} failure activities`);
      await review.goto(`${chorus}/projects/${chorusUsers.project}/proposals/${offlineProposal}`);
      await review.getByText("The last snapshot failed").waitFor();
      await sleep(1000);
      await review.screenshot({ path: join(out, "8-server-stopped.png"), fullPage: true });
    } finally {
      await compose(state.env, "start", "cloud");
    }

    // The other design reads an agent has, now that a token is stored and the preview is shared.
    await Promise.all([
      designer.mcp("chorus_design_list_providers"), designer.mcp("chorus_design_list_assets", { linkUuid: file.uuid }),
      designer.rest("GET", tokenPath), designer.rest("GET", "/api/design/providers"), designer.rest("GET", "/api/design/config/openpencil"),
      designer.rest("GET", `/api/design/links?proposalUuid=${mainProposal}`), designer.rest("GET", `/api/design/links/${file.uuid}/assets`),
    ]);
    // Both tokens, both share-secret forms, and any future grant that looks like one.
    const secrets = [cloudUsers.person.token, cloudUsers.designer.token, shareSecret, "/embed/share/", "opc_"];
    const leaks = agentResponses.filter(({ text }) => secrets.some(secret => text.includes(secret)) || /#[a-f0-9]{48}/.test(text));
    check("no agent response has a token or share secret", shareSecret.length === 48 && !leaks.length,
      `${agentResponses.length} responses, ${leaks.map(leak => leak.call).join()}`);

    // The tab lost its connection when the server stopped.
    const reconnected = await until("the agent's tab to reconnect", async () => {
      const status = await designTab("status", "--url", url);
      return status.code === 0 && status;
    }, 60, 1000).catch(error => error);
    check("the agent's tab reconnects after the server returns", reconnected.code === 0, reconnected.output ?? reconnected.message);
  } finally {
    await Promise.all([person?.close(), designTab("stop", "--url", url)]);
  }
}

// Node reads extra certificate authorities only at startup, and `up` creates this one.
function restart(action) {
  const child = spawn(process.execPath, [fileURLToPath(import.meta.url), action], {
    stdio: "inherit", env: { ...process.env, NODE_EXTRA_CA_CERTS: caFile },
  });
  return new Promise(done => child.on("close", code => { process.exitCode = code ?? 1; done(); }));
}

const action = process.argv[2];
const trusted = process.env.NODE_EXTRA_CA_CERTS === caFile;
if (action === "up") {
  await start();
  await restart("accounts");
} else if (action === "down") {
  await remove();
} else if (action === "accounts" && trusted) {
  await accounts();
  console.log("Ready. Next: run.mjs check");
} else if (action === "check" && !existsSync(caFile)) {
  console.error("Nothing to check. Run up first.");
  process.exitCode = 1;
} else if (action === "check" && !trusted) {
  await restart(action);
} else if (action === "check") {
  const state = readState();
  mkdirSync(out, { recursive: true });
  // Only this script's files, since E2E_OUT can be any directory.
  for (const name of files) rmSync(join(out, name), { force: true });
  // An error message can quote the preview's address, which ends in its secret.
  await runChecks(state).catch(error => check("the check ran to the end", false, error.message.replace(/#[a-f0-9]{48}/g, "#…")));
  writeFileSync(join(out, "results.json"), JSON.stringify({
    openpencil: state.env.OPENPENCIL_VERSION, chorus: state.env.CHORUS_IMAGE, at: new Date(began).toISOString(), checks,
  }, null, 2));
  const failed = checks.filter(entry => !entry.passed).length;
  console.log(`${checks.length - failed} passed, ${failed} failed. Results: ${out}`);
  if (failed) process.exitCode = 1;
} else {
  console.error("Usage: run.mjs up | check | down");
  process.exitCode = 2;
}
