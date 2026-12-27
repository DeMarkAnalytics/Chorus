// Shared helpers for the two-copy event bus measurements (see measure.mjs, outage.mjs).
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import net from "node:net";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

export const PORT_A = 8771;
export const PORT_B = 8772;
export const A = `http://127.0.0.1:${PORT_A}`;
export const B = `http://127.0.0.1:${PORT_B}`;

const baseEnv = {
  PATH: process.env.PATH,
  HOME: process.env.HOME,
  NODE_ENV: "production",
  DATABASE_URL: process.env.DATABASE_URL,
  NEXTAUTH_SECRET: process.env.NEXTAUTH_SECRET,
  DEFAULT_USER: process.env.DEFAULT_USER,
  DEFAULT_PASSWORD: process.env.DEFAULT_PASSWORD,
  SWC_NATIVE_BINDING_CACHE: process.env.SWC_NATIVE_BINDING_CACHE,
};

export function startCopy(worktree, name, port, redisUrl) {
  const lines = [];
  const child = spawn(
    process.execPath,
    [path.join(worktree, "node_modules/next/dist/bin/next"), "start", "--port", String(port)],
    {
      cwd: worktree,
      detached: true, // own process group, so the next-server child is stopped too
      env: { ...baseEnv, REDIS_URL: redisUrl, NEXTAUTH_URL: `http://127.0.0.1:${port}`, EBGAP_PORT: String(port) },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  const spawnedAt = Date.now();
  for (const stream of [child.stdout, child.stderr]) {
    let buffer = "";
    stream.setEncoding("utf8");
    stream.on("data", (chunk) => {
      buffer += chunk;
      let end;
      while ((end = buffer.indexOf("\n")) !== -1) {
        lines.push({ at: Date.now(), text: buffer.slice(0, end) });
        buffer = buffer.slice(end + 1);
      }
    });
  }
  const exited = new Promise((resolve) => child.on("exit", resolve));
  return { name, port, child, lines, spawnedAt, exited };
}

export async function portOpen(port) {
  return new Promise((resolve) => {
    const socket = net.connect(port, "127.0.0.1");
    socket.once("connect", () => { socket.destroy(); resolve(true); });
    socket.once("error", () => resolve(false));
  });
}

export async function stopCopy(copy) {
  try { process.kill(-copy.child.pid, "SIGTERM"); } catch {}
  await Promise.race([copy.exited, sleep(8000)]);
  try { process.kill(-copy.child.pid, "SIGKILL"); } catch {}
  for (let i = 0; i < 100 && (await portOpen(copy.port)); i++) await sleep(100);
  if (await portOpen(copy.port)) throw new Error(`port ${copy.port} is still open after the stop`);
}

/** Polls /api/health and returns the time of the first answer with status "ok". */
export async function firstOk(base, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  let attempts = 0;
  while (Date.now() < deadline) {
    attempts++;
    try {
      const response = await fetch(`${base}/api/health`, { signal: AbortSignal.timeout(5000) });
      if (response.status === 200 && (await response.json()).status === "ok") return { at: Date.now(), attempts };
    } catch {}
    await sleep(5);
  }
  throw new Error(`${base} did not answer "ok" within ${timeoutMs} ms`);
}

export async function json(base, pathname, cookie, payload) {
  const response = await fetch(`${base}${pathname}`, {
    method: payload ? "POST" : "GET",
    headers: { ...(payload ? { "Content-Type": "application/json" } : {}), ...(cookie ? { Cookie: cookie } : {}) },
    body: payload ? JSON.stringify(payload) : undefined,
    signal: AbortSignal.timeout(20000),
  });
  let body = null;
  try { body = await response.json(); } catch {}
  return { response, body };
}

/** Opens A's event stream and records the arrival time of every change event by entity. */
export async function openStream(cookie, projectUuid) {
  const arrivals = new Map();
  const controller = new AbortController();
  const response = await fetch(`${A}/api/events?projectUuid=${projectUuid}`, {
    headers: { Cookie: cookie },
    signal: controller.signal,
  });
  if (!response.ok) throw new Error(`event stream answered ${response.status}`);
  const connected = Promise.withResolvers();
  (async () => {
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    let buffer = "";
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += value;
        let boundary;
        while ((boundary = buffer.indexOf("\n\n")) !== -1) {
          const frame = buffer.slice(0, boundary);
          buffer = buffer.slice(boundary + 2);
          if (frame === ": connected") connected.resolve();
          if (!frame.startsWith("data: ")) continue;
          try {
            const event = JSON.parse(frame.slice(6));
            if (event.entityType === "idea" && event.action === "created" && !arrivals.has(event.entityUuid)) {
              arrivals.set(event.entityUuid, Date.now());
            }
          } catch {}
        }
      }
    } catch {}
  })();
  await Promise.race([connected.promise, sleep(15000).then(() => { throw new Error("event stream did not connect"); })]);
  return { arrivals, close: () => controller.abort() };
}

/** Signs in on copy A, creates a project and opens A's event stream for it. */
export async function prepareStream(label) {
  const login = await json(A, "/api/auth/default-login", null, {
    email: process.env.DEFAULT_USER,
    password: process.env.DEFAULT_PASSWORD,
  });
  const session = login.response.headers.getSetCookie().find((header) => header.startsWith("user_session="));
  if (!session) throw new Error(`sign-in failed with ${login.response.status}`);
  const cookie = session.split(";", 1)[0];
  const project = await json(A, "/api/projects", cookie, { name: `Start gap ${label} ${randomUUID()}` });
  const projectUuid = project.body?.data?.uuid;
  if (!projectUuid) throw new Error(`project creation failed with ${project.response.status}`);
  const stream = await openStream(cookie, projectUuid);
  // Control: a change on A must arrive on A's own stream.
  const control = await json(A, `/api/projects/${projectUuid}/ideas`, cookie, { title: "control" });
  await sleep(500);
  if (!stream.arrivals.has(control.body?.data?.uuid)) throw new Error("the control change did not arrive on the stream");
  return { cookie, projectUuid, stream };
}

/** Parsed pino lines of a copy with level warn or higher, without request noise. */
export function warnings(copy) {
  const out = [];
  for (const { at, text } of copy.lines) {
    if (!text.startsWith("{")) continue;
    try {
      const entry = JSON.parse(text);
      if (entry.level >= 40) out.push({ at, level: entry.level, module: entry.module ?? null, name: entry.name ?? null, msg: entry.msg });
    } catch {}
  }
  return out;
}
