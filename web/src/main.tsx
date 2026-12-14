import { DisplayProvider } from './components/Cockpit'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'
import { initErrorReporting } from './utils/errorLog'

initErrorReporting()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <DisplayProvider><App /></DisplayProvider>
  </StrictMode>,
)
