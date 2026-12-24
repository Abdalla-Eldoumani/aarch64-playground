/** A file's name and its bytes. */
export type WrittenFile = [name: string, data: Uint8Array];

/** The files' exports as a wasm build has them: `take_changed_files` is
 *  absent on one that predates it, and no file is kept for the next run. */
export interface FileExports {
  take_changed_files?(): string[];
  read_vfs_file(path: string): Uint8Array;
}

/** The files the program wrote since the last call, read the same way by the
 *  worker and the main-thread backend. */
export function takeWrittenFiles(emu: FileExports): WrittenFile[] {
  return (emu.take_changed_files?.() ?? []).map((name) => [name, emu.read_vfs_file(name)]);
}
