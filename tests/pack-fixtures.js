export const places = [
  { id: "start", name: "Helsinki station", label: "Helsinki station", aliases: "Helsingfors", coords: [24.941, 60.171] },
  { id: "end", name: "Töölö destination", label: "Töölö destination, Helsinki", aliases: "Tölö", coords: [24.921, 60.182] },
  { id: "address", name: "Mannerheimintie 10", label: "Mannerheimintie 10, Helsinki", aliases: "Mannerheimvägen 10", coords: [24.938, 60.169] }
];

export function tarArchive(entries) {
  const blocks = [];
  for (const [name, bytes] of entries) {
    const header = Buffer.alloc(512);
    header.write(name, 0, 100, "utf8");
    const octal = (value, start, length) =>
      header.write(value.toString(8).padStart(length - 1, "0") + "\0", start, length, "ascii");
    octal(0o644, 100, 8);
    octal(0, 108, 8);
    octal(0, 116, 8);
    octal(bytes.length, 124, 12);
    octal(0, 136, 12);
    header.fill(32, 148, 156);
    header[156] = 48;
    header.write("ustar\0", 257, 6, "ascii");
    header.write("00", 263, 2, "ascii");
    const checksum = header.reduce((sum, byte) => sum + byte, 0);
    header.write(checksum.toString(8).padStart(6, "0") + "\0 ", 148, 8, "ascii");
    blocks.push(header, bytes, Buffer.alloc((512 - bytes.length % 512) % 512));
  }
  blocks.push(Buffer.alloc(1024));
  return Buffer.concat(blocks);
}
