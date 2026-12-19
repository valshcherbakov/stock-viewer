import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.jsx';
import { canonicalUrl } from './canonicalHost.js';
import './styles.css';

const target = canonicalUrl(window.location.href, typeof __VERCEL__ === 'undefined' ? {} : __VERCEL__);
if (target) {
  window.location.replace(target);
} else {
  createRoot(document.getElementById('root')).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
}
