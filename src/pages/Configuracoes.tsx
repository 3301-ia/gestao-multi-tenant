import { useEffect, useRef, useState, type FormEvent } from 'react'
import { useAuth } from '../context/AuthContext'
import { errorMessage, formatDateTime } from '../lib/format'
import {
  DEFAULT_BRAND_COLORS,
  isHexColor,
  processLogoFile,
  type BrandColors,
} from '../lib/branding'
import {
  SEGMENTS,
  getSegment,
  moduleLabel,
  modulesForSegment,
  type ModuleKey,
  type SegmentKey,
} from '../lib/segments'
import type { SecurityStatus } from '../lib/types'
import {
  getSecurityStatus,
  removeCompanyAssetByUrl,
  rotateCompanyKey,
  updateCompanyBranding,
  updateCompanySettings,
  uploadCompanyLogo,
  uploadCompanyWelcomeVideo,
} from '../modules/configuracoes/service'

const MAX_LOGO_BYTES = 3 * 1024 * 1024
const MAX_VIDEO_BYTES = 50 * 1024 * 1024

function formatFileSize(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

export function ConfiguracoesPage() {
  const { company, modules, refresh } = useAuth()

  const [name, setName] = useState(company?.name ?? '')
  const [segment, setSegment] = useState<SegmentKey>(company?.segment ?? 'alimentacao')
  const [selectedModules, setSelectedModules] = useState<ModuleKey[]>(modules)
  const [error, setError] = useState<string | null>(null)
  const [success, setSuccess] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  // Identidade visual
  const [colors, setColors] = useState<BrandColors>({
    primary: company?.primary_color ?? DEFAULT_BRAND_COLORS.primary,
    secondary: company?.secondary_color ?? DEFAULT_BRAND_COLORS.secondary,
    accent: company?.accent_color ?? DEFAULT_BRAND_COLORS.accent,
  })
  const [logoPreview, setLogoPreview] = useState<string | null>(null)
  const [logoBlob, setLogoBlob] = useState<Blob | null>(null)
  const [logoMode, setLogoMode] = useState<'svg' | 'vectorized' | 'raster' | null>(null)
  const [logoRemoved, setLogoRemoved] = useState(false)
  const [logoProcessing, setLogoProcessing] = useState(false)
  const [logoError, setLogoError] = useState<string | null>(null)

  const [security, setSecurity] = useState<SecurityStatus | null>(null)
  const [securityLoading, setSecurityLoading] = useState(true)
  const [rotating, setRotating] = useState(false)

  const [videoFile, setVideoFile] = useState<File | null>(null)
  const [videoPreviewUrl, setVideoPreviewUrl] = useState<string | null>(null)
  const [videoRemoved, setVideoRemoved] = useState(false)

  const logoPreviewRef = useRef<string | null>(null)
  const videoPreviewRef = useRef<string | null>(null)

  useEffect(() => {
    if (!company) return
    setName(company.name)
    setSegment(company.segment ?? 'alimentacao')
    setSelectedModules(modules)
    setColors({
      primary: company.primary_color ?? DEFAULT_BRAND_COLORS.primary,
      secondary: company.secondary_color ?? DEFAULT_BRAND_COLORS.secondary,
      accent: company.accent_color ?? DEFAULT_BRAND_COLORS.accent,
    })
    if (logoPreviewRef.current) {
      URL.revokeObjectURL(logoPreviewRef.current)
      logoPreviewRef.current = null
    }
    if (videoPreviewRef.current) {
      URL.revokeObjectURL(videoPreviewRef.current)
      videoPreviewRef.current = null
    }
    setLogoPreview(null)
    setLogoBlob(null)
    setLogoMode(null)
    setLogoRemoved(false)
    setLogoError(null)
    setVideoFile(null)
    setVideoPreviewUrl(null)
    setVideoRemoved(false)
    setSuccess(null)
    setError(null)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [company?.id])

  useEffect(() => {
    if (!company) return
    let active = true
    setSecurityLoading(true)
    getSecurityStatus(company.id)
      .then((data) => {
        if (active) setSecurity(data)
      })
      .catch(() => {
        if (active) setSecurity(null)
      })
      .finally(() => {
        if (active) setSecurityLoading(false)
      })
    return () => {
      active = false
    }
  }, [company?.id])

  async function handleRotateKey() {
    if (!company) return
    if (
      !window.confirm(
        'Rotacionar a chave de criptografia? Todos os dados sensíveis da empresa serão recifrados com uma nova chave AES-256.',
      )
    ) {
      return
    }
    setRotating(true)
    setError(null)
    setSuccess(null)
    try {
      await rotateCompanyKey(company.id)
      setSecurity(await getSecurityStatus(company.id))
      setSuccess('Chave de criptografia rotacionada com sucesso.')
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setRotating(false)
    }
  }

  const modulesKey = modules.join('|')
  useEffect(() => {
    setSelectedModules(modules)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [modulesKey])

  if (!company) return null

  const availableModules = modulesForSegment(segment)
  const currentLogo = logoRemoved ? null : (logoPreview ?? company.logo_url)
  const currentVideoUrl = videoRemoved ? null : (videoPreviewUrl ?? company.welcome_video_url)

  function chooseSegment(next: SegmentKey) {
    setSegment(next)
    setSelectedModules(getSegment(next).defaultModules)
    setSuccess(null)
  }

  function toggleModule(key: ModuleKey) {
    setSelectedModules((prev) =>
      prev.includes(key) ? prev.filter((m) => m !== key) : [...prev, key],
    )
    setSuccess(null)
  }

  async function handleLogoChange(file: File | null) {
    if (!file) return
    setLogoError(null)
    if (file.size > MAX_LOGO_BYTES) {
      setLogoError('O logotipo deve ter no máximo 3 MB.')
      return
    }
    setLogoProcessing(true)
    try {
      const processed = await processLogoFile(file)
      if (logoPreviewRef.current) URL.revokeObjectURL(logoPreviewRef.current)
      logoPreviewRef.current = processed.previewUrl
      setLogoPreview(processed.previewUrl)
      setLogoBlob(processed.blob)
      setLogoMode(processed.mode)
      setLogoRemoved(false)
      setColors(processed.colors)
      setSuccess(null)
    } catch (err) {
      setLogoError(errorMessage(err))
    } finally {
      setLogoProcessing(false)
    }
  }

  function handleRemoveLogo() {
    if (logoPreviewRef.current) {
      URL.revokeObjectURL(logoPreviewRef.current)
      logoPreviewRef.current = null
    }
    setLogoPreview(null)
    setLogoBlob(null)
    setLogoMode(null)
    setLogoRemoved(true)
    setLogoError(null)
    setSuccess(null)
  }

  function handleVideoChange(file: File | null) {
    if (!file) return
    setError(null)
    if (!file.type.startsWith('video/')) {
      setError('Selecione um arquivo de vídeo (MP4, WebM ou MOV).')
      return
    }
    if (file.size > MAX_VIDEO_BYTES) {
      setError('O vídeo de boas-vindas deve ter no máximo 50 MB.')
      return
    }
    if (videoPreviewRef.current) URL.revokeObjectURL(videoPreviewRef.current)
    const url = URL.createObjectURL(file)
    videoPreviewRef.current = url
    setVideoPreviewUrl(url)
    setVideoFile(file)
    setVideoRemoved(false)
    setSuccess(null)
  }

  function handleRemoveVideo() {
    if (videoPreviewRef.current) {
      URL.revokeObjectURL(videoPreviewRef.current)
      videoPreviewRef.current = null
    }
    setVideoPreviewUrl(null)
    setVideoFile(null)
    setVideoRemoved(true)
    setSuccess(null)
  }

  async function handleSave(e: FormEvent) {
    e.preventDefault()
    if (!company) return
    setBusy(true)
    setError(null)
    setSuccess(null)
    try {
      const allowed = availableModules.map((m) => m.key)
      const filtered = selectedModules.filter((m) => allowed.includes(m))

      let nextLogoUrl = logoRemoved ? null : company.logo_url
      let nextVideoUrl = videoRemoved ? null : company.welcome_video_url

      if (logoBlob) {
        nextLogoUrl = await uploadCompanyLogo(company.id, logoBlob)
      }
      if (videoFile) {
        nextVideoUrl = await uploadCompanyWelcomeVideo(company.id, videoFile)
      }

      await updateCompanySettings({
        companyId: company.id,
        name: name.trim(),
        segment,
        modules: filtered,
      })

      await updateCompanyBranding({
        companyId: company.id,
        logoUrl: nextLogoUrl,
        colors: {
          primary: isHexColor(colors.primary) ? colors.primary : DEFAULT_BRAND_COLORS.primary,
          secondary: isHexColor(colors.secondary)
            ? colors.secondary
            : DEFAULT_BRAND_COLORS.secondary,
          accent: isHexColor(colors.accent) ? colors.accent : DEFAULT_BRAND_COLORS.accent,
        },
        welcomeVideoUrl: nextVideoUrl,
      })

      // limpa arquivos antigos substituídos/removidos (o logo usa o mesmo caminho com upsert)
      if (company.welcome_video_url && company.welcome_video_url !== nextVideoUrl) {
        await removeCompanyAssetByUrl(company.welcome_video_url)
      }

      if (logoPreviewRef.current) {
        URL.revokeObjectURL(logoPreviewRef.current)
        logoPreviewRef.current = null
      }
      if (videoPreviewRef.current) {
        URL.revokeObjectURL(videoPreviewRef.current)
        videoPreviewRef.current = null
      }
      setLogoPreview(null)
      setLogoBlob(null)
      setLogoMode(null)
      setLogoRemoved(false)
      setVideoFile(null)
      setVideoPreviewUrl(null)
      setVideoRemoved(false)

      await refresh()
      setSuccess('Configurações salvas. O tema, o menu e os módulos já foram atualizados.')
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div>
      <div className="page-head">
        <div>
          <h1>Configurações</h1>
          <p className="muted">
            Segmento, módulos ativos, identidade visual, mídia e segurança da empresa.
          </p>
        </div>
      </div>

      {error && <div className="alert error">{error}</div>}
      {success && <div className="alert success">{success}</div>}

      <form className="form" onSubmit={handleSave}>
        <div className="card">
          <h2>Dados da empresa</h2>
          <div className="form" style={{ gap: 16 }}>
            <label className="field">
              <span>Nome da empresa</span>
              <input
                className="input"
                value={name}
                onChange={(e) => {
                  setName(e.target.value)
                  setSuccess(null)
                }}
                required
              />
            </label>

            <div className="field">
              <span>Segmento</span>
              <div className="segment-grid">
                {SEGMENTS.map((seg) => (
                  <button
                    type="button"
                    key={seg.key}
                    className={`segment-option${segment === seg.key ? ' active' : ''}`}
                    onClick={() => chooseSegment(seg.key)}
                    aria-pressed={segment === seg.key}
                  >
                    <span className="segment-option-title">{seg.label}</span>
                    <span className="segment-option-desc">{seg.description}</span>
                  </button>
                ))}
              </div>
              <span className="muted small">
                O segmento define a nomenclatura das telas e quais módulos ficam disponíveis.
                Ao trocar de segmento, os módulos voltam para a seleção padrão.
              </span>
            </div>
          </div>
        </div>

        <div className="card">
          <h2>Identidade visual</h2>
          <p className="muted small" style={{ marginBottom: 14 }}>
            Envie o logotipo da empresa: extraímos as cores primária, secundária e de
            destaque automaticamente e aplicamos em todo o sistema. Imagens bitmap são
            vetorizadas em SVG para ficarem nítidas em qualquer tamanho.
          </p>

          <div className="branding-grid">
            <div className="logo-box">
              <div className="logo-preview">
                {logoProcessing ? (
                  <span className="muted small">Processando logotipo…</span>
                ) : currentLogo ? (
                  <img src={currentLogo} alt={`Logotipo de ${company.name}`} />
                ) : (
                  <span className="muted small">Sem logotipo</span>
                )}
              </div>
              <div className="logo-actions">
                <label className="btn small file-btn" htmlFor="logo-upload">
                  {logoProcessing ? 'Processando…' : currentLogo ? 'Trocar logotipo' : 'Enviar logotipo'}
                </label>
                <input
                  id="logo-upload"
                  type="file"
                  accept=".svg,image/svg+xml,image/png,image/jpeg,image/webp"
                  className="sr-only"
                  disabled={logoProcessing || busy}
                  onChange={(e) => {
                    void handleLogoChange(e.target.files?.[0] ?? null)
                    e.target.value = ''
                  }}
                />
                {currentLogo && (
                  <button
                    type="button"
                    className="btn ghost danger small"
                    onClick={handleRemoveLogo}
                    disabled={busy}
                  >
                    Remover
                  </button>
                )}
              </div>
              <span className="muted small">
                SVG, PNG, JPG ou WebP · até 3 MB
                {logoMode === 'vectorized' && ' · convertido para vetor SVG'}
                {logoMode === 'svg' && ' · SVG vetorial'}
                {logoMode === 'raster' && ' · alta resolução em SVG'}
              </span>
              {logoError && <div className="alert error" style={{ marginTop: 8 }}>{logoError}</div>}
            </div>

            <div className="brand-colors">
              <span className="field-label">Paleta extraída do logotipo</span>
              <div className="color-row">
                {(
                  [
                    ['primary', 'Primária'],
                    ['secondary', 'Secundária'],
                    ['accent', 'Destaque'],
                  ] as const
                ).map(([key, label]) => (
                  <label className="color-field" key={key}>
                    <span>{label}</span>
                    <span className="color-input-wrap">
                      <input
                        type="color"
                        value={isHexColor(colors[key]) ? colors[key] : DEFAULT_BRAND_COLORS[key]}
                        onChange={(e) => {
                          setColors((prev) => ({ ...prev, [key]: e.target.value }))
                          setSuccess(null)
                        }}
                      />
                      <code>{colors[key]}</code>
                    </span>
                  </label>
                ))}
              </div>
              <div
                className="brand-swatch-bar"
                style={{
                  background: `linear-gradient(135deg, ${colors.primary} 0%, ${colors.accent} 55%, ${colors.secondary} 100%)`,
                }}
              />
              <button
                type="button"
                className="btn small"
                onClick={() => {
                  setColors({ ...DEFAULT_BRAND_COLORS })
                  setSuccess(null)
                }}
              >
                Restaurar cores padrão
              </button>
            </div>
          </div>
        </div>

        <div className="card">
          <h2>Vídeo de boas-vindas</h2>
          <p className="muted small" style={{ marginBottom: 12 }}>
            Opcional. O vídeo fica hospedado no Supabase Storage e é exibido no dashboard da
            empresa. MP4, WebM ou MOV · até 50 MB.
          </p>
          {currentVideoUrl ? (
            <div className="video-box">
              <video
                key={currentVideoUrl}
                src={currentVideoUrl}
                controls
                playsInline
                preload="metadata"
                className="video-preview"
              />
              <div className="logo-actions">
                <label className="btn small file-btn" htmlFor="video-upload">
                  Trocar vídeo
                </label>
                <button
                  type="button"
                  className="btn ghost danger small"
                  onClick={handleRemoveVideo}
                  disabled={busy}
                >
                  Remover vídeo
                </button>
              </div>
              {videoFile && (
                <span className="muted small">
                  Novo arquivo selecionado: {videoFile.name} ({formatFileSize(videoFile.size)})
                </span>
              )}
            </div>
          ) : (
            <div className="video-box">
              <label className="btn small file-btn" htmlFor="video-upload">
                {videoFile ? 'Trocar vídeo' : 'Enviar vídeo'}
              </label>
              {videoFile && (
                <span className="muted small">
                  {videoFile.name} ({formatFileSize(videoFile.size)})
                </span>
              )}
            </div>
          )}
          <input
            id="video-upload"
            type="file"
            accept="video/mp4,video/webm,video/quicktime"
            className="sr-only"
            disabled={busy}
            onChange={(e) => {
              handleVideoChange(e.target.files?.[0] ?? null)
              e.target.value = ''
            }}
          />
        </div>

        <div className="card">
          <h2>Módulos ativos</h2>
          <p className="muted small" style={{ marginBottom: 12 }}>
            Escolha o que aparece no menu da empresa. Módulos desativados continuam com os
            dados salvos e podem ser reativados a qualquer momento.
          </p>
          <div className="module-picker">
            {availableModules.map((mod) => (
              <label className="module-toggle" key={mod.key}>
                <input
                  type="checkbox"
                  checked={selectedModules.includes(mod.key)}
                  onChange={() => toggleModule(mod.key)}
                />
                <span className="module-toggle-text">
                  <strong>{moduleLabel(mod.key, segment)}</strong>
                  <span className="muted small">{mod.description}</span>
                </span>
              </label>
            ))}
          </div>
          {segment !== 'alimentacao' && (
            <p className="muted small" style={{ marginTop: 12 }}>
              Lanchonete e Painel Caldeira são módulos exclusivos do segmento Alimentação e
              por isso não aparecem aqui.
            </p>
          )}
        </div>

        <div className="card">
          <h2>Segurança e isolamento</h2>
          <p className="muted small" style={{ marginBottom: 14 }}>
            Isolamento total por empresa: RLS em todas as tabelas e criptografia AES-256
            em nível de linha para métricas sensíveis (custos unitários e totais de
            pedidos). As chaves ficam em schema privado, fora da API, e só são usadas por
            funções autorizadas.
          </p>
          {securityLoading ? (
            <p className="muted small">Verificando…</p>
          ) : security ? (
            <div className="security-grid">
              <div className="security-item">
                <span className="stat-label">RLS ativo</span>
                <strong>
                  {security.rls_tables}/{security.total_tables} tabelas
                </strong>
                <span className="muted small">{security.policies} policies por empresa/perfil</span>
              </div>
              <div className="security-item">
                <span className="stat-label">Criptografia em repouso</span>
                <strong>{security.encryption_algorithm}</strong>
                <span className="muted small">{security.encrypted_columns.join(' · ')}</span>
              </div>
              <div className="security-item">
                <span className="stat-label">Chave da empresa</span>
                <strong>{security.key_fingerprint ?? '—'}</strong>
                <span className="muted small">
                  criada {formatDateTime(security.key_created_at)}
                  {security.key_rotated_at
                    ? ` · rotacionada ${formatDateTime(security.key_rotated_at)}`
                    : ''}
                </span>
              </div>
            </div>
          ) : (
            <p className="muted small">
              Não foi possível carregar o status de segurança. Confirme se a migration
              0005 foi executada no Supabase.
            </p>
          )}
          {security && (
            <div className="actions" style={{ marginTop: 14 }}>
              <button
                type="button"
                className="btn small"
                onClick={() => void handleRotateKey()}
                disabled={rotating}
              >
                {rotating ? 'Rotacionando…' : 'Rotacionar chave de criptografia'}
              </button>
            </div>
          )}
        </div>

        <div className="actions">
          <button className="btn primary" disabled={busy || logoProcessing}>
            {busy ? 'Salvando…' : 'Salvar configurações'}
          </button>
        </div>
      </form>
    </div>
  )
}
