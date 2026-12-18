// Format export berita acara waste. XLSX adalah default, PDF tetap bisa
// dipilih. Modul ini sengaja tidak mengimpor renderer mana pun supaya aman
// dipakai frontend tanpa menarik exceljs/jspdf ke bundle.

export type ExportFormat = 'xlsx' | 'pdf'

export const DEFAULT_EXPORT_FORMAT: ExportFormat = 'xlsx'

export const EXPORT_CONTENT_TYPES: Record<ExportFormat, string> = {
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pdf: 'application/pdf',
}

/**
 * Parse query `format`: tanpa parameter = default XLSX, nilai selain
 * xlsx/pdf = null (pemanggil membalas 400).
 */
export function parseExportFormat(value: string | undefined): ExportFormat | null {
  if (value === undefined) return DEFAULT_EXPORT_FORMAT
  return value === 'xlsx' || value === 'pdf' ? value : null
}
