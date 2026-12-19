// Builds every PNG / ICO icon from the SVG masters in brand/. Run: node brand/make-icons.mjs
import sharp from "sharp";
import { readFileSync, writeFileSync } from "node:fs";
const svg = (f) => readFileSync(new URL(f, import.meta.url));
const png = (f, size) => sharp(svg(f), { density: 72 * (size / 96) * 2 }).resize(size, size).png().toBuffer();
writeFileSync("public/icon-192.png", await png("logo.svg", 192));
writeFileSync("public/icon-512.png", await png("logo.svg", 512));
writeFileSync("public/icon-maskable-512.png", await png("logo-maskable.svg", 512));
writeFileSync("public/badge-96.png", await png("badge.svg", 96));
writeFileSync("src/app/apple-icon.png", await png("logo-maskable.svg", 180)); // iOS rounds the corners itself
// favicon.ico with 16, 32 and 48 px PNG images inside
const sizes = [16, 32, 48];
const imgs = await Promise.all(sizes.map((s) => png("logo.svg", s)));
const head = Buffer.alloc(6 + 16 * sizes.length);
head.writeUInt16LE(0, 0); head.writeUInt16LE(1, 2); head.writeUInt16LE(sizes.length, 4);
let off = head.length;
sizes.forEach((s, i) => {
  const e = 6 + 16 * i;
  head.writeUInt8(s, e); head.writeUInt8(s, e + 1); head.writeUInt8(0, e + 2); head.writeUInt8(0, e + 3);
  head.writeUInt16LE(1, e + 4); head.writeUInt16LE(32, e + 6);
  head.writeUInt32LE(imgs[i].length, e + 8); head.writeUInt32LE(off, e + 12);
  off += imgs[i].length;
});
writeFileSync("src/app/favicon.ico", Buffer.concat([head, ...imgs]));
console.log("icons written");
