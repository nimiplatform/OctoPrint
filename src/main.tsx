import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { initNimiShellForNativeRenderer } from './nimi/shell-bootstrap';
import { App } from './App';
import './styles.css';

initNimiShellForNativeRenderer();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
