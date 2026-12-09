// Minimal BSON codec for the Avalonia designer protocol (documents, strings, doubles, int32/int64,
// booleans, binary, arrays, null). Pure module (Node Buffer only, no `vscode` import).

/** Marks a number to be written as BSON int32 instead of double. */
export class Int32 {
  constructor(readonly value: number) {}
}

/** Marks a number to be written as BSON int64. */
export class Int64 {
  constructor(readonly value: number | bigint) {}
}

export type BsonValue = string | number | boolean | null | Int32 | Int64 | Uint8Array | BsonValue[] | BsonDocument;
export interface BsonDocument {
  [key: string]: BsonValue | undefined;
}

const enum BsonType {
  Double = 0x01,
  String = 0x02,
  Document = 0x03,
  Array = 0x04,
  Binary = 0x05,
  Undefined = 0x06,
  Boolean = 0x08,
  DateTime = 0x09,
  Null = 0x0a,
  Int32 = 0x10,
  Timestamp = 0x11,
  Int64 = 0x12,
}

export function encodeBson(document: BsonDocument): Buffer {
  const parts: Buffer[] = [];
  for (const [key, value] of Object.entries(document)) {
    if (value !== undefined) {
      parts.push(encodeElement(key, value));
    }
  }
  const body = Buffer.concat(parts);
  const header = Buffer.alloc(4);
  header.writeInt32LE(body.length + 5);
  return Buffer.concat([header, body, Buffer.from([0])]);
}

const MAX_BSON_DEPTH = 64;

function cstring(text: string): Buffer {
  if (text.includes('\0')) {
    throw new Error('BSON field names cannot contain NUL characters.');
  }
  return Buffer.concat([Buffer.from(text, 'utf8'), Buffer.from([0])]);
}

function encodeElement(key: string, value: BsonValue): Buffer {
  const name = cstring(key);
  if (value === null) {
    return Buffer.concat([Buffer.from([BsonType.Null]), name]);
  }
  if (typeof value === 'string') {
    const text = Buffer.from(value, 'utf8');
    const length = Buffer.alloc(4);
    length.writeInt32LE(text.length + 1);
    return Buffer.concat([Buffer.from([BsonType.String]), name, length, text, Buffer.from([0])]);
  }
  if (typeof value === 'number') {
    const data = Buffer.alloc(8);
    data.writeDoubleLE(value);
    return Buffer.concat([Buffer.from([BsonType.Double]), name, data]);
  }
  if (typeof value === 'boolean') {
    return Buffer.concat([Buffer.from([BsonType.Boolean]), name, Buffer.from([value ? 1 : 0])]);
  }
  if (value instanceof Int32) {
    const data = Buffer.alloc(4);
    data.writeInt32LE(value.value);
    return Buffer.concat([Buffer.from([BsonType.Int32]), name, data]);
  }
  if (value instanceof Int64) {
    const data = Buffer.alloc(8);
    data.writeBigInt64LE(BigInt(value.value));
    return Buffer.concat([Buffer.from([BsonType.Int64]), name, data]);
  }
  if (value instanceof Uint8Array) {
    const header = Buffer.alloc(5);
    header.writeInt32LE(value.length);
    header[4] = 0; // generic binary subtype
    return Buffer.concat([Buffer.from([BsonType.Binary]), name, header, Buffer.from(value.buffer, value.byteOffset, value.byteLength)]);
  }
  if (Array.isArray(value)) {
    const asDocument: BsonDocument = {};
    value.forEach((item, index) => (asDocument[String(index)] = item));
    return Buffer.concat([Buffer.from([BsonType.Array]), name, encodeBson(asDocument)]);
  }
  return Buffer.concat([Buffer.from([BsonType.Document]), name, encodeBson(value)]);
}

export type DecodedValue = string | number | boolean | null | undefined | Uint8Array | DecodedValue[] | DecodedDocument;
export interface DecodedDocument {
  [key: string]: DecodedValue;
}

/** Decodes a BSON document. Binary values are returned as views into `buffer` (no copy). */
export function decodeBson(buffer: Buffer, offset = 0): DecodedDocument {
  return decodeDocument(buffer, offset, buffer.length, 0).value;
}

function decodeDocument(buffer: Buffer, offset: number, limit: number, depth: number): { value: DecodedDocument; end: number } {
  if (depth > MAX_BSON_DEPTH) {
    throw new Error(`BSON nesting depth exceeded ${MAX_BSON_DEPTH}.`);
  }
  if (offset < 0 || offset + 5 > limit) {
    throw new Error(`Truncated BSON document header at ${offset}.`);
  }
  const length = buffer.readInt32LE(offset);
  const end = offset + length;
  if (length < 5 || end > limit) {
    throw new Error(`Invalid BSON document length ${length} at ${offset}.`);
  }
  if (buffer[end - 1] !== 0) {
    throw new Error(`Missing BSON document NUL terminator at ${end - 1}.`);
  }
  const bodyEnd = end - 1;
  const result: DecodedDocument = {};
  let position = offset + 4;
  while (position < bodyEnd) {
    const type = buffer[position++];
    const nameEnd = buffer.indexOf(0, position);
    if (nameEnd < position || nameEnd >= bodyEnd) {
      throw new Error(`Unterminated BSON field name at ${position}.`);
    }
    const key = buffer.toString('utf8', position, nameEnd);
    position = nameEnd + 1;
    const decoded = decodeValue(buffer, type, position, bodyEnd, depth);
    Object.defineProperty(result, key, { value: decoded.value, writable: true, enumerable: true, configurable: true });
    position = decoded.end;
  }
  return { value: result, end };
}

function decodeValue(buffer: Buffer, type: number, position: number, bodyEnd: number, depth: number): { value: DecodedValue; end: number } {
  const requireBytes = (needed: number) => {
    if (needed < 0 || position + needed > bodyEnd) {
      throw new Error(`BSON value of type 0x${type.toString(16)} at ${position} exceeds document bounds.`);
    }
  };
  switch (type) {
    case BsonType.Double:
      requireBytes(8);
      return { value: buffer.readDoubleLE(position), end: position + 8 };
    case BsonType.String: {
      requireBytes(4);
      const length = buffer.readInt32LE(position);
      if (length < 1) {
        throw new Error(`Invalid BSON string length ${length} at ${position}.`);
      }
      requireBytes(4 + length);
      if (buffer[position + 4 + length - 1] !== 0) {
        throw new Error(`Missing BSON string NUL terminator at ${position + 4 + length - 1}.`);
      }
      return { value: buffer.toString('utf8', position + 4, position + 4 + length - 1), end: position + 4 + length };
    }
    case BsonType.Document:
      return decodeDocument(buffer, position, bodyEnd, depth + 1);
    case BsonType.Array: {
      const { value, end } = decodeDocument(buffer, position, bodyEnd, depth + 1);
      return {
        value: Object.keys(value)
          .sort((a, b) => Number(a) - Number(b))
          .map((k) => value[k]),
        end,
      };
    }
    case BsonType.Binary: {
      requireBytes(5);
      const length = buffer.readInt32LE(position);
      if (length < 0) {
        throw new Error(`Invalid BSON binary length ${length} at ${position}.`);
      }
      requireBytes(5 + length);
      const subtype = buffer[position + 4];
      const start = position + 5;
      // Subtype 0x02 ("old binary", used by Metsys.Bson for byte[]) repeats the length inside the payload.
      if (subtype === 0x02 && length >= 4) {
        return { value: buffer.subarray(start + 4, start + length), end: start + length };
      }
      return { value: buffer.subarray(start, start + length), end: start + length };
    }
    case BsonType.Undefined:
      return { value: undefined, end: position };
    case BsonType.Boolean:
      requireBytes(1);
      return { value: buffer[position] !== 0, end: position + 1 };
    case BsonType.DateTime:
    case BsonType.Timestamp:
    case BsonType.Int64:
      requireBytes(8);
      return { value: Number(buffer.readBigInt64LE(position)), end: position + 8 };
    case BsonType.Null:
      return { value: null, end: position };
    case BsonType.Int32:
      requireBytes(4);
      return { value: buffer.readInt32LE(position), end: position + 4 };
    default:
      throw new Error(`Unsupported BSON type 0x${type.toString(16)}.`);
  }
}
