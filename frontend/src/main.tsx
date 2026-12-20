import React from 'react'
import ReactDOM from 'react-dom/client'
import 'leaflet/dist/leaflet.css'
import App from './App'
import { PortraitPage } from './PortraitPage'
import './styles.css'

const pathname = window.location.pathname.replace(/\/+$/, '') || '/'
const isPortraitDisplay = pathname === '/portrait' || pathname === '/display/portrait'

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    {isPortraitDisplay ? <PortraitPage /> : <App />}
  </React.StrictMode>,
)
