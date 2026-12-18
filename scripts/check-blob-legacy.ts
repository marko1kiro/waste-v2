import assert from 'node:assert/strict'
import { isVercelBlobUrl, fetchVercelBlob } from '../server/blob-legacy.js'

// URL Blob sah: private + public
assert.equal(isVercelBlobUrl('https://abc123.private.blob.vercel-storage.com/waste-docs/123.jpg'), true)
assert.equal(isVercelBlobUrl('https://abc123.public.blob.vercel-storage.com/waste-docs/123.jpg'), true)

// Bukan https
assert.equal(isVercelBlobUrl('http://abc123.private.blob.vercel-storage.com/waste-docs/123.jpg'), false)
// Host mirip untuk SSRF
assert.equal(isVercelBlobUrl('https://evil-blob.vercel-storage.com.evil.com/waste-docs/123.jpg'), false)
// Tanpa subdomain store
assert.equal(isVercelBlobUrl('https://blob.vercel-storage.com/waste-docs/123.jpg'), false)
// Userinfo di URL
assert.equal(isVercelBlobUrl('https://x@abc123.private.blob.vercel-storage.com/waste-docs/123.jpg'), false)
// Bukan URL
assert.equal(isVercelBlobUrl('bukan-url'), false)
// URL R2 biasa
assert.equal(isVercelBlobUrl('https://images.example.com/CKRBUL/2026-09/pdf-backup/file.pdf'), false)

// Tanpa token env, fetch harus null tanpa menyentuh jaringan
delete process.env.BLOB_READ_WRITE_TOKEN
assert.equal(await fetchVercelBlob('https://abc123.private.blob.vercel-storage.com/waste-docs/123.jpg'), null)

console.log('blob-legacy checks passed')
