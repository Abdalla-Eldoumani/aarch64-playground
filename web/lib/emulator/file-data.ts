/** A file's name and its bytes. */
export type WrittenFile = [name: string, data: Uint8Array];

/** The files' exports as a wasm build has them: `take_changed_files` and
 *  `put_back_vfs_file` are absent on one that predates them, and no file is
 *  kept for the next run. */
export interface FileExports {
  take_changed_files?(): string[];
  put_back_vfs_file?(path: string, data: Uint8Array): boolean;
  upload_vfs_file(path: string, data: Uint8Array): void;
  read_vfs_file(path: string): Uint8Array;
}

/** The files the program wrote since the last call, read the same way by the
 *  worker and the main-thread backend. */
export function takeWrittenFiles(emu: FileExports): WrittenFile[] {
  return (emu.take_changed_files?.() ?? []).map((name) => [name, emu.read_vfs_file(name)]);
}

/** Put a file on the machine, the same way in both backends. What `isCopy`
 *  means is with EmulatorState's uploadVfsFile. */
export function uploadFile(emu: FileExports, path: string, data: Uint8Array, isCopy?: boolean): void {
  if (isCopy && emu.put_back_vfs_file) emu.put_back_vfs_file(path, data);
  else emu.upload_vfs_file(path, data);
}
