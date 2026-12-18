import type { VercelRequest, VercelResponse } from '@vercel/node'
import { Readable } from 'stream'
import { authenticateRequest, createBlobAccessToken, fetchDayGrouped, getSQL, resolveStoreContext, getRequestedStoreId, maintenanceGuard } from '../server/lib.js'
import { downloadNeutralDrivePdf, findNeutralDrivePdf, GoogleDriveNeutralError, uploadNeutralDrivePdf } from '../server/google-drive-neutral.js'
import { findR2Export, downloadR2Export, uploadR2Export, resolveR2Key, r2GetObject } from '../server/r2.js'
import { isVercelBlobUrl, fetchVercelBlob } from '../server/blob-legacy.js'
import { buildPdfFilename, renderDailyPdf, type PdfItem } from '../shared/pdf-renderer.js'
import { buildXlsxFilename, renderDailyXlsx } from '../shared/xlsx-renderer.js'
import { EXPORT_CONTENT_TYPES, parseExportFormat, type ExportFormat } from '../shared/export-format.js'
import { resolvePdfSignatures, type SignaturePersonnel } from '../shared/pdf-signature-resolver.js'

function isCalendarDate(date: string | undefined): date is string {
  if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return false
  const value = new Date(`${date}T00:00:00.000Z`)
  return !Number.isNaN(value.getTime()) && value.toISOString().slice(0, 10) === date
}

const MAX_ASSET_COUNT = 60
const MAX_ASSET_BYTES = 20 * 1024 * 1024
const ASSET_CONCURRENCY = 4
// PDF image links are archive links: they must stay valid as long as the PDF exists.
// ~10 years = effectively permanent (covers the 1-year archive need with wide margin),
// while keeping the exp claim so the shared token verifier semantics stay unchanged.
const PDF_ASSET_LINK_TTL_SECONDS = 10 * 365 * 24 * 60 * 60
const supportedImageTypes = new Set(['image/jpeg', 'image/png', 'image/webp'])

function dataUrl(contentType: string, bytes: Buffer): string {
  return `data:${contentType};base64,${bytes.toString('base64')}`
}

function blobUrl(url: string): string | null {
  const match = url.match(/[?&]blobUrl=([^&]+)/)
  if (match) return decodeURIComponent(match[1])
  return url.startsWith('https://') ? url : null
}

function supportedImageType(contentType: string | null | undefined, url: string): string | null {
  const type = contentType?.split(';', 1)[0].toLowerCase()
  if (type && supportedImageTypes.has(type)) return type
  let extension: string | undefined
  try {
    extension = new URL(url).pathname.match(/\.([a-z0-9]+)$/i)?.[1]?.toLowerCase()
  } catch {
    extension = undefined
  }
  return extension === 'jpg' || extension === 'jpeg' ? 'image/jpeg' : extension === 'png' ? 'image/png' : extension === 'webp' ? 'image/webp' : null
}

async function loadPrivateAsset(url: string): Promise<{ asset: string; bytes: number }> {
  const privateUrl = blobUrl(url)
  if (!privateUrl) throw new Error('Unsupported private asset URL')

  let contentType: string | null
  let bytes: Buffer

  const r2Key = resolveR2Key(privateUrl)
  if (r2Key) {
    // R2 objects (legacy public URLs and new private key refs) are fetched
    // server-side with R2 credentials; redirects are never followed (H2/H3).
    const response = await r2GetObject(r2Key)
    if (!response) throw new Error('R2 asset unavailable')
    contentType = supportedImageType(response.headers.get('content-type'), privateUrl)
    if (!contentType) throw new Error('Unsupported PDF image type')
    bytes = Buffer.from(await response.arrayBuffer())
  } else if (isVercelBlobUrl(privateUrl)) {
    // Dokumentasi era pra-R2: baca dari Vercel Blob server-side, redirect
    // tidak diikuti (sama seperti branch R2).
    const response = await fetchVercelBlob(privateUrl)
    if (!response) throw new Error('Vercel Blob asset unavailable')
    contentType = supportedImageType(response.headers.get('content-type'), privateUrl)
    if (!contentType) throw new Error('Unsupported PDF image type')
    bytes = Buffer.from(await response.arrayBuffer())
  } else {
    throw new Error('Legacy storage asset no longer supported')
  }

  if (!bytes.length || bytes.byteLength > MAX_ASSET_BYTES) throw new Error('PDF asset byte limit exceeded')
  return { asset: dataUrl(contentType, bytes), bytes: bytes.byteLength }
}

async function loadAssets(urls: string[], optional = false): Promise<Map<string, string>> {
  if (urls.length > MAX_ASSET_COUNT && !optional) throw new Error('PDF asset count limit exceeded')
  // Optional assets are capped to the first MAX_ASSET_COUNT entries instead of
  // failing the whole PDF when a day has more photos than the limit.
  const queue = optional ? urls.slice(0, MAX_ASSET_COUNT) : urls
  const assets = new Map<string, string>()
  let next = 0
  let totalBytes = 0
  async function worker() {
    while (next < queue.length) {
      const url = queue[next++]
      try {
        const loaded = await loadPrivateAsset(url)
        if (totalBytes + loaded.bytes > MAX_ASSET_BYTES) throw new Error('PDF asset byte limit exceeded')
        totalBytes += loaded.bytes
        assets.set(url, loaded.asset)
      } catch (error) {
        if (!optional) throw error
        console.warn('[generate-pdf] Optional asset unavailable:', url)
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(ASSET_CONCURRENCY, queue.length) }, worker))
  return assets
}

type PdfResponseSource = 'google-drive' | 'r2' | 'generated-drive' | 'generated-r2' | 'generated-on-demand'

function setPdfHeaders(res: VercelResponse, filename: string, contentLength: string | undefined, source: PdfResponseSource, format: ExportFormat) {
  res.setHeader('Content-Type', EXPORT_CONTENT_TYPES[format])
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`)
  res.setHeader('X-AWAS-PDF-Source', source)
  res.setHeader('X-AWAS-Export-Format', format)
  if (contentLength) res.setHeader('Content-Length', contentLength)
  res.setHeader('Cache-Control', 'private, no-store')
}

function sendPdf(res: VercelResponse, filename: string, pdf: Buffer | Uint8Array, source: Exclude<PdfResponseSource, 'google-drive' | 'r2'>, format: ExportFormat) {
  setPdfHeaders(res, filename, String(pdf.byteLength), source, format)
  return res.status(200).send(Buffer.from(pdf))
}

function streamGoogleDrivePdf(res: VercelResponse, filename: string, response: Response, format: ExportFormat) {
  setPdfHeaders(res, filename, response.headers.get('content-length') || undefined, 'google-drive', format)
  res.status(200)
  const stream = Readable.fromWeb(response.body as import('stream/web').ReadableStream)
  stream.on('error', (error) => {
    console.error('[generate-pdf] Google Drive download stream failed:', error)
    if (!res.headersSent) res.status(502).json({ error: 'Google Drive PDF download failed' })
    else res.destroy(error)
  })
  stream.pipe(res)
  return res
}

function streamR2Pdf(res: VercelResponse, filename: string, response: Response, format: ExportFormat) {
  setPdfHeaders(res, filename, response.headers.get('content-length') || undefined, 'r2', format)
  res.status(200)
  const stream = Readable.fromWeb(response.body as import('stream/web').ReadableStream)
  stream.on('error', (error) => {
    console.error('[generate-pdf] R2 PDF download stream failed:', error)
    if (!res.headersSent) res.status(502).json({ error: 'R2 PDF download failed' })
    else res.destroy(error)
  })
  stream.pipe(res)
  return res
}

async function claimDriveGeneration(date: string, storeId: number): Promise<boolean> {
  // daily_records is the source of truth for MIDNIGHT completion. Its existing PDF
  // fields double as a short server-side lease, so simultaneous functions do not upload duplicates.
  const rows = await getSQL()`
    UPDATE daily_records
    SET pdf_generated = TRUE, pdf_generated_at = NOW()
    WHERE business_date::text = ${date}
      AND store_id = ${storeId}
      AND shift = 'MIDNIGHT'
      AND done = TRUE
      AND (pdf_generated = FALSE OR pdf_generated_at IS NULL OR pdf_generated_at < NOW() - INTERVAL '2 minutes')
    RETURNING id
  `
  return rows.length === 1
}

async function releaseDriveGenerationClaim(date: string, storeId: number): Promise<void> {
  await getSQL()`
    UPDATE daily_records
    SET pdf_generated = FALSE, pdf_generated_at = NULL
    WHERE business_date::text = ${date} AND store_id = ${storeId} AND shift = 'MIDNIGHT' AND done = TRUE
  `
}

async function markDriveGenerationComplete(date: string, storeId: number): Promise<void> {
  await getSQL()`
    UPDATE daily_records
    SET pdf_generated = TRUE, pdf_generated_at = NOW()
    WHERE business_date::text = ${date} AND store_id = ${storeId} AND shift = 'MIDNIGHT' AND done = TRUE
  `
}

async function waitForDrivePdf(filename: string, folderId: string, mimeType: string) {
  const delays = [0, 500, 900, 1400, 2000, 2800]
  for (const delay of delays) {
    if (delay) await new Promise((resolve) => setTimeout(resolve, delay))
    const existing = await findNeutralDrivePdf(filename, folderId, mimeType)
    if (existing) return existing
  }
  return null
}

function isDriveError(error: unknown): error is GoogleDriveNeutralError {
  return error instanceof GoogleDriveNeutralError
}

function driveFailureMessage(error: unknown, format: ExportFormat): string {
  if (isDriveError(error) && error.kind === 'configuration') {
    return 'Google Drive backup belum dikonfigurasi. Hubungi administrator untuk melengkapi kredensial Google Drive.'
  }
  return `Backup cloud wajib untuk ${format.toUpperCase()} dengan shift MIDNIGHT selesai, tetapi storage sedang tidak tersedia. Coba lagi beberapa saat atau hubungi administrator.`
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (maintenanceGuard(res)) return
  if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' })
  const payload = await authenticateRequest(req, true)
  if (!payload) return res.status(401).json({ error: 'Unauthorized' })
  let storeId: number | null
  try {
    const resolved = resolveStoreContext({ role: payload.role, storeId: payload.storeId ?? null }, getRequestedStoreId(req))
    storeId = resolved.storeId
  } catch {
    return res.status(403).json({ error: 'Store context missing' })
  }
  if (storeId === null) return res.status(400).json({ error: 'store_id wajib untuk generate export' })
  const { date, regenerate: regenerateParam, format: formatParam } = req.query as Record<string, string | undefined>
  if (!isCalendarDate(date)) return res.status(400).json({ error: 'Format date harus kalender valid YYYY-MM-DD' })
  // Format export: tanpa parameter XLSX (default baru), PDF tetap bisa dipilih.
  const format = parseExportFormat(formatParam)
  if (!format) return res.status(400).json({ error: 'Format export harus xlsx atau pdf' })
  const contentType = EXPORT_CONTENT_TYPES[format]
  // Generate ulang: arsip lama bisa basi isi (mis. foto legacy baru bisa
  // dibaca / TTD baru di-upload) walau tidak ada submit baru — paksa render
  // baru dan timpa arsip, jangan sajikan arsip lama.
  const regenerate = regenerateParam === '1'

  let driveGenerationClaimed = false
  try {
    const sql = getSQL()
    const midnightRows = await sql`
      SELECT done
      FROM daily_records
      WHERE business_date::text = ${date} AND shift = 'MIDNIGHT' AND store_id = ${storeId}
      LIMIT 1
    `
    const midnightComplete = midnightRows[0]?.done === true
    // Freshness: submit terakhir di hari itu (mis. koreksi masuk sesudah backup
    // terbentuk) bikin backup basi — regenerate + timpa, jangan sajikan PDF lama.
    const latestRows = await sql`
      SELECT MAX(submitted_at) AS latest_submitted_at
      FROM daily_records
      WHERE business_date::text = ${date} AND store_id = ${storeId}
    `
    const latestSubmittedAt = latestRows[0]?.latest_submitted_at ? new Date(String(latestRows[0].latest_submitted_at)) : null
    const [{ storeName, grouped }, storeRows, configRows, personnelRows] = await Promise.all([
      fetchDayGrouped(date, storeId),
      sql`SELECT code, name, drive_account, drive_folder_id FROM stores WHERE id = ${storeId} LIMIT 1`,
      sql`SELECT store_name, extra_config FROM tenant_configs WHERE store_id = ${storeId} LIMIT 1`,
      sql`SELECT id, name, full_name, signature_url FROM personnel WHERE status = 'active' AND store_id = ${storeId}`,
    ])
    const store = storeRows[0]
    if (!store) return res.status(404).json({ error: 'Store tidak ditemukan' })
    const isNeutral = store.drive_account !== 'legacy'
    // Legacy CKRBUL: Drive folder comes from stores.drive_folder_id, auth via service account.
    const legacyDriveFolderId = String(store.drive_folder_id || '').trim()
    const storeCode = String(store.code || 'STORE')
    const config = (configRows[0]?.extra_config as Record<string, unknown> | undefined) || {}
    const filename = format === 'xlsx'
      ? buildXlsxFilename(String(config.store_code || storeCode), date)
      : buildPdfFilename(String(config.store_code || storeCode), date)

    // Check existing backup if MIDNIGHT is complete. Regenerate melewati
    // sajian arsip: neutral langsung render + upload timpa di bawah, legacy
    // tetap claim lease supaya tidak dobel upload.
    if (midnightComplete && !(regenerate && isNeutral)) {
      if (isNeutral) {
        // Neutral stores: check R2 backup — sajikan hanya kalau masih segar.
        // Kalau ada submit baru sesudah backup dibentuk (mis. koreksi belakangan),
        // jatuh ke bawah: render ulang + upload timpa.
        const existingR2 = await findR2Export(storeCode, filename, date)
        const backupStale = !!(
          existingR2?.lastModified &&
          latestSubmittedAt &&
          latestSubmittedAt.getTime() > new Date(existingR2.lastModified).getTime()
        )
        if (existingR2 && !backupStale) {
          const r2Response = await downloadR2Export(storeCode, filename, date)
          if (r2Response) {
            void markDriveGenerationComplete(date, storeId).catch((error) => console.error('[generate-pdf] Could not update R2 PDF status:', error))
            return streamR2Pdf(res, filename, r2Response, format)
          }
        }
      } else {
        // Legacy CKRBUL: check Google Drive backup via service account.
        // Regenerate tidak menyajikan arsip lama, tapi tetap claim lease.
        try {
          if (!regenerate) {
            const existing = await findNeutralDrivePdf(filename, legacyDriveFolderId, contentType)
            if (existing) {
              const drivePdf = await downloadNeutralDrivePdf(existing.id, contentType)
              void markDriveGenerationComplete(date, storeId).catch((error) => console.error('[generate-pdf] Could not update Drive PDF status:', error))
              return streamGoogleDrivePdf(res, filename, drivePdf, format)
            }
          }
          driveGenerationClaimed = await claimDriveGeneration(date, storeId)
          if (!driveGenerationClaimed) {
            // Regenerate jangan menunggu arsip lama dari request lain.
            if (regenerate) {
              return res.status(503).json({ error: `${format.toUpperCase()} sedang dibuat ulang oleh request lain. Coba lagi dalam beberapa detik.` })
            }
            const uploadedByAnotherRequest = await waitForDrivePdf(filename, legacyDriveFolderId, contentType)
            if (uploadedByAnotherRequest) {
              const drivePdf = await downloadNeutralDrivePdf(uploadedByAnotherRequest.id, contentType)
              return streamGoogleDrivePdf(res, filename, drivePdf, format)
            }
            return res.status(503).json({ error: `${format.toUpperCase()} sedang diamankan ke Google Drive oleh request lain. Coba download lagi dalam beberapa detik.` })
          }
        } catch (error) {
          console.error('[generate-pdf] Google Drive lookup failed:', error)
          if (driveGenerationClaimed) await releaseDriveGenerationClaim(date, storeId).catch((releaseError) => console.error('[generate-pdf] Could not release Drive generation claim:', releaseError))
          driveGenerationClaimed = false
          return res.status(503).json({ error: driveFailureMessage(error, format) })
        }
      }
    }

    const stats = resolvePdfSignatures(grouped as unknown as Record<string, PdfItem[]>, personnelRows as SignaturePersonnel[])
    const signatureUrls = [...new Set(Object.values(grouped).flatMap((items) => items.flatMap((item) => [String(item.parafQC || ''), String(item.parafManager || '')])).filter(Boolean))]
    const documentationUrls = [...new Set(Object.values(grouped).flatMap((items) => items.flatMap((item) => (item.dokumentasi as string[] | undefined) || [])).filter(Boolean))]
    // Foto dokumentasi era storage lama / file yang sudah hilang tidak boleh
    // menggagalkan seluruh PDF — renderer skip foto yang tidak tersedia,
    // sama seperti tanda tangan.
    const documentationAssets = await loadAssets(documentationUrls, true)
    const signatureAssets = await loadAssets(signatureUrls, true)
    const assets = new Map([...documentationAssets, ...signatureAssets])
    const assetUrls = [...new Set([...signatureUrls, ...documentationUrls])]
    const assetLinks = new Map(assetUrls.map((url) => [url, `${String(config.public_url || process.env.PUBLIC_URL || 'https://www.gacoanku.my.id').replace(/\/$/, '')}/api/signatures?blobUrl=${encodeURIComponent(blobUrl(url) || url)}&token=${encodeURIComponent(createBlobAccessToken(blobUrl(url) || url, PDF_ASSET_LINK_TTL_SECONDS))}`]))
    const renderInput = {
      date,
      storeName: String(configRows[0]?.store_name || storeName),
      storeCode: String(config.store_code || storeCode),
      publicUrl: String(config.public_url || process.env.PUBLIC_URL || 'https://www.gacoanku.my.id'),
      checklistUrl: String(config.qc_checklist_url || ''),
      grouped: grouped as unknown as Record<string, PdfItem[]>,
      assets,
      assetLinks,
    }
    const pdf = format === 'xlsx' ? await renderDailyXlsx(renderInput) : renderDailyPdf(renderInput)
    console.info('[generate-pdf] Signature resolution summary:', stats)

    if (midnightComplete) {
      if (isNeutral) {
        // Neutral stores: upload backup to R2
        try {
          await uploadR2Export(storeCode, filename, Buffer.from(pdf), date, contentType)
          await markDriveGenerationComplete(date, storeId).catch((error) => console.error('[generate-pdf] Could not finalize R2 PDF status:', error))
        } catch (error) {
          console.error('[generate-pdf] R2 PDF upload failed:', error)
          // R2 backup failure is non-fatal for download, but log it
        }
      } else {
        // Legacy CKRBUL: upload backup to Google Drive via service account
        try {
          await uploadNeutralDrivePdf(filename, Buffer.from(pdf), legacyDriveFolderId, contentType)
          driveGenerationClaimed = false
          await markDriveGenerationComplete(date, storeId).catch((error) => console.error('[generate-pdf] Could not finalize Drive PDF status:', error))
        } catch (error) {
          console.error('[generate-pdf] Google Drive upload failed:', error)
          if (driveGenerationClaimed) await releaseDriveGenerationClaim(date, storeId).catch((releaseError) => console.error('[generate-pdf] Could not release Drive generation claim:', releaseError))
          driveGenerationClaimed = false
          return res.status(503).json({ error: driveFailureMessage(error, format) })
        }
      }
    }

    return sendPdf(res, filename, pdf, midnightComplete ? (isNeutral ? 'generated-r2' : 'generated-drive') : 'generated-on-demand', format)
  } catch (error) {
    if (driveGenerationClaimed) await releaseDriveGenerationClaim(date, storeId).catch((releaseError) => console.error('[generate-pdf] Could not release Drive generation claim:', releaseError))
    console.error('[generate-pdf] Error:', error)
    return res.status(500).json({ error: 'Internal server error' })
  }
}
