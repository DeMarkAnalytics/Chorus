import { describe, expect, it } from "vitest";
import { isUsableRedisAddress } from "../redis-address";

// Every password here is made up.

describe("isUsableRedisAddress", () => {
  it.each([
    ["a password and a port", "redis://default:made-up-pass@redis.example:6379"],
    ["an encoded reserved character in the password", "redis://default:made-up%2Fpa%3Fss%23word@redis.example:6379"],
    ["no password", "redis://redis.example:6379"],
    ["no port", "redis://redis.example"],
    ["a password without a user name", "redis://:made-up-pass@redis.example:6379"],
    ["TLS", "rediss://default:made-up-pass@redis.example:6380"],
    ["a database number", "redis://default:made-up-pass@redis.example:6379/2"],
    ["options", "rediss://default:made-up-pass@redis.example:6380/0?family=6"],
    ["an option value with an @", "redis://redis.example:6379?name=chorus@one"],
    ["an unencoded @ in the password", "redis://default:made@up@redis.example:6379"],
    ["an unencoded space in the password", "redis://default:made up pass@redis.example:6379"],
    ["an encoded % in the password", "redis://default:made%25up@redis.example:6379"],
    ["an IPv6 host", "redis://default:made-up-pass@[::1]:6379"],
    ["an underscore in the host name", "redis://redis_one:6379"],
    ["no host, which Node connects to localhost", "redis://:6379"],
    ["no host after a sign-in", "redis://default:made-up-pass@:6379"],
    ["no host and no scheme", ":6379"],
    ["no host and a database number", "redis://:6380/2"],
    ["no host, no scheme and a path", "//:6380/2"],
    ["a scheme only", "redis://"],
    ["host and port without a scheme", "redis.example:6379"],
    ["a sign-in without a scheme", "default:made-up-pass@redis.example:6379"],
    ["a host only", "localhost"],
    ["a port only", "6380"],
    ["two slashes without a scheme", "//redis.example:6379"],
    ["a path to a socket", "/run/redis/redis.sock"],
    ["a path to a socket with an @", "/run/redis@one/redis.sock"],
    ["a path to a socket with a \\", "/run/redis\\one.sock"],
    ["a \\ in an option value", "redis://redis.example:6379?name=one\\two"],
  ])("accepts %s", (_what, address) => {
    expect(isUsableRedisAddress(address)).toBe(true);
  });

  it.each([
    ["an unencoded / in the password", "redis://default:made-up/pass@redis.example:6379"],
    ["an unencoded # in the password", "redis://default:made-up#pass@redis.example:6379"],
    ["an unencoded ? in the password", "redis://default:made-up?pass@redis.example:6379"],
    ["an unencoded \\ in the password", "redis://default:made-up\\pass@redis.example:6379"],
    ["an unencoded / in a password without a user name", "redis://:made-up/pass@redis.example:6379"],
    ["an unencoded / after a number", "redis://default:12345/pass@redis.example:6379"],
    ["an unencoded / at the start of the password", "redis://default:/pass@redis.example:6379"],
    ["an unencoded # after a number", "redis://default:12345#pass@redis.example:6379"],
    ["a /\\ in front, which the old parser reads as //", "/\\default:made-up/pass@redis.example:6379"],
    ["an unencoded / without a scheme", "default:made-up/pass@redis.example:6379"],
    ["an unencoded / after a number, without a scheme", "default:12345/pass@redis.example:6379"],
    ["an unencoded ? after a number", "redis://default:12345?pass@redis.example:6379"],
    ["an unencoded ? at the start of the password", "redis://default:?made-up-pass@redis.example:6379"],
    ["an unencoded ? after a number and a /", "redis://default:12345/pass?word@redis.example:6379"],
    ["an unencoded ? after a scheme that starts with a sign", ".redis://default:made-up?pass@redis.example:6379"],
    ["a port that is not a number after a scheme that starts with a digit", "1redis://redis.example:63x9"],
    ["space around the address, which the caller removes", " redis://default:made-up-pass@redis.example:6379"],
    ["a wide space after the address", "redis://default:made-up-pass@redis.example:6379\u3000"],
    ["a line separator after the address", "redis://default:made-up-pass@redis.example:6379\u2028"],
    ["a control character", "redis://default:made-up-pass@redis.example:6379\u0001"],
    ["a tab in the port", "redis://redis.example:63\t79"],
    ["the scheme javascript:, after which the old parser reads no host", "javascript://default:made-up-pass@redis.example:6379"],
    ["a port that is not a number", "redis://default:made-up-pass@redis.example:63x9"],
    ["a port that is too large", "redis://redis.example:99999"],
    ["a scheme without the two slashes", "redis:redis.example:6379"],
    ["a space in the host name", "redis://redis example:6379"],
  ])("refuses %s", (_what, address) => {
    expect(isUsableRedisAddress(address)).toBe(false);
  });

  it("cannot tell a ? in the password from an option when a = follows it, and accepts it", () => {
    // Known limit: the "@" is then in the value of an option, which may hold one
    // (ioredis takes every entry after the "?" as an option, a password among them).
    // Node prints nothing for this one, and ioredis tries the host "default".
    expect(isUsableRedisAddress("redis://default:12345?pa=ss@redis.example:6379")).toBe(true);
    // Without a user name the host part is empty, and the client then points at localhost.
    expect(isUsableRedisAddress("redis://:?pa=ss@redis.example:6379")).toBe(true);
    expect(isUsableRedisAddress("redis://redis.example:6379/0?password=made@up")).toBe(true);
  });
});
