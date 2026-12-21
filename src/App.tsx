import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom'
import { AuthProvider } from './context/AuthContext'
import { Layout } from './components/Layout'
import { RequireAuth, RequireCompany, RequirePermission } from './components/ProtectedRoute'
import { LoginPage } from './pages/Login'
import { OnboardingPage } from './pages/Onboarding'
import { DashboardPage } from './pages/Dashboard'
import { EstoquePage } from './pages/Estoque'
import { RequisicaoPage } from './pages/Requisicao'
import { ChecklistPage } from './pages/Checklist'
import { LanchonetePage } from './pages/Lanchonete'
import { CaldeiraPage } from './pages/Caldeira'
import { UsuariosPage } from './pages/Usuarios'
import { AuditoriaPage } from './pages/Auditoria'

export default function App() {
  return (
    <BrowserRouter>
      <AuthProvider>
        <Routes>
          <Route path="/login" element={<LoginPage />} />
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
                <RequirePermission permission="stock.read">
                  <EstoquePage />
                </RequirePermission>
              }
            />
            <Route
              path="requisicoes"
              element={
                <RequirePermission permission="requisition.read">
                  <RequisicaoPage />
                </RequirePermission>
              }
            />
            <Route
              path="checklists"
              element={
                <RequirePermission permission="checklist.read">
                  <ChecklistPage />
                </RequirePermission>
              }
            />
            <Route
              path="lanchonete"
              element={
                <RequirePermission permission="lanchonete.read">
                  <LanchonetePage />
                </RequirePermission>
              }
            />
            <Route
              path="caldeira"
              element={
                <RequirePermission permission="caldeira.read">
                  <CaldeiraPage />
                </RequirePermission>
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
          </Route>

          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </AuthProvider>
    </BrowserRouter>
  )
}
