export function safeExportName(value: string): string {
  return (
    value
      .replace(/[<>:"/\\|?*\u0000-\u001f]/gu, '-')
      .replace(/\.+$/u, '')
      .slice(0, 90)
      .trim() || '听写'
  );
}
