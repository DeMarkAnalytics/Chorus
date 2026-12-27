// TCP proxy that holds every new connection for <delayMs> before it forwards
// anything. It stands in for a Redis whose connection takes long to become usable.
// usage: node delay-proxy.mjs <listenPort> <targetHost:port> <delayMs>
import net from "node:net";
const [listenPort, target, delayMs] = process.argv.slice(2);
const [host, port] = target.split(":");
net.createServer((client) => {
  client.pause();
  client.on("error", () => {});
  const timer = setTimeout(() => {
    const upstream = net.connect(Number(port), host, () => {
      client.pipe(upstream); upstream.pipe(client); client.resume();
    });
    upstream.on("error", () => client.destroy());
    client.on("close", () => upstream.destroy());
  }, Number(delayMs));
  client.on("close", () => clearTimeout(timer));
}).listen(Number(listenPort), "127.0.0.1", () => console.log(`delay proxy on ${listenPort} -> ${target}, ${delayMs} ms`));
