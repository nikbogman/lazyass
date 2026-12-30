import { deflateSync } from "node:zlib";

/** A PNG that looks a little like a screen: a coloured header, and rows under it. */
export function picture(width: number, height: number, colour: [number, number, number]): Buffer {
  const line = (y: number) => {
    const isRow = y > 90 && y % 80 < 60;
    const pixels = Array.from({ length: width }, (_, x) =>
      y < 70 ? colour : isRow && x > 16 && x < width - 16 ? [226, 222, 236] : [250, 249, 253],
    );
    return [0, ...pixels.flat()];
  };
  const chunk = (type: string, data: Uint8Array) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const [size, sum] = [Buffer.alloc(4), Buffer.alloc(4)];
    size.writeUInt32BE(data.length);
    sum.writeUInt32BE(Bun.hash.crc32(body));
    return Buffer.concat([size, body, sum]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2], 8); // 8 bits for each of red, green and blue
  const lines = Buffer.from(Array.from({ length: height }, (_, y) => line(y)).flat());
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(lines)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}
