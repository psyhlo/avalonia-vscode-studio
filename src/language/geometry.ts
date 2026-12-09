// Renders Avalonia path markup (StreamGeometry mini-language) as a small SVG for hover previews. Pure module.

export interface GeometryPreview {
  readonly svg: string;
  readonly width: number;
  readonly height: number;
}

const COMMAND = /[MmLlHhVvCcSsQqTtAaZz]/;
const MAX_GEOMETRY_LENGTH = 65_536;

/** Approximate bounds of a path (end points and control points), used for the SVG viewBox. */
export function geometryBounds(data: string): { minX: number; minY: number; maxX: number; maxY: number } | undefined {
  if (data.length > MAX_GEOMETRY_LENGTH) {
    return undefined;
  }
  const tokens = data.replace(/^\s*F[01]\s*/i, '').match(/[MmLlHhVvCcSsQqTtAaZz]|-?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g);
  if (!tokens) {
    return undefined;
  }
  let x = 0;
  let y = 0;
  let startX = 0;
  let startY = 0;
  let command = '';
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const include = (px: number, py: number) => {
    minX = Math.min(minX, px);
    minY = Math.min(minY, py);
    maxX = Math.max(maxX, px);
    maxY = Math.max(maxY, py);
  };
  let i = 0;
  const num = () => Number(tokens[i++]);
  while (i < tokens.length) {
    if (COMMAND.test(tokens[i])) {
      command = tokens[i++];
      if (command === 'Z' || command === 'z') {
        x = startX;
        y = startY;
        continue;
      }
    }
    if (!command || i >= tokens.length || COMMAND.test(tokens[i])) {
      if (!command) {
        i++;
      }
      continue;
    }
    const relative = command === command.toLowerCase();
    const ox = relative ? x : 0;
    const oy = relative ? y : 0;
    switch (command.toUpperCase()) {
      case 'M':
      case 'L':
      case 'T': {
        x = ox + num();
        y = oy + num();
        if (command.toUpperCase() === 'M') {
          startX = x;
          startY = y;
          command = relative ? 'l' : 'L';
        }
        include(x, y);
        break;
      }
      case 'H':
        x = ox + num();
        include(x, y);
        break;
      case 'V':
        y = oy + num();
        include(x, y);
        break;
      case 'C':
        include(ox + num(), oy + num());
        include(ox + num(), oy + num());
        x = ox + num();
        y = oy + num();
        include(x, y);
        break;
      case 'S':
      case 'Q':
        include(ox + num(), oy + num());
        x = ox + num();
        y = oy + num();
        include(x, y);
        break;
      case 'A': {
        const rx = Math.abs(num());
        const ry = Math.abs(num());
        i += 3; // rotation, large-arc, sweep
        const ex = ox + num();
        const ey = oy + num();
        include(ex, ey);
        // The arc may bulge by up to its radius around the end points.
        include(Math.min(x, ex) - rx, Math.min(y, ey) - ry);
        include(Math.max(x, ex) + rx, Math.max(y, ey) + ry);
        x = ex;
        y = ey;
        break;
      }
      default:
        i++;
    }
  }
  return Number.isFinite(minX) && Number.isFinite(minY) && Number.isFinite(maxX) && Number.isFinite(maxY)
    ? { minX, minY, maxX, maxY }
    : undefined;
}

const escapeAttr = (s: string) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

/** Builds an SVG that fits the path into `size` pixels, or `undefined` if the data is not path markup. */
export function geometryToSvg(data: string, size = 96, color = '#8a8a8a'): GeometryPreview | undefined {
  const trimmed = data.trim();
  if (!/^(F[01]\s*)?[Mm]/.test(trimmed)) {
    return undefined;
  }
  const bounds = geometryBounds(trimmed);
  if (!bounds) {
    return undefined;
  }
  // Avalonia's default fill rule is EvenOdd; `F1` selects NonZero.
  const evenOdd = !/^F1/i.test(trimmed);
  const path = trimmed.replace(/^F[01]\s*/i, '');
  const w = Math.max(bounds.maxX - bounds.minX, 1e-3);
  const h = Math.max(bounds.maxY - bounds.minY, 1e-3);
  const pad = Math.max(w, h) * 0.04;
  const scale = size / Math.max(w, h);
  const width = Math.max(8, Math.round(w * scale));
  const height = Math.max(8, Math.round(h * scale));
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="${bounds.minX - pad} ${bounds.minY - pad} ${w + 2 * pad} ${h + 2 * pad}">` +
    `<path d="${escapeAttr(path)}" fill="${color}" fill-rule="${evenOdd ? 'evenodd' : 'nonzero'}" stroke="${color}" stroke-width="${(Math.max(w, h) / size) * 1}"/></svg>`;
  return { svg, width, height };
}
