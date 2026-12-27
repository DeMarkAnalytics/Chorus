// packages/openclaw-plugin/src/connection-registered.ts
// What the plugin does each time the server registers its stream as a daemon
// connection (the `connection_registered` SSE event, on the first connect and on
// every reconnect). Its own module, so that the tests run the same handler as the
// entry: `src/index.ts` cannot be imported in tests.

import type { ConnectionState } from "./connection-state.js";
import type { OpenClawDaemonClient } from "./daemon-client.js";

export interface ConnectionRegisteredHandlerOptions {
  connectionState: Pick<ConnectionState, "setConnectionUuid">;
  daemonClient: Pick<OpenClawDaemonClient, "onConnectionRegistered">;
  logger: { info: (msg: string) => void };
}

export function createConnectionRegisteredHandler(
  opts: ConnectionRegisteredHandlerOptions,
): (connectionUuid: string) => void {
  return (connectionUuid) => {
    opts.connectionState.setConnectionUuid(connectionUuid);
    opts.logger.info(`[Chorus] registered as daemon connection ${connectionUuid}`);
    // After the ID is stored: the list goes out under the ID of this registration.
    opts.daemonClient.onConnectionRegistered();
  };
}
