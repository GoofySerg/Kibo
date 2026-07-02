import { app, safeStorage } from "electron";
import fs from "node:fs";
import path from "node:path";
import { logger } from "../logger";

// supabase-js persists the auth session as a single JSON blob under one storage
// key. We keep that blob encrypted at rest with Electron safeStorage (OS keychain
// / DPAPI), mirroring how the OpenAI API key is stored. When OS encryption is
// unavailable we hold the session in memory ONLY and never write tokens as
// plaintext — the same fallback contract used elsewhere in the app.
//
// The renderer never sees this store; the Supabase client lives in the main
// process, so refresh/access tokens stay out of the web context entirely.

type StoreShape = Record<string, string>;

export class SecureSessionStore {
  private memory: StoreShape = {};
  private loaded = false;

  private filePath() {
    return path.join(app.getPath("userData"), "auth-session.bin");
  }

  private get encryptionAvailable() {
    return safeStorage.isEncryptionAvailable();
  }

  private load() {
    if (this.loaded) {
      return;
    }
    this.loaded = true;

    if (!this.encryptionAvailable) {
      return;
    }

    try {
      const target = this.filePath();
      if (!fs.existsSync(target)) {
        return;
      }
      const decrypted = safeStorage.decryptString(fs.readFileSync(target));
      this.memory = JSON.parse(decrypted) as StoreShape;
    } catch (error) {
      // Unreadable (e.g. encrypted under a different OS profile) — start fresh.
      logger.warn(`[kibo-auth] could not read stored session: ${(error as Error).message}`);
      this.memory = {};
    }
  }

  private persist() {
    if (!this.encryptionAvailable) {
      return; // Never write tokens unencrypted.
    }

    try {
      fs.mkdirSync(app.getPath("userData"), { recursive: true });
      fs.writeFileSync(this.filePath(), safeStorage.encryptString(JSON.stringify(this.memory)));
    } catch (error) {
      logger.warn(`[kibo-auth] could not persist session: ${(error as Error).message}`);
    }
  }

  // Arrow fields so `this` binds correctly when passed as a storage object.
  getItem = (key: string): string | null => {
    this.load();
    return this.memory[key] ?? null;
  };

  setItem = (key: string, value: string): void => {
    this.load();
    this.memory[key] = value;
    this.persist();
  };

  removeItem = (key: string): void => {
    this.load();
    delete this.memory[key];
    this.persist();
  };
}
