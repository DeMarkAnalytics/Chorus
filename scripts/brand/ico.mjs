// An .ico file is a short table followed by the pictures. Browsers accept PNG pictures in it.
const HEADER = 6;
const ENTRY = 16;

/** @param {{ size: number, png: Buffer }[]} pictures square pictures up to 256 px */
export function makeIco(pictures) {
  const table = Buffer.alloc(HEADER + ENTRY * pictures.length);
  table.writeUInt16LE(1, 2); // 1 = icon
  table.writeUInt16LE(pictures.length, 4);
  let offset = table.length;
  pictures.forEach(({ size, png }, i) => {
    const at = HEADER + ENTRY * i;
    table.writeUInt8(size % 256, at); // 0 stands for 256
    table.writeUInt8(size % 256, at + 1);
    table.writeUInt16LE(1, at + 4); // color planes
    table.writeUInt16LE(32, at + 6); // bits per pixel
    table.writeUInt32LE(png.length, at + 8);
    table.writeUInt32LE(offset, at + 12);
    offset += png.length;
  });
  return Buffer.concat([table, ...pictures.map(({ png }) => png)]);
}

export function readIco(ico) {
  return Array.from({ length: ico.readUInt16LE(4) }, (_, i) => {
    const at = HEADER + ENTRY * i;
    const offset = ico.readUInt32LE(at + 12);
    return { size: ico.readUInt8(at) || 256, png: ico.subarray(offset, offset + ico.readUInt32LE(at + 8)) };
  });
}
