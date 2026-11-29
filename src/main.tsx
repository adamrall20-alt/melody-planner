import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';

const isCompanionMode =
  new URLSearchParams(window.location.search).get('mode') === 'companion';

if (isCompanionMode) {
  document.documentElement.classList.add('companion-mode');
}

const root = createRoot(document.getElementById('root')!);

if (isCompanionMode) {
  void import('./components/companion/DesktopMelody').then(({ DesktopMelody }) => {
    root.render(
      <StrictMode>
        <DesktopMelody />
      </StrictMode>
    );
  });
} else {
  void import('./App').then(({ App }) => {
    root.render(
      <StrictMode>
        <App />
      </StrictMode>
    );
  });
}
