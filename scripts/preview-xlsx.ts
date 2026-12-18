import { mkdir, writeFile } from 'node:fs/promises'
import { deflateSync } from 'node:zlib'
import { renderDailyPdf, type DailyPdfInput, type PdfItem } from '../shared/pdf-renderer.js'
import { renderDailyXlsx } from '../shared/xlsx-renderer.js'

// Contoh PDF vs XLSX dari SATU input data contoh yang sama, untuk dinilai
// user sebelum wiring endpoint. Data di bawah contoh, bukan data asli.

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
  return c >>> 0
})

function crc32(buffer: Buffer): number {
  let crc = 0xffffffff
  for (const byte of buffer) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8)
  return (crc ^ 0xffffffff) >>> 0
}

function pngChunk(type: string, data: Buffer): Buffer {
  const length = Buffer.alloc(4)
  length.writeUInt32BE(data.length)
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data])
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(body))
  return Buffer.concat([length, body, crc])
}

function makePngDataUrl(width: number, height: number, paint: (x: number, y: number) => [number, number, number]): string {
  const raw = Buffer.alloc((width * 3 + 1) * height)
  for (let y = 0; y < height; y++) {
    const rowStart = y * (width * 3 + 1)
    raw[rowStart] = 0
    for (let x = 0; x < width; x++) {
      const [r, g, b] = paint(x, y)
      raw[rowStart + 1 + x * 3] = r
      raw[rowStart + 2 + x * 3] = g
      raw[rowStart + 3 + x * 3] = b
    }
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8 // bit depth
  ihdr[9] = 2 // RGB
  const png = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0)),
  ])
  return `data:image/png;base64,${png.toString('base64')}`
}

const signaturePng = (seed: number) => makePngDataUrl(200, 80, (x, y) => {
  const wave = 40 + Math.round(22 * Math.sin((x + seed * 40) / 18))
  return Math.abs(y - wave) <= 2 || Math.abs(y - (80 - wave)) <= 1 ? [20, 20, 120] : [255, 255, 255]
})
const photoPng = (base: [number, number, number]) => makePngDataUrl(160, 120, (x, y) => [
  Math.min(255, base[0] + Math.floor(x / 3)),
  Math.min(255, base[1] + Math.floor(y / 3)),
  base[2],
])

const qcSignature = 'contoh-ttd-qc'
const managerSignature = 'contoh-ttd-manajer'
const docUrls = ['contoh-foto-1', 'contoh-foto-2', 'contoh-foto-3', 'contoh-foto-4', 'contoh-foto-5']

const assets = new Map<string, string>([
  [qcSignature, signaturePng(1)],
  [managerSignature, signaturePng(2)],
  [docUrls[0], photoPng([180, 60, 60])],
  [docUrls[1], photoPng([60, 150, 70])],
  [docUrls[2], photoPng([60, 90, 180])],
  [docUrls[3], photoPng([190, 140, 40])],
  [docUrls[4], photoPng([120, 60, 170])],
])
const assetLinks = new Map(docUrls.map((url, index) => [url, `https://www.gacoanku.my.id/contoh-dokumentasi/${index + 1}`]))

function item(partial: Partial<PdfItem> & Pick<PdfItem, 'station' | 'namaProduk'>): PdfItem {
  return {
    kodeProduk: '',
    jumlahProduk: '',
    unit: 'GRAM',
    metodePemusnahan: 'DIBUANG',
    alasanPemusnahan: 'RUSAK',
    jamTanggalPemusnahan: '',
    parafQC: qcSignature,
    parafQCName: 'SAFIRA HUMAIROH',
    parafManager: managerSignature,
    parafManagerName: 'PAK BAGUS',
    dokumentasi: [],
    ...partial,
  }
}

const input: DailyPdfInput = {
  date: '2026-12-18',
  storeName: 'BEKASI KP. BULU (CONTOH)',
  storeCode: 'CKRBUL',
  publicUrl: 'https://www.gacoanku.my.id',
  checklistUrl: '',
  grouped: {
    OPENING: [
      item({ station: 'BAR', namaProduk: 'JERUK NIPIS', jumlahProduk: 20, jamTanggalPemusnahan: '07:15', dokumentasi: [docUrls[0], docUrls[1], docUrls[4]] }),
      item({ station: 'BAR', namaProduk: 'STROBERI SUSUT', jumlahProduk: 35, alasanPemusnahan: 'SUSUT' }),
      item({ station: 'BAR', namaProduk: 'APEL', jumlahProduk: 80 }),
      item({ station: 'DIMSUM', namaProduk: 'SIOMAY AYAM', jumlahProduk: 1, unit: 'PCS', jamTanggalPemusnahan: '07:40', dokumentasi: [docUrls[2]] }),
      item({ station: 'DIMSUM', namaProduk: 'UDANG KEJU', jumlahProduk: 1, unit: 'PCS' }),
    ],
    MIDDLE: [],
    CLOSING: [],
    MIDNIGHT: [
      item({ station: 'NOODLE', namaProduk: 'MIE KUNING', jumlahProduk: 250, jamTanggalPemusnahan: '01:20', dokumentasi: [docUrls[3]], parafQCName: 'PAJAR HIDAYAT', parafManagerName: 'BU NURUL' }),
      item({ station: 'NOODLE', namaProduk: 'PANGSIT', jumlahProduk: 12, unit: 'PCS', alasanPemusnahan: 'KADALUARSA', parafQCName: 'PAJAR HIDAYAT', parafManagerName: 'BU NURUL' }),
    ],
  },
  assets,
  assetLinks,
}

const outDir = new URL('../../your_files/preview-export/', import.meta.url)
await mkdir(outDir, { recursive: true })
const pdf = renderDailyPdf(input)
const xlsx = await renderDailyXlsx(input)
await writeFile(new URL('CONTOH-BA-Waste.pdf', outDir), pdf)
await writeFile(new URL('CONTOH-BA-Waste.xlsx', outDir), xlsx)
console.log(`CONTOH-BA-Waste.pdf: ${pdf.byteLength} bytes`)
console.log(`CONTOH-BA-Waste.xlsx: ${xlsx.byteLength} bytes`)
