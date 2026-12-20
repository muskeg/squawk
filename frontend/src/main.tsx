import React from 'react'
import ReactDOM from 'react-dom/client'
import 'leaflet/dist/leaflet.css'
import App from './App'
import { DisplayPage } from './DisplayPage'
import './styles.css'

const pathname = window.location.pathname.replace(/\/+$/, '') || '/'
const displayMode = pathname === '/tiny' || pathname === '/display/tiny'
  ? 'tiny'
  : pathname === '/portrait' || pathname === '/display/portrait'
    ? 'portrait'
    : undefined

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    {displayMode ? <DisplayPage mode={displayMode} /> : <App />}
  </React.StrictMode>,
)
