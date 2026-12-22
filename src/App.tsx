import { HashRouter, Navigate, Route, Routes } from 'react-router-dom'
import { AuthProvider } from './context/AuthContext'
import { Layout } from './components/Layout'
import {
  RequireAuth,
  RequireCompany,
  RequireModule,
  RequirePermission,
} from './components/ProtectedRoute'
import { LoginPage } from './pages/Login'
import { OnboardingPage } from './pages/Onboarding'
import { DashboardPage } from './pages/Dashboard'
import { EstoquePage } from './pages/Estoque'
import { RequisicaoPage } from './pages/Requisicao'
import { ChecklistPage } from './pages/Checklist'
import { PdvPage } from './pages/Pdv'
import { LanchonetePage } from './pages/Lanchonete'
import { CaldeiraPage } from './pages/Caldeira'
import { UsuariosPage } from './pages/Usuarios'
import { AuditoriaPage } from './pages/Auditoria'
import { ConfiguracoesPage } from './pages/Configuracoes'
import { InteligenciaPage } from './pages/Inteligencia'
import { ObservabilidadePage } from './pages/Observabilidade'
import { StrypePage } from './pages/Strype'
import { LogisticaPage } from './pages/Logistica'
import { CheckoutPage } from './pages/Checkout'
import { TotemPage } from './pages/Totem'
import { TotemFilaPage } from './pages/TotemFila'
import { SourcingPage } from './pages/Sourcing'
import { DropshippingPage } from './pages/Dropshipping'
import { SalaoPage } from './pages/Salao'

export default function App() {
  return (
    <HashRouter>
      <AuthProvider>
        <Routes>
          <Route path="/login" element={<LoginPage />} />
          <Route path="/checkout/:token" element={<CheckoutPage />} />
          <Route path="/totem/:company_slug" element={<TotemPage />} />
          <Route
            path="/onboarding"
            element={
              <RequireAuth>
                <OnboardingPage />
              </RequireAuth>
            }
          />

          <Route
            element={
              <RequireAuth>
                <RequireCompany>
                  <Layout />
                </RequireCompany>
              </RequireAuth>
            }
          >
            <Route index element={<DashboardPage />} />
            <Route
              path="estoque"
              element={
                <RequireModule module="estoque">
                  <RequirePermission permission="stock.read">
                    <EstoquePage />
                  </RequirePermission>
                </RequireModule>
              }
            />
            <Route
              path="requisicoes"
              element={
                <RequireModule module="requisicoes">
                  <RequirePermission permission="requisition.read">
                    <RequisicaoPage />
                  </RequirePermission>
                </RequireModule>
              }
            />
            <Route
              path="checklists"
              element={
                <RequireModule module="checklists">
                  <RequirePermission permission="checklist.read">
                    <ChecklistPage />
                  </RequirePermission>
                </RequireModule>
              }
            />
            <Route
              path="inteligencia"
              element={
                <RequireModule module="estoque">
                  <RequirePermission permission="stock.read">
                    <InteligenciaPage />
                  </RequirePermission>
                </RequireModule>
              }
            />
            <Route
              path="pdv"
              element={
                <RequireModule module="pdv_servicos">
                  <RequirePermission permission="pdv.read">
                    <PdvPage />
                  </RequirePermission>
                </RequireModule>
              }
            />
            <Route
              path="lanchonete"
              element={
                <RequireModule module="lanchonete">
                  <RequirePermission permission="lanchonete.read">
                    <LanchonetePage />
                  </RequirePermission>
                </RequireModule>
              }
            />
            <Route
              path="caldeira"
              element={
                <RequireModule module="caldeira">
                  <RequirePermission permission="caldeira.read">
                    <CaldeiraPage />
                  </RequirePermission>
                </RequireModule>
              }
            />
            <Route
              path="usuarios"
              element={
                <RequirePermission permission="users.manage">
                  <UsuariosPage />
                </RequirePermission>
              }
            />
            <Route
              path="auditoria"
              element={
                <RequirePermission permission="audit.read">
                  <AuditoriaPage />
                </RequirePermission>
              }
            />
            <Route
              path="observabilidade"
              element={
                <RequirePermission permission="observability.read">
                  <ObservabilidadePage />
                </RequirePermission>
              }
            />
            <Route
              path="strype"
              element={
                <RequirePermission permission="finance.read">
                  <StrypePage />
                </RequirePermission>
              }
            />
            <Route
              path="logistica"
              element={
                <RequirePermission permission="logistics.read">
                  <LogisticaPage />
                </RequirePermission>
              }
            />
            <Route path="salao" element={<SalaoPage />} />
            <Route
              path="totem-fila"
              element={
                <RequirePermission permission="pdv.read">
                  <TotemFilaPage />
                </RequirePermission>
              }
            />
            <Route
              path="sourcing"
              element={
                <RequirePermission permission="sourcing.read">
                  <SourcingPage />
                </RequirePermission>
              }
            />
            <Route
              path="dropshipping"
              element={
                <RequirePermission permission="dropship.read">
                  <DropshippingPage />
                </RequirePermission>
              }
            />
            <Route
              path="configuracoes"
              element={
                <RequirePermission permission="company.manage">
                  <ConfiguracoesPage />
                </RequirePermission>
              }
            />
          </Route>

          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </AuthProvider>
    </HashRouter>
  )
}
