import { db } from '../storage/db';
import { normalizeHost } from './api';

/**
 * Jetons GitLab, 100 % côté client.
 *
 * - Par défaut le jeton vit dans `sessionStorage` : il disparaît avec l'onglet.
 * - Sur demande il est gardé dans IndexedDB, chiffré (AES-GCM) par une phrase secrète que l'application ne stocke pas.
 * - Il n'entre jamais dans `Workspace`, seule source des commits, des archives et des envois P2P.
 *
 * Limite : un script malveillant exécuté sur la même origine peut lire un jeton déverrouillé.
 * D'où la CSP stricte, et le conseil d'un domaine dédié (voir docs/ARCHITECTURE.md).
 */

export interface Credentials {
  host: string;
  kind: 'pat' | 'oauth';
  accessToken: string;
  refreshToken?: string;
  /** Millisecondes. Absent pour un PAT. */
  expiresAt?: number;
  clientId?: string;
  verifier?: string;
}

const SESSION_KEY = 'freeband:gitlab';
const PENDING_KEY = 'freeband:oauth-pending';
const VAULT_KEY = 'gitlab-vault';
const ITERATIONS = 600_000;

const b64url = (b: Uint8Array): string => btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const randomToken = (): string => b64url(crypto.getRandomValues(new Uint8Array(48)));

export const redirectUri = (): string => new URL(import.meta.env.BASE_URL, location.origin + location.pathname).href;

export async function pkceChallenge(verifier: string): Promise<string> {
  return b64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))));
}

export class AuthSession {
  private current: Credentials | null = null;
  private refreshing: Promise<void> | null = null;

  get credentials(): Credentials | null { return this.current; }

  restoreSession(): boolean {
    try { this.current = JSON.parse(sessionStorage.getItem(SESSION_KEY) ?? 'null') as Credentials | null; } catch { this.current = null; }
    return this.current !== null;
  }
  usePat(host: string, token: string): void {
    const t = token.trim();
    if (!/^[\x21-\x7e]{8,512}$/.test(t)) throw new Error('Jeton invalide');
    this.set({ host: normalizeHost(host), kind: 'pat', accessToken: t });
  }

  /** Redirige vers GitLab. Le vérificateur PKCE reste dans l'onglet. */
  async beginOAuth(host: string, clientId: string): Promise<void> {
    const origin = normalizeHost(host);
    const verifier = randomToken(), state = randomToken();
    sessionStorage.setItem(PENDING_KEY, JSON.stringify({ host: origin, clientId, verifier, state }));
    const url = new URL(`${origin}/oauth/authorize`);
    url.search = new URLSearchParams({
      client_id: clientId, redirect_uri: redirectUri(), response_type: 'code', state, scope: 'api',
      code_challenge: await pkceChallenge(verifier), code_challenge_method: 'S256',
    }).toString();
    location.assign(url);
  }

  /** À appeler au démarrage. Retire toujours le code de la barre d'adresse et de l'historique. */
  async completeOAuth(): Promise<boolean> {
    const params = new URLSearchParams(location.search);
    const code = params.get('code'), state = params.get('state'), error = params.get('error');
    if (!state || (!code && !error)) return false;
    history.replaceState(null, '', redirectUri());
    const raw = sessionStorage.getItem(PENDING_KEY);
    sessionStorage.removeItem(PENDING_KEY);
    if (!raw) throw new Error('Connexion GitLab expirée. Recommencez.');
    const pending = JSON.parse(raw) as { host: string; clientId: string; verifier: string; state: string };
    if (pending.state !== state) throw new Error('Réponse OAuth inattendue : connexion annulée.');
    if (error || !code) throw new Error('Connexion refusée sur GitLab.');
    await this.exchange(pending.host, pending.clientId, pending.verifier, { grant_type: 'authorization_code', code });
    return true;
  }

  /** Jeton valide, renouvelé si besoin. Un seul renouvellement à la fois : le jeton de renouvellement est à usage unique. */
  async token(): Promise<string> {
    const c = this.current;
    if (!c) throw new Error('Connectez-vous à GitLab.');
    if (c.expiresAt !== undefined && c.expiresAt - Date.now() < 60_000 && c.refreshToken) {
      this.refreshing ??= this.exchange(c.host, c.clientId!, c.verifier!, { grant_type: 'refresh_token', refresh_token: c.refreshToken })
        .finally(() => { this.refreshing = null; });
      await this.refreshing;
    }
    return this.current!.accessToken;
  }

  async logout(): Promise<void> {
    this.current = null;
    sessionStorage.removeItem(SESSION_KEY);
    await db.delete('settings', VAULT_KEY);
  }

  async rememberWith(passphrase: string): Promise<void> {
    if (this.current?.kind !== 'pat') throw new Error('Seul un jeton d\'accès personnel peut être gardé : un jeton OAuth change à chaque renouvellement.');
    if (passphrase.length < 10) throw new Error('Phrase secrète trop courte : 10 caractères au minimum.');
    const salt = crypto.getRandomValues(new Uint8Array(16)), iv = crypto.getRandomValues(new Uint8Array(12));
    const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await derive(passphrase, salt), new TextEncoder().encode(JSON.stringify(this.current)));
    await db.put('settings', VAULT_KEY, { salt, iv, data: new Uint8Array(data) });
  }
  async hasVault(): Promise<boolean> { return (await db.get('settings', VAULT_KEY)) !== undefined; }
  async unlock(passphrase: string): Promise<void> {
    const v = await db.get<{ salt: Uint8Array; iv: Uint8Array; data: Uint8Array }>('settings', VAULT_KEY);
    if (!v) throw new Error('Aucune session gardée.');
    let plain: ArrayBuffer;
    try {
      plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: v.iv as BufferSource }, await derive(passphrase, v.salt), v.data as BufferSource);
    } catch { throw new Error('Phrase secrète incorrecte.'); }
    this.set(JSON.parse(new TextDecoder().decode(plain)) as Credentials);
  }

  private set(c: Credentials): void {
    this.current = c;
    sessionStorage.setItem(SESSION_KEY, JSON.stringify(c));
  }

  private async exchange(host: string, clientId: string, verifier: string, grant: Record<string, string>): Promise<void> {
    const res = await fetch(`${host}/oauth/token`, {
      method: 'POST', credentials: 'omit', referrerPolicy: 'no-referrer',
      body: new URLSearchParams({ client_id: clientId, redirect_uri: redirectUri(), code_verifier: verifier, ...grant }),
    });
    if (!res.ok) { this.current = null; sessionStorage.removeItem(SESSION_KEY); throw new Error('Session GitLab refusée ou expirée. Reconnectez-vous.'); }
    const t = (await res.json()) as { access_token: string; refresh_token?: string; expires_in?: number };
    this.set({
      host, clientId, verifier, kind: 'oauth', accessToken: t.access_token,
      ...(t.refresh_token ? { refreshToken: t.refresh_token } : {}),
      ...(t.expires_in ? { expiresAt: Date.now() + t.expires_in * 1000 } : {}),
    });
  }
}

async function derive(passphrase: string, salt: Uint8Array): Promise<CryptoKey> {
  const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(passphrase), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt: salt as BufferSource, iterations: ITERATIONS }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}
