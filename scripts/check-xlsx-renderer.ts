import assert from 'node:assert/strict'
import ExcelJS from 'exceljs'
import { buildXlsxFilename, renderDailyXlsx } from '../shared/xlsx-renderer.js'
import type { DailyPdfInput } from '../shared/pdf-renderer.js'

assert.equal(buildXlsxFilename('CKRBUL', '2026-12-18'), 'BA Waste CKRBUL - 18122026.xlsx')
assert.equal(buildXlsxFilename('CKR\r\nX', '2026-12-18'), 'BA Waste CKR_X - 18122026.xlsx')

const input: DailyPdfInput = {
  date: '2026-12-18',
  storeName: 'BEKASI KP. BULU (CONTOH)',
  storeCode: 'CKRBUL',
  publicUrl: 'https://www.gacoanku.my.id',
  checklistUrl: '',
  grouped: {
    OPENING: [
      {
        station: 'BAR', namaProduk: 'JERUK NIPIS', kodeProduk: '', jumlahProduk: 20, unit: 'GRAM',
        metodePemusnahan: 'DIBUANG', alasanPemusnahan: 'RUSAK', jamTanggalPemusnahan: '07:15',
        parafQC: '', parafQCName: 'PAJAR HIDAYAT', parafManager: '', parafManagerName: 'SUSANTI',
        dokumentasi: ['contoh-foto-1'],
      },
      {
        station: 'BAR', namaProduk: 'APEL', kodeProduk: 'LOT-9', jumlahProduk: 80, unit: 'GRAM',
        metodePemusnahan: 'DIBUANG', alasanPemusnahan: 'SUSUT', jamTanggalPemusnahan: '07:15',
        parafQC: '', parafQCName: 'PAJAR HIDAYAT', parafManager: '', parafManagerName: 'SUSANTI',
        dokumentasi: ['contoh-foto-2'],
      },
    ],
    MIDDLE: [],
    CLOSING: [],
    MIDNIGHT: [],
  },
  assets: new Map(),
  assetLinks: new Map([
    ['contoh-foto-1', 'https://www.gacoanku.my.id/contoh-dokumentasi/1'],
    ['contoh-foto-2', 'https://www.gacoanku.my.id/contoh-dokumentasi/2'],
  ]),
}

const xlsx = await renderDailyXlsx(input)
assert.ok(xlsx.byteLength > 1000)

const workbook = new ExcelJS.Workbook()
await workbook.xlsx.load(Buffer.from(xlsx) as unknown as ExcelJS.Buffer)
const sheet = workbook.getWorksheet('18-12-2026')
assert.ok(sheet, 'sheet tanggal ada')

const texts: string[] = []
sheet.eachRow((row) => {
  row.eachCell((cell) => {
    if (typeof cell.value === 'string') texts.push(cell.value)
  })
})
assert.ok(texts.includes('PT. PESTA PORA ABADI'), 'header perusahaan')
assert.ok(texts.includes('FORM PEMUSNAHAN PRODUK'), 'judul form')
assert.ok(texts.includes('WASTE OPENING'), 'bar shift')
for (const header of ['STATION', 'NAMA PRODUK', 'KODE LOT', 'QTY', 'SATUAN', 'METODE', 'ALASAN', 'JAM', 'TTD QC', 'TTD MANAJER', 'DOKUMENTASI']) {
  assert.ok(texts.includes(header), `header kolom ${header}`)
}
// Satu baris per station, nilai item digabung newline persis PDF.
assert.ok(texts.includes('JERUK NIPIS\nAPEL'), 'nama produk gabungan newline')
assert.ok(texts.includes('-\nLOT-9'), 'kode lot fallback dash gabungan newline')
assert.ok(texts.includes('20\n80'), 'qty gabungan newline')
assert.ok(texts.includes('PAJAR HIDAYAT'), 'nama QC')
assert.ok(texts.includes('Quality Control'), 'footer QC')

// Link dokumentasi masuk kolom DOKUMENTASI sebagai teks hyperlink pendek,
// tanpa sheet/tabel terpisah.
assert.equal(workbook.worksheets.length, 1, 'hanya satu sheet')
assert.equal(workbook.getWorksheet('Link Dokumentasi'), undefined, 'tidak ada sheet Link Dokumentasi')
const foundLinks = new Map<string, string>()
sheet.eachRow((row) => {
  const cell = row.getCell(11)
  const value = cell.value as { text?: string; hyperlink?: string } | null
  if (value && typeof value === 'object' && value.text && value.hyperlink) {
    foundLinks.set(value.text, value.hyperlink)
  }
})
assert.equal(foundLinks.get('GAMBAR 1'), 'https://www.gacoanku.my.id/contoh-dokumentasi/1', 'hyperlink GAMBAR 1 di kolom DOKUMENTASI')
assert.equal(foundLinks.get('GAMBAR 2'), 'https://www.gacoanku.my.id/contoh-dokumentasi/2', 'hyperlink GAMBAR 2 di kolom DOKUMENTASI')

console.log('xlsx-renderer checks passed')
