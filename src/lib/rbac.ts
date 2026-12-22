import type { Role } from './types'

export const ROLES: Role[] = ['admin', 'gestor', 'operador', 'auditor']

export const ROLE_LABELS: Record<Role, string> = {
  admin: 'Admin',
  gestor: 'Gestor',
  operador: 'Operador',
  auditor: 'Auditor',
}

export const ROLE_DESCRIPTIONS: Record<Role, string> = {
  admin: 'Acesso total: empresa, usuários e todos os módulos.',
  gestor: 'Operação completa: cadastros, aprovações, estoque, checklists e painéis.',
  operador: 'Executa a rotina: movimenta estoque, abre requisições, checklists, pedidos e produção.',
  auditor: 'Somente leitura em todos os módulos + log de auditoria.',
}

export type Permission =
  | 'company.manage'
  | 'users.manage'
  | 'stock.read'
  | 'stock.write'
  | 'stock.move'
  | 'requisition.read'
  | 'requisition.create'
  | 'requisition.approve'
  | 'checklist.read'
  | 'checklist.manage'
  | 'checklist.execute'
  | 'pdv.read'
  | 'pdv.sell'
  | 'pdv.manage'
  | 'lanchonete.read'
  | 'lanchonete.sell'
  | 'lanchonete.manage'
  | 'caldeira.read'
  | 'caldeira.operate'
  | 'caldeira.manage'
  | 'audit.read'
  | 'observability.read'
  | 'finance.read'
  | 'finance.manage'
  | 'logistics.read'
  | 'logistics.operate'
  | 'logistics.manage'
  | 'sourcing.read'
  | 'sourcing.manage'
  | 'dropship.read'
  | 'dropship.operate'

const GESTOR_PERMISSIONS: Permission[] = [
  'stock.read',
  'stock.write',
  'stock.move',
  'requisition.read',
  'requisition.create',
  'requisition.approve',
  'checklist.read',
  'checklist.manage',
  'checklist.execute',
  'pdv.read',
  'pdv.sell',
  'pdv.manage',
  'lanchonete.read',
  'lanchonete.sell',
  'lanchonete.manage',
  'caldeira.read',
  'caldeira.operate',
  'caldeira.manage',
  'audit.read',
  'observability.read',
  'finance.read',
  'finance.manage',
  'logistics.read',
  'logistics.operate',
  'logistics.manage',
  'sourcing.read',
  'sourcing.manage',
  'dropship.read',
  'dropship.operate',
]

const OPERADOR_PERMISSIONS: Permission[] = [
  'stock.read',
  'stock.move',
  'requisition.read',
  'requisition.create',
  'checklist.read',
  'checklist.execute',
  'pdv.read',
  'pdv.sell',
  'lanchonete.read',
  'lanchonete.sell',
  'caldeira.read',
  'caldeira.operate',
  'logistics.read',
  'logistics.operate',
  'sourcing.read',
  'dropship.read',
  'dropship.operate',
]

const AUDITOR_PERMISSIONS: Permission[] = [
  'stock.read',
  'requisition.read',
  'checklist.read',
  'pdv.read',
  'lanchonete.read',
  'caldeira.read',
  'audit.read',
  'observability.read',
  'finance.read',
  'logistics.read',
  'sourcing.read',
  'dropship.read',
]

export const ROLE_PERMISSIONS: Record<Role, Permission[]> = {
  admin: [
    'company.manage',
    'users.manage',
    ...GESTOR_PERMISSIONS,
  ],
  gestor: GESTOR_PERMISSIONS,
  operador: OPERADOR_PERMISSIONS,
  auditor: AUDITOR_PERMISSIONS,
}

export function can(role: Role | null | undefined, permission: Permission): boolean {
  if (!role) return false
  return ROLE_PERMISSIONS[role].includes(permission)
}

export function canAny(role: Role | null | undefined, permissions: Permission[]): boolean {
  return permissions.some((p) => can(role, p))
}
