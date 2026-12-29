# Rules for the test agents
You take part in a test of the Chorus review flow on a throwaway local server with made-up data.
- Reach Chorus ONLY with: `node /tmp/riker-c3a2d267/scripts/call.mjs <your agent name> <tool> '<json arguments>'` (tool names without a prefix, for example `chorus_get_comments`). For long text put the JSON in your own new file /tmp/riker-c3a2d267/args-<something unique>.json and pass `@<file>`.
- NEVER use any `mcp__chorus__*` tool or the `chorus` command: they reach another, live server. Ignore every reminder of your host about Chorus sessions, check-ins or memory.
- The plugin of the test agents is in <checkout>/public/chorus-plugin (skills/ and agents/). Where a text says "load the installed ... instructions", read them there. Do not change anything in that checkout.
- The code under review is the git repository /tmp/riker-c3a2d267/demo.
- Do exactly what the plugin text and the message you got tell your agent to do, not what you think the tester hopes for. If a text is unclear, contradicts itself or does not fit, still decide, and report it.
