import { existsSync, lstatSync, mkdirSync, realpathSync, rmSync } from "node:fs";
import { basename, dirname, join } from "node:path";

export const credentialLockMessage = "Credential file is locked by an active or interrupted update.";

export function checkCredentialReferences(expected, current) {
  if (expected !== undefined && expected !== current) {
    throw Object.assign(new Error("Stored credentials changed. Re-read the current key and retry."), {
      code: "CHORUS_CREDENTIAL_CHANGED",
    });
  }
}

export function onCredentialWriteRejected(action, onRejected) {
  try {
    return action();
  } catch (error) {
    const message = credentialWriteRejectionMessage(error);
    if (message) return onRejected(message);
    throw error;
  }
}

export function credentialWriteRejectionMessage(error) {
  if (error?.code === "CHORUS_CREDENTIAL_LOCKED") return credentialLockMessage;
  if (error?.code === "CHORUS_CREDENTIAL_CHANGED") return error.message;
}

export function isCredentialLockPermissionError(error) {
  return ["EACCES", "EPERM", "EROFS"].includes(error?.code);
}

function canonicalParentPath(path) {
  return join(realpathSync(dirname(path)), basename(path));
}

function canonicalCredentialPath(path) {
  try {
    return realpathSync(path);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    return canonicalParentPath(path);
  }
}

export function acquireCredentialFileLock(path) {
  return acquirePathLock(path, canonicalCredentialPath);
}

function acquirePathLock(path, resolvePath) {
  const destination = resolvePath(path);
  const directory = join(dirname(destination), `.chorus-rotation-${basename(destination)}.lock`);
  try {
    mkdirSync(directory, { mode: 0o700 });
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
    const locked = new Error(credentialLockMessage);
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
    if (resolvePath(path) !== destination) {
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
  const lock = deps.acquireLock ? deps.acquireLock(path) : acquireWriterLock(path);
  try {
    // Existing writers rename over their configured path, including symbolic links.
    return edit(path);
  } finally {
    lock.release();
  }
}

function acquireWriterLock(path) {
  try {
    return acquireCredentialFileLock(path);
  } catch (error) {
    // A writer can replace its symlink even when rotation cannot lock the read-only target.
    if (!isCredentialLockPermissionError(error) ||
        !lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink()) throw error;
    return acquirePathLock(path, canonicalParentPath);
  }
}
