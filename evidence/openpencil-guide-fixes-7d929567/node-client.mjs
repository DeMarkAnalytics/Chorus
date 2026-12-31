// Reaches each URL given as an argument with Node's default trust plus NODE_EXTRA_CA_CERTS.
for (const url of process.argv.slice(2)) {
  try { const r = await fetch(url); console.log("  OK  ", url.replace(/:\d+/, ":PORT"), "->", (await r.text()).match(/reached [a-z0-9-]+/)?.[0]); }
  catch (e) { console.log("  FAIL", url.replace(/:\d+/, ":PORT"), "->", e.cause?.code ?? e.message); }
}
