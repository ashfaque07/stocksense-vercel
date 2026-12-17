import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App.jsx'
import { isMockEnabled } from './mocks/flag.js'
import './styles/tokens.css'
import './styles/global.css'
import './styles/components.css'
import './styles/pages.css'
import './styles/shell.css'

function render() {
  ReactDOM.createRoot(document.getElementById('root')).render(
    <React.StrictMode>
      <App />
    </React.StrictMode>
  )
}

// ?mock=1 swaps /api/* for local dummy data (src/mocks) so every page can be tested offline.
if (isMockEnabled()) {
  import('./mocks/mockApi.js').then((m) => {
    m.installMockApi()
    render()
  })
} else {
  render()
}
