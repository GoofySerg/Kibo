import { app } from "electron";
import fs from "node:fs";
import path from "node:path";
import { logger } from "./logger";

// Opt-in, local-first error reporting. Disabled by default. When enabled (the
// same diagnostics toggle that controls analytics), uncaught main-process errors
// are appended as JSON lines to errors.log under userData so a crash leaves a
// breadcrumb the user can share if they choose. Nothing is uploaded.
//
// This is intentionally dependency-free and Sentry-shaped: capture()/install()
// mirror @sentry/electron's API, so swapping in the real SDK later is a localized
// change in this file only.

let enabled = false;
let installed = false;

function errorLogPath() {
  return path.join(app.getPath("userData"), "errors.log");
}

function serialize(kind: string, error: unknown) {
  const err = error as Partial<Error>;
  return JSON.stringify({
    at: new Date().toISOString(),
    kind,
    name: err?.name,
    message: err?.message ?? String(error),
    stack: err?.stack
  });
}

function persist(kind: string, error: unknown) {
  if (!enabled) {
    return;
  }

  try {
    fs.mkdirSync(app.getPath("userData"), { recursive: true });
    fs.appendFileSync(errorLogPath(), `${serialize(kind, error)}\n`, "utf8");
  } catch {
    // Never let the reporter itself throw.
  }
}

export const errorReporter = {
  setEnabled(next: boolean) {
    enabled = next;
  },

  isEnabled() {
    return enabled;
  },

  // Explicitly report a handled error with a short context label.
  capture(error: unknown, context = "manual") {
    logger.error(`[kibo-error] ${context}: ${(error as Error)?.message ?? String(error)}`);
    persist(context, error);
  },

  // Install global handlers once. Always logs; only persists when enabled.
  install() {
    if (installed) {
      return;
    }
    installed = true;

    process.on("uncaughtException", (error) => {
      logger.error(`[kibo-error] uncaughtException: ${error.message}`);
      persist("uncaughtException", error);
    });

    process.on("unhandledRejection", (reason) => {
      logger.error(`[kibo-error] unhandledRejection: ${String(reason)}`);
      persist("unhandledRejection", reason);
    });
  }
};
