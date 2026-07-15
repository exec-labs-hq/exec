/**
 * AuthHero — onboarding step 1 with the full login composition.
 * Why: the account screen should be part of the Tauri onboarding wizard, but
 * visually it should be the original login page, not the old voice intro.
 * How it fits: Wizard owns the Next gate; this step opens provider OAuth in the
 * system browser, then reports callback success so the bottom nav unlocks.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { motion } from 'framer-motion';
import { openExternalUrl } from '../../shared/ipc.js';

const GOOGLE_AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const GITHUB_AUTH_URL = 'https://github.com/login/oauth/authorize';

type ProviderId = 'google' | 'github';

interface OAuthConfig {
  provider: ProviderId;
  clientId: string;
  redirectUri: string;
  authUrl: string;
  scope: string;
}

interface AuthResult {
  code: string | null;
  error: string | null;
  state: string | null;
}

interface ProviderDefinition {
  id: ProviderId;
  label: string;
  envPrefix: 'GOOGLE' | 'GITHUB';
  authUrl: string;
  scope: string;
}

const PROVIDERS: ReadonlyArray<ProviderDefinition> = [
  {
    id: 'google',
    label: 'Google',
    envPrefix: 'GOOGLE',
    authUrl: GOOGLE_AUTH_URL,
    scope: 'openid email profile',
  },
  {
    id: 'github',
    label: 'GitHub',
    envPrefix: 'GITHUB',
    authUrl: GITHUB_AUTH_URL,
    scope: 'read:user user:email',
  },
];

function storageKey(provider: ProviderId, key: 'state' | 'pkce_verifier'): string {
  return `vox.oauth.${provider}.${key}`;
}

function providerLabel(provider: ProviderId | null): string {
  return PROVIDERS.find((candidate) => candidate.id === provider)?.label ?? 'Vox';
}

function envConfig(provider: ProviderId): OAuthConfig | null {
  const definition = PROVIDERS.find((candidate) => candidate.id === provider);
  if (!definition) return null;

  const env = import.meta.env as Record<string, string | undefined>;
  const clientId = env[`VITE_${definition.envPrefix}_CLIENT_ID`];
  const redirectUri = env[`VITE_${definition.envPrefix}_REDIRECT_URI`];
  if (!clientId || !redirectUri) return null;
  return {
    provider,
    clientId,
    redirectUri,
    authUrl: definition.authUrl,
    scope: definition.scope,
  };
}

function appCallbackUri(): string {
  return (
    (import.meta.env.VITE_VOX_APP_AUTH_CALLBACK_URI as string | undefined) ??
    'vox://auth/google/callback'
  );
}

function currentAuthResult(): AuthResult {
  const params = new URLSearchParams(window.location.search);
  return {
    code: params.get('code'),
    error: params.get('error'),
    state: params.get('state'),
  };
}

function authResultFromSearch(search: string): AuthResult {
  const params = new URLSearchParams(search);
  return {
    code: params.get('code'),
    error: params.get('error'),
    state: params.get('state'),
  };
}

function inferProvider(result: AuthResult): ProviderId | null {
  const params = new URLSearchParams(window.location.search);
  const provider = params.get('provider');
  if (provider === 'google' || provider === 'github') return provider;

  if (result.state?.startsWith('google.')) return 'google';
  if (result.state?.startsWith('github.')) return 'github';
  if (params.get('iss') === 'https://accounts.google.com') return 'google';

  if (result.state) {
    const matched = PROVIDERS.find(
      (provider) => sessionStorage.getItem(storageKey(provider.id, 'state')) === result.state,
    );
    if (matched) return matched.id;
  }

  const activeProvider = sessionStorage.getItem('vox.oauth.active_provider');
  return activeProvider === 'google' || activeProvider === 'github' ? activeProvider : null;
}

function isTauriRuntime(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

function randomString(bytes = 32): string {
  const data = new Uint8Array(bytes);
  crypto.getRandomValues(data);
  return btoa(String.fromCharCode(...data))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replaceAll('=', '');
}

async function sha256Base64Url(value: string): Promise<string> {
  const encoded = new TextEncoder().encode(value);
  const digest = await crypto.subtle.digest('SHA-256', encoded);
  return btoa(String.fromCharCode(...new Uint8Array(digest)))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replaceAll('=', '');
}

async function buildAuthUrl(config: OAuthConfig): Promise<string> {
  const state = `${config.provider}.${randomString(24)}`;
  sessionStorage.setItem('vox.oauth.active_provider', config.provider);
  sessionStorage.setItem(storageKey(config.provider, 'state'), state);

  const params = new URLSearchParams({
    client_id: config.clientId,
    redirect_uri: config.redirectUri,
    response_type: 'code',
    scope: config.scope,
    state,
  });

  if (config.provider === 'google') {
    const verifier = randomString(64);
    const challenge = await sha256Base64Url(verifier);
    sessionStorage.setItem(storageKey('google', 'pkce_verifier'), verifier);
    params.set('code_challenge', challenge);
    params.set('code_challenge_method', 'S256');
    params.set('prompt', 'select_account');
    params.set('access_type', 'offline');
  }

  if (config.provider === 'github') {
    params.set('allow_signup', 'true');
  }

  return `${config.authUrl}?${params.toString()}`;
}

function buildAppHandoffUrl(result: AuthResult, provider: ProviderId): string {
  const url = new URL(appCallbackUri());
  const fallbackRedirectUri = window.location.href.split('?')[0] ?? window.location.origin + window.location.pathname;
  url.searchParams.set('provider', provider);
  if (result.code) url.searchParams.set('code', result.code);
  if (result.state) url.searchParams.set('state', result.state);
  url.searchParams.set('redirect_uri', envConfig(provider)?.redirectUri ?? fallbackRedirectUri);
  return url.toString();
}

function publishDevAuthCallback(): void {
  if (!import.meta.env.DEV || !window.location.search) return;
  const body = window.location.search;
  if (navigator.sendBeacon) {
    navigator.sendBeacon('/__vox_auth_callback', body);
    return;
  }
  void fetch('/__vox_auth_callback', {
    method: 'POST',
    body,
    keepalive: true,
  }).catch(() => undefined);
}

function PixelMark(): React.JSX.Element {
  return (
    <div className="grid size-[28px] grid-cols-3 grid-rows-3 gap-[2px]" aria-label="Vox">
      <span className="col-start-2 row-start-1 bg-[#070707]" />
      <span className="col-start-1 row-start-2 bg-[#070707]" />
      <span className="col-start-2 row-start-2 bg-[#070707]" />
      <span className="col-start-3 row-start-2 bg-[#070707]" />
      <span className="col-start-2 row-start-3 bg-[#070707]" />
    </div>
  );
}

function GoogleGlyph(): React.JSX.Element {
  return (
    <span
      aria-hidden="true"
      className="inline-flex size-[24px] shrink-0 items-center justify-center rounded-full bg-[#f8f8f5] text-[#070707]"
    >
      <svg width="17" height="17" viewBox="0 0 18 18" fill="none" aria-hidden="true">
        <path
          d="M17.64 9.2c0-.64-.06-1.25-.16-1.84H9v3.48h4.84a4.14 4.14 0 0 1-1.8 2.72v2.26h2.92c1.7-1.57 2.68-3.88 2.68-6.62Z"
          fill="currentColor"
        />
        <path
          d="M9 18c2.43 0 4.47-.8 5.96-2.18l-2.92-2.26c-.81.54-1.84.86-3.04.86-2.35 0-4.34-1.58-5.05-3.71H.94v2.33A9 9 0 0 0 9 18Z"
          fill="currentColor"
        />
        <path
          d="M3.95 10.71A5.41 5.41 0 0 1 3.67 9c0-.59.1-1.16.28-1.71V4.96H.94A9 9 0 0 0 0 9c0 1.45.35 2.82.94 4.04l3.01-2.33Z"
          fill="currentColor"
        />
        <path
          d="M9 3.58c1.32 0 2.51.45 3.44 1.35l2.58-2.58C13.46.9 11.42 0 9 0A9 9 0 0 0 .94 4.96l3.01 2.33C4.66 5.16 6.65 3.58 9 3.58Z"
          fill="currentColor"
        />
      </svg>
    </span>
  );
}

function GitHubGlyph(): React.JSX.Element {
  return (
    <span
      aria-hidden="true"
      className="inline-flex size-[24px] shrink-0 items-center justify-center rounded-full bg-[#f8f8f5] text-[#070707]"
    >
      <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
        <path d="M12 .5A11.5 11.5 0 0 0 8.36 22.9c.58.11.79-.25.79-.56v-2.2c-3.22.7-3.9-1.38-3.9-1.38-.53-1.34-1.29-1.7-1.29-1.7-1.05-.72.08-.71.08-.71 1.17.08 1.78 1.2 1.78 1.2 1.04 1.78 2.73 1.27 3.4.97.1-.75.4-1.27.74-1.56-2.57-.29-5.28-1.29-5.28-5.73 0-1.27.45-2.3 1.2-3.11-.12-.29-.52-1.47.11-3.07 0 0 .98-.31 3.18 1.19a11.08 11.08 0 0 1 5.8 0c2.2-1.5 3.17-1.19 3.17-1.19.64 1.6.24 2.78.12 3.07.75.81 1.2 1.84 1.2 3.11 0 4.46-2.72 5.43-5.3 5.72.42.36.79 1.07.79 2.16v3.22c0 .31.21.67.8.56A11.5 11.5 0 0 0 12 .5Z" />
      </svg>
    </span>
  );
}

function CheckMark(): React.JSX.Element {
  return (
    <div className="mx-auto grid size-[86px] place-items-center rounded-full bg-[#171717] text-[#f8f8f5] shadow-[0_16px_34px_rgb(0_0_0_/_16%)]">
      <svg width="40" height="40" viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <path
          d="m5 12.5 4.2 4.2L19 7"
          stroke="currentColor"
          strokeWidth="2.4"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    </div>
  );
}

function Cloud({ className }: { className: string }): React.JSX.Element {
  return (
    <div
      className={[
        'absolute z-10 rounded-[999px] bg-[#f4f4ef]',
        'shadow-[-86px_38px_0_-20px_#f4f4ef,-30px_-28px_0_2px_#f4f4ef,84px_32px_0_-4px_#f4f4ef]',
        className,
      ].join(' ')}
    />
  );
}

function FlowerField(): React.JSX.Element {
  return (
    <div className="absolute inset-x-0 bottom-0 z-30 h-[34%] overflow-hidden">
      <div className="absolute -left-[8%] bottom-[-10%] h-[90%] w-[58%] rounded-t-[50%] bg-[#4e9a37]" />
      <div className="absolute -right-[6%] bottom-[-12%] h-[92%] w-[60%] rounded-t-[50%] bg-[#5bab3d]" />
      <div className="absolute left-[4%] bottom-[9%] h-[30%] w-[32%] rounded-t-[50%] bg-[#fbdb17]" />
      <div className="absolute right-[7%] bottom-[5%] h-[34%] w-[31%] rounded-t-[50%] bg-[#f0ce12]" />
      <div className="absolute inset-x-0 bottom-0 h-[68%] bg-[radial-gradient(circle,#ffe100_0_2px,transparent_3px),radial-gradient(circle,#f7f5e9_0_1px,transparent_2px),radial-gradient(circle,#26872e_0_2px,transparent_3px)] bg-[length:26px_24px,34px_30px,18px_18px] bg-[position:0_0,10px_14px,4px_6px] opacity-95" />
    </div>
  );
}

interface RetroMascotProps {
  size?: number;
  bodyColor?: string;
  bodyShadowColor?: string;
  screenColor?: string;
  screenGlowColor?: string;
  faceColor?: string;
}

function RetroMascot({
  size = 252,
  bodyColor = '#d8793a',
  bodyShadowColor = '#9f4b25',
  screenColor = '#3a221a',
  screenGlowColor = '#f2a45e',
  faceColor = '#ffd39a',
}: RetroMascotProps): React.JSX.Element {
  return (
    <motion.svg
      width={size}
      height={size}
      viewBox="0 0 260 260"
      fill="none"
      aria-hidden="true"
      animate={{ y: [0, -5, 0], rotate: [-1.5, 1.5, -1.5] }}
      transition={{ duration: 6.8, repeat: Infinity, ease: 'easeInOut' }}
      style={{ transformOrigin: '130px 140px' }}
    >
      <motion.g
        filter="url(#mascotShadow)"
        animate={{ scale: [1, 1.018, 1] }}
        transition={{ duration: 4.8, repeat: Infinity, ease: 'easeInOut' }}
        style={{ transformOrigin: '130px 132px' }}
      >
        <rect x="51" y="45" width="158" height="145" rx="24" fill={bodyColor} />
        <path
          d="M66 58h128v18H79c-7 0-13 6-13 13v77H51V73c0-8 7-15 15-15Z"
          fill="#ffad6a"
          opacity="0.65"
        />
        <path
          d="M190 45c10 0 19 9 19 19v107c0 10-9 19-19 19H67c-9 0-16-6-16-15h116c13 0 23-10 23-23V45Z"
          fill={bodyShadowColor}
          opacity="0.48"
        />
        <rect x="72" y="69" width="116" height="78" rx="14" fill={screenColor} />
        <motion.rect
          x="80"
          y="77"
          width="100"
          height="62"
          rx="10"
          fill={screenGlowColor}
          opacity="0.18"
          animate={{ opacity: [0.14, 0.28, 0.14] }}
          transition={{ duration: 3.6, repeat: Infinity, ease: 'easeInOut' }}
        />
        <rect x="78" y="157" width="104" height="14" rx="7" fill="#63301c" opacity="0.42" />
        <rect x="88" y="160" width="35" height="6" rx="3" fill="#ffd39a" opacity="0.48" />
        <circle cx="173" cy="164" r="5" fill="#ffd39a" opacity="0.62" />
        <rect x="85" y="189" width="28" height="24" rx="8" fill={bodyShadowColor} />
        <rect x="147" y="189" width="28" height="24" rx="8" fill={bodyShadowColor} />
        <rect x="75" y="205" width="48" height="16" rx="8" fill={bodyColor} />
        <rect x="137" y="205" width="48" height="16" rx="8" fill={bodyColor} />
      </motion.g>
      <motion.text
        x="97"
        y="118"
        fill={faceColor}
        fontFamily="ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace"
        fontSize="30"
        fontWeight="800"
        animate={{ opacity: [1, 1, 0.2, 1], scaleY: [1, 1, 0.12, 1] }}
        transition={{ duration: 3.4, repeat: Infinity, times: [0, 0.86, 0.9, 1], ease: 'easeInOut' }}
        style={{ transformOrigin: '103px 108px' }}
      >
        {'>'}
      </motion.text>
      <motion.text
        x="95"
        y="118"
        fill={faceColor}
        fontFamily="ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace"
        fontSize="26"
        fontWeight="800"
        opacity="0"
        animate={{ opacity: [0, 0, 1, 1, 1, 0], textLength: [0, 0, 12, 24, 36, 0] }}
        transition={{ duration: 8.4, repeat: Infinity, times: [0, 0.62, 0.68, 0.74, 0.8, 0.86] }}
      >
        {'>>>'}
      </motion.text>
      <motion.rect
        x="145"
        y="96"
        width="22"
        height="22"
        rx="5"
        fill={faceColor}
        animate={{ opacity: [1, 0.3, 1], scale: [1, 0.92, 1] }}
        transition={{ duration: 1, repeat: Infinity, times: [0, 0.5, 1], ease: 'linear' }}
        style={{ transformOrigin: '156px 107px' }}
      />
      <motion.path
        d="M103 126c13 12 39 12 53 0"
        stroke={faceColor}
        strokeWidth="6"
        strokeLinecap="round"
        animate={{ d: ['M103 126c13 12 39 12 53 0', 'M103 123c13 16 39 16 53 0', 'M103 126c13 12 39 12 53 0'] }}
        transition={{ duration: 7.2, repeat: Infinity, times: [0, 0.12, 0.24], ease: 'easeInOut' }}
      />
      <defs>
        <filter id="mascotShadow" x="30" y="30" width="204" height="215" filterUnits="userSpaceOnUse">
          <feDropShadow dx="0" dy="16" stdDeviation="10" floodColor="#000" floodOpacity=".24" />
        </filter>
      </defs>
    </motion.svg>
  );
}

function ArtPanel(): React.JSX.Element {
  return (
    <section
      className="relative hidden aspect-square min-h-0 self-center overflow-hidden rounded-[16px] bg-[#19c1e8] lg:block"
      aria-label="Vox companion illustration"
    >
      <div className="absolute inset-0 bg-[linear-gradient(180deg,#13bfe9_0%,#4bd3ef_47%,#c9efff_52%,#66bf42_53%,#4c9b37_100%)]" />
      <Cloud className="right-[7%] top-[8%] h-[136px] w-[292px]" />
      <Cloud className="right-[33%] top-[30%] h-[50px] w-[104px] scale-[0.72]" />
      <div className="absolute left-[-10%] top-[52%] z-20 h-[28%] w-[54%] -rotate-[9deg] rounded-t-[55%] bg-[#e7e6df]" />
      <div className="absolute right-[-12%] top-[50%] z-20 h-[31%] w-[60%] rotate-[7deg] rounded-t-[55%] bg-[#71c74d]" />
      <FlowerField />
      <div className="absolute bottom-[13%] left-[48%] z-40 -translate-x-1/2">
        <RetroMascot />
      </div>
      <div className="pointer-events-none absolute inset-0 z-50 bg-[radial-gradient(circle,rgb(0_0_0_/_24%)_1px,transparent_1.4px)] bg-[length:6px_6px] mix-blend-multiply" />
      <div className="pointer-events-none absolute inset-0 z-50 bg-[linear-gradient(90deg,rgb(255_255_255_/_14%)_1px,transparent_1px)] bg-[length:7px_7px] opacity-50" />
    </section>
  );
}

export function AuthHero({
  active,
  complete,
  onComplete,
}: {
  active: boolean;
  complete: boolean;
  onComplete: () => void;
}): React.JSX.Element {
  const [message, setMessage] = useState('');
  const [busyProvider, setBusyProvider] = useState<ProviderId | null>(null);
  const authResult = useMemo(currentAuthResult, []);
  const callbackProvider = useMemo(() => inferProvider(authResult), [authResult]);
  const expectedState = callbackProvider ? sessionStorage.getItem(storageKey(callbackProvider, 'state')) : null;
  const stateMatches = Boolean(authResult.state && expectedState && authResult.state === expectedState);
  const authIssue = Boolean(authResult.error) || Boolean(authResult.code && (!callbackProvider || !stateMatches));

  useEffect(() => {
    if (!authResult.code || !callbackProvider) return;
    if (isTauriRuntime()) {
      if (stateMatches) onComplete();
      return;
    }

    publishDevAuthCallback();
    const shouldOpen = window.confirm('Open Vox to continue setup?');
    if (shouldOpen) {
      window.location.href = buildAppHandoffUrl(authResult, callbackProvider);
    }
  }, [authResult.code, callbackProvider, onComplete, stateMatches]);

  useEffect(() => {
    if (!import.meta.env.DEV || !isTauriRuntime() || complete) return;

    let cancelled = false;
    const poll = async (): Promise<void> => {
      try {
        const response = await fetch('/__vox_auth_callback', { cache: 'no-store' });
        const payload = (await response.json()) as { query?: string | null };
        if (!payload.query) return;

        const result = authResultFromSearch(payload.query);
        const provider = inferProvider(result);
        if (!provider || !result.code || !result.state) return;
        const expected = sessionStorage.getItem(storageKey(provider, 'state'));
        if (expected && expected === result.state) onComplete();
      } catch {
        // Dev-only helper: if Vite is not serving the endpoint, normal app flow still works.
      }
    };

    void poll();
    const timer = window.setInterval(() => {
      if (!cancelled) void poll();
    }, 800);

    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [complete, onComplete]);

  const startProviderLogin = useCallback(async (provider: ProviderId): Promise<void> => {
    const config = envConfig(provider);
    if (!config) {
      const definition = PROVIDERS.find((candidate) => candidate.id === provider);
      const env = import.meta.env as Record<string, string | undefined>;
      console.error(`${providerLabel(provider)} sign-in is not configured.`, {
        hasClientId: Boolean(env[`VITE_${definition?.envPrefix}_CLIENT_ID`]),
        hasRedirectUri: Boolean(env[`VITE_${definition?.envPrefix}_REDIRECT_URI`]),
      });
      setMessage('Sign-in is not available right now. Please try again later.');
      return;
    }

    setMessage('');
    setBusyProvider(provider);
    try {
      const url = await buildAuthUrl(config);
      await openExternalUrl(url);
      setMessage(`Complete ${providerLabel(provider)} sign-in in your browser.`);
    } catch (err) {
      console.error(`${providerLabel(provider)} sign-in could not start.`, err);
      setMessage('Sign-in could not start. Please try again.');
    } finally {
      setBusyProvider(null);
    }
  }, []);

  if (!active) return <section className="hidden" data-step="0" />;

  return (
    <section
      className="flex flex-1 min-h-0 w-full overflow-hidden rounded-[24px] border border-[#d4d4cf] bg-[#f4f4f2] p-2 text-[#080808] step-in"
      data-step="0"
      aria-label="Vox sign in"
    >
      <div className="grid min-h-0 w-full grid-cols-1 gap-0 overflow-hidden lg:grid-cols-[minmax(430px,0.88fr)_minmax(430px,1fr)] lg:gap-9">
        <section className="flex min-h-0 min-w-0 flex-col px-7 pb-8 pt-7 text-left sm:px-12 lg:px-14">
          <PixelMark />

          <div className="mt-[66px] w-full max-w-[540px]">
            <p className="mb-6 text-[15px] font-semibold leading-none text-[#adada8]">
              {complete ? `${providerLabel(callbackProvider)} sign-in complete` : 'Welcome back'}
            </p>
            <h1 className="text-[48px] font-normal leading-[1.03] tracking-[0] text-[#050505] sm:text-[60px]">
              {complete ? 'Continue setup' : 'Sign in to Vox'}
            </h1>
            <p className="mt-6 max-w-[540px] text-[16px] font-normal leading-[1.32] text-[#545450]">
              {complete
                ? 'Your account is ready. Continue through the desktop setup to finish your Vox session.'
                : 'Use your account to keep chat sessions, workspace memory, and shared collaboration tied to the right profile.'}
            </p>

            <div className="mt-10 min-h-[142px]">
              {complete ? (
                <div className="max-w-[280px] text-center">
                  <CheckMark />
                  <p className="mt-5 text-[15px] font-bold text-[#171717]">You&apos;re signed in</p>
                </div>
              ) : (
                <div className="flex flex-col gap-3 sm:w-[280px]">
                  <Button
                    label={busyProvider === 'google' ? 'Opening Google...' : 'Continue with Google'}
                    icon={<GoogleGlyph />}
                    variant="primary"
                    size="lg"
                    isDisabled={busyProvider !== null}
                    clickAction={() => void startProviderLogin('google')}
                    className="h-[50px] w-full justify-center rounded-[9px] bg-[#171717] px-6 text-[15px] font-bold text-[#f8f8f5] shadow-[0_12px_26px_rgb(0_0_0_/_17%)]"
                  />
                  <Button
                    label={busyProvider === 'github' ? 'Opening GitHub...' : 'Continue with GitHub'}
                    icon={<GitHubGlyph />}
                    variant="secondary"
                    size="lg"
                    isDisabled={busyProvider !== null}
                    clickAction={() => void startProviderLogin('github')}
                    className="h-[50px] w-full justify-center rounded-[9px] border border-[#d6d6d0] bg-[#f8f8f5] px-6 text-[15px] font-bold text-[#080808] shadow-[0_10px_22px_rgb(0_0_0_/_8%)]"
                  />
                </div>
              )}
            </div>

            {authIssue && !message && (
              <p className="mt-4 max-w-[520px] text-[14px] font-semibold leading-snug text-[#895000]" role="status">
                Sign-in could not be completed. Please try again.
              </p>
            )}
            {message && (
              <p className="mt-4 max-w-[520px] text-[14px] font-semibold leading-snug text-[#895000]" role="status">
                {message}
              </p>
            )}
          </div>
        </section>

        <ArtPanel />
      </div>
    </section>
  );
}
