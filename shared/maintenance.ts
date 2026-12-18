/**
 * Gerbang maintenance sementara atas perintah user (19 Des 2026):
 * web waste ditutup total mulai pukul 06.00 WIB sampai user bilang buka.
 *
 * Sebelum MAINTENANCE_START perilaku aplikasi tidak berubah sama sekali.
 * Mulai jam itu frontend menampilkan halaman maintenance untuk semua
 * route dan API menolak request dengan 503.
 *
 * Buka lagi hanya atas perintah user dengan menghapus gerbang ini
 * (file ini beserta pemakaiannya di src/App.tsx dan server/lib.ts),
 * lalu deploy ulang.
 */

/** Jam mulai tutup: 19 Des 2026 pukul 06.00 WIB (epoch ms). */
export const MAINTENANCE_START = Date.parse('2026-12-19T06:00:00+07:00')

export const MAINTENANCE_MESSAGE =
  'Web Waste sedang ditutup sementara mulai pukul 06.00 WIB. Terima kasih atas pengertiannya.'

/** True bila `now` sudah mencapai / melewati jam tutup. */
export function isMaintenanceActive(now: number = Date.now()): boolean {
  return now >= MAINTENANCE_START
}

/** Error 503 yang dilempar cek maintenance sentral di server. */
export class MaintenanceError extends Error {
  readonly statusCode = 503

  constructor() {
    super(MAINTENANCE_MESSAGE)
    this.name = 'MaintenanceError'
  }
}

/** Lempar MaintenanceError (503) bila gerbang maintenance sedang aktif. */
export function assertNotMaintenance(now: number = Date.now()): void {
  if (isMaintenanceActive(now)) throw new MaintenanceError()
}
