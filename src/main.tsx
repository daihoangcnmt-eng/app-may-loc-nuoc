import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { initPwaUpdater } from './utils/pwaUpdate';
import { ErrorBoundary } from './components/ErrorBoundary';
import './index.css';
import App from './App';

initPwaUpdater();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </StrictMode>
);
