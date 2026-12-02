import React, { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import './styles/tokens.css'
import './styles/ui-v2.css'
import './styles/layout.css'
import './styles/scrollbars.css'
import './components/ui/uiPrimitives.css'
import App from './App'

const container = document.getElementById('root')

if (container) {
  createRoot(container).render(
    <StrictMode>
      <App />
    </StrictMode>,
  )
}

