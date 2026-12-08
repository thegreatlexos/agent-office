import { createRoot } from 'react-dom/client';
import { App } from './App';
import { ErrorBoundary } from './components/ErrorBoundary';
import './styles.css';

createRoot(document.getElementById('root')!).render(
  // Last line of defence: a render error anywhere shows its message instead of a black page.
  <ErrorBoundary label="app" full>
    <App />
  </ErrorBoundary>,
);
