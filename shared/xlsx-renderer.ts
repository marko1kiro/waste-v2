import ExcelJS from 'exceljs'
import type { DailyPdfInput, PdfItem } from './pdf-renderer.js'

// Renderer XLSX yang mencerminkan layout form PDF asli (shared/pdf-renderer.ts)
// persis: header perusahaan, bar WASTE per shift, tabel satu baris per station
// dengan nilai item digabung newline, TTD gambar+nama, footer QC. Link
// dokumentasi masuk kolom DOKUMENTASI sebagai teks hyperlink pendek
// GAMBAR 1, GAMBAR 2, dst (catatan user, tanpa sheet/tabel terpisah).

const shifts = ['OPENING', 'MIDDLE', 'CLOSING', 'MIDNIGHT']
const formatDate = (date: string) => new Intl.DateTimeFormat('id-ID', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'Asia/Jakarta' }).format(new Date(`${date}T00:00:00Z`))
const dayName = (date: string) => new Intl.DateTimeFormat('id-ID', { weekday: 'long', timeZone: 'Asia/Jakarta' }).format(new Date(`${date}T00:00:00Z`))

const DARK_FILL: ExcelJS.Fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF505050' } }
const THIN_BORDER: Partial<ExcelJS.Borders> = {
  top: { style: 'thin', color: { argb: 'FF000000' } },
  left: { style: 'thin', color: { argb: 'FF000000' } },
  bottom: { style: 'thin', color: { argb: 'FF000000' } },
  right: { style: 'thin', color: { argb: 'FF000000' } },
}
// Bobot lebar kolom sama dengan PDF, diskalakan ke satuan lebar Excel.
const COLUMN_WEIGHTS = [7.2, 14.4, 6.9, 5.7, 5.1, 7.2, 13.7, 5.8, 8.0, 8.7, 17.4]
const COLUMN_WIDTHS = COLUMN_WEIGHTS.map((weight) => Math.round(weight * 1.65 * 10) / 10)
const HEADERS = ['STATION', 'NAMA PRODUK', 'KODE LOT', 'QTY', 'SATUAN', 'METODE', 'ALASAN', 'JAM', 'TTD QC', 'TTD MANAJER', 'DOKUMENTASI']
const CENTER_COLUMNS = new Set([3, 4, 7, 8, 9, 10])

// Border blok station multi-baris fisik: hanya sisi luar blok, tanpa garis
// horizontal di antara baris fisik (catatan user: biar bersih seperti satu
// sel merge). Blok satu baris tetap border penuh.
function blockBorder(index: number, physicalRows: number): Partial<ExcelJS.Borders> {
  const side = { style: 'thin', color: { argb: 'FF000000' } } as const
  return {
    left: side,
    right: side,
    ...(index === 0 ? { top: side } : {}),
    ...(index === physicalRows - 1 ? { bottom: side } : {}),
  }
}

export function buildXlsxFilename(storeCode: string, date: string): string {
  const [year, month, day] = date.split('-')
  const safeStoreCode = storeCode.replace(/[^A-Za-z0-9._-]/g, '_').replace(/_+/g, '_').slice(0, 64) || 'STORE'
  return `BA Waste ${safeStoreCode} - ${day}${month}${year}.xlsx`
}

function decodeDataUrl(dataUrl: string): { buffer: Buffer; extension: 'jpeg' | 'png' } | null {
  const match = dataUrl.match(/^data:image\/(jpeg|jpg|png);base64,(.+)$/)
  if (!match) return null
  return {
    buffer: Buffer.from(match[2], 'base64'),
    extension: match[1] === 'png' ? 'png' : 'jpeg',
  }
}

function columnPx(index: number): number {
  return COLUMN_WIDTHS[index] * 7 + 5
}

function addAnchoredImage(
  workbook: ExcelJS.Workbook,
  sheet: ExcelJS.Worksheet,
  dataUrl: string | undefined,
  col: number,
  row: number,
  _offsetXPx: number,
  _offsetYPx: number,
  widthPx: number,
  heightPx: number,
  _rowHeightPx = 60,
): void {
  if (!dataUrl) return
  const decoded = decodeDataUrl(dataUrl)
  if (!decoded) return
  const imageId = workbook.addImage(decoded as unknown as ExcelJS.Image)
  // Anchor integer persis di sel tujuan: tl pecahan membuat gambar TTD tidak
  // muncul di Google Sheets. Offset kecil di dalam sel dikorbankan.
  sheet.addImage(imageId, {
    tl: { col, row },
    ext: { width: widthPx, height: heightPx },
  })
}

function estimateLines(text: string, columnIndex: number): number {
  const charsPerLine = Math.max(6, Math.floor(COLUMN_WIDTHS[columnIndex] * 1.05))
  return text.split('\n').reduce((sum, line) => sum + Math.max(1, Math.ceil(line.length / charsPerLine)), 0)
}

// Sama seperti PDF: hanya link https: yang boleh masuk file.
function sanitizeLinkTarget(raw: string | undefined, publicUrl: string): string | null {
  if (!raw) return null
  try {
    const parsed = new URL(raw, publicUrl)
    return parsed.protocol === 'https:' ? parsed.href : null
  } catch {
    return null
  }
}

export async function renderDailyXlsx(input: DailyPdfInput): Promise<Uint8Array> {
  const workbook = new ExcelJS.Workbook()
  const [year, month, day] = input.date.split('-')
  const sheet = workbook.addWorksheet(`${day}-${month}-${year}`)
  sheet.columns = COLUMN_WIDTHS.map((width) => ({ width }))
  sheet.views = [{ showGridLines: false, zoomScale: 85 }]
  sheet.pageSetup = {
    orientation: 'landscape',
    paperSize: 9, // A4
    fitToPage: true,
    fitToWidth: 1,
    fitToHeight: 0,
    margins: { left: 0.3, right: 0.3, top: 0.4, bottom: 0.4, header: 0.2, footer: 0.2 },
  }

  // Baris non-tabel di-merge penuh A-K: sebagian viewer (Google Sheets)
  // mengabaikan showGridLines false, sel tak ter-merge garis grid-nya muncul.
  const mergeSpacer = (spacerRow: number, height = 8) => {
    sheet.mergeCells(spacerRow, 1, spacerRow, 11)
    sheet.getRow(spacerRow).height = height
  }
  const mergeFooterRow = (footerRow: number) => {
    sheet.mergeCells(footerRow, 1, footerRow, 8)
    sheet.mergeCells(footerRow, 9, footerRow, 11)
  }

  let row = 1
  sheet.mergeCells(row, 1, row, 11)
  const docNo = sheet.getCell(row, 1)
  docNo.value = 'Dok.No. PPA/FORM/OPS-STORE/016'
  docNo.font = { name: 'Calibri', size: 8 }
  docNo.alignment = { horizontal: 'right' }
  row += 1

  sheet.mergeCells(row, 1, row, 11)
  const company = sheet.getCell(row, 1)
  company.value = 'PT. PESTA PORA ABADI'
  company.font = { name: 'Calibri', size: 14, bold: true }
  company.alignment = { horizontal: 'center' }
  sheet.getRow(row).height = 20
  row += 1

  sheet.mergeCells(row, 1, row, 11)
  const formTitle = sheet.getCell(row, 1)
  formTitle.value = 'FORM PEMUSNAHAN PRODUK'
  formTitle.font = { name: 'Calibri', size: 11, bold: true }
  formTitle.alignment = { horizontal: 'center' }
  sheet.getRow(row).height = 17
  row += 1
  mergeSpacer(row)
  row += 1

  sheet.mergeCells(row, 1, row, 2)
  sheet.getCell(row, 1).value = `Hari: ${dayName(input.date)}`
  sheet.mergeCells(row, 3, row, 5)
  sheet.getCell(row, 3).value = `Tanggal: ${formatDate(input.date)}`
  sheet.mergeCells(row, 6, row, 11)
  sheet.getCell(row, 6).value = `Store: ${input.storeName}`
  for (const col of [1, 3, 6]) sheet.getCell(row, col).font = { name: 'Calibri', size: 9 }
  row += 1
  mergeSpacer(row)
  row += 1

  const allItems = Object.values(input.grouped).flat()
  for (const shift of shifts) {
    const items = input.grouped[shift] || []
    if (!items.length) continue

    sheet.mergeCells(row, 1, row, 11)
    const bar = sheet.getCell(row, 1)
    bar.value = `WASTE ${shift}`
    bar.font = { name: 'Calibri', size: 10, bold: true, color: { argb: 'FFFFFFFF' } }
    bar.fill = DARK_FILL
    bar.alignment = { horizontal: 'left', vertical: 'middle' }
    sheet.getRow(row).height = 18
    row += 1

    HEADERS.forEach((header, index) => {
      const cell = sheet.getCell(row, index + 1)
      cell.value = header
      cell.font = { name: 'Calibri', size: 9, bold: true, color: { argb: 'FFFFFFFF' } }
      cell.fill = DARK_FILL
      cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true }
      cell.border = THIN_BORDER
    })
    sheet.getRow(row).height = 28
    row += 1

    const stations = new Map<string, PdfItem[]>()
    for (const item of items) stations.set(item.station || 'UNKNOWN', [...(stations.get(item.station || 'UNKNOWN') || []), item])

    for (const [station, stationItems] of stations) {
      const first = stationItems[0]
      // Semua URL dokumentasi unik station ini, urut kemunculan, tanpa batas
      // jumlah dan tanpa syarat aset gambar tersedia: yang ditampilkan teks
      // hyperlink GAMBAR N di kolom DOKUMENTASI.
      const docs = [...new Set(stationItems.flatMap((item) => item.dokumentasi || []))]
      const values = [
        station,
        stationItems.map((item) => item.namaProduk || '').join('\n'),
        stationItems.map((item) => item.kodeProduk || '-').join('\n'),
        stationItems.map((item) => String(item.jumlahProduk || '')).join('\n'),
        stationItems.map((item) => item.unit || '').join('\n'),
        stationItems.map((item) => item.metodePemusnahan || '').join('\n'),
        stationItems.map((item) => item.alasanPemusnahan || '').join('\n'),
        first.jamTanggalPemusnahan || '',
        first.parafQCName || '',
        first.parafManagerName || '',
      ]
      const textLines = Math.max(...values.slice(0, 8).map((value, index) => estimateLines(value, index)))
      // Satu baris fisik per link dokumentasi; kolom A-J merge vertikal
      // sepanjang blok supaya station tetap satu baris secara visual.
      const physicalRows = Math.max(1, docs.length)
      const blockHeight = Math.max(textLines * 13 + 8, 58, physicalRows * 13)
      const physicalRowHeight = blockHeight / physicalRows
      for (let i = 0; i < physicalRows; i++) sheet.getRow(row + i).height = physicalRowHeight

      if (physicalRows > 1) {
        for (let col = 1; col <= 10; col++) sheet.mergeCells(row, col, row + physicalRows - 1, col)
      }

      values.forEach((value, index) => {
        for (let i = 0; i < physicalRows; i++) {
          const cell = sheet.getCell(row + i, index + 1)
          if (i === 0) cell.value = value
          cell.font = { name: 'Calibri', size: index === 8 || index === 9 ? 7 : 8.5 }
          cell.border = blockBorder(i, physicalRows)
          cell.alignment = {
            horizontal: CENTER_COLUMNS.has(index) ? 'center' : 'left',
            vertical: index === 8 || index === 9 ? 'bottom' : 'middle',
            // Nama TTD panjang menyusut mengikuti lebar sel, tidak nabrak garis.
            wrapText: !(index === 8 || index === 9),
            shrinkToFit: index === 8 || index === 9,
            indent: CENTER_COLUMNS.has(index) ? 0 : 1,
          }
        }
      })

      for (let i = 0; i < physicalRows; i++) {
        const cell = sheet.getCell(row + i, 11)
        cell.border = blockBorder(i, physicalRows)
        cell.alignment = { horizontal: 'center', vertical: 'middle' }
        const url = docs[i]
        if (!url) continue
        const label = `GAMBAR ${i + 1}`
        const target = sanitizeLinkTarget(input.assetLinks.get(url) ?? url, input.publicUrl)
        if (target) {
          cell.value = { text: label, hyperlink: target }
          cell.font = { name: 'Calibri', size: 8.5, color: { argb: 'FF0066CC' }, underline: true }
        } else {
          cell.value = label
          cell.font = { name: 'Calibri', size: 8.5 }
        }
      }

      // Lebar efektif sel di Google Sheets lebih sempit dari estimasi
      // columnPx: gambar TTD dibatasi 62% lebar kolom dan tinggi 30px
      // (dikurangi ruang nama) supaya tidak nabrak garis batas kanan.
      const signatureHeight = Math.max(0, Math.min(30, blockHeight * 96 / 72 - 14))
      const qcWidth = Math.floor(columnPx(8) * 0.62)
      addAnchoredImage(workbook, sheet, input.assets.get(first.parafQC), 8, row - 1, 6, 3, qcWidth, signatureHeight, blockHeight * 96 / 72)
      const managerWidth = Math.floor(columnPx(9) * 0.62)
      addAnchoredImage(workbook, sheet, input.assets.get(first.parafManager), 9, row - 1, 6, 3, managerWidth, signatureHeight, blockHeight * 96 / 72)
      row += physicalRows
    }
    mergeSpacer(row)
    row += 1
  }

  const lastItem = input.grouped.MIDNIGHT?.at(-1) || allItems.at(-1)
  mergeSpacer(row)
  row += 1
  mergeFooterRow(row)
  const footerDate = sheet.getCell(row, 9)
  footerDate.value = `Bekasi, ${formatDate(input.date)}`
  footerDate.font = { name: 'Calibri', size: 9 }
  footerDate.alignment = { horizontal: 'center' }
  row += 1

  mergeFooterRow(row)
  sheet.getRow(row).height = 46
  const footerWidth = columnPx(8) + columnPx(9) + columnPx(10)
  const footerImageWidth = Math.min(110, Math.floor(footerWidth * 0.62))
  addAnchoredImage(
    workbook,
    sheet,
    lastItem?.parafQC ? input.assets.get(lastItem.parafQC) : undefined,
    9,
    row - 1,
    Math.max(0, (footerWidth - columnPx(8) - footerImageWidth) / 2),
    2,
    footerImageWidth,
    42,
    46 * 96 / 72,
  )
  row += 1

  mergeFooterRow(row)
  for (let col = 9; col <= 11; col++) {
    sheet.getCell(row, col).border = { bottom: { style: 'thin', color: { argb: 'FF000000' } } }
  }
  sheet.getRow(row).height = 4
  row += 1

  mergeFooterRow(row)
  const footerName = sheet.getCell(row, 9)
  footerName.value = lastItem?.parafQCName || 'QC'
  footerName.font = { name: 'Calibri', size: 9, bold: true }
  footerName.alignment = { horizontal: 'center', shrinkToFit: true }
  row += 1

  mergeFooterRow(row)
  const footerRole = sheet.getCell(row, 9)
  footerRole.value = 'Quality Control'
  footerRole.font = { name: 'Calibri', size: 8 }
  footerRole.alignment = { horizontal: 'center' }

  const buffer = await workbook.xlsx.writeBuffer()
  return new Uint8Array(buffer)
}
