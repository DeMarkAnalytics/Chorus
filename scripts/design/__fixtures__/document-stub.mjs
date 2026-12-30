// Stands in for lib/document.mjs. The area's title says what the process does.
const replies = { Works: { result: { frames: {}, missing: {} } }, Fails: { error: "it broke" } };

process.once("message", ({ title }) => {
  if (title === "Dies") process.exit(3);
  if (replies[title]) process.send(replies[title], () => title === "Works" && process.exit(0));
});
// "Fails" stays alive after its reply, and "Waits" never replies: only a signal ends them.
setInterval(() => {}, 60_000);
process.once("disconnect", () => process.exit(0));
