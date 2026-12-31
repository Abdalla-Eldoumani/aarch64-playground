/** A file's name and its bytes. */
export type WrittenFile = [name: string, data: Uint8Array];

/** The files' exports as a wasm build has them: those with a question mark are
 *  absent on one that predates them, and no file is kept for the next run. */
export interface FileExports {
  take_changed_files?(): string[];
  take_refused_files?(): string[];
  put_back_vfs_file?(path: string, data: Uint8Array): boolean;
  upload_vfs_file(path: string, data: Uint8Array): boolean;
  read_vfs_file(path: string): Uint8Array;
}

/** The files the program wrote since the last call, read the same way by the
 *  worker and the main-thread backend. */
export function takeWrittenFiles(emu: FileExports): WrittenFile[] {
  return (emu.take_changed_files?.() ?? []).map((name) => [name, emu.read_vfs_file(name)]);
}

/** The files sent to the machine since the last call that it had no room for. */
export const takeRefusedFiles = (emu: FileExports): string[] => emu.take_refused_files?.() ?? [];

/** Put back what the page held copies of (EmulatorState's putFilesBack), the
 *  same way in both backends. */
export function putFilesBack(emu: FileExports, files: WrittenFile[]): void {
  for (const [name, data] of files) {
    if (emu.put_back_vfs_file) emu.put_back_vfs_file(name, data);
    else emu.upload_vfs_file(name, data);
  }
}
