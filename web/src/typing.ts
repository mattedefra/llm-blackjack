/** "Vince is typing", "Vince and Tiff are typing", "Vince, Tiff and Marco are typing". */
export function typingText(names: readonly string[]): string | null {
  if (names.length === 0) return null;
  if (names.length === 1) return `${names[0]} is typing`;
  return `${names.slice(0, -1).join(', ')} and ${names.at(-1)} are typing`;
}
