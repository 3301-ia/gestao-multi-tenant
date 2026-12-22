import type { Permission } from './rbac'

export type SegmentKey = 'alimentacao' | 'salao' | 'comercio' | 'servicos'
export type ModuleKey =
  | 'estoque'
  | 'requisicoes'
  | 'checklists'
  | 'pdv_servicos'
  | 'lanchonete'
  | 'caldeira'

export interface ChecklistModuleOption {
  value: string
  label: string
}

export interface SegmentLabels {
  /** Nome do que fica no estoque (Insumos, Produtos, Materiais…) */
  items: string
  item: string
  stockSubtitle: string
  itemPlaceholder: string
  categoryPlaceholder: string
  movementReasonPlaceholder: string
  requisitionSubtitle: string
  checklistSubtitle: string
  checklistPlaceholder: string
  checklistItemsPlaceholder: string
  checklistModules: ChecklistModuleOption[]
  pdvTitle: string
  pdvSubtitle: string
  pdvCatalogTitle: string
  pdvItemLabel: string
  pdvItemPlaceholder: string
  pdvCategoryPlaceholder: string
  pdvOrderTitle: string
  pdvOrderButton: string
  pdvCustomerLabel: string
  pdvCustomerPlaceholder: string
  pdvProfessionalLabel: string
  pdvProfessionalPlaceholder: string
  pdvOrdersTitle: string
  pdvEmptyCatalog: string
  pdvEmptyOrders: string
}

export interface SegmentConfig {
  key: SegmentKey
  label: string
  description: string
  defaultModules: ModuleKey[]
  labels: SegmentLabels
}

export const SEGMENTS: SegmentConfig[] = [
  {
    key: 'alimentacao',
    label: 'Alimentação / Restaurante',
    description: 'Restaurantes, lanchonetes, cafés e cozinhas industriais.',
    defaultModules: ['estoque', 'requisicoes', 'checklists', 'lanchonete', 'caldeira'],
    labels: {
      items: 'Insumos',
      item: 'Insumo',
      stockSubtitle: 'Controle de insumos, saldos e movimentações.',
      itemPlaceholder: 'Ex.: Filé mignon',
      categoryPlaceholder: 'Carnes, bebidas…',
      movementReasonPlaceholder: 'Ex.: compra, consumo, perda…',
      requisitionSubtitle: 'Pedidos internos de insumos com fluxo de aprovação.',
      checklistSubtitle: 'Modelos de verificação e execuções da rotina da cozinha e do salão.',
      checklistPlaceholder: 'Ex.: Abertura de cozinha',
      checklistItemsPlaceholder: 'Conferir temperatura das câmaras\nHigienizar bancadas',
      checklistModules: [
        { value: 'cozinha', label: 'Cozinha' },
        { value: 'caldeira', label: 'Caldeira' },
        { value: 'lanchonete', label: 'Lanchonete' },
        { value: 'estoque', label: 'Estoque' },
        { value: 'geral', label: 'Geral' },
      ],
      pdvTitle: 'PDV Serviços',
      pdvSubtitle: 'Vendas e serviços avulsos do balcão.',
      pdvCatalogTitle: 'Serviços e itens',
      pdvItemLabel: 'Serviço / item',
      pdvItemPlaceholder: 'Ex.: Marmita fitness',
      pdvCategoryPlaceholder: 'Refeições, bebidas…',
      pdvOrderTitle: 'Nova venda',
      pdvOrderButton: 'Registrar venda',
      pdvCustomerLabel: 'Cliente (opcional)',
      pdvCustomerPlaceholder: 'Nome ou mesa',
      pdvProfessionalLabel: 'Responsável (opcional)',
      pdvProfessionalPlaceholder: 'Nome do atendente',
      pdvOrdersTitle: 'Vendas',
      pdvEmptyCatalog: 'Nenhum item cadastrado ainda.',
      pdvEmptyOrders: 'Nenhuma venda registrada ainda.',
    },
  },
  {
    key: 'salao',
    label: 'Salão / Estética',
    description: 'Salões de beleza, barbearias, estética e bem-estar.',
    defaultModules: ['estoque', 'requisicoes', 'checklists', 'pdv_servicos'],
    labels: {
      items: 'Produtos e materiais',
      item: 'Produto',
      stockSubtitle: 'Controle de produtos, materiais e movimentações do salão.',
      itemPlaceholder: 'Ex.: Shampoo 500ml',
      categoryPlaceholder: 'Cabelo, unhas, higiene…',
      movementReasonPlaceholder: 'Ex.: compra, consumo, uso interno…',
      requisitionSubtitle: 'Pedidos internos de produtos e materiais com fluxo de aprovação.',
      checklistSubtitle: 'Modelos de verificação e execuções da rotina do salão.',
      checklistPlaceholder: 'Ex.: Abertura do salão',
      checklistItemsPlaceholder: 'Esterilizar instrumentos\nConferir toalhas e bancadas',
      checklistModules: [
        { value: 'atendimento', label: 'Atendimento' },
        { value: 'higienizacao', label: 'Higienização' },
        { value: 'estoque', label: 'Estoque' },
        { value: 'geral', label: 'Geral' },
      ],
      pdvTitle: 'Comandas',
      pdvSubtitle: 'Serviços, profissionais e comandas do salão.',
      pdvCatalogTitle: 'Catálogo de serviços',
      pdvItemLabel: 'Serviço / produto',
      pdvItemPlaceholder: 'Ex.: Corte feminino',
      pdvCategoryPlaceholder: 'Cabelo, unhas, estética…',
      pdvOrderTitle: 'Nova comanda',
      pdvOrderButton: 'Abrir comanda',
      pdvCustomerLabel: 'Cliente (opcional)',
      pdvCustomerPlaceholder: 'Nome da cliente',
      pdvProfessionalLabel: 'Profissional (opcional)',
      pdvProfessionalPlaceholder: 'Ex.: Ana',
      pdvOrdersTitle: 'Comandas',
      pdvEmptyCatalog: 'Nenhum serviço cadastrado ainda.',
      pdvEmptyOrders: 'Nenhuma comanda registrada ainda.',
    },
  },
  {
    key: 'comercio',
    label: 'Comércio / Varejo',
    description: 'Lojas, mercearias, papelarias e comércio em geral.',
    defaultModules: ['estoque', 'requisicoes', 'checklists', 'pdv_servicos'],
    labels: {
      items: 'Produtos',
      item: 'Produto',
      stockSubtitle: 'Controle de produtos, saldos e movimentações da loja.',
      itemPlaceholder: 'Ex.: Camiseta básica P',
      categoryPlaceholder: 'Vestuário, acessórios…',
      movementReasonPlaceholder: 'Ex.: compra, venda, perda…',
      requisitionSubtitle: 'Pedidos internos de reposição e compras com fluxo de aprovação.',
      checklistSubtitle: 'Modelos de verificação e execuções da rotina da loja.',
      checklistPlaceholder: 'Ex.: Abertura da loja',
      checklistItemsPlaceholder: 'Conferir vitrine e organização\nAbrir caixa e conferir troco',
      checklistModules: [
        { value: 'loja', label: 'Loja' },
        { value: 'caixa', label: 'Caixa' },
        { value: 'estoque', label: 'Estoque' },
        { value: 'geral', label: 'Geral' },
      ],
      pdvTitle: 'PDV / Vendas',
      pdvSubtitle: 'Vendas no balcão e controle de pedidos.',
      pdvCatalogTitle: 'Catálogo de produtos',
      pdvItemLabel: 'Produto / serviço',
      pdvItemPlaceholder: 'Ex.: Camiseta básica',
      pdvCategoryPlaceholder: 'Vestuário, acessórios…',
      pdvOrderTitle: 'Nova venda',
      pdvOrderButton: 'Registrar venda',
      pdvCustomerLabel: 'Cliente (opcional)',
      pdvCustomerPlaceholder: 'Nome do cliente',
      pdvProfessionalLabel: 'Vendedor(a) (opcional)',
      pdvProfessionalPlaceholder: 'Nome do vendedor',
      pdvOrdersTitle: 'Vendas',
      pdvEmptyCatalog: 'Nenhum produto cadastrado ainda.',
      pdvEmptyOrders: 'Nenhuma venda registrada ainda.',
    },
  },
  {
    key: 'servicos',
    label: 'Serviços / Geral',
    description: 'Prestadores de serviços, escritórios e negócios em geral.',
    defaultModules: ['estoque', 'requisicoes', 'checklists', 'pdv_servicos'],
    labels: {
      items: 'Materiais e produtos',
      item: 'Item',
      stockSubtitle: 'Controle de materiais, produtos e movimentações.',
      itemPlaceholder: 'Ex.: Papel A4',
      categoryPlaceholder: 'Escritório, limpeza…',
      movementReasonPlaceholder: 'Ex.: compra, consumo, perda…',
      requisitionSubtitle: 'Pedidos internos de materiais e serviços com fluxo de aprovação.',
      checklistSubtitle: 'Modelos de verificação e execuções da rotina de trabalho.',
      checklistPlaceholder: 'Ex.: Rotina de abertura',
      checklistItemsPlaceholder: 'Conferir agenda do dia\nRevisar materiais de atendimento',
      checklistModules: [
        { value: 'atendimento', label: 'Atendimento' },
        { value: 'estoque', label: 'Estoque' },
        { value: 'geral', label: 'Geral' },
      ],
      pdvTitle: 'Atendimentos',
      pdvSubtitle: 'Ordens de serviço e atendimentos realizados.',
      pdvCatalogTitle: 'Catálogo de serviços',
      pdvItemLabel: 'Serviço / item',
      pdvItemPlaceholder: 'Ex.: Consultoria mensal',
      pdvCategoryPlaceholder: 'Serviços, manutenção…',
      pdvOrderTitle: 'Novo atendimento',
      pdvOrderButton: 'Registrar atendimento',
      pdvCustomerLabel: 'Cliente (opcional)',
      pdvCustomerPlaceholder: 'Nome do cliente',
      pdvProfessionalLabel: 'Responsável (opcional)',
      pdvProfessionalPlaceholder: 'Nome do responsável',
      pdvOrdersTitle: 'Atendimentos',
      pdvEmptyCatalog: 'Nenhum serviço cadastrado ainda.',
      pdvEmptyOrders: 'Nenhum atendimento registrado ainda.',
    },
  },
]

export const SEGMENT_MAP: Record<SegmentKey, SegmentConfig> = SEGMENTS.reduce(
  (acc, s) => {
    acc[s.key] = s
    return acc
  },
  {} as Record<SegmentKey, SegmentConfig>,
)

export function getSegment(segment: SegmentKey | null | undefined): SegmentConfig {
  return SEGMENT_MAP[(segment ?? 'alimentacao') as SegmentKey] ?? SEGMENT_MAP.alimentacao
}

export interface ModuleDefinition {
  key: ModuleKey
  label: string
  description: string
  /** null = disponível em todos os segmentos */
  onlyFor: SegmentKey[] | null
  permission: Permission
}

export const MODULES: ModuleDefinition[] = [
  {
    key: 'estoque',
    label: 'Estoque',
    description: 'Cadastro de itens, saldos mínimos e movimentações.',
    onlyFor: null,
    permission: 'stock.read',
  },
  {
    key: 'requisicoes',
    label: 'Requisições',
    description: 'Pedidos internos de itens com fluxo de aprovação.',
    onlyFor: null,
    permission: 'requisition.read',
  },
  {
    key: 'checklists',
    label: 'Checklists',
    description: 'Modelos de verificação e execuções de rotina.',
    onlyFor: null,
    permission: 'checklist.read',
  },
  {
    key: 'pdv_servicos',
    label: 'PDV / Serviços',
    description: 'Catálogo e comandas, atendimentos ou vendas de balcão.',
    onlyFor: null,
    permission: 'pdv.read',
  },
  {
    key: 'lanchonete',
    label: 'Lanchonete',
    description: 'Cardápio e pedidos de balcão.',
    onlyFor: ['alimentacao'],
    permission: 'lanchonete.read',
  },
  {
    key: 'caldeira',
    label: 'Painel Caldeira',
    description: 'Fila de produção da cozinha em tempo real.',
    onlyFor: ['alimentacao'],
    permission: 'caldeira.read',
  },
]

export const MODULE_MAP: Record<ModuleKey, ModuleDefinition> = MODULES.reduce(
  (acc, m) => {
    acc[m.key] = m
    return acc
  },
  {} as Record<ModuleKey, ModuleDefinition>,
)

export function moduleAllowedForSegment(module: ModuleKey, segment: SegmentKey): boolean {
  const def = MODULE_MAP[module]
  if (!def) return false
  return def.onlyFor === null || def.onlyFor.includes(segment)
}

export function modulesForSegment(segment: SegmentKey): ModuleDefinition[] {
  return MODULES.filter((m) => moduleAllowedForSegment(m.key, segment))
}

export function moduleLabel(module: ModuleKey, segment: SegmentKey | null | undefined): string {
  if (module === 'pdv_servicos') return getSegment(segment).labels.pdvTitle
  return MODULE_MAP[module]?.label ?? module
}
