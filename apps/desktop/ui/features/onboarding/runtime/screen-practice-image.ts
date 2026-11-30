import { SCREEN_REPORT, isScreenGesture, screenArea, type ScreenPoint, type ScreenTool } from '../model/screen-practice.js';

const WIDTH = 800;
const ROW_HEIGHT = 80;
const HEIGHT = ROW_HEIGHT * SCREEN_REPORT.length;

export function screenPracticeImage(tool: ScreenTool, points: readonly ScreenPoint[]): string | undefined {
  if (!isScreenGesture(tool, points)) return undefined;
  const report = document.createElement('canvas');
  report.width = WIDTH;
  report.height = HEIGHT;
  const ctx = report.getContext('2d');
  if (!ctx) return undefined;

  // Use a fixed light palette and resolution for legibility in the image sent to voice.
  ctx.fillStyle = 'white';
  ctx.fillRect(0, 0, WIDTH, HEIGHT);
  ctx.textBaseline = 'middle';
  ctx.font = '24px system-ui';
  ctx.fillStyle = 'black';
  SCREEN_REPORT.forEach(({ label, value }, index) => {
    const y = ROW_HEIGHT * (index + 0.5);
    ctx.textAlign = 'left';
    ctx.fillText(label, 24, y);
    ctx.textAlign = 'right';
    ctx.fillText(value, WIDTH - 24, y);
  });

  if (tool === 'pencil') {
    ctx.strokeStyle = 'blue';
    ctx.lineWidth = 4;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.beginPath();
    points.forEach(([x, y], index) => {
      if (index === 0) ctx.moveTo(x * WIDTH / 100, y * HEIGHT / 100);
      else ctx.lineTo(x * WIDTH / 100, y * HEIGHT / 100);
    });
    ctx.stroke();
    return report.toDataURL('image/jpeg', 0.85).slice('data:image/jpeg;base64,'.length);
  }

  const area = screenArea(points);
  const x = Math.ceil(area.x * WIDTH / 100);
  const y = Math.ceil(area.y * HEIGHT / 100);
  const crop = document.createElement('canvas');
  crop.width = Math.floor((area.x + area.width) * WIDTH / 100) - x;
  crop.height = Math.floor((area.y + area.height) * HEIGHT / 100) - y;
  const cropContext = crop.getContext('2d');
  if (!cropContext) return undefined;
  cropContext.drawImage(report, x, y, crop.width, crop.height, 0, 0, crop.width, crop.height);
  return crop.toDataURL('image/jpeg', 0.85).slice('data:image/jpeg;base64,'.length);
}
