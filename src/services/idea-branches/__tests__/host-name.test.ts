import { describe, expect, it } from "vitest";
import { hostNameInMarkdown } from "../host-name";

describe("a name from a Git host in a Markdown text", () => {
  it.each(["build", "test (ubuntu-latest, 20.x)", "build / lint [node 20]", "CI + docs", "helper[bot]", "빌드", "résumé"])("%s stays as it is", (name) => {
    expect(hostNameInMarkdown(name)).toBe(name);
  });

  it.each([
    ["![x](https://evil.example/pixel.png)"], ["[Approve the merge](https://evil.example)"], ["[a](b)"], ["https://evil.example"], ["www.evil.example"],
    ["<img src=x>"], ["**bold**"], ["_x_"], ["a@evil.example"], ["&lt;"], ["a\\b"], ["#12"],
  ])("%s becomes code", (name) => {
    expect(hostNameInMarkdown(name)).toBe(`\`${name}\``);
  });

  it("can't end the code early", () => {
    expect(hostNameInMarkdown("a` ![x](y) `b")).toBe("`a' ![x](y) 'b`");
  });
});
