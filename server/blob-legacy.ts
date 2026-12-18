// Read-only legacy access ke Vercel Blob untuk dokumentasi era pra-R2
// (sebelum 7 Sep 2026). R2 tetap storage utama; helper ini hanya fallback
// baca supaya foto lama tetap bisa dibuka. Tidak ada jalur tulis/hapus.

const VERCEL_BLOB_HOSTNAME = /^[a-z0-9-]+\.(private|public)\.blob\.vercel-storage\.com$/

/** True hanya untuk URL https Vercel Blob dengan host store yang sah (anti-SSRF). */
export function isVercelBlobUrl(url: string): boolean {
  if (typeof url !== 'string' || !url) return false
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return false
  }
  if (parsed.protocol !== 'https:') return false
  if (parsed.username || parsed.password) return false
  return VERCEL_BLOB_HOSTNAME.test(parsed.hostname.toLowerCase())
}

/**
 * Fetch server-side objek Vercel Blob legacy. Mengembalikan null bila URL
 * bukan Blob, token env kosong, respons tidak ok, atau error jaringan —
 * pemanggil yang menentukan status HTTP/throw. Redirect tidak diikuti.
 */
export async function fetchVercelBlob(url: string): Promise<Response | null> {
  if (!isVercelBlobUrl(url)) return null
  const token = process.env.BLOB_READ_WRITE_TOKEN || ''
  if (!token) return null
  try {
    const response = await fetch(url, {
      method: 'GET',
      headers: { Authorization: `Bearer ${token}` },
      redirect: 'manual',
      signal: AbortSignal.timeout(15_000),
    })
    if (!response.ok) return null
    return response
  } catch {
    return null
  }
}
