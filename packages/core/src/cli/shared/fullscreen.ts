let active = false;

export function enterFullscreen(): void {
  if (active || process.env.EXEC_NO_FULLSCREEN === '1' || !process.stdout.isTTY) return;
  process.stdout.write('\x1b[?1049h\x1b[?25l');
  active = true;
}

export function exitFullscreen(): void {
  if (!active || !process.stdout.isTTY) return;
  process.stdout.write('\x1b[?25h\x1b[?1049l');
  active = false;
}
