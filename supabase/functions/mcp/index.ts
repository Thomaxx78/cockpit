// Edge Function « mcp » : connecteur Claude (Model Context Protocol, transport Streamable HTTP sans état).
//
// Authentification : OAuth 2.1 du serveur Supabase Auth (Authentication → OAuth Server).
// - sans jeton, la fonction répond 401 + WWW-Authenticate qui pointe vers ses métadonnées
//   (RFC 9728) ; Claude découvre alors Supabase Auth comme serveur d'autorisation ;
// - l'utilisateur saisit son code PIN puis consent sur le site (page /oauth/consent) ;
// - chaque requête porte ensuite le jeton de l'utilisateur : RLS + public.is_owner(),
//   aucune clé service_role.
//
// verify_jwt = false (config.toml) : la fonction doit pouvoir répondre 401 avec l'en-tête de
// découverte et servir ses métadonnées sans jeton. Le jeton est vérifié ici, à chaque requête.

import { createClient } from 'npm:@supabase/supabase-js@2.118.0';
import { supabaseRepo } from '../ai-chat/repo-supabase.ts';
import { handleMessage, type RpcMessage } from './server.ts';

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!.replace(/\/$/, '');
const ANON_KEY = Deno.env.get('SUPABASE_ANON_KEY')!;
const RESOURCE = `${SUPABASE_URL}/functions/v1/mcp`;
const METADATA_URL = `${RESOURCE}/.well-known/oauth-protected-resource`;

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, content-type, mcp-protocol-version, mcp-session-id, last-event-id',
  'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
  'Access-Control-Expose-Headers': 'WWW-Authenticate, Mcp-Session-Id',
};
const json = (status: number, body: unknown, extra: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, 'Content-Type': 'application/json', ...extra } });

const unauthorized = (description: string) =>
  json(401, { error: 'invalid_token', error_description: description }, {
    'WWW-Authenticate': `Bearer resource_metadata="${METADATA_URL}", error="invalid_token", error_description="${description}"`,
  });

Deno.serve(async req => {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
  const path = new URL(req.url).pathname;

  // Métadonnées de la ressource protégée (RFC 9728) : publiques.
  if (path.endsWith('/.well-known/oauth-protected-resource')) {
    return json(200, {
      resource: RESOURCE,
      authorization_servers: [`${SUPABASE_URL}/auth/v1`],
      bearer_methods_supported: ['header'],
      scopes_supported: ['openid', 'email', 'profile'],
      resource_name: 'Cockpit IA Sapaudia',
    }, { 'Cache-Control': 'public, max-age=3600' });
  }

  // 1. Authentification : jeton OAuth émis par Supabase Auth
  const authHeader = req.headers.get('Authorization') ?? '';
  if (!authHeader.startsWith('Bearer ')) return unauthorized('Connexion requise');
  const sb = createClient(SUPABASE_URL, ANON_KEY, {
    global: { headers: { Authorization: authHeader } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: auth, error: authError } = await sb.auth.getUser(authHeader.slice(7));
  if (authError || !auth?.user) return unauthorized('Jeton invalide ou expiré');

  // Pas de flux SSE ni de session : serveur sans état.
  if (req.method !== 'POST') return json(405, { error: 'Méthode non autorisée' }, { Allow: 'POST, OPTIONS' });

  // 2. Autorisation : même règle que la RLS des tables
  const { data: isOwner, error: ownerError } = await sb.rpc('is_owner');
  if (ownerError) return json(500, { error: 'Vérification des droits impossible' });
  if (isOwner !== true) return json(403, { error: 'Ce compte n’est pas autorisé à utiliser le Cockpit' });

  // 3. Message(s) JSON-RPC
  const raw = await req.text();
  if (raw.length > 200_000) return json(413, { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Requête trop volumineuse' } });
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return json(400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'JSON invalide' } });
  }

  const repo = supabaseRepo(sb, auth.user.id);
  const run = async (m: RpcMessage) => {
    try {
      return await handleMessage(repo, m);
    } catch (e) {
      console.error('mcp', e);
      return { jsonrpc: '2.0' as const, id: m?.id ?? null, error: { code: -32603, message: 'Erreur interne du Cockpit' } };
    }
  };

  if (Array.isArray(body)) {
    const out = [];
    for (const m of body.slice(0, 20)) { const r = await run(m); if (r) out.push(r); } // dans l'ordre, sans écritures concurrentes
    return out.length ? json(200, out) : new Response(null, { status: 202, headers: CORS });
  }
  const out = await run(body as RpcMessage);
  return out ? json(200, out) : new Response(null, { status: 202, headers: CORS });
});
