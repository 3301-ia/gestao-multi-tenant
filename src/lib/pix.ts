import qrcode from '../vendor/qrcode.js'

/**
 * Gera o QR Code (SVG) de um payload Pix copia e cola.
 * O QR é renderizado localmente (sem serviços externos) para preservar a
 * identidade visual e funcionar em qualquer ambiente.
 */
export function buildPixQrSvg(payload: string, color = '#1c1813'): string {
  const qr = qrcode(0, 'M')
  qr.addData(payload)
  qr.make()
  const svg = qr.createSvgTag(8, 4)
  return svg.replace('fill="black"', `fill="${color}"`)
}

/** Remove espaços/quebras que apps de banco costumam inserir ao copiar o código */
export function normalizePixPayload(payload: string): string {
  return payload.replace(/\s+/g, '')
}

export function formatCep(value: string): string {
  const digits = value.replace(/\D/g, '').slice(0, 8)
  if (digits.length <= 5) return digits
  return `${digits.slice(0, 5)}-${digits.slice(5)}`
}
