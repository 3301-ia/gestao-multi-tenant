import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { useAuth } from '../context/AuthContext'
import { errorMessage } from '../lib/format'
import { ROLE_DESCRIPTIONS, ROLE_LABELS, ROLES } from '../lib/rbac'
import type { Role } from '../lib/types'
import {
  addMember,
  listMembers,
  removeMember,
  updateMemberRole,
  type MemberWithProfile,
} from '../modules/usuarios/service'

export function UsuariosPage() {
  const { company, user } = useAuth()
  const [members, setMembers] = useState<MemberWithProfile[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const [form, setForm] = useState<{ email: string; role: Role }>({
    email: '',
    role: 'operador',
  })

  const load = useCallback(async () => {
    if (!company) return
    try {
      setError(null)
      setMembers(await listMembers(company.id))
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setLoading(false)
    }
  }, [company])

  useEffect(() => {
    void load()
  }, [load])

  async function handleAdd(e: FormEvent) {
    e.preventDefault()
    if (!company) return
    setBusy(true)
    setError(null)
    try {
      await addMember(company.id, form.email.trim(), form.role)
      setForm({ email: '', role: 'operador' })
      await load()
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  async function handleRoleChange(userId: string, role: Role) {
    if (!company) return
    setError(null)
    try {
      await updateMemberRole(company.id, userId, role)
      await load()
    } catch (e) {
      setError(errorMessage(e))
    }
  }

  async function handleRemove(member: MemberWithProfile) {
    if (!company) return
    if (!window.confirm(`Remover ${member.email ?? member.user_id} da empresa?`)) return
    setError(null)
    try {
      await removeMember(company.id, member.user_id)
      await load()
    } catch (e) {
      setError(errorMessage(e))
    }
  }

  return (
    <div>
      <div className="page-head">
        <div>
          <h1>Usuários</h1>
          <p className="muted">Membros da empresa e seus perfis de acesso.</p>
        </div>
      </div>

      {error && <div className="alert error">{error}</div>}

      <div className="card" style={{ marginBottom: 20 }}>
        <h2>Adicionar membro</h2>
        <p className="muted small">
          O usuário precisa já ter uma conta criada no Supabase Auth (pela tela de login).
        </p>
        <form className="form row-form" onSubmit={handleAdd}>
          <label className="field" style={{ flex: 2 }}>
            <span>E-mail</span>
            <input
              className="input"
              type="email"
              value={form.email}
              onChange={(e) => setForm({ ...form, email: e.target.value })}
              required
              placeholder="pessoa@empresa.com"
            />
          </label>
          <label className="field">
            <span>Perfil</span>
            <select
              className="input"
              value={form.role}
              onChange={(e) => setForm({ ...form, role: e.target.value as Role })}
            >
              {ROLES.map((r) => (
                <option key={r} value={r}>
                  {ROLE_LABELS[r]}
                </option>
              ))}
            </select>
          </label>
          <button className="btn primary" disabled={busy}>
            {busy ? 'Adicionando…' : 'Adicionar'}
          </button>
        </form>
        <p className="muted small" style={{ marginTop: 8 }}>
          {ROLE_DESCRIPTIONS[form.role]}
        </p>
      </div>

      <div className="card">
        <h2>Membros</h2>
        {loading ? (
          <p className="muted">Carregando…</p>
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Nome</th>
                  <th>E-mail</th>
                  <th>Perfil</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                {members.map((m) => (
                  <tr key={m.user_id}>
                    <td>{m.full_name || '—'}</td>
                    <td>{m.email || '—'}</td>
                    <td>
                      <select
                        className="input compact"
                        value={m.role}
                        disabled={m.user_id === user?.id}
                        onChange={(e) => handleRoleChange(m.user_id, e.target.value as Role)}
                      >
                        {ROLES.map((r) => (
                          <option key={r} value={r}>
                            {ROLE_LABELS[r]}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td>
                      <button
                        className="btn ghost danger small"
                        disabled={m.user_id === user?.id}
                        onClick={() => handleRemove(m)}
                      >
                        Remover
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  )
}
