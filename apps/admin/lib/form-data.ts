/** A text field from FormData ("" when absent or a file). */
export function formText(fd: FormData, name: string): string {
  const v = fd.get(name);
  return typeof v === "string" ? v : "";
}
