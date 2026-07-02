// Centralized structured logger for the main process. Replaces scattered
// console.log calls (TypeScript rules forbid raw console.log in production code).
//
// The active level is controlled by KIBO_LOG_LEVEL (debug|info|warn|error|silent),
// defaulting to "info" so existing operational logging stays visible. Callers must
// only pass safe, non-identifying diagnostics — never message text or API keys.

export type LogLevel = "debug" | "info" | "warn" | "error" | "silent";

const LEVEL_WEIGHT: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
  silent: 100
};

const LEVELS: readonly LogLevel[] = ["debug", "info", "warn", "error", "silent"];

function activeLevel(): LogLevel {
  const raw = (process.env.KIBO_LOG_LEVEL || "info").toLowerCase();
  return LEVELS.includes(raw as LogLevel) ? (raw as LogLevel) : "info";
}

function emit(level: Exclude<LogLevel, "silent">, message: string) {
  if (LEVEL_WEIGHT[level] < LEVEL_WEIGHT[activeLevel()]) {
    return;
  }

  const line = `${new Date().toISOString()} [${level}] ${message}\n`;

  // Use the streams directly rather than console.* so this module is the single
  // sanctioned logging surface in the codebase.
  if (level === "error" || level === "warn") {
    process.stderr.write(line);
  } else {
    process.stdout.write(line);
  }
}

export const logger = {
  debug: (message: string) => emit("debug", message),
  info: (message: string) => emit("info", message),
  warn: (message: string) => emit("warn", message),
  error: (message: string) => emit("error", message)
};
