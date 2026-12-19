import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DesignProvider } from "../provider";
import {
  enabledEnvName, getDesignProvider, initDesignProviders, listDesignProviders,
  registerDesignProvider, registerDesignProviderFactory, resetDesignProvidersForTests,
} from "../registry";
import { createFakeProvider } from "../providers/fake";

const stub = (id: string): DesignProvider => ({ ...createFakeProvider(), id, displayName: id });
const ids = () => listDesignProviders().map((p) => p.id);

describe("design provider registry", () => {
  beforeEach(() => resetDesignProvidersForTests());
  afterEach(() => vi.unstubAllEnvs());

  it("registers the fake provider outside production", () => {
    vi.stubEnv("NODE_ENV", "development");
    expect(ids()).toEqual(["fake"]);
    expect(getDesignProvider("fake")?.displayName).toBe("Fake design provider");
  });

  it("omits the fake provider in production unless DESIGN_PLUGIN_FAKE=1", () => {
    vi.stubEnv("NODE_ENV", "production");
    expect(ids()).toEqual([]);
    resetDesignProvidersForTests();
    vi.stubEnv("DESIGN_PLUGIN_FAKE", "1");
    expect(ids()).toEqual(["fake"]);
  });

  it("does not treat DESIGN_PLUGIN_FAKE=true as the production opt-in", () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("DESIGN_PLUGIN_FAKE", "true");
    expect(ids()).toEqual([]);
  });

  it("registers a real provider only when DESIGN_PLUGIN_<ID>_ENABLED=true", () => {
    vi.stubEnv("NODE_ENV", "production");
    const factory = vi.fn(() => stub("openpencil"));
    registerDesignProviderFactory("openpencil", factory);
    expect(ids()).toEqual([]);
    expect(factory).not.toHaveBeenCalled();

    resetDesignProvidersForTests();
    registerDesignProviderFactory("openpencil", factory);
    vi.stubEnv("DESIGN_PLUGIN_OPENPENCIL_ENABLED", "false");
    expect(ids()).toEqual([]);

    resetDesignProvidersForTests();
    registerDesignProviderFactory("openpencil", factory);
    vi.stubEnv("DESIGN_PLUGIN_OPENPENCIL_ENABLED", "true");
    expect(ids()).toEqual(["openpencil"]);
    expect(factory).toHaveBeenCalledTimes(1);
  });

  it("activates a factory registered after init", () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("DESIGN_PLUGIN_FIGMA_ENABLED", "true");
    initDesignProviders();
    registerDesignProviderFactory("figma", () => stub("figma"));
    expect(ids()).toEqual(["figma"]);
  });

  it("logs and skips a factory that throws, still registering the others", () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("DESIGN_PLUGIN_BAD_ENABLED", "true");
    vi.stubEnv("DESIGN_PLUGIN_GOOD_ENABLED", "true");
    registerDesignProviderFactory("bad", () => { throw new Error("bad config"); });
    registerDesignProviderFactory("good", () => stub("good"));
    expect(() => initDesignProviders()).not.toThrow();
    expect(ids()).toEqual(["good"]);
  });

  it("skips a factory whose provider id differs from the id it was registered under", () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("DESIGN_PLUGIN_ALPHA_ENABLED", "true");
    registerDesignProviderFactory("alpha", () => stub("beta"));
    expect(ids()).toEqual([]);
  });

  it("maps provider ids to env names", () => {
    expect(enabledEnvName("openpencil")).toBe("DESIGN_PLUGIN_OPENPENCIL_ENABLED");
    expect(enabledEnvName("my-tool")).toBe("DESIGN_PLUGIN_MY_TOOL_ENABLED");
  });

  it("init is idempotent and getDesignProvider returns undefined for unknown ids", () => {
    vi.stubEnv("NODE_ENV", "development");
    initDesignProviders();
    initDesignProviders();
    expect(ids()).toEqual(["fake"]);
    expect(getDesignProvider("nope")).toBeUndefined();
  });

  it("registerDesignProvider replaces by id", () => {
    vi.stubEnv("NODE_ENV", "production");
    registerDesignProvider(stub("a"));
    registerDesignProvider({ ...stub("a"), displayName: "A2" });
    expect(listDesignProviders()).toHaveLength(1);
    expect(getDesignProvider("a")?.displayName).toBe("A2");
  });
});
