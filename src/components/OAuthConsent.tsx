import { useEffect, useState } from 'react';
import { ShieldCheck } from 'lucide-react';
import type { OAuthAuthorizationDetails } from '@supabase/supabase-js';
import { supabase } from '../lib/backend';
import { Logo } from './Logo';
import { Backdrop } from './Relief';

/**
 * Page de consentement du serveur OAuth 2.1 de Supabase Auth (connecteur Claude).
 * Supabase y renvoie l'utilisateur avec ?authorization_id=… ; on l'affiche après le code PIN.
 */
export const oauthAuthorizationId = () => new URLSearchParams(location.search).get('authorization_id');

export function OAuthConsent({ authorizationId }: { authorizationId: string }) {
  const [details, setDetails] = useState<OAuthAuthorizationDetails | null>(null);
  const [state, setState] = useState<'loading' | 'ask' | 'busy' | 'error'>('loading');
  const [message, setMessage] = useState('');

  useEffect(() => {
    supabase!.auth.oauth.getAuthorizationDetails(authorizationId).then(({ data, error }) => {
      if (error || !data) { setMessage('Demande d’autorisation invalide ou expirée. Relance la connexion depuis Claude.'); setState('error'); return; }
      if ('redirect_url' in data) { location.replace(data.redirect_url); return; } // déjà autorisé
      setDetails(data);
      setState('ask');
    });
  }, [authorizationId]);

  const decide = async (approve: boolean) => {
    setState('busy');
    const fn = approve ? supabase!.auth.oauth.approveAuthorization : supabase!.auth.oauth.denyAuthorization;
    const { data, error } = await fn.call(supabase!.auth.oauth, authorizationId, { skipBrowserRedirect: true });
    if (error || !data) { setMessage('La décision n’a pas pu être enregistrée. Réessaie depuis Claude.'); setState('error'); return; }
    location.replace(data.redirect_url);
  };

  const host = (() => { try { return details ? new URL(details.redirect_uri).host : ''; } catch { return details?.redirect_uri ?? ''; } })();

  return (
    <div className="lock">
      <Backdrop />
      <span />
      <div className="lock-center consent">
        <div className="lock-icon"><Logo size={60} /></div>
        {state === 'loading' && <div className="lock-msg">Chargement de la demande…</div>}
        {state === 'error' && <div className="lock-msg is-error">{message}</div>}
        {details && state !== 'error' && (
          <>
            <div className="consent-title"><ShieldCheck size={20} /> {details.client.name || 'Une application'} demande l’accès au Cockpit</div>
            <ul className="consent-list">
              <li>Lire tes sujets, actions, événements et notes</li>
              <li>Créer et modifier des éléments ; les suppressions demandent toujours ta confirmation</li>
            </ul>
            <div className="consent-meta">Retour vers <strong>{host}</strong> · compte {details.user.email}</div>
            <div className="consent-actions">
              <button className="btn" onClick={() => decide(false)} disabled={state === 'busy'}>Refuser</button>
              <button className="btn primary" onClick={() => decide(true)} disabled={state === 'busy'}>Autoriser</button>
            </div>
          </>
        )}
      </div>
      <div className="lock-foot">Révocable à tout moment depuis les réglages du connecteur dans Claude.</div>
    </div>
  );
}
