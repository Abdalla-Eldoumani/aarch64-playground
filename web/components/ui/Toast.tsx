"use client";

import { type ReactNode, useMemo } from "react";
import toast, { Toaster } from "react-hot-toast";

interface ToastApi {
  /** Something was done (a tick). `low` puts it over the code on a phone,
   *  whose top corner is where the file tabs are. */
  show: (message: string, low?: boolean) => void;
  /** Explicit success toast with a check-mark icon. */
  success: (message: string) => void;
  /** Error toast with the cross icon and a longer dwell time. */
  error: (message: string) => void;
  /** Neutral / informational toast (no icon). */
  info: (message: string) => void;
}

/**
 * Mounts the global `<Toaster />` and renders children. The queue and the
 * animation are react-hot-toast's.
 */
export function ToastHost({ children }: { children: ReactNode }) {
  return (
    <>
      {children}
      <Toaster
        position="top-right"
        toastOptions={{
          duration: 3000,
          className: "text-button font-medium",
          // A slip of paper on the desk. Written as styles because the
          // library sets its own there, which a class would lose to.
          style: {
            background: "var(--paper)",
            color: "var(--ink)",
            border: "1px solid var(--edge)",
            padding: "8px 12px",
            borderRadius: "var(--radius-card)",
            boxShadow: "var(--lift)",
          },
          success: {
            iconTheme: {
              primary: "var(--pen)",
              secondary: "var(--paper)",
            },
          },
          error: {
            duration: 5000,
            iconTheme: {
              primary: "var(--pencil)",
              secondary: "var(--paper)",
            },
          },
        }}
      />
    </>
  );
}

/**
 * Hook returning the toast API. Prefer `success` / `error` / `info`: each
 * carries its own icon and dwell time.
 */
export function useToast(): ToastApi {
  return useMemo<ToastApi>(
    () => ({
      // Above the phone's status line, run row and view tabs.
      show: (m, low) =>
        toast.success(m, low ? { position: "bottom-center", style: { marginBottom: "10rem" } } : undefined),
      success: (m) => toast.success(m),
      error: (m) => toast.error(m),
      info: (m) => toast(m),
    }),
    [],
  );
}
