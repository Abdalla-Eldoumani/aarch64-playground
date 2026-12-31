/**
 * The keyboard shortcut drawn inside a button ("F6", "Ctrl+K"). Hidden on
 * touch screens, which have no such keys. The `.keys` rule in globals.css
 * writes them from data-keys: as text, even aria-hidden, the visible label
 * read "assemble F6" against the name "assemble", which fails label-in-name.
 */
export function ShortcutChip({ keys, className = "" }: { keys: string; className?: string }) {
  return (
    <kbd
      aria-hidden="true"
      data-keys={keys}
      className={`keys hidden sm:inline-block [@media(pointer:coarse)]:hidden ${className}`}
    />
  );
}
