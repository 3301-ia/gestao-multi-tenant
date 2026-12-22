export interface BrandColors {
  primary: string
  secondary: string
  accent: string
}

export const DEFAULT_BRAND_COLORS: BrandColors = {
  primary: '#b45309',
  secondary: '#1c1813',
  accent: '#e08a2e',
}

export interface ProcessedLogo {
  svg: string
  blob: Blob
  previewUrl: string
  colors: BrandColors
  mode: 'svg' | 'vectorized' | 'raster'
  width: number
  height: number
}

const HEX_RE = /^#[0-9a-fA-F]{6}$/

export function isHexColor(value: string | null | undefined): value is string {
  return !!value && HEX_RE.test(value)
}

function clamp(value: number, min = 0, max = 255): number {
  return Math.min(max, Math.max(min, value))
}

export function hexToRgb(hex: string): [number, number, number] {
  const clean = (isHexColor(hex) ? hex : DEFAULT_BRAND_COLORS.primary).slice(1)
  return [
    parseInt(clean.slice(0, 2), 16),
    parseInt(clean.slice(2, 4), 16),
    parseInt(clean.slice(4, 6), 16),
  ]
}

export function rgbToHex(r: number, g: number, b: number): string {
  const to = (v: number) => clamp(Math.round(v)).toString(16).padStart(2, '0')
  return `#${to(r)}${to(g)}${to(b)}`
}

export function hexToRgbString(hex: string): string {
  const [r, g, b] = hexToRgb(hex)
  return `${r}, ${g}, ${b}`
}

interface Hsl {
  h: number
  s: number
  l: number
}

function rgbToHsl(r: number, g: number, b: number): Hsl {
  const rn = r / 255
  const gn = g / 255
  const bn = b / 255
  const max = Math.max(rn, gn, bn)
  const min = Math.min(rn, gn, bn)
  const l = (max + min) / 2
  if (max === min) return { h: 0, s: 0, l }
  const d = max - min
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min)
  let h = 0
  if (max === rn) h = (gn - bn) / d + (gn < bn ? 6 : 0)
  else if (max === gn) h = (bn - rn) / d + 2
  else h = (rn - gn) / d + 4
  return { h: (h / 6) * 360, s, l }
}

function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  const hue = ((h % 360) + 360) % 360 / 360
  if (s === 0) {
    const v = Math.round(l * 255)
    return [v, v, v]
  }
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s
  const p = 2 * l - q
  const channel = (t: number) => {
    let tt = t
    if (tt < 0) tt += 1
    if (tt > 1) tt -= 1
    if (tt < 1 / 6) return p + (q - p) * 6 * tt
    if (tt < 1 / 2) return q
    if (tt < 2 / 3) return p + (q - p) * (2 / 3 - tt) * 6
    return p
  }
  return [
    Math.round(channel(hue + 1 / 3) * 255),
    Math.round(channel(hue) * 255),
    Math.round(channel(hue - 1 / 3) * 255),
  ]
}

function hslToHex(hsl: Hsl): string {
  const [r, g, b] = hslToRgb(hsl.h, hsl.s, hsl.l)
  return rgbToHex(r, g, b)
}

function rgbDistance(a: [number, number, number], b: [number, number, number]): number {
  return Math.sqrt((a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2)
}

interface Cluster {
  r: number
  g: number
  b: number
  count: number
  hsl: Hsl
}

/**
 * Extrai uma paleta de até 3 cores (primária, secundária e destaque) a partir
 * dos pixels de uma imagem, ignorando fundo transparente e branco.
 */
export function extractColorsFromImageData(imgd: ImageData): BrandColors {
  const { width, height, data } = imgd
  const buckets = new Map<number, { r: number; g: number; b: number; n: number }>()

  for (let i = 0; i < data.length; i += 4) {
    const a = data[i + 3]
    if (a < 140) continue
    const r = data[i]
    const g = data[i + 1]
    const b = data[i + 2]
    // ignora branco / quase branco (fundo comum de logos)
    if (r > 238 && g > 238 && b > 238) continue
    const key = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3)
    const entry = buckets.get(key)
    if (entry) {
      entry.r += r
      entry.g += g
      entry.b += b
      entry.n += 1
    } else {
      buckets.set(key, { r, g, b, n: 1 })
    }
  }

  const clusters: Cluster[] = Array.from(buckets.values())
    .map((bucket) => {
      const r = bucket.r / bucket.n
      const g = bucket.g / bucket.n
      const b = bucket.b / bucket.n
      return { r, g, b, count: bucket.n, hsl: rgbToHsl(r, g, b) }
    })
    .sort((a, b) => b.count - a.count)

  if (clusters.length === 0) return { ...DEFAULT_BRAND_COLORS }

  const chromatic = clusters.filter(
    (c) => c.hsl.s >= 0.12 && c.hsl.l >= 0.1 && c.hsl.l <= 0.9,
  )
  const pool = chromatic.length > 0 ? chromatic : clusters

  // Primária: cor cromática dominante, ajustada para bom contraste em botões
  const primaryCluster = pool[0]
  let primaryHsl = { ...primaryCluster.hsl }
  if (primaryHsl.l > 0.55) primaryHsl.l = 0.47
  if (primaryHsl.l < 0.2) primaryHsl.l = 0.28
  if (primaryHsl.s < 0.18 && primaryCluster.hsl.s >= 0.18) primaryHsl.s = 0.3
  const primary = hslToHex(primaryHsl)
  const primaryRgb = hexToRgb(primary)

  // Secundária: cor distinta mais frequente; se não houver, deriva um tom escuro da primária
  const secondaryCandidates = clusters.filter(
    (c) => rgbDistance([c.r, c.g, c.b], primaryRgb) > 70 && c.hsl.l < 0.75,
  )
  let secondary: string
  if (secondaryCandidates.length > 0) {
    const best = secondaryCandidates
      .map((c) => ({ c, score: c.count * (1.25 - c.hsl.l) }))
      .sort((a, b) => b.score - a.score)[0].c
    const secHsl = { ...best.hsl }
    if (secHsl.l > 0.4) secHsl.l = 0.2
    if (secHsl.l < 0.08) secHsl.l = 0.12
    secondary = hslToHex(secHsl)
  } else {
    secondary = hslToHex({
      h: primaryHsl.h,
      s: Math.min(0.38, Math.max(0.14, primaryHsl.s * 0.65)),
      l: 0.14,
    })
  }

  // Destaque: cor mais vibrante e distante da primária; se não houver, clareia a primária
  const secondaryRgb = hexToRgb(secondary)
  const accentCandidates = clusters.filter((c) => {
    const rgb: [number, number, number] = [c.r, c.g, c.b]
    return (
      rgbDistance(rgb, primaryRgb) > 55 &&
      rgbDistance(rgb, secondaryRgb) > 45 &&
      c.hsl.s >= 0.2 &&
      c.hsl.l >= 0.25 &&
      c.hsl.l <= 0.82
    )
  })

  let accent: string
  if (accentCandidates.length > 0) {
    const best = accentCandidates
      .map((c) => {
        const vibrancy = c.hsl.s * (1 - Math.abs(c.hsl.l - 0.5) * 1.2)
        return { c, score: Math.pow(Math.max(c.count, 1), 0.35) * vibrancy }
      })
      .sort((a, b) => b.score - a.score)[0].c
    accent = hslToHex(best.hsl)
  } else if (primaryHsl.s >= 0.12) {
    accent = hslToHex({
      h: primaryHsl.h,
      s: Math.max(0.62, Math.min(0.9, primaryHsl.s + 0.18)),
      l: 0.58,
    })
  } else {
    accent = DEFAULT_BRAND_COLORS.accent
  }

  if (rgbDistance(hexToRgb(accent), primaryRgb) < 45) {
    accent = hslToHex({
      h: primaryHsl.h,
      s: Math.max(0.7, primaryHsl.s),
      l: primaryHsl.l < 0.5 ? 0.64 : 0.4,
    })
  }

  return { primary, secondary, accent }
}

export function sanitizeSvg(raw: string): string {
  const parser = new DOMParser()
  const doc = parser.parseFromString(raw, 'image/svg+xml')
  if (doc.querySelector('parsererror')) throw new Error('Arquivo SVG inválido.')
  const svg = doc.documentElement
  if (!svg || svg.nodeName.toLowerCase() !== 'svg') {
    throw new Error('O arquivo enviado não é um SVG válido.')
  }

  svg
    .querySelectorAll('script, foreignObject, iframe, object, embed')
    .forEach((node) => node.remove())

  const elements = [svg, ...Array.from(svg.querySelectorAll('*'))]
  for (const el of elements) {
    for (const attr of Array.from(el.attributes)) {
      const name = attr.name.toLowerCase()
      if (name.startsWith('on')) {
        el.removeAttribute(attr.name)
      } else if (
        (name === 'href' || name === 'xlink:href') &&
        /^\s*(javascript:|data:text\/html)/i.test(attr.value)
      ) {
        el.removeAttribute(attr.name)
      } else if (name === 'style' && /expression\(|javascript:/i.test(attr.value)) {
        el.removeAttribute(attr.name)
      }
    }
  }

  if (!svg.getAttribute('xmlns')) svg.setAttribute('xmlns', 'http://www.w3.org/2000/svg')
  let width = parseFloat(svg.getAttribute('width') || '')
  let height = parseFloat(svg.getAttribute('height') || '')
  if (!svg.getAttribute('viewBox')) {
    if (width > 0 && height > 0) svg.setAttribute('viewBox', `0 0 ${width} ${height}`)
    else {
      width = 256
      height = 256
      svg.setAttribute('viewBox', '0 0 256 256')
    }
  } else {
    const parts = (svg.getAttribute('viewBox') || '').split(/[\s,]+/).map(Number)
    if (parts.length === 4 && parts[2] > 0 && parts[3] > 0) {
      if (!(width > 0)) width = parts[2]
      if (!(height > 0)) height = parts[3]
    }
  }
  if (!(width > 0)) width = 256
  if (!(height > 0)) height = 256
  svg.setAttribute('width', String(Math.round(width)))
  svg.setAttribute('height', String(Math.round(height)))
  svg.setAttribute('preserveAspectRatio', 'xMidYMid meet')
  return new XMLSerializer().serializeToString(svg)
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.crossOrigin = 'anonymous'
    img.onload = () => resolve(img)
    img.onerror = () => reject(new Error('Não foi possível ler a imagem.'))
    img.src = src
  })
}

function stripWhiteBackground(imgd: ImageData): void {
  const { width: w, height: h, data } = imgd
  const isWhiteAt = (x: number, y: number) => {
    const i = (y * w + x) * 4
    return data[i + 3] > 200 && data[i] > 238 && data[i + 1] > 238 && data[i + 2] > 238
  }
  const corners = [isWhiteAt(0, 0), isWhiteAt(w - 1, 0), isWhiteAt(0, h - 1), isWhiteAt(w - 1, h - 1)]
  if (!corners.every(Boolean)) return
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] > 0 && data[i] > 238 && data[i + 1] > 238 && data[i + 2] > 238) {
      data[i + 3] = 0
    }
  }
}

function drawToImageData(img: HTMLImageElement, maxSize: number): ImageData {
  const naturalW = img.naturalWidth || img.width || 256
  const naturalH = img.naturalHeight || img.height || 256
  const scale = Math.min(1, maxSize / Math.max(naturalW, naturalH))
  const w = Math.max(1, Math.round(naturalW * scale))
  const h = Math.max(1, Math.round(naturalH * scale))
  const canvas = document.createElement('canvas')
  canvas.width = w
  canvas.height = h
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx) throw new Error('Canvas indisponível neste navegador.')
  ctx.imageSmoothingEnabled = true
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(img, 0, 0, w, h)
  return ctx.getImageData(0, 0, w, h)
}

function normalizeTracedSvg(svg: string, width: number, height: number): string {
  const parser = new DOMParser()
  const doc = parser.parseFromString(svg, 'image/svg+xml')
  const root = doc.documentElement
  if (!root || root.nodeName.toLowerCase() !== 'svg') {
    throw new Error('Falha ao gerar o vetor do logotipo.')
  }
  root.querySelectorAll('[opacity="0"], [fill="none"][stroke="none"]').forEach((n) => n.remove())
  root.removeAttribute('desc')
  if (!root.getAttribute('xmlns')) root.setAttribute('xmlns', 'http://www.w3.org/2000/svg')
  root.setAttribute('viewBox', `0 0 ${width} ${height}`)
  root.setAttribute('width', String(width))
  root.setAttribute('height', String(height))
  root.setAttribute('preserveAspectRatio', 'xMidYMid meet')
  return new XMLSerializer().serializeToString(root)
}

function rasterFallbackSvg(img: HTMLImageElement): string {
  const max = 512
  const naturalW = img.naturalWidth || 512
  const naturalH = img.naturalHeight || 512
  const scale = Math.min(1, max / Math.max(naturalW, naturalH))
  const w = Math.max(1, Math.round(naturalW * scale))
  const h = Math.max(1, Math.round(naturalH * scale))
  const canvas = document.createElement('canvas')
  canvas.width = w
  canvas.height = h
  const ctx = canvas.getContext('2d')
  if (ctx) ctx.drawImage(img, 0, 0, w, h)
  const png = canvas.toDataURL('image/png')
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" preserveAspectRatio="xMidYMid meet"><image href="${png}" width="${w}" height="${h}"/></svg>`
}

function makeBlob(svg: string): Blob {
  return new Blob([svg], { type: 'image/svg+xml;charset=utf-8' })
}

function colorsFromElement(img: HTMLImageElement): BrandColors {
  try {
    const sample = drawToImageData(img, 128)
    stripWhiteBackground(sample)
    return extractColorsFromImageData(sample)
  } catch {
    return { ...DEFAULT_BRAND_COLORS }
  }
}

export async function processLogoFile(file: File): Promise<ProcessedLogo> {
  const isSvg = file.type === 'image/svg+xml' || /\.svg$/i.test(file.name)

  if (isSvg) {
    const raw = await file.text()
    const svg = sanitizeSvg(raw)
    const blob = makeBlob(svg)
    const previewUrl = URL.createObjectURL(blob)
    let width = 256
    let height = 256
    let colors = { ...DEFAULT_BRAND_COLORS }
    try {
      const img = await loadImage(previewUrl)
      width = img.naturalWidth || 256
      height = img.naturalHeight || 256
      colors = colorsFromElement(img)
    } catch {
      // mantém cores padrão se o SVG não puder ser rasterizado para leitura
    }
    return { svg, blob, previewUrl, colors, mode: 'svg', width, height }
  }

  const { default: ImageTracer } = await import('../vendor/imagetracer.js')
  const sourceUrl = URL.createObjectURL(file)
  try {
    const img = await loadImage(sourceUrl)
    const width = img.naturalWidth || 256
    const height = img.naturalHeight || 256
    const sample = drawToImageData(img, 160)
    stripWhiteBackground(sample)
    const colors = extractColorsFromImageData(sample)

    const attempts = [
      {
        maxSize: 320,
        options: {
          numberofcolors: 12,
          colorsampling: 2,
          colorquantcycles: 3,
          ltres: 0.8,
          qtres: 0.8,
          pathomit: 4,
          rightangleenhance: false,
          strokewidth: 1,
          linefilter: true,
          scale: 1,
          viewbox: true,
          roundcoords: 1,
        },
      },
      {
        maxSize: 220,
        options: {
          numberofcolors: 6,
          colorsampling: 2,
          colorquantcycles: 2,
          ltres: 1.2,
          qtres: 1.2,
          pathomit: 10,
          rightangleenhance: false,
          strokewidth: 1,
          linefilter: false,
          scale: 1,
          viewbox: true,
          roundcoords: 1,
        },
      },
    ]

    for (const attempt of attempts) {
      const imgd = drawToImageData(img, attempt.maxSize)
      stripWhiteBackground(imgd)
      try {
        const traced = ImageTracer.imagedataToSVG(imgd, attempt.options)
        const svg = normalizeTracedSvg(traced, imgd.width, imgd.height)
        if (svg.length <= 900_000) {
          const blob = makeBlob(svg)
          return {
            svg,
            blob,
            previewUrl: URL.createObjectURL(blob),
            colors,
            mode: 'vectorized',
            width: imgd.width,
            height: imgd.height,
          }
        }
      } catch {
        // tenta a próxima configuração
      }
    }

    // Último recurso: SVG com imagem embutida em alta resolução
    const svg = rasterFallbackSvg(img)
    const blob = makeBlob(svg)
    return {
      svg,
      blob,
      previewUrl: URL.createObjectURL(blob),
      colors,
      mode: 'raster',
      width,
      height,
    }
  } finally {
    URL.revokeObjectURL(sourceUrl)
  }
}

function channelLuminance(channel: number): number {
  const c = channel / 255
  return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
}

/** Luminância relativa WCAG 2.x de uma cor hexadecimal. */
export function relativeLuminance(hex: string): number {
  const [r, g, b] = hexToRgb(hex)
  return 0.2126 * channelLuminance(r) + 0.7152 * channelLuminance(g) + 0.0722 * channelLuminance(b)
}

/** Razão de contraste WCAG entre duas cores (1 a 21). */
export function contrastRatio(foreground: string, background: string): number {
  const a = relativeLuminance(foreground)
  const b = relativeLuminance(background)
  const lighter = Math.max(a, b)
  const darker = Math.min(a, b)
  return (lighter + 0.05) / (darker + 0.05)
}

const DARK_INK = '#0b0b0c'
const LIGHT_INK = '#ffffff'

/** Escolhe texto claro ou escuro com maior contraste WCAG sobre a cor informada. */
export function contrastText(background: string): string {
  if (!isHexColor(background)) return LIGHT_INK
  return contrastRatio(LIGHT_INK, background) >= contrastRatio(DARK_INK, background)
    ? LIGHT_INK
    : DARK_INK
}

/** Escurece a cor (em direção à tinta escura) até atingir contraste WCAG AA sobre fundo claro. */
export function readableOnLight(
  foreground: string,
  background = '#f1ece2',
  minRatio = 4.5,
): string {
  const base = isHexColor(foreground) ? foreground : DEFAULT_BRAND_COLORS.secondary
  if (contrastRatio(base, background) >= minRatio) return base
  const [r, g, b] = hexToRgb(base)
  const [dr, dg, db] = hexToRgb(DARK_INK)
  for (let step = 1; step <= 20; step += 1) {
    const t = step / 20
    const candidate = rgbToHex(r + (dr - r) * t, g + (dg - g) * t, b + (db - b) * t)
    if (contrastRatio(candidate, background) >= minRatio) return candidate
  }
  return DARK_INK
}

/** Conjunto de variáveis CSS da marca (tema + contraste automático). */
export function brandThemeTokens(colors: BrandColors | null): Record<string, string> {
  const palette = colors ?? DEFAULT_BRAND_COLORS
  const primary = isHexColor(palette.primary) ? palette.primary : DEFAULT_BRAND_COLORS.primary
  const secondary = isHexColor(palette.secondary)
    ? palette.secondary
    : DEFAULT_BRAND_COLORS.secondary
  const accent = isHexColor(palette.accent) ? palette.accent : DEFAULT_BRAND_COLORS.accent

  return {
    '--brand-primary': primary,
    '--brand-primary-rgb': hexToRgbString(primary),
    '--brand-secondary': secondary,
    '--brand-secondary-rgb': hexToRgbString(secondary),
    '--brand-accent': accent,
    '--brand-accent-rgb': hexToRgbString(accent),
    '--brand-on-primary': contrastText(primary),
    '--brand-on-secondary': contrastText(secondary),
    '--brand-on-accent': contrastText(accent),
    '--brand-primary-soft': `rgba(${hexToRgbString(primary)}, 0.12)`,
    '--brand-primary-ring': `rgba(${hexToRgbString(primary)}, 0.32)`,
    '--brand-primary-strong': `color-mix(in srgb, ${primary} 78%, #000)`,
  }
}

export function applyBrandTheme(colors: BrandColors | null): void {
  const root = document.documentElement
  const tokens = brandThemeTokens(colors)
  for (const [name, value] of Object.entries(tokens)) root.style.setProperty(name, value)
}
