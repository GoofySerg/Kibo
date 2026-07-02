import { ipcMain } from "electron";
import * as authService from "./supabase/authService";

type Send = (channel: string, ...args: unknown[]) => void;

// Registers all auth IPC handlers. Security posture: tokens never cross the IPC
// boundary — only the derived AccountState (id, email, tier, status, name) is
// exposed to the renderer. All Supabase calls execute in the main process.
export function registerAuth(send: Send): void {
  ipcMain.handle("kiboAuth:get-state", () => authService.getAccountState());

  ipcMain.handle("kiboAuth:sign-up", (_event, payload: { email: string; password: string }) =>
    authService.signUp(payload.email, payload.password)
  );

  ipcMain.handle("kiboAuth:sign-in", (_event, payload: { email: string; password: string }) =>
    authService.signInWithPassword(payload.email, payload.password)
  );

  ipcMain.handle("kiboAuth:sign-out", () => authService.signOut());

  // Push a refreshed account snapshot to the renderer on every auth change so the
  // UI restores/updates without polling.
  //
  // CRITICAL: supabase-js invokes onAuthStateChange while holding its internal
  // auth lock. Calling any auth method (getSession/getUser) synchronously from
  // here deadlocks — the nested call waits for a lock the callback still holds.
  // Defer to a fresh task so the lock is released before getAccountState runs.
  authService.onAuthChange(() => {
    setTimeout(() => {
      void authService.getAccountState().then((state) => send("kiboAuth:state", state));
    }, 0);
  });
}
