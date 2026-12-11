'use strict';

/* 零依赖从 src/assets/logo.png（珊瑚徽标母版）生成 build/icon.png（512px，
   electron-builder 转换为 Windows ico，用于 exe/安装包图标）。
   托盘图标与此无关：main.js 运行时程序化绘制四象限罗盘徽章。
   母版若为不带透明通道的纯色底，按四角取色从边缘泛洪抠成透明。 */

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const SRC = path.join(__dirname, '..', 'src', 'assets', 'logo.png');

/* ---------------- PNG 解码（8bit、非隔行、RGB/RGBA） ---------------- */

function decodePng(buf) {
  const SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  if (!buf.subarray(0, 8).equals(SIG)) throw new Error('不是 PNG 文件');
  let pos = 8;
  let width = 0, height = 0, colorType = 0, bitDepth = 0, interlace = 0;
  const idat = [];
  while (pos < buf.length) {
    const len = buf.readUInt32BE(pos);
    const type = buf.toString('ascii', pos + 4, pos + 8);
    const data = buf.subarray(pos + 8, pos + 8 + len);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8]; colorType = data[9]; interlace = data[12];
    } else if (type === 'IDAT') {
      idat.push(data);
    } else if (type === 'IEND') {
      break;
    }
    pos += 12 + len;
  }
  if (bitDepth !== 8) throw new Error(`不支持的位深 ${bitDepth}`);
  if (interlace !== 0) throw new Error('不支持隔行 PNG');
  const channels = colorType === 6 ? 4 : colorType === 2 ? 3 : 0;
  if (!channels) throw new Error(`不支持的色型 ${colorType}（仅支持 RGB/RGBA）`);

  const raw = zlib.inflateSync(Buffer.concat(idat));
  const bpp = channels;
  const stride = width * bpp;
  const px = Buffer.alloc(width * height * 4);
  const prev = Buffer.alloc(stride);
  const cur = Buffer.alloc(stride);
  const paeth = (a, b, c) => {
    const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
    return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
  };
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    raw.copy(cur, 0, y * (stride + 1) + 1, (y + 1) * (stride + 1));
    for (let x = 0; x < stride; x++) {
      const left = x >= bpp ? cur[x - bpp] : 0;
      const up = prev[x];
      const ul = x >= bpp ? prev[x - bpp] : 0;
      if (filter === 1) cur[x] = (cur[x] + left) & 0xff;
      else if (filter === 2) cur[x] = (cur[x] + up) & 0xff;
      else if (filter === 3) cur[x] = (cur[x] + ((left + up) >> 1)) & 0xff;
      else if (filter === 4) cur[x] = (cur[x] + paeth(left, up, ul)) & 0xff;
    }
    for (let x = 0; x < width; x++) {
      const s = x * bpp, d = (y * width + x) * 4;
      px[d] = cur[s];
      px[d + 1] = cur[s + 1];
      px[d + 2] = cur[s + 2];
      px[d + 3] = channels === 4 ? cur[s + 3] : 255;
    }
    cur.copy(prev);
  }
  return { width, height, data: px };
}

/* ---------------- 纯色底抠透明：从四边泛洪 ---------------- */

function keyOutBackground(img) {
  const { width: w, height: h, data } = img;
  const at = (x, y) => (y * w + x) * 4;
  const corners = [at(1, 1), at(w - 2, 1), at(1, h - 2), at(w - 2, h - 2)];
  if (corners.every((i) => data[i + 3] < 16)) return false; // 已有透明底
  const bg = corners.map((i) => [data[i], data[i + 1], data[i + 2]]);
  const isBg = (i) =>
    (Math.max(data[i], data[i + 1], data[i + 2]) < 30) ||
    bg.some((c) => Math.abs(data[i] - c[0]) <= 22 && Math.abs(data[i + 1] - c[1]) <= 22 && Math.abs(data[i + 2] - c[2]) <= 22);
  const queue = [];
  for (let x = 0; x < w; x++) { queue.push(x, x + (h - 1) * w); }
  for (let y = 0; y < h; y++) { queue.push(y * w, (w - 1) + y * w); }
  const seen = new Uint8Array(w * h);
  while (queue.length) {
    const p = queue.pop();
    if (seen[p]) continue;
    seen[p] = 1;
    const i = p * 4;
    if (!isBg(i)) continue;
    data[i + 3] = 0;
    const x = p % w, y = (p - x) / w;
    if (x > 0) queue.push(p - 1);
    if (x < w - 1) queue.push(p + 1);
    if (y > 0) queue.push(p - w);
    if (y < h - 1) queue.push(p + w);
  }
  return true;
}

/* ---------------- 盒式降采样（预乘 alpha，避免暗边） ---------------- */

function downsample(src, sw, sh, tw, th) {
  const out = Buffer.alloc(tw * th * 4);
  for (let ty = 0; ty < th; ty++) {
    const y0 = Math.floor((ty * sh) / th);
    const y1 = Math.max(y0 + 1, Math.floor(((ty + 1) * sh) / th));
    for (let tx = 0; tx < tw; tx++) {
      const x0 = Math.floor((tx * sw) / tw);
      const x1 = Math.max(x0 + 1, Math.floor(((tx + 1) * sw) / tw));
      let r = 0, g = 0, b = 0, a = 0, n = 0;
      for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) {
          const i = (y * sw + x) * 4;
          const al = src[i + 3];
          r += src[i] * al; g += src[i + 1] * al; b += src[i + 2] * al; a += al; n++;
        }
      }
      const o = (ty * tw + tx) * 4;
      if (a) {
        out[o] = Math.round(r / a);
        out[o + 1] = Math.round(g / a);
        out[o + 2] = Math.round(b / a);
        out[o + 3] = Math.round(a / n);
      }
    }
  }
  return out;
}

/* ---------------- PNG 编码（RGBA8） ---------------- */

let crcTable = null;
function crc32(buf) {
  if (!crcTable) {
    crcTable = new Int32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      crcTable[n] = c;
    }
  }
  let crc = -1;
  for (let i = 0; i < buf.length; i++) crc = (crc >>> 8) ^ crcTable[(crc ^ buf[i]) & 0xff];
  return (crc ^ -1) >>> 0;
}

function pngChunk(type, data) {
  const head = Buffer.alloc(4);
  head.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([head, body, crc]);
}

function encodePng(size, rgba) {
  const rowLen = size * 4 + 1;
  const raw = Buffer.alloc(rowLen * size);
  for (let y = 0; y < size; y++) {
    raw[y * rowLen] = 0;
    rgba.copy(raw, y * rowLen + 1, y * size * 4, (y + 1) * size * 4);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

/* ---------------- 主流程 ---------------- */

const master = decodePng(fs.readFileSync(SRC));
const keyed = keyOutBackground(master);
const c = master.data;
const corner = (x, y) => c[(y * master.width + x) * 4 + 3];
console.log(`master ${master.width}x${master.height}, 底色抠图: ${keyed ? '是' : '否（已带透明）'}, 角落alpha: ${corner(1, 1)} ${corner(master.width - 2, master.height - 2)}`);

const targets = [
  { size: 512, out: path.join(__dirname, '..', 'build', 'icon.png') },
];
for (const { size, out } of targets) {
  const rgba = downsample(master.data, master.width, master.height, size, size);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, encodePng(size, rgba));
  console.log(`icon written: ${out} (${fs.statSync(out).size} bytes, ${size}px)`);
}
