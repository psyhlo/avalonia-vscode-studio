// Avalonia designer ("avalonia-remote") protocol: message ids, framing and typed messages.
// Wire format, verified against Avalonia.Designer.HostApp 12.x: int32 LE body length, 16-byte .NET GUID
// (Guid.ToByteArray layout) identifying the message type, then a BSON document. Pure module.

import { decodeBson, encodeBson, Int32, Int64, type BsonDocument, type DecodedDocument } from './bson';

export const MessageIds = {
  startDesignerSession: '854887CF-2694-4EB6-B499-7461B6FB96C7',
  updateXaml: '9AEC9A2E-6315-4066-B4BA-E9A9EFD0F8CC',
  updateXamlResult: 'B7A70093-0C5D-47FD-9261-22086D43A2E2',
  htmlTransportStarted: '53778004-78FA-4381-8EC3-176A6F2328B6',
  clientRenderInfo: '7A3C25D3-3652-438D-8EF1-86E942CC96C0',
  clientSupportedPixelFormats: '63481025-7016-43FE-BADC-F2FD0F88609E',
  clientViewportAllocated: 'BD7A8DE6-3DB8-4A13-8583-D6D4AB189A31',
  frame: 'F58313EE-FE69-4536-819D-F52EDF201A0E',
  frameReceived: '68014F8A-289D-4851-8D34-5367EDA7F827',
  measureViewport: '6E3C5310-E2B1-4C3D-8688-01183AA48C5B',
  requestViewportResize: '9B47B3D8-61DF-4C38-ACD4-8C1BB72554AC',
  pointerMoved: '6228F0B9-99F2-4F62-A621-414DA2881648',
  pointerPressed: '7E9E2818-F93F-411A-800E-6B1AEB11DA46',
  pointerReleased: '4ADC84EE-E7C8-4BCF-986C-DE3A2F78EDE4',
  scroll: '79301A05-F02D-4B90-BB39-472563B504AE',
  textInput: 'C174102E-7405-4594-916F-B10B8248A17D',
} as const;

export type MessageName = keyof typeof MessageIds;

export const enum PixelFormat {
  Rgb565 = 0,
  Rgba8888 = 1,
  Bgra8888 = 2,
}

/** `InputModifiers` of the protocol. */
export const enum InputModifier {
  Alt = 0,
  Control = 1,
  Shift = 2,
  Windows = 3,
  LeftMouseButton = 4,
  RightMouseButton = 5,
  MiddleMouseButton = 6,
}

export const enum MouseButton {
  None = 0,
  Left = 1,
  Right = 2,
  Middle = 3,
}

/** .NET `Guid.ToByteArray()` layout: the first three groups are little-endian. */
export function guidToBytes(guid: string): Buffer {
  const hex = Buffer.from(guid.replace(/-/g, ''), 'hex');
  if (hex.length !== 16) {
    throw new Error(`Invalid GUID: ${guid}`);
  }
  return Buffer.concat([
    Buffer.from(hex.subarray(0, 4)).reverse(),
    Buffer.from(hex.subarray(4, 6)).reverse(),
    Buffer.from(hex.subarray(6, 8)).reverse(),
    hex.subarray(8),
  ]);
}

const nameById = new Map<string, MessageName>(
  (Object.entries(MessageIds) as [MessageName, string][]).map(([name, id]) => [guidToBytes(id).toString('hex'), name]),
);

export function encodeMessage(name: MessageName, body: BsonDocument): Buffer {
  const document = encodeBson(body);
  const length = Buffer.alloc(4);
  length.writeInt32LE(document.length);
  return Buffer.concat([length, guidToBytes(MessageIds[name]), document]);
}

export interface IncomingMessage {
  /** Undefined for message types this client does not know. */
  readonly name: MessageName | undefined;
  readonly body: DecodedDocument;
}

const MAX_MESSAGE_BYTES = 128 * 1024 * 1024;

/** Reassembles framed messages from a TCP byte stream. */
export class MessageReader {
  private chunks: Buffer[] = [];
  private buffered = 0;

  push(chunk: Buffer): IncomingMessage[] {
    this.chunks.push(chunk);
    this.buffered += chunk.length;
    const messages: IncomingMessage[] = [];
    for (;;) {
      if (this.buffered < 20) {
        break;
      }
      const head = this.peek(20);
      const length = head.readInt32LE(0);
      if (length < 0 || length > MAX_MESSAGE_BYTES) {
        throw new Error(`Invalid designer message length ${length}.`);
      }
      if (this.buffered < 20 + length) {
        break;
      }
      const frame = this.take(20 + length);
      const name = nameById.get(frame.subarray(4, 20).toString('hex'));
      messages.push({ name, body: decodeBson(frame, 20) });
    }
    return messages;
  }

  private peek(count: number): Buffer {
    if (this.chunks[0].length >= count) {
      return this.chunks[0].subarray(0, count);
    }
    const header = Buffer.allocUnsafe(count);
    let written = 0;
    for (const chunk of this.chunks) {
      const copy = Math.min(chunk.length, count - written);
      chunk.copy(header, written, 0, copy);
      written += copy;
      if (written >= count) {
        break;
      }
    }
    return header;
  }

  private take(count: number): Buffer {
    const all = this.chunks.length === 1 ? this.chunks[0] : Buffer.concat(this.chunks);
    const taken = all.subarray(0, count);
    const rest = all.subarray(count);
    // Copy small remainders so a few trailing bytes do not pin an entire multi-megabyte frame buffer.
    this.chunks = rest.length > 0 ? [rest.length * 2 < all.length ? Buffer.from(rest) : rest] : [];
    this.buffered = rest.length;
    return taken;
  }
}

// ----- Typed helpers ----------------------------------------------------------------------------

export function updateXaml(xaml: string, assemblyPath: string, xamlFileProjectPath: string): Buffer {
  return encodeMessage('updateXaml', { Xaml: xaml, AssemblyPath: assemblyPath, XamlFileProjectPath: xamlFileProjectPath });
}

export function supportedPixelFormats(formats: readonly PixelFormat[]): Buffer {
  return encodeMessage('clientSupportedPixelFormats', { Formats: formats.map((f) => new Int32(f)) });
}

export function renderInfo(dpi: number): Buffer {
  return encodeMessage('clientRenderInfo', { DpiX: dpi, DpiY: dpi });
}

export function viewportAllocated(width: number, height: number, dpi: number): Buffer {
  return encodeMessage('clientViewportAllocated', { Width: width, Height: height, DpiX: dpi, DpiY: dpi });
}

export function frameReceived(sequenceId: number): Buffer {
  return encodeMessage('frameReceived', { SequenceId: new Int64(sequenceId) });
}

function modifiers(list: readonly InputModifier[]): Int32[] {
  return list.map((m) => new Int32(m));
}

export function pointerMoved(x: number, y: number, mods: readonly InputModifier[]): Buffer {
  return encodeMessage('pointerMoved', { X: x, Y: y, Modifiers: modifiers(mods) });
}

export function pointerPressed(button: MouseButton, x: number, y: number, mods: readonly InputModifier[]): Buffer {
  return encodeMessage('pointerPressed', { Button: new Int32(button), X: x, Y: y, Modifiers: modifiers(mods) });
}

export function pointerReleased(button: MouseButton, x: number, y: number, mods: readonly InputModifier[]): Buffer {
  return encodeMessage('pointerReleased', { Button: new Int32(button), X: x, Y: y, Modifiers: modifiers(mods) });
}

export function scroll(x: number, y: number, deltaX: number, deltaY: number, mods: readonly InputModifier[]): Buffer {
  return encodeMessage('scroll', { X: x, Y: y, DeltaX: deltaX, DeltaY: deltaY, Modifiers: modifiers(mods) });
}

export function textInput(text: string): Buffer {
  return encodeMessage('textInput', { Text: text, Modifiers: [] });
}

export interface FrameData {
  readonly sequenceId: number;
  readonly format: PixelFormat;
  readonly width: number;
  readonly height: number;
  readonly stride: number;
  readonly dpiX: number;
  readonly data: Uint8Array;
}

const nonNegativeFinite = (value: unknown, fallback = 0): number => {
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
};

export function readFrame(body: DecodedDocument): FrameData {
  const rawData = body.Data instanceof Uint8Array ? body.Data : new Uint8Array();
  return {
    sequenceId: Number.isFinite(Number(body.SequenceId)) ? Number(body.SequenceId) : 0,
    format: Number(body.Format ?? PixelFormat.Rgba8888) as PixelFormat,
    width: Math.trunc(nonNegativeFinite(body.Width, 0)),
    height: Math.trunc(nonNegativeFinite(body.Height, 0)),
    stride: Math.trunc(nonNegativeFinite(body.Stride, 0)),
    dpiX: nonNegativeFinite(body.DpiX, 96) || 96,
    // Copy pixel payload out of the shared transport buffer so large frames do not pin transport slabs.
    data: rawData.byteLength > 0 ? Uint8Array.from(rawData) : rawData,
  };
}

export interface XamlResult {
  readonly error?: string;
  readonly exceptionType?: string;
  readonly message?: string;
  readonly line?: number;
  readonly column?: number;
}

export function readXamlResult(body: DecodedDocument): XamlResult {
  const exception = body.Exception as DecodedDocument | null | undefined;
  return {
    error: (body.Error as string | null) ?? undefined,
    exceptionType: (exception?.ExceptionType as string | null) ?? undefined,
    message: (exception?.Message as string | null) ?? undefined,
    line: typeof exception?.LineNumber === 'number' ? exception.LineNumber : undefined,
    column: typeof exception?.LinePosition === 'number' ? exception.LinePosition : undefined,
  };
}
