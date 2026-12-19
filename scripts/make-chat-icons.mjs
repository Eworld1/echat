// Makes the Echat Chat app icons from the owner's official logo (no redrawing): cuts the green rounded square
// out of its white background and saves every size. The shape-safe (maskable) and iPhone versions fill the
// outside with the logo's own green, so Android's round / squircle shapes never show white corners.
// Run:  node scripts/make-chat-icons.mjs brand/echat-chat-logo-original.jpg public/chat
// Needs Google Chrome (set CHROME_PATH if it is not in the usual place).
import { createRequire } from 'node:module';
import fs from 'node:fs';
const puppeteer = createRequire(import.meta.url)('puppeteer-core');
const [src, outDir] = process.argv.slice(2);
const b64 = fs.readFileSync(src).toString('base64');
const browser = await puppeteer.launch({ executablePath: process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: 'new' });
const page = await browser.newPage();
const files = await page.evaluate(async b64 => {
  const img = new Image(); img.src = 'data:image/jpeg;base64,' + b64; await img.decode();
  const W = img.width, H = img.height;
  const c = document.createElement('canvas'); c.width = W; c.height = H; const g = c.getContext('2d'); g.drawImage(img, 0, 0);
  const data = g.getImageData(0, 0, W, H); const d = data.data;
  const greenness = i => d[i + 1] - Math.max(d[i], d[i + 2] * 0.6); // strong for the green square
  // Bounds of the green square.
  let minX = W, minY = H, maxX = 0, maxY = 0;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const i = (y * W + x) * 4; if (greenness(i) > 60 && d[i + 1] > 90) { if (x < minX) minX = x; if (x > maxX) maxX = x; if (y < minY) minY = y; if (y > maxY) maxY = y; } }
  const size = Math.max(maxX - minX, maxY - minY) + 1;
  const cx = Math.round((minX + maxX) / 2), cy = Math.round((minY + maxY) / 2);
  const x0 = cx - Math.floor(size / 2), y0 = cy - Math.floor(size / 2);
  // Outside the square = everything reachable from the crop edges that is not green (white + soft shadow).
  const crop = document.createElement('canvas'); crop.width = size; crop.height = size; const cg = crop.getContext('2d');
  cg.drawImage(c, x0, y0, size, size, 0, 0, size, size);
  const cd = cg.getImageData(0, 0, size, size); const p = cd.data;
  const isGreen = i => (p[i + 1] - Math.max(p[i], p[i + 2] * 0.6)) > 25;
  const outside = new Uint8Array(size * size); const stack = [];
  for (let k = 0; k < size; k++) stack.push(k, (size - 1) * size + k, k * size, k * size + size - 1);
  while (stack.length) { const q = stack.pop(); if (outside[q]) continue; const i = q * 4; if (isGreen(i)) continue; outside[q] = 1; const x = q % size, y = (q / size) | 0; if (x > 0) stack.push(q - 1); if (x < size - 1) stack.push(q + 1); if (y > 0) stack.push(q - size); if (y < size - 1) stack.push(q + size); }
  // Soft edge: pixels next to the outside keep alpha by how green they are.
  for (let q = 0; q < size * size; q++) {
    const i = q * 4;
    if (outside[q]) { p[i + 3] = 0; continue; }
    const x = q % size, y = (q / size) | 0;
    const nearOut = (x > 0 && outside[q - 1]) || (x < size - 1 && outside[q + 1]) || (y > 0 && outside[q - size]) || (y < size - 1 && outside[q + size]);
    if (nearOut) { const gn = p[i + 1] - Math.max(p[i], p[i + 2] * 0.6); p[i + 3] = Math.max(0, Math.min(255, Math.round((gn / 90) * 255))); }
  }
  cg.putImageData(cd, 0, 0);
  // Full-bleed copy (shape-safe / iPhone): drop the light blended edge pixels (4 px) so the green fill meets the green.
  const solid = document.createElement('canvas'); solid.width = size; solid.height = size; const sg = solid.getContext('2d');
  const sd = sg.createImageData(size, size); const sp = sd.data; sp.set(p);
  const dist = new Int32Array(size * size).fill(1e9); const queue = [];
  for (let q = 0; q < size * size; q++) if (outside[q]) { dist[q] = 0; queue.push(q); }
  for (let h = 0; h < queue.length; h++) { const q = queue[h]; if (dist[q] >= 12) continue; const x = q % size, y = (q / size) | 0;
    for (const n of [x > 0 ? q - 1 : -1, x < size - 1 ? q + 1 : -1, y > 0 ? q - size : -1, y < size - 1 ? q + size : -1]) if (n >= 0 && dist[n] > dist[q] + 1) { dist[n] = dist[q] + 1; queue.push(n); } }
  for (let q = 0; q < size * size; q++) sp[q * 4 + 3] = Math.round(255 * Math.max(0, Math.min(1, (dist[q] - 3) / 9)));
  sg.putImageData(sd, 0, 0);
  // The logo's own green at its top-left and bottom-right (for the shape-safe / iPhone versions).
  // Average a small patch inside the square, then extend the line between two patches out to the corners.
  const patch = f => { let r = 0, g2 = 0, b = 0, n = 0; const c0 = Math.round(f * size); for (let y = c0 - 6; y <= c0 + 6; y++) for (let x = c0 - 6; x <= c0 + 6; x++) { const i = (y * size + x) * 4; r += p[i]; g2 += p[i + 1]; b += p[i + 2]; n++; } return [r / n, g2 / n, b / n]; };
  const a = patch(0.2), z = patch(0.8);
  const at = t => `rgb(${a.map((v, k) => Math.round(Math.max(0, Math.min(255, v + (z[k] - v) * ((t - 0.2) / 0.6))))).join(',')})`;
  const light = at(0), dark = at(1);
  const out = {};
  const save = (name, s, full) => {
    const k = document.createElement('canvas'); k.width = s; k.height = s; const kg = k.getContext('2d');
    kg.imageSmoothingQuality = 'high';
    if (full) { const gr = kg.createLinearGradient(0, 0, s, s); gr.addColorStop(0, light); gr.addColorStop(1, dark); kg.fillStyle = gr; kg.fillRect(0, 0, s, s); }
    kg.drawImage(full ? solid : crop, 0, 0, s, s);
    out[name] = k.toDataURL('image/png').split(',')[1];
  };
  save('icon-512.png', 512, false); save('icon-192.png', 192, false); save('logo-256.png', 256, false); save('favicon-48.png', 48, false);
  save('icon-maskable-512.png', 512, true); save('icon-maskable-192.png', 192, true); save('apple-touch-icon.png', 180, true);
  return { out, info: { minX, minY, maxX, maxY, size, light, dark } };
}, b64);
fs.mkdirSync(outDir, { recursive: true });
for (const [name, data] of Object.entries(files.out)) fs.writeFileSync(`${outDir}/${name}`, Buffer.from(data, 'base64'));
console.log(JSON.stringify(files.info));
await browser.close();
