import React from 'react'
import ReactDOM from 'react-dom/client'
import { BrowserRouter } from 'react-router-dom'
import App from './App.jsx'
import './styles.css'

// Pages opened directly (a password-reset link, first sign-in, a public page)
// have no app shell to set the theme. Without this they would fall back to the
// dark base theme; start from the saved choice, or light.
try { document.documentElement.dataset.theme = localStorage.getItem('signhire_theme') === 'dark' ? 'dark' : 'light' }
catch { document.documentElement.dataset.theme = 'light' }

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <BrowserRouter>
      <App />
    </BrowserRouter>
  </React.StrictMode>,
)
