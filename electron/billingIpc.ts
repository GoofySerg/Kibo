import { ipcMain, shell } from "electron";
import * as billing from "./supabase/billingService";

type Result<T> = { ok: true; value: T } | { ok: false; error: string };

// Registers billing IPC. Stripe secret keys never enter this process — checkout
// and portal URLs are minted by Edge Functions; here we only open them in the
// user's default browser (the chosen, Electron-safe checkout flow).
//
// hasPersonalKey() reports whether the signed-in user is on their own OpenAI key
// (in which case usage is unmetered) — resolved in main where the key lives.
export function registerBilling(hasPersonalKey: () => boolean): void {
  ipcMain.handle("kiboBilling:get-usage", async () => {
    return billing.getUsageState(hasPersonalKey());
  });

  ipcMain.handle("kiboBilling:checkout", async (): Promise<Result<true>> => {
    try {
      const url = await billing.createCheckoutUrl();
      await shell.openExternal(url);
      return { ok: true, value: true };
    } catch (error) {
      return { ok: false, error: (error as Error).message };
    }
  });

  ipcMain.handle("kiboBilling:portal", async (): Promise<Result<true>> => {
    try {
      const url = await billing.createPortalUrl();
      await shell.openExternal(url);
      return { ok: true, value: true };
    } catch (error) {
      return { ok: false, error: (error as Error).message };
    }
  });
}
