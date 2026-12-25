// The legacy /projects/:p/tasks?task=:id link in src/middleware.ts.

import { describe, it, expect, vi } from "vitest";
import { NextRequest } from "next/server";

vi.mock("@/lib/logger", () => ({
  default: { child: () => ({ info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() }) },
}));

import { middleware } from "@/middleware";

const ORIGIN = "http://localhost:8637";
const BOARD = "/projects/11111111-1111-4111-8111-111111111111/tasks";
const TASK = "22222222-2222-4222-8222-222222222222";
const OLD_TASK = "33333333-3333-0333-0333-333333333333";

const open = (query: string) => middleware(new NextRequest(`${ORIGIN}${BOARD}${query}`));

describe("middleware: legacy ?task= link", () => {
  it.each([
    ["a task ID", `?task=${TASK}`, `/${TASK}`],
    ["an ID without a UUID version", `?task=${OLD_TASK}`, `/${OLD_TASK}`],
    ["a task ID with other parameters", `?view=list&task=${TASK}&q=a%26b`, `/${TASK}?view=list&q=a%26b`],
  ])("opens the task for %s", async (_name, query, target) => {
    const response = await open(query);

    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe(`${ORIGIN}${BOARD}${target}`);
  });

  it.each([
    ["an empty value", "?task="],
    ["a word", "?task=abc"],
    ["dots only", "?task=.."],
    ["dots and slashes", "?task=../../x//y"],
    ["encoded dots and slashes", "?task=%2e%2e%2f%2e%2e%2fx%2f%2fy"],
    ["twice encoded dots and slashes", "?task=%252e%252e%252fx"],
    ["a full URL", "?task=https://chorus.example/x"],
    ["a task ID with a suffix", `?task=${TASK}/../x`],
    ["a task ID with a prefix", `?task=../${TASK}`],
    ["a task ID with a line break", `?task=${TASK}%0A`],
    ["an invalid first value", `?task=..&task=${TASK}`],
  ])("shows the board for %s", async (_name, query) => {
    const response = await open(query);

    expect(response.headers.get("location")).toBeNull();
    expect(response.headers.get("x-middleware-next")).toBe("1");
  });
});
