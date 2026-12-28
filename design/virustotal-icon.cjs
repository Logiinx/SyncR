// Draws src-tauri/icons/virustotal.ico (Explorer's "Analyze with VirusTotal"): VirusTotal's sign in blue, each
// size drawn on its own so it stays sharp. Run: node design/virustotal-icon.cjs
const outer = [[10.87, 12], [0, 22.68], [24, 22.68], [24, 1.32], [0, 1.32]]
const inner = [[21.6, 20.52], [5.28, 20.52], [13.917, 12.072], [5.28, 3.48], [21.6, 3.48]]
const inside = (p, x, y) => {
  let r = false
  for (let i = 0, j = p.length - 1; i < p.length; j = i++) {
    const [xi, yi] = p[i], [xj, yj] = p[j]
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) r = !r
  }
  return r
}
const image = n => {
  const mask = Math.ceil(n / 32) * 4 * n, b = Buffer.alloc(40 + n * n * 4 + mask), N = 16
  b.writeUInt32LE(40, 0); b.writeInt32LE(n, 4); b.writeInt32LE(n * 2, 8); b.writeUInt16LE(1, 12); b.writeUInt16LE(32, 14)
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    let hit = 0
    for (let i = 0; i < N * N; i++) {
      const u = ((x + ((i % N) + 0.5) / N) * 24) / n, v = ((y + (Math.floor(i / N) + 0.5) / N) * 24) / n
      if (inside(outer, u, v) && !inside(inner, u, v)) hit++
    }
    b.set([0xff, 0x74, 0x5b, Math.round((hit * 255) / (N * N))], 40 + ((n - 1 - y) * n + x) * 4)
  }
  return b
}
const sizes = [16, 20, 24, 28, 32, 40, 48], images = sizes.map(image)
const head = Buffer.alloc(6 + 16 * sizes.length)
head.writeUInt16LE(1, 2); head.writeUInt16LE(sizes.length, 4)
let at = head.length
images.forEach((im, i) => {
  const o = 6 + 16 * i
  head[o] = head[o + 1] = sizes[i]
  head.writeUInt16LE(1, o + 4); head.writeUInt16LE(32, o + 6); head.writeUInt32LE(im.length, o + 8); head.writeUInt32LE(at, o + 12)
  at += im.length
})
require('fs').writeFileSync(require('path').join(__dirname, '../src-tauri/icons/virustotal.ico'), Buffer.concat([head, ...images]))
