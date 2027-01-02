// Made-up data for the screens of the color task 04d6c555: one project with proposals in every status, documents of
// every type, references of every type and the tasks of one approved proposal; and one empty project.
// Rows have the shape the services write. Run once, after the first sign-in.
import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { db, DIR } from "./lib.mjs";
const c = await db();
const one = async (sql, params) => (await c.query(sql, params)).rows[0];
const me = await one(`SELECT uuid, "companyUuid" FROM "User" WHERE email = 'dev@chorus.local'`);
const company = me.companyUuid;
const ins = async (table, row, key = "uuid") => {
  const data = key ? { [key]: randomUUID(), ...row } : row;
  const cols = Object.keys(data);
  await c.query(
    `INSERT INTO "${table}" (${cols.map((k) => `"${k}"`).join(",")}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(",")})`,
    cols.map((k) => (k !== "roles" && data[k] !== null && typeof data[k] === "object" && !(data[k] instanceof Date) ? JSON.stringify(data[k]) : data[k])),
  );
  return data[key];
};
const ago = (min) => new Date(Date.now() - min * 60000);
const day = (text) => new Date(text + "T05:50:00Z");
const now = new Date();
await c.query("BEGIN");
await c.query(`UPDATE "User" SET name = 'Dana Reyes', "nameCustomized" = true WHERE uuid = $1`, [me.uuid]);
const sam = await ins("User", { companyUuid: company, oidcSub: "local-sam", email: "sam@example.com", name: "Sam Ortiz", nameCustomized: true });
const agent = (name) => ins("Agent", { companyUuid: company, name, ownerUuid: me.uuid, roles: ["developer_agent"] });
const atlas = await agent("Atlas");
const scout = await agent("Scout");

const web = await ins("Project", { companyUuid: company, name: "Website relaunch", createdByUuid: me.uuid, updatedAt: now });
const empty = await ins("Project", { companyUuid: company, name: "Help center", createdByUuid: me.uuid, updatedAt: now });
const wb = { companyUuid: company, projectUuid: web, updatedAt: now };
const I = {}, P = {}, T = {}, D = {};
let age = 9000;
const idea = async (key, title, extra = {}) => {
  age -= 300;
  I[key] = await ins("Idea", { ...wb, title, content: `${title}.`, status: "elaborated", elaborationStatus: "resolved", createdByUuid: me.uuid, createdAt: ago(age), assigneeType: "agent", assigneeUuid: atlas, ...extra });
};
const long = (text) => `${text}\n\n${"This part describes the pages, the states of each page and what is left out of the first version. ".repeat(2)}`;
const docDraft = (type, title, text) => ({ uuid: randomUUID(), type, title, content: long(`# ${title}\n\n${text}`) });
const taskDraft = (title, description, extra = {}) => ({ uuid: randomUUID(), title, description, ...extra });
const ac = (...list) => list.map((item) => (typeof item === "string" ? { description: item, required: true } : item));
const proposal = async (key, title, description, ideaKey, status, by, extra = {}) => {
  const author = by === "me" ? { createdByUuid: me.uuid, createdByType: "user" } : by === "sam" ? { createdByUuid: sam, createdByType: "user" } : { createdByUuid: by, createdByType: "agent" };
  P[key] = await ins("Proposal", { ...wb, title, description, inputType: "idea", inputUuids: [I[ideaKey]], status, ...author, createdAt: ago(age - 30), ...extra });
};

// ---------------------------------------------------------------- Draft: everything filled in (editor, task graph, check list passed)
await idea("blog", "A blog for product news");
const blogTasks = [
  taskDraft("Data model for posts and categories", "A post has a title, a text, a date and one category.", { storyPoints: 3, priority: "high", kind: "implementation", acceptanceCriteriaItems: ac("A post without a category cannot be saved", "A category can be renamed", { description: "The old address of a renamed category still works", required: false }) }),
  taskDraft("List of posts by category", "One page per category, newest post first, ten per page.", { storyPoints: 5, priority: "medium", kind: "implementation", acceptanceCriteriaItems: ac("Ten posts per page", "The newest post is first") }),
  taskDraft("Start page shows the newest three posts", "A row of three cards under the hero picture.", { storyPoints: 2, priority: "medium", kind: "implementation", acceptanceCriteriaItems: ac("Three cards, each with title, date and category") }),
  taskDraft("News feed for readers", "An Atom feed of the newest twenty posts.", { storyPoints: 2, priority: "low", kind: "implementation", acceptanceCriteriaItems: ac("The feed passes the validator") }),
  taskDraft("Check the blog on a phone and with a screen reader", "Read three posts on a phone and with the keyboard only.", { storyPoints: 1, priority: "high", kind: "verification", acceptanceCriteriaItems: ac("No sideways scrolling at 390 px", "Every picture has a description") }),
];
blogTasks[1].dependsOnDraftUuids = [blogTasks[0].uuid];
blogTasks[2].dependsOnDraftUuids = [blogTasks[1].uuid];
blogTasks[3].dependsOnDraftUuids = [blogTasks[0].uuid];
blogTasks[4].dependsOnDraftUuids = [blogTasks[2].uuid, blogTasks[3].uuid];
await proposal("blog", "Blog with categories", "Posts get one category each. The start page shows the newest three posts.", "blog", "draft", atlas, {
  documentDrafts: [
    docDraft("prd", "Blog: requirements", "Readers find product news by category."),
    docDraft("tech_design", "Blog: pages and data", "Posts are files in the repository. The pages are built once a day and on every change."),
    docDraft("adr", "Why posts are files", "A database would need a server. Files keep the site static."),
    docDraft("guide", "How to write a post", "Copy the template, fill in the head and open a pull request."),
  ],
  taskDrafts: blogTasks,
  repositories: [{ hostId: "github", repo: "acme-labs/website", url: "https://github.com/acme-labs/website" }],
});
const ref = (targetType, targetUuid, type, title, url, notes) => ins("ReferenceArtifact", { companyUuid: company, targetType, targetUuid, type, url, title, notes, createdByType: "agent", createdByUuid: atlas, updatedAt: now });
for (const [targetType, target] of [["proposal", P.blog], ["idea", I.blog]]) {
  await ref(targetType, target, "docs", "Feed format in short", "https://example.com/docs/feed-format", "Which fields a reader needs.");
  await ref(targetType, target, "repo", "acme-labs/website", "https://github.com/acme-labs/website", null);
  await ref(targetType, target, "issue_pr", "Category pages: first sketch", "https://github.com/acme-labs/website/pull/214", "Shows the address scheme.");
  await ref(targetType, target, "paper_blog", "What readers expect from a product blog", "https://example.com/blog/product-blogs", null);
}
const comment = (targetUuid, content, author, min) => ins("Comment", { companyUuid: company, targetType: "proposal", targetUuid, content, createdAt: ago(min), updatedAt: ago(min), ...author });
await comment(P.blog, "Should a post be able to have two categories?", { authorType: "user", authorUuid: me.uuid }, 400);
await comment(P.blog, "One keeps the addresses simple. Tags can come later.", { authorType: "agent", authorUuid: atlas }, 380);
await comment(P.blog, "Fine, one category.", { authorType: "user", authorUuid: me.uuid }, 370);

// ---------------------------------------------------------------- Draft: sent back, with gaps (check list with every level, rejection note)
await idea("print", "Articles that print well");
await proposal("print", "Print style sheet for articles", "Two small tasks, no document needed.", "print", "draft", "me", {
  taskDrafts: [
    taskDraft("Hide the menu and the footer on paper", "", { storyPoints: 1 }),
    taskDraft("Show link addresses after the link text", "Only for links to other sites.", { priority: "low" }),
  ],
  reviewedByUuid: sam, reviewedAt: ago(200), reviewNote: "Sent back: say how a printed article is checked, and add the criteria.",
});

// ---------------------------------------------------------------- Pending
await idea("news", "Newsletter for customers");
await proposal("news", "Newsletter sign-up in the footer", "Requirements only. The tasks follow when the mail provider is chosen.", "news", "pending", scout, {
  documentDrafts: [docDraft("prd", "Newsletter: requirements", "A field for the mail address and a confirmation by mail.")],
});
const round = await ins("QuestionRound", { companyUuid: company, targetType: "proposal", targetUuid: P.news, roundNumber: 1, status: "pending_answers", createdByType: "agent", createdByUuid: scout, updatedAt: now, addressees: [{ type: "user", uuid: me.uuid }] });
await ins("Question", { roundUuid: round, questionId: "q1", text: "Which mail provider?", category: "scope", options: [{ id: "a", label: "The one of the shop" }, { id: "b", label: "A new one" }] });
await idea("contact", "A way to write to us");
const contactTasks = [
  taskDraft("Form with name, mail address and message", "Three fields and a send button.", { storyPoints: 3, priority: "high", kind: "implementation", acceptanceCriteriaItems: ac("Every field has a label", "An empty message is refused") }),
  taskDraft("Hidden field and time check", "A message sent in under three seconds is dropped.", { storyPoints: 2, priority: "medium", kind: "implementation", acceptanceCriteriaItems: ac("A filled hidden field drops the message") }),
  taskDraft("Send a test message from each browser", "Four browsers, one phone.", { storyPoints: 1, priority: "low", kind: "verification", acceptanceCriteriaItems: ac("The message arrives in the shared inbox") }),
];
contactTasks[1].dependsOnDraftUuids = [contactTasks[0].uuid];
contactTasks[2].dependsOnDraftUuids = [contactTasks[1].uuid];
await proposal("contact", "Contact form with spam protection", "A form with name, mail address and message. A hidden field and a time check keep robots out.", "contact", "pending", scout, {
  documentDrafts: [docDraft("prd", "Contact form: requirements", "Customers write to the support team without a mail program."), docDraft("tech_design", "Contact form: design", "The form posts to one function that checks and forwards the message.")],
  taskDrafts: contactTasks,
});

// ---------------------------------------------------------------- Completed
await idea("images", "Product pages that load fast");
const imageTasks = [
  taskDraft("Convert pictures at build time", "WebP and AVIF next to the JPEG file.", { storyPoints: 3, priority: "high", acceptanceCriteriaItems: ac("Every picture has three files") }),
  taskDraft("Load pictures below the fold late", "Pictures load when they come near the screen.", { storyPoints: 2, priority: "medium", acceptanceCriteriaItems: ac("No picture below the fold loads at the start") }),
  taskDraft("Sizes for phone, tablet and desktop", "Three widths per picture.", { storyPoints: 3, priority: "medium", acceptanceCriteriaItems: ac("A phone never loads the desktop file") }),
  taskDraft("Measure the product pages before and after", "Ten pages, three runs each.", { storyPoints: 1, priority: "low", acceptanceCriteriaItems: ac("The report names the ten pages", { description: "A chart of the two runs", required: false }) }),
  taskDraft("Remove the old picture script", "The script is not needed after the conversion.", { storyPoints: 1, priority: "low", acceptanceCriteriaItems: ac("No page loads the old script") }),
  taskDraft("Budget check in the build", "The build stops on a picture over 400 KB.", { storyPoints: 2, priority: "high", acceptanceCriteriaItems: ac("A picture of 500 KB stops the build") }),
];
imageTasks[1].dependsOnDraftUuids = [imageTasks[0].uuid];
imageTasks[2].dependsOnDraftUuids = [imageTasks[0].uuid];
imageTasks[3].dependsOnDraftUuids = [imageTasks[1].uuid, imageTasks[2].uuid];
imageTasks[4].dependsOnDraftUuids = [imageTasks[0].uuid];
await proposal("images", "Faster images on product pages", "Convert pictures at build time, load them late and measure the result.", "images", "approved", scout, {
  taskDrafts: imageTasks, reviewedByUuid: me.uuid, reviewedAt: ago(5000), reviewNote: "Approved. Start with the conversion, the rest builds on it.",
});
const statuses = ["done", "in_progress", "to_verify", "open", "closed", "assigned"];
for (const [index, draft] of imageTasks.entries()) {
  const status = statuses[index];
  T[draft.title] = await ins("Task", {
    ...wb, title: draft.title, description: draft.description, status, priority: draft.priority, storyPoints: draft.storyPoints, proposalUuid: P.images, createdByUuid: scout, createdAt: ago(4900),
    ...(status !== "open" && status !== "closed" && { assigneeType: "agent", assigneeUuid: scout, assignedAt: ago(900), assignedByType: "user", assignedByUuid: me.uuid }),
    ...(status === "done" && { completedAt: ago(200) }),
  });
}
for (const draft of imageTasks) for (const on of draft.dependsOnDraftUuids ?? []) {
  await ins("TaskDependency", { taskUuid: T[draft.title], dependsOnUuid: T[imageTasks.find((d) => d.uuid === on).title] }, null);
}
await idea("nav", "A menu that works on phones");
await proposal("nav", "New navigation and footer", "A header menu with five entries, a slide-in menu on phones and a footer with four columns.", "nav", "approved", atlas, {
  documentDrafts: [docDraft("prd", "Navigation and footer: requirements", "Five entries."), docDraft("tech_design", "Menu and footer components", "Two components.")],
  taskDrafts: [taskDraft("Header menu", "Five entries.", { storyPoints: 3, priority: "high" }), taskDraft("Footer", "Four columns.", { storyPoints: 2, priority: "medium" })],
  reviewedByUuid: me.uuid, reviewedAt: ago(4000),
});
await idea("chat", "Questions while shopping");
await proposal("chat", "Live chat on product pages", "Compare two chat providers and describe the window on product pages.", "chat", "closed", "sam", {
  documentDrafts: [docDraft("prd", "Live chat: requirements", "A window in the corner."), docDraft("spec", "Two chat providers compared", "Price and data protection.")],
  reviewedByUuid: me.uuid, reviewedAt: ago(3000), reviewNote: "Closed: no budget for a chat this year.",
});
await idea("redirects", "Old links keep working");
await proposal("redirects", "Redirects from the old addresses", "A table of old and new addresses, checked against the access log.", "redirects", "approved", atlas, {
  documentDrafts: [docDraft("guide", "How to add a redirect", "One line per address.")],
  taskDrafts: [taskDraft("Table of old and new addresses", "From the access log.", { storyPoints: 3, priority: "medium" })],
  reviewedByUuid: me.uuid, reviewedAt: ago(2000),
});
// An elaborated idea without a proposal, for the form of a new proposal.
await idea("search", "Search on the site");

// ---------------------------------------------------------------- Documents: one of each type
const doc = async (key, title, type, date, version, proposalKey, content) => {
  D[key] = await ins("Document", { ...wb, title, type, version, content: content ?? `# ${title}\n\nA short text.`, createdByUuid: atlas, proposalUuid: proposalKey ? P[proposalKey] : null, createdAt: day(date), updatedAt: day(date) });
};
await doc("report", "Faster images: completion report", "report", "2026-12-29", 1, "images");
await doc("design", "Header and menu: screens", "design", "2026-12-26", 1, "nav");
await doc("spec", "Image sizes and formats", "spec", "2026-12-25", 1, "images");
await doc("prd", "Navigation and footer: requirements", "prd", "2026-12-23", 1, "nav");
await doc("tech", "Menu and footer components", "tech_design", "2026-12-23", 1, "nav", [
  "# Menu and footer components", "", "Two components share the list of pages.", "", "## Header menu", "", "- Five entries, the current page is marked", "- On a phone the menu slides in from the right", "",
  "| Part | File | State |", "|---|---|---|", "| Header | `header.tsx` | built |", "| Slide-in menu | `menu-panel.tsx` | in review |", "",
  "> The footer has no state of its own.", "", "```ts", "export const pages = [\"Home\", \"Products\", \"Blog\", \"Help\", \"Contact\"];", "```", "", "See the [requirements](https://example.com/requirements).",
].join("\n"));
await doc("other", "Glossary of page names", "other", "2026-12-20", 2, null);
await doc("guide", "How to add a redirect", "guide", "2026-12-18", 1, "redirects");
await doc("adr", "Why the site stays static", "adr", "2026-12-15", 1, null);
await doc("note", "Notes from the kick-off meeting", "note", "2026-12-14", 3, null);

await c.query("COMMIT");
const seed = { company, me: me.uuid, sam, atlas, scout, web, empty, I, P, T, D, blogTasks: blogTasks.map((t) => t.uuid) };
writeFileSync(DIR + "/seed.json", JSON.stringify(seed, null, 2));
console.log("seeded", { web, empty });
await c.end();
// Added after the first run: the form of a new proposal lists the ideas of the signed-in person.
// (Run by hand on the existing data: UPDATE "Idea" SET "assigneeType"='user', "assigneeUuid"=<me> WHERE title IN ('Search on the site','Articles that print well').)
