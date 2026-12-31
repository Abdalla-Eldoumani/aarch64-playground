import type { DispatchContext } from "@/lib/terminal/dispatch";

/** `cp` and `mv` of a stand-in terminal, over its own reads and writes. */
export const copyVfs =
  (ctx: () => Pick<DispatchContext, "readVfs" | "writeVfs" | "deleteVfs">): DispatchContext["copyVfs"] =>
  async (from, to, isMoved) => {
    const body = await ctx().readVfs(from);
    if (body === undefined) return "no such file in vfs";
    ctx().writeVfs(to, body);
    if (isMoved) await ctx().deleteVfs(from);
    return null;
  };
