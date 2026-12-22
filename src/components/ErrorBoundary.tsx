import { Component, type ErrorInfo, type ReactNode } from 'react'
import { trackError } from '../lib/telemetry'

interface Props {
  children: ReactNode
}

interface State {
  hasError: boolean
}

export class ErrorBoundary extends Component<Props, State> {
  state: State = { hasError: false }

  static getDerivedStateFromError(): State {
    return { hasError: true }
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    trackError(error, {
      source: 'react_error_boundary',
      componentStack: info.componentStack?.slice(0, 700),
    })
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="center-screen">
          <div className="card" style={{ maxWidth: 480 }}>
            <h2>Algo saiu do esperado</h2>
            <p className="muted">
              O erro foi registrado na telemetria da empresa. Recarregue a página para
              continuar.
            </p>
            <button
              className="btn primary"
              onClick={() => {
                this.setState({ hasError: false })
                window.location.reload()
              }}
            >
              Recarregar
            </button>
          </div>
        </div>
      )
    }
    return this.props.children
  }
}
