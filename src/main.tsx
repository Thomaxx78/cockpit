import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { AuthGate } from './components/Auth';
import { EditorsProvider } from './components/editors';
import { World } from './components/World';
import { StoreProvider } from './lib/store';
import './styles.css';
import './styles/relief.css';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <World />
    <AuthGate>
      {email => (
        <StoreProvider>
          <EditorsProvider>
            <App email={email} />
          </EditorsProvider>
        </StoreProvider>
      )}
    </AuthGate>
  </StrictMode>,
);
