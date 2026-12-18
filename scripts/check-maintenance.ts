/**
 * Check: gerbang maintenance tutup total (shared/maintenance.ts)
 * Usage: npm run check:maintenance
 */
import assert from 'node:assert/strict'
import {
  MAINTENANCE_START,
  MaintenanceError,
  assertNotMaintenance,
  isMaintenanceActive,
} from '../shared/maintenance.js'

// 06.00 WIB 19 Des 2026 = 23.00 UTC 18 Des 2026.
assert.equal(MAINTENANCE_START, Date.UTC(2026, 11, 18, 23, 0, 0))

assert.equal(isMaintenanceActive(MAINTENANCE_START - 1_000), false, 'sebelum jam tutup belum aktif')
assert.equal(isMaintenanceActive(MAINTENANCE_START), true, 'tepat jam tutup aktif')
assert.equal(isMaintenanceActive(MAINTENANCE_START + 60_000), true, 'sesudah jam tutup aktif')

assert.doesNotThrow(() => assertNotMaintenance(MAINTENANCE_START - 1_000))
assert.throws(
  () => assertNotMaintenance(MAINTENANCE_START),
  (err: unknown) => err instanceof MaintenanceError && err.statusCode === 503,
)

console.log('maintenance checks passed')
