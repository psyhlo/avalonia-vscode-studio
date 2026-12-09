// Helpers for inspecting preview frames in integration tests: brightness and PNG snapshots.

import { writeFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';
import type { FrameData } from '../../src/preview/designerProtocol';

/** Average luminance (0–255) and the share of strongly colored pixels, sampled on a grid. */
export function frameStats(frame: FrameData): { brightness: number; colorful: number } {
  const bgr = frame.format === 2;
  let sum = 0;
  let colorful = 0;
  let count = 0;
  const step = Math.max(1, Math.floor(Math.min(frame.width, frame.height) / 60));
  for (let y = 0; y < frame.height; y += step) {
    for (let x = 0; x < frame.width; x += step) {
      const i = y * frame.stride + x * 4;
      const r = frame.data[bgr ? i + 2 : i];
      const g = frame.data[i + 1];
      const b = frame.data[bgr ? i : i + 2];
      sum += 0.299 * r + 0.587 * g + 0.114 * b;
      if (Math.max(r, g, b) - Math.min(r, g, b) > 60) colorful++;
      count++;
    }
  }
  return { brightness: Math.round(sum / count), colorful: Math.round((1000 * colorful) / count) / 10 };
}

/** Share (0–1) of pixels that differ noticeably between two frames of the same size (1 when sizes differ). */
export function differingPixels(a: FrameData, b: FrameData): number {
  if (a.width !== b.width || a.height !== b.height) {
    return 1;
  }
  let differing = 0;
  for (let y = 0; y < a.height; y++) {
    for (let x = 0; x < a.width; x++) {
      const i = y * a.stride + x * 4;
      const j = y * b.stride + x * 4;
      if (Math.abs(a.data[i] - b.data[j]) + Math.abs(a.data[i + 1] - b.data[j + 1]) + Math.abs(a.data[i + 2] - b.data[j + 2]) > 48) {
        differing++;
      }
    }
  }
  return differing / (a.width * a.height);
}

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (const byte of bytes) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Uint8Array): Buffer {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0);
  return Buffer.concat([head, data, crc]);
}

/** Writes an RGBA PNG of the frame. */
export function savePng(frame: FrameData, file: string): void {
  const bgr = frame.format === 2;
  const raw = Buffer.alloc((frame.width * 4 + 1) * frame.height);
  for (let y = 0; y < frame.height; y++) {
    const row = y * (frame.width * 4 + 1);
    raw[row] = 0;
    for (let x = 0; x < frame.width; x++) {
      const i = y * frame.stride + x * 4;
      const o = row + 1 + x * 4;
      raw[o] = frame.data[bgr ? i + 2 : i];
      raw[o + 1] = frame.data[i + 1];
      raw[o + 2] = frame.data[bgr ? i : i + 2];
      raw[o + 3] = 255;
    }
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(frame.width, 0);
  header.writeUInt32BE(frame.height, 4);
  header[8] = 8;
  header[9] = 6;
  writeFileSync(
    file,
    Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      chunk('IHDR', header),
      chunk('IDAT', deflateSync(raw)),
      chunk('IEND', new Uint8Array()),
    ]),
  );
}
