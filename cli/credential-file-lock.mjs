import { existsSync, mkdirSync, realpathSync, rmSync } from "node:fs";
import { basename, dirname, join } from "node:path";

function canonicalCredentialPath(path) {
  try {
    return realpathSync(path);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    return join(realpathSync(dirname(path)), basename(path));
  }
}

export function acquireCredentialFileLock(path) {
  const destination = canonicalCredentialPath(path);
  const directory = join(dirname(destination), `.chorus-rotation-${basename(destination)}.lock`);
  try {
    mkdirSync(directory, { mode: 0o700 });
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
    const locked = new Error("Credential file is locked by an active or interrupted update.");
    locked.code = "CHORUS_CREDENTIAL_LOCKED";
    throw locked;
  }

  function release() {
    try {
      rmSync(directory, { recursive: true, force: true });
    } catch {
      // A cleanup failure cannot undo a completed write.
    }
  }

  try {
    if (canonicalCredentialPath(path) !== destination) {
      throw new Error("Credential path changed during lock acquisition. Retry the update.");
    }
  } catch (error) {
    release();
    throw error;
  }
  return { path: destination, directory, release };
}

/** Hold the same lock used by rotation through an existing synchronous read–modify–write. */
export function withCredentialFileLock(path, edit, deps = {}) {
  const directory = dirname(path);
  if (!deps.acquireLock && !existsSync(directory)) mkdirSync(directory, { recursive: true });
  const lock = (deps.acquireLock ?? acquireCredentialFileLock)(path);
  try {
    // Existing writers rename over their configured path, including symbolic links.
    return edit(path);
  } finally {
    lock.release();
  }
}
