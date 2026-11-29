import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { DesktopMelody } from './components/companion/DesktopMelody';
import './index.css';

const isCompanionMode =
  new URLSearchParams(window.location.search).get('mode') === 'companion';

if (isCompanionMode) {
  document.documentElement.classList.add('companion-mode');
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {isCompanionMode ? <DesktopMelody /> : <App />}
  </StrictMode>
);
