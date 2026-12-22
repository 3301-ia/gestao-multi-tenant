// Tipagem do gerador de QR Code vendorizado (qrcode-generator, MIT).
interface QRCode {
  addData(data: string, mode?: string): void
  make(): void
  getModuleCount(): number
  isDark(row: number, col: number): boolean
  createSvgTag(cellSize?: number, margin?: number): string
  createDataURL(cellSize?: number, margin?: number): string
}

declare function qrcode(
  typeNumber: number,
  errorCorrectionLevel: 'L' | 'M' | 'Q' | 'H',
): QRCode

export default qrcode
