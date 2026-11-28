import {createRoot} from 'react-dom/client';
import App from './App';
import './index.css';

if (typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window) {
  import('@tauri-apps/api/core').then(({ invoke }) => {
    invoke('fe_log', { msg: 'main.tsx mounted createRoot successfully' }).catch(() => {});
  }).catch((err) => {
    console.error('Failed to import @tauri-apps/api/core:', err);
  });
}

createRoot(document.getElementById('root')!).render(<App />);
