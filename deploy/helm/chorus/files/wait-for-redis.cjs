const net = require("node:net"), tls = require("node:tls");
let url, user, password;
try {
  if (process.env.REDIS_URL.includes("\\")) throw new Error();
  url = new URL(process.env.REDIS_URL);
  if (!/^rediss?:$/.test(url.protocol) || !url.hostname) throw new Error();
  [user, password] = [url.username, url.password].map(decodeURIComponent);
} catch {
  // The original error would print the address with its password.
  console.log("The Redis address is not valid. Expected redis:// or rediss://");
  process.exit(1);
}
const secure = url.protocol === "rediss:";
const host = url.hostname.replace(/^\[|\]$/g, "");
const command = (...args) => `*${args.length}\r\n` + args.map((a) => `$${Buffer.byteLength(a)}\r\n${a}\r\n`).join("");
const request = (password ? command("AUTH", ...(user ? [user] : []), password) : "") + command("PING");

const attempt = () => new Promise((resolve, reject) => {
  // No servername: Chorus sends none, and Node still checks the certificate against host.
  const socket = (secure ? tls : net).connect({ host, port: Number(url.port) || 6379 });
  const timer = setTimeout(() => done(new Error("no answer after 5 s")), 5000);
  const done = (error) => { clearTimeout(timer); socket.destroy(); error ? reject(error) : resolve(); };
  let reply = "";
  socket.once(secure ? "secureConnect" : "connect", () => socket.write(request));
  socket.on("data", (data) => {
    reply += data;
    // Chorus also works with an unneeded password, and without the right to run PING.
    const error = reply.match(/^-(?!ERR (?:AUTH .*without any password|Client sent AUTH, but no password is set|wrong number of arguments for 'auth'))(\S+)/m);
    if (error?.[1] === "NOPERM") done();
    else if (error) done(new Error(`Redis answered ${error[1]}`));
    else if (reply.includes("+PONG\r\n")) done();
  });
  socket.on("error", done);
  socket.on("close", () => done(new Error("connection closed")));
});

(async () => {
  for (;;) {
    try { await attempt(); console.log("Redis is ready"); return; }
    catch (error) { console.log(`Waiting for Redis: ${error.code ?? error.message}`); }
    await new Promise((resolve) => setTimeout(resolve, 3000));
  }
})();
