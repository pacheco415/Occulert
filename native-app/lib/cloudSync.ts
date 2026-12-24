import { strings } from './strings.ts';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as SecureStore from 'expo-secure-store';
import { AppState, Platform } from 'react-native';
import { uuid } from 'expo-modules-core';
import type { DispatchEnvironment } from './dispatchPushDevice';
import { createAsyncMutationQueue } from './asyncMutationQueue';
import { createCachedBooleanPreference } from './cachedBooleanPreference';
import { currentAppBuildInfo, formatAppBuildLabel } from './appBuildInfo';
import { updateSessionHistory } from './sessionHistory';
import { createSessionSummaryOutbox, type PendingSessionSummary, type SummaryScope } from './sessionSummaryOutbox';
import { pinnedSupabaseConfig, type PinnedSupabaseConfig } from './supabaseHost';
import { SIMULATOR_TRACE } from './simulatorTrace';
import { createNativeEventOutbox } from './nativeEventOutbox';
import type { NativeEventAuthority, NativeEventResult } from './nativeEventOutbox';
import type { PendingEvent, EventDelivery } from '../../lib/event-outbox.ts';
import { FLEET_OPERATION_REJECTIONS, fleetOperationCommandFrom, fleetOperationReceiptFrom, fleetOperationsFrom } from './fleetOperationsModel';
import type { FleetOperationCommand, FleetOperationReceipt, FleetOperationsMode, FleetOperationsResult, FleetOperationsSnapshot } from './fleetOperationsModel';

const API_BASE = 'https://www.occulert.com';
const AUTH_KEY = 'occulert.cloud.auth.v1';
const CONSENT_KEY = 'occulert-cloud-sync-enabled';
const REQUEST_TIMEOUT_MS = 8_000;
const NATIVE_EVENT_RETRY_ENABLED = !SIMULATOR_TRACE && typeof process !== 'undefined' && process.env.EXPO_PUBLIC_EVENT_OUTBOX === '1';
const SECURE_OPTIONS: SecureStore.SecureStoreOptions = {
  keychainService: 'com.occulert.app.cloud-auth',
  keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
};

type PublicConfig = PinnedSupabaseConfig;

interface StoredAuth {
  access_token: string;
  refresh_token: string;
  expires_at: number;
  user: {
    id: string;
    email: string;
  };
}

interface ApiResult<T = Record<string, unknown>> {
  ok: boolean;
  status: number;
  body: T & { error?: string; message?: string };
}

interface AuthResponse {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  user?: {
    id?: string;
    email?: string;
  };
  code?: string;
  error_code?: string;
  error?: string;
  msg?: string;
  message?: string;
}

export interface CloudState {
  readStatus: 'confirmed' | 'unavailable';
  available: boolean;
  signedIn: boolean;
  email: string | null;
  syncEnabled: boolean;
  signOutIncomplete?: true;
}

export interface CloudSessionStats {
  averageFatigue: number | null;
  maxFatigue: number | null;
  safetyScore: number | null;
  alertCount: number;
}

export interface CloudSignInResult {
  ok: boolean;
  message: string;
}

let configPromise: Promise<PublicConfig | null> | null = null;
const nativeEventProtocols = new WeakMap<PublicConfig, boolean>();
let nativeEventAuthVersion = 0;
let nativeEventOutbox: ReturnType<typeof createNativeEventOutbox> | null = null;
const nativeEventSessionScopes = new Map<string, NativeEventAuthority>();
let consentRuntimeOverride: boolean | null = null;
let consentMutationVersion = 0;
let authCache: StoredAuth | null | undefined;
let authLoadPromise: Promise<StoredAuth | null> | null = null;
type RefreshResult = { auth: StoredAuth | null; rejected: boolean };
let authRefreshPromise: Promise<RefreshResult> | null = null;
let authMutationVersion = 0;
// Token rotation advances authMutationVersion too. Only a new login or logout
// invalidates fleet views, including a second login with the same email.
let fleetAccountVersion = 0;
const fleetAccountListeners = new Set<() => void>();
export const getFleetAccountVersion = () => fleetAccountVersion;
export function subscribeFleetAccount(listener: () => void) {
  fleetAccountListeners.add(listener);
  return () => { fleetAccountListeners.delete(listener); };
}
function fleetAccountChanged() {
  fleetAccountVersion = authMutationVersion;
  for (const listener of fleetAccountListeners) listener();
}
let signOutIncomplete = false;
const authStorageQueue = createAsyncMutationQueue();
const cloudSessionScopes = new Map<string, SummaryScope>();
const sessionOutbox = createSessionSummaryOutbox(AsyncStorage, scope =>
  authCache?.user.id === scope.ownerId && consentRuntimeOverride !== false
  && consentMutationVersion === scope.consentVersion, async (scope, entry) => {
    if (!entry.local_session_id) return;
    await updateSessionHistory<Record<string, unknown>>(records => records.map(record =>
      record.sessionId === entry.local_session_id
        ? { ...record, cloudSynced: true, cloudSessionId: entry.session_id, cloudOwnerId: scope.ownerId }
        : record));
  });
const cloudSyncPreference = createCachedBooleanPreference(
  AsyncStorage,
  CONSENT_KEY,
  false,
);

async function withCloudReadDeadline<T>(read: () => Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error('Cloud status read timed out.')), REQUEST_TIMEOUT_MS);
  });
  try {
    return await Promise.race([read(), deadline]);
  } finally {
    clearTimeout(timer);
  }
}

async function fetchJsonWithTimeout<T>(
  url: string,
  init?: RequestInit,
  timeoutMs = REQUEST_TIMEOUT_MS,
): Promise<{ response: Response; body: T }> {
  if (SIMULATOR_TRACE) throw new Error('Cloud transport is disabled for synthetic simulator input.');
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new Error('Cloud request timed out.'));
    }, timeoutMs);
  });
  try {
    return await Promise.race([
      (async () => {
        const response = await fetch(url, { ...init, signal: controller.signal });
        return { response, body: await readJson<T>(response) };
      })(),
      deadline,
    ]);
  } finally {
    clearTimeout(timer);
  }
}

async function readJson<T>(response: Response): Promise<T> {
  const text = await response.text();
  if (!text) return {} as T;
  try {
    return JSON.parse(text) as T;
  } catch {
    return { error: 'invalid_json_response' } as T;
  }
}

async function loadConfig(): Promise<PublicConfig | null> {
  if (!configPromise) {
    configPromise = fetchJsonWithTimeout<{ ok?: unknown; supabase?: unknown; capabilities?: { event_idempotency_protocol?: unknown } }>(`${API_BASE}/api/public-config`, {
      headers: { Accept: 'application/json' },
    })
      // Credentials go only to the pinned project, whatever the response names.
      .then(({ response, body }) => {
        const config = response.ok ? pinnedSupabaseConfig(body.supabase) : null;
        if (config && NATIVE_EVENT_RETRY_ENABLED) nativeEventProtocols.set(config,
          response.ok === true && body.ok === true && body.capabilities?.event_idempotency_protocol === 'client_event_uuid_v1');
        return config;
      })
      .catch(() => null);
  }
  const config = await configPromise;
  if (!config) configPromise = null;
  return config;
}

function nativeEventLogin(auth = authCache): { ownerId: string; loginId: string } | null {
  try {
    if (!auth) return null;
    const encoded = auth.access_token.split('.')[1];
    if (!encoded || encoded.length > 16_384 || encoded.length % 4 === 1 || !/^[A-Za-z0-9_-]+$/.test(encoded)) return null;
    // Hermes does not promise browser atob. Decode bounded base64url/UTF-8
    // with builtins; these local hints never replace server token validation.
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
    let buffer = 0, bits = 0, escaped = '';
    for (const character of encoded) {
      buffer = (buffer << 6) | alphabet.indexOf(character); bits += 6;
      if (bits >= 8) {
        bits -= 8;
        escaped += '%' + ((buffer >> bits) & 255).toString(16).padStart(2, '0');
        buffer &= (1 << bits) - 1;
      }
    }
    if (buffer !== 0) return null;
    const claims = JSON.parse(decodeURIComponent(escaped)) as { sub?: unknown; session_id?: unknown };
    const validUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
    return typeof claims.session_id === 'string' && validUuid.test(claims.session_id) && validUuid.test(auth.user.id)
      && claims.sub === auth.user.id ? { ownerId: auth.user.id, loginId: claims.session_id } : null;
  } catch { return null; }
}

async function nativeEventCapability(): Promise<boolean> {
  if (!NATIVE_EVENT_RETRY_ENABLED) return false;
  const config = await loadConfig();
  return Boolean(config && nativeEventProtocols.get(config) === true);
}

function nativeEventAuthorityCurrent(authority: NativeEventAuthority): boolean {
  const login = nativeEventLogin();
  return Boolean(login && login.ownerId === authority.ownerId && login.loginId === authority.loginId
    && consentRuntimeOverride !== false && authority.lifecycle.consentVersion === consentMutationVersion
    && authority.lifecycle.authVersion === nativeEventAuthVersion);
}

function getNativeEventOutbox() {
  if (!NATIVE_EVENT_RETRY_ENABLED) return null;
  if (!nativeEventOutbox) {
    nativeEventOutbox = createNativeEventOutbox({
      enabled: true, storage: AsyncStorage, randomUUID: () => uuid.v4(),
      lifecycle: () => ({ authVersion: nativeEventAuthVersion, consentVersion: consentMutationVersion }),
      sessionScope: id => nativeEventSessionScopes.get(id) ?? null,
      isCurrent: nativeEventAuthorityCurrent, capability: nativeEventCapability,
      foreground: () => AppState.currentState === 'active', send: sendQueuedNativeEvent,
      now: () => Date.now(), setTimeout, clearTimeout,
    });
    AppState.addEventListener('change', () => nativeEventOutbox?.foregroundChanged());
  }
  return nativeEventOutbox;
}

function invalidateNativeEventRetry(): Promise<void> {
  if (!NATIVE_EVENT_RETRY_ENABLED) return Promise.resolve();
  nativeEventAuthVersion++;
  nativeEventSessionScopes.clear();
  const outbox = getNativeEventOutbox()!;
  return outbox.revoke().then(() => {
    if (outbox.status().cleanupFailed) throw Error('Pending alert removal could not be confirmed.');
  });
}

function nativeEventRetryAfter(response: Response): number | undefined {
  if (response.status !== 429) return undefined;
  let raw: string | null;
  try { raw = response.headers?.get('Retry-After'); } catch { return undefined; }
  if (typeof raw !== 'string' || raw.length > 128) return undefined;
  raw = raw.trim();
  let delay: number;
  if (/^\d+$/.test(raw)) delay = Number(raw) * 1000;
  else {
    const at = Date.parse(raw);
    if (!Number.isFinite(at) || new Date(at).toUTCString() !== raw) return undefined;
    delay = at - Date.now();
  }
  return Number.isFinite(delay) ? Math.min(900_000, Math.max(0, Math.ceil(delay))) : undefined;
}

/** Exactly one keyed POST. The adapter owns retries and the whole-operation deadline. */
async function sendQueuedNativeEvent(event: PendingEvent, delivery: EventDelivery, isCurrent: () => boolean, signal: AbortSignal): Promise<NativeEventResult> {
  const lifecycle = nativeEventAuthVersion, consent = consentMutationVersion;
  const current = () => !signal.aborted && lifecycle === nativeEventAuthVersion && consent === consentMutationVersion && isCurrent() === true;
  const unavailable = (): NativeEventResult => ({ status: 503, body: { error: 'event_retry_unavailable' } });
  try {
    if (!current()) return unavailable();
    const initial = await loadAuth(), login = nativeEventLogin(initial);
    if (!current() || !login || !await nativeEventCapability() || !current()) return unavailable();
    const auth = await refreshIfNeeded();
    if (!auth || !current()) return unavailable();
    const refreshedLogin = nativeEventLogin(auth), requestVersion = authMutationVersion;
    if (!refreshedLogin || refreshedLogin.ownerId !== login.ownerId || refreshedLogin.loginId !== login.loginId
      || !await consentEnabled() || !current() || !authIsCurrent(auth, requestVersion)) return unavailable();
    const body: Record<string, unknown> = { session_id: event.session_id, type: event.type === 'drowsiness' ? 'drowsy' : event.type,
      client_event_id: event.event_id, fatigue_score: event.fatigue, confidence: event.confidence };
    if (delivery.timestampMode === 'detected') body.occurred_at = event.detected_at;
    const controller = new AbortController(), abort = () => controller.abort();
    signal.addEventListener('abort', abort, { once: true });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<NativeEventResult>(resolve => {
      timer = setTimeout(() => { controller.abort(); resolve(unavailable()); }, REQUEST_TIMEOUT_MS);
    });
    try {
      return await Promise.race([
        Promise.resolve().then(async () => {
          // The final fetch microtask is a separate authorization boundary.
          if (!current() || controller.signal.aborted || !authIsCurrent(auth, requestVersion)) return unavailable();
          const response = await fetch(`${API_BASE}/api/events`, { method: 'POST', headers: {
            Accept: 'application/json', Authorization: `Bearer ${auth.access_token}`, 'Content-Type': 'application/json',
          }, body: JSON.stringify(body), signal: controller.signal });
          const resultBody = await readJson<NonNullable<NativeEventResult['body']>>(response);
          if (!current() || !authIsCurrent(auth, requestVersion)) return unavailable();
          const retryAfterMs = nativeEventRetryAfter(response);
          return { status: response.status, body: resultBody, ...(retryAfterMs === undefined ? {} : { retryAfterMs }) };
        }), deadline,
      ]);
    } finally { clearTimeout(timer); signal.removeEventListener('abort', abort); }
  } catch { return unavailable(); }
}

/** Called at detection, before the session promise or earlier event work settles. */
export function queueNativeCloudAlert(session: Promise<string | null>, fatigueScore: number, occurredAt: string): Promise<void> | null {
  const outbox = getNativeEventOutbox();
  if (!outbox) return null;
  const fatigue = Number.isFinite(fatigueScore) ? Math.max(0, Math.min(100, Math.round(fatigueScore))) : null;
  return outbox.queue(session, 'drowsy', fatigue, null, occurredAt, id => logCloudAlert(id, fatigueScore, occurredAt));
}

export function stopNativeCloudEvents(session: Promise<string | null> | string | null): void {
  if (session) {
    getNativeEventOutbox()?.stopSession(session);
    if (NATIVE_EVENT_RETRY_ENABLED) void Promise.resolve(session).then(id => { if (id) nativeEventSessionScopes.delete(id); }).catch(() => {});
  }
}

export function nativeCloudEventRetryStatus() {
  return NATIVE_EVENT_RETRY_ENABLED ? nativeEventOutbox?.status() ?? null : null;
}

async function secureStoreAvailable(): Promise<boolean> {
  try {
    return await withCloudReadDeadline(() => SecureStore.isAvailableAsync());
  } catch {
    return false;
  }
}

function validStoredAuth(value: unknown): value is StoredAuth {
  if (!value || typeof value !== 'object') return false;
  const auth = value as Partial<StoredAuth>;
  return typeof auth.access_token === 'string'
    && typeof auth.refresh_token === 'string'
    && typeof auth.expires_at === 'number'
    && typeof auth.user?.id === 'string'
    && typeof auth.user?.email === 'string';
}

function authIsCurrent(auth: StoredAuth, version: number): boolean {
  return version === authMutationVersion
    && authCache?.user.id === auth.user.id
    && authCache.access_token === auth.access_token
    && authCache.refresh_token === auth.refresh_token;
}

function sessionChanged<T>(): ApiResult<T> {
  return { ok: false, status: 409, body: { error: 'auth_session_changed' } as T & { error: string } };
}

async function loadAuth(): Promise<StoredAuth | null> {
  if (authCache !== undefined) return authCache;
  if (!authLoadPromise) {
    const readVersion = authMutationVersion;
    // Resolve the native read before parsing/caching, so a timed-out read
    // cannot later restore credentials or keep future retries waiting on it.
    const pending = withCloudReadDeadline(() => SecureStore.getItemAsync(AUTH_KEY, SECURE_OPTIONS))
      .then(raw => {
        if (readVersion !== authMutationVersion) return authCache ?? null;
        let parsed: unknown = null;
        try {
          parsed = raw ? JSON.parse(raw) : null;
        } catch {
          // The native read succeeded but these saved bytes cannot sign in.
          // Keep them untouched and allow an explicit new sign-in to replace
          // them, rather than trapping the user in a status-only Retry loop.
        }
        authCache = validStoredAuth(parsed) ? parsed : null;
        return authCache;
      })
      .catch(() => {
        if (readVersion !== authMutationVersion) return authCache ?? null;
        // A transient keychain read failure must remain retryable.
        // Cache null only after a successful read proves no valid auth exists.
        return null;
      })
      .finally(() => {
        if (authLoadPromise === pending) authLoadPromise = null;
      });
    authLoadPromise = pending;
  }
  return authLoadPromise;
}

async function saveAuth(
  body: AuthResponse,
  previous?: StoredAuth | null,
  expectedVersion = authMutationVersion,
): Promise<StoredAuth | null> {
  const accessToken = body.access_token;
  const refreshToken = body.refresh_token || previous?.refresh_token;
  const user = body.user || previous?.user;
  if (!accessToken || !refreshToken || !user?.id || !user.email) return null;
  const auth: StoredAuth = {
    access_token: accessToken,
    refresh_token: refreshToken,
    expires_at: Math.floor(Date.now() / 1000) + (body.expires_in || 3_600) - 60,
    user: { id: user.id, email: user.email },
  };
  return authStorageQueue.run(async () => {
    if (expectedVersion !== authMutationVersion) return null;
    await SecureStore.setItemAsync(AUTH_KEY, JSON.stringify(auth), SECURE_OPTIONS);
    if (expectedVersion !== authMutationVersion) return null;
    authMutationVersion += 1;
    authCache = auth;
    if (!previous || previous.user.id !== auth.user.id) fleetAccountChanged();
    signOutIncomplete = false;
    authRefreshPromise = null;
    if (NATIVE_EVENT_RETRY_ENABLED && previous) {
      const before = nativeEventLogin(previous), after = nativeEventLogin(auth);
      const sameLegacyOwner = !before && !after && previous.user.id === auth.user.id && nativeEventSessionScopes.size === 0;
      if (!sameLegacyOwner && (!before || !after || before.ownerId !== after.ownerId || before.loginId !== after.loginId)) {
        // Even an unexpected login change during refresh cannot leave the old
        // retry epoch active. Ordinary same-login token rotation keeps it.
        void invalidateNativeEventRetry().catch(() => {});
      }
    }
    return auth;
  });
}

async function clearAuth(): Promise<boolean> {
  consentRuntimeOverride = false;
  consentMutationVersion += 1;
  authMutationVersion += 1;
  authCache = null;
  fleetAccountChanged();
  authRefreshPromise = null;
  cloudSessionScopes.clear();
  const clearVersion = authMutationVersion;
  signOutIncomplete = true;
  const results = await Promise.allSettled([
    authStorageQueue.run(() => SecureStore.deleteItemAsync(AUTH_KEY, SECURE_OPTIONS)),
    cloudSyncPreference.set(false),
    sessionOutbox.clear(),
    invalidateNativeEventRetry(),
  ]);
  const complete = results.every(result => result.status === 'fulfilled');
  // A completed older cleanup must not change the state of a newer login.
  if (clearVersion === authMutationVersion) signOutIncomplete = !complete;
  return complete;
}

function captureSignOutAuth(): Promise<StoredAuth | null> {
  if (authCache !== undefined && !signOutIncomplete) return Promise.resolve(authCache);
  // A cold sign-out needs the saved session, not loadAuth's stale-read fallback
  // (which could resolve a newer login). Queue this raw snapshot before deletion
  // and later token writes; it never caches or restores the captured credentials.
  // An explicit retry after failed deletion uses the same isolated snapshot.
  return authStorageQueue.run(async () => {
    try {
      const raw = await withCloudReadDeadline(() => SecureStore.getItemAsync(AUTH_KEY, SECURE_OPTIONS));
      const parsed: unknown = raw ? JSON.parse(raw) : null;
      return validStoredAuth(parsed) ? parsed : null;
    } catch {
      return null;
    }
  });
}

async function authFetch(path: string, body: Record<string, unknown>): Promise<ApiResult<AuthResponse>> {
  const config = await loadConfig();
  if (!config) {
    return { ok: false, status: 503, body: { error: 'cloud_not_configured' } };
  }
  try {
    const { response, body: resultBody } = await fetchJsonWithTimeout<AuthResponse>(`${config.url}/auth/v1${path}`, {
      method: 'POST',
      headers: {
        apikey: config.anonKey,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    });
    return {
      ok: response.ok,
      status: response.status,
      body: resultBody,
    };
  } catch {
    return { ok: false, status: 503, body: { error: 'cloud_unavailable' } };
  }
}

function authErrorText(result: ApiResult<AuthResponse>): string {
  const body = result.body;
  return [body.code, body.error_code, body.error, body.msg, body.message]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();
}

function authMessage(result: ApiResult<AuthResponse>): string {
  const text = authErrorText(result);
  if (text.includes('invalid_credentials') || text.includes('invalid login credentials')) {
    return strings.settings.cloud.auth.invalidCredentials;
  }
  if (text.includes('email_not_confirmed') || text.includes('email not confirmed')) {
    return strings.settings.cloud.auth.emailUnconfirmed;
  }
  if (text.includes('cloud_not_configured')) {
    return strings.settings.cloud.auth.unconfigured;
  }
  if (text.includes('cloud_unavailable')) {
    return strings.settings.cloud.auth.networkError;
  }
  return strings.settings.cloud.auth.failed;
}

async function refreshAuth(previous: StoredAuth, expectedVersion: number): Promise<RefreshResult> {
  const result = await authFetch('/token?grant_type=refresh_token', {
    refresh_token: previous.refresh_token,
  });
  if (!authIsCurrent(previous, expectedVersion)) return { auth: null, rejected: false };
  if (result.ok) return { auth: await saveAuth(result.body, previous, expectedVersion), rejected: false };
  return { auth: null, rejected: result.status === 400 || result.status === 401 };
}

async function refreshIfNeeded(force = false, readOnly = false): Promise<StoredAuth | null> {
  const auth = await loadAuth();
  if (!auth) return null;
  const readVersion = authMutationVersion;
  if (!authIsCurrent(auth, readVersion)) return null;
  if (!force && auth.expires_at > Math.floor(Date.now() / 1000)) return auth;
  if (!authRefreshPromise) {
    const refreshVersion = authMutationVersion;
    const pending = refreshAuth(auth, refreshVersion).finally(() => {
      if (authRefreshPromise === pending) authRefreshPromise = null;
    });
    authRefreshPromise = pending;
  }
  const result = await authRefreshPromise;
  if (result.rejected && !readOnly && authIsCurrent(auth, readVersion)) await clearAuth();
  if (!result.auth && !result.rejected && readOnly) throw new Error('refresh_unavailable');
  return result.auth;
}

async function backendApi<T>(
  method: 'GET' | 'POST' | 'PATCH',
  path: string,
  body?: Record<string, unknown>,
  retry = true,
  syncContext?: { ownerId: string; consentVersion: number },
): Promise<ApiResult<T>> {
  const initialVersion = authMutationVersion;
  const initialAuth = await loadAuth();
  if (initialAuth && !authIsCurrent(initialAuth, initialVersion)) return sessionChanged<T>();
  const auth = await refreshIfNeeded(false, method === 'GET');
  if (!auth) return { ok: false, status: 401, body: { error: 'sign_in_required' } as T & { error: string } };
  const requestVersion = authMutationVersion;
  if (!initialAuth || initialAuth.user.id !== auth.user.id || !authIsCurrent(auth, requestVersion)) return sessionChanged<T>();
  if (syncContext) {
    const enabled = await consentEnabled();
    if (!enabled || syncContext.consentVersion !== consentMutationVersion
      || syncContext.ownerId !== auth.user.id || !authIsCurrent(auth, requestVersion)) {
      return sessionChanged<T>();
    }
  }
  try {
    const { response, body: resultBody } = await fetchJsonWithTimeout<T & { error?: string; message?: string }>(`${API_BASE}${path}`, {
      method,
      headers: {
        Accept: 'application/json',
        Authorization: `Bearer ${auth.access_token}`,
        ...(method === 'GET' ? {} : { 'Content-Type': 'application/json' }),
      },
      ...(method === 'GET' ? { cache: 'no-store' as const } : { body: JSON.stringify(body) }),
    });
    if (!authIsCurrent(auth, requestVersion)) return sessionChanged<T>();
    if (response.status === 401 && retry) {
      const refreshed = await refreshIfNeeded(true, method === 'GET');
      if (!refreshed) {
        return { ok: false, status: 401, body: { error: 'sign_in_required' } as T & { error: string } };
      }
      if (refreshed.user.id !== auth.user.id || !authIsCurrent(refreshed, authMutationVersion)) return sessionChanged<T>();
      return backendApi<T>(method, path, body, false, syncContext);
    }
    return {
      ok: response.ok,
      status: response.status,
      body: resultBody,
    };
  } catch {
    if (!authIsCurrent(auth, requestVersion)) return sessionChanged<T>();
    return { ok: false, status: 503, body: { error: 'cloud_unavailable' } as T & { error: string } };
  }
}

export interface ManagedFleet { id: string; company_name: string; plan: string }
interface FleetDriver { id: string; name: string | null; active: boolean; vehicle_id: string | null }
// The website and phone apps score sessions with different formulas. Only these
// client-declared sources are shown; anything else is treated as not recorded.
const FLEET_DETECTOR_PIPELINES = ['web_mediapipe_ear', 'ios_mlkit_eye_probability', 'android_mlkit_eye_probability'] as const;
export type FleetDetectorPipeline = typeof FLEET_DETECTOR_PIPELINES[number];
interface FleetSession {
  id: string; driver_id: string | null; started_at: string | null; ended_at: string | null;
  average_fatigue: number | null; max_fatigue: number | null; safety_score: number | null; alert_count: number | null;
  detector_pipeline: FleetDetectorPipeline | null;
}
export interface FleetSummary {
  fleet: ManagedFleet;
  drivers: FleetDriver[];
  sessions: FleetSession[];
  monthly_activity: { version: number; definition: string; timezone: string; month: string; as_of: string; active_drivers: number } | null;
  telemetry_trust: string | null;
}
// 'expired' means a login is still saved on the phone but the server rejected it.
// Fleet reads never clear it, so pending driver uploads and sharing stay untouched.
export type FleetRead<T> = { status: 'owner'; data: T } | { status: 'signed_out' | 'expired' | 'not_owner' | 'unavailable' };

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}
function fleetFrom(value: unknown): ManagedFleet {
  const { id, company_name, plan } = record(value);
  if (typeof id !== 'string' || !id || typeof company_name !== 'string' || typeof plan !== 'string') throw Error('invalid_fleet');
  return { id, company_name, plan };
}
const textOrNull = (value: unknown) => typeof value === 'string' ? value : null;
const numberOrNull = (value: unknown) => typeof value === 'number' && Number.isFinite(value) ? value : null;
const pipelineOrNull = (value: unknown) => typeof value === 'string'
  && (FLEET_DETECTOR_PIPELINES as readonly string[]).includes(value) ? value as FleetDetectorPipeline : null;
function rowWithId(value: unknown) {
  const row = record(value);
  if (typeof row.id !== 'string' || !row.id) throw Error('invalid_fleet_row');
  return { ...row, id: row.id } as Record<string, unknown> & { id: string };
}
function summaryFrom(body: Record<string, unknown>): FleetSummary {
  if (!Array.isArray(body.drivers) || !Array.isArray(body.sessions)) throw Error('invalid_fleet_summary');
  const { version, definition, timezone, month, as_of, active_drivers } = record(body.monthly_activity);
  return {
    fleet: fleetFrom(body.fleet),
    drivers: body.drivers.map(value => {
      const { id, name, active, vehicle_id } = rowWithId(value);
      return { id, name: textOrNull(name), active: active === true, vehicle_id: textOrNull(vehicle_id) };
    }),
    sessions: body.sessions.map(value => {
      const row = rowWithId(value);
      return { id: row.id, driver_id: textOrNull(row.driver_id), started_at: textOrNull(row.started_at),
        ended_at: textOrNull(row.ended_at), average_fatigue: numberOrNull(row.average_fatigue),
        max_fatigue: numberOrNull(row.max_fatigue), safety_score: numberOrNull(row.safety_score), alert_count: numberOrNull(row.alert_count),
        detector_pipeline: pipelineOrNull(row.detector_pipeline) };
    }),
    monthly_activity: typeof version === 'number' && typeof definition === 'string' && typeof timezone === 'string'
      && typeof month === 'string' && typeof as_of === 'string' && typeof active_drivers === 'number'
      ? { version, definition, timezone, month, as_of, active_drivers } : null,
    telemetry_trust: textOrNull(body.telemetry_trust),
  };
}

async function readFleet<T>(path: string, missingStatus: number, select: (body: Record<string, unknown>) => T): Promise<FleetRead<T>> {
  if (SIMULATOR_TRACE) return { status: 'unavailable' };
  const accountVersion = fleetAccountVersion;
  const readVersion = authMutationVersion;
  try {
    const auth = await loadAuth();
    if (readVersion !== authMutationVersion || authCache === undefined) return { status: 'unavailable' };
    if (!auth) return { status: 'signed_out' };
    const result = await backendApi<Record<string, unknown>>('GET', path);
    if (accountVersion !== fleetAccountVersion) return { status: 'unavailable' };
    if (result.status === 401) return { status: authCache ? 'expired' : 'signed_out' };
    if (result.status === missingStatus && result.body.error === 'fleet_not_found') return { status: 'not_owner' };
    if (!result.ok) return { status: 'unavailable' };
    return { status: 'owner', data: select(result.body) };
  } catch {
    return { status: 'unavailable' };
  }
}
export function getManagedFleet() {
  return readFleet('/api/fleets', 404, body => fleetFrom(body.fleet));
}
export function getFleetSummary() {
  return readFleet('/api/fleet-summary?include_events=0', 403, summaryFrom);
}

const fleetUuidIsValid = (value: unknown): value is string => typeof value === 'string'
  && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);

export type InsightDays = 7 | 30;
export type FleetInsight =
  | { status: 'ready'; summary: string; model: string; start: string; end: string; generated: string }
  | { status: 'unavailable'; retryAt?: string }
  | { status: 'pending' | 'paid' | 'changed' };

function reportTime(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 40 && /^\d{4}-\d{2}-\d{2}T/.test(value)
    && Number.isFinite(Date.parse(value));
}

// This GET can spend a generation attempt. Never use the automatic read/retry
// path or upload local history. Scope this one tap to the visible owner view.
export async function requestFleetInsight(fleetId: string, days: InsightDays, account: number,
  stillVisible: () => boolean): Promise<FleetInsight> {
  const current = () => account === fleetAccountVersion && stillVisible();
  if (SIMULATOR_TRACE || !fleetUuidIsValid(fleetId) || (days !== 7 && days !== 30)) return { status: 'unavailable' };
  if (!current()) return { status: 'changed' };
  try {
    const auth = await refreshIfNeeded(false, true);
    if (!current() || !auth || !authIsCurrent(auth, authMutationVersion)) return { status: 'changed' };
    const { response, body } = await fetchJsonWithTimeout<Record<string, unknown>>(
      API_BASE + '/api/fleet-insights?days=' + days, {
        method: 'GET', cache: 'no-store', headers: {
          Accept: 'application/json', Authorization: 'Bearer ' + auth.access_token, 'X-Occulert-Expected-Fleet': fleetId,
        },
      }, 15_000); // Allow for the server's 12-second generation budget and transit.
    if (!current() || response.status === 401 || response.status === 409 || body.error === 'fleet_not_found') {
      return { status: 'changed' };
    }
    if (response.headers.get('X-Occulert-Fleet-Verified') !== '1') return { status: 'unavailable' };
    if (response.status === 403 && body.error === 'paid_plan_required') return { status: 'paid' };
    if (response.status === 202 && body.error === 'insights_pending') return { status: 'pending' };
    if (response.status >= 500 && body.error === 'insights_unavailable' && reportTime(body.retry_after)) {
      return { status: 'unavailable', retryAt: body.retry_after };
    }
    const { summary, model, window_start: start, window_end: end, generated_at: generated } = body;
    if (response.status !== 200 || body.ok !== true || body.ai_generated !== true || body.days !== days
      || typeof summary !== 'string' || !summary.trim() || summary.length > 1200
      || typeof model !== 'string' || !/^[a-zA-Z0-9._:-]{1,100}$/.test(model)
      || !reportTime(start) || !reportTime(end) || !reportTime(generated)
      || Date.parse(end) - Date.parse(start) !== days * 86_400_000) return { status: 'unavailable' };
    return { status: 'ready', summary: summary.trim(), model, start, end, generated };
  } catch {
    return { status: 'unavailable' };
  }
}

export interface FleetInvitation {
  id: string;
  email: string;
  expires_at: string;
  accepted_at: string | null;
  revoked_at: string | null;
  created_at: string;
}
export interface FleetInvitationList { fleet: ManagedFleet; invitations: FleetInvitation[] }
export interface CreatedFleetInvitation { id: string; email: string; expires_at: string; url: string }
export type FleetInvitationResult<T> = { status: 'owner'; data: T } | { status:
  'signed_out' | 'expired' | 'not_owner' | 'email_unverified' | 'invalid_email' | 'invalid_invitation'
  | 'cannot_invite_self' | 'active_invitation_exists' | 'invitation_not_found' | 'too_soon'
  | 'rate_limited' | 'unavailable' | 'uncertain' | 'account_changed' };
type FleetInvitationFailure = Exclude<FleetInvitationResult<never>, { status: 'owner' }>;
const INVITATION_PATH = '/api/fleet-invitations';

function invitationEmail(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const email = value.trim().toLowerCase();
  if (email.length > 240 || email.includes('\0') || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return null;
  // Reject unpaired UTF-16 surrogates without requiring String.isWellFormed in Hermes.
  try { encodeURIComponent(email); } catch { return null; }
  return email;
}
function invitationDate(value: unknown): string {
  if (typeof value !== 'string' || value.length > 40 || !Number.isFinite(Date.parse(value))) throw Error('invalid_invitation_date');
  return value;
}
function invitationFrom(value: unknown): FleetInvitation {
  const row = record(value), email = invitationEmail(row.email);
  if (!fleetUuidIsValid(row.id) || !email) throw Error('invalid_invitation');
  return { id: row.id, email, expires_at: invitationDate(row.expires_at),
    accepted_at: row.accepted_at === null ? null : invitationDate(row.accepted_at),
    revoked_at: row.revoked_at === null ? null : invitationDate(row.revoked_at),
    created_at: invitationDate(row.created_at) };
}
function createdInvitationFrom(body: Record<string, unknown>): CreatedFleetInvitation {
  const row = record(body.invitation), email = invitationEmail(row.email);
  if (body.ok !== true || !fleetUuidIsValid(row.id) || !email || typeof row.accept_path !== 'string'
    || !/^\/accept-invite\.html#token=[A-Za-z0-9_-]{43}$/.test(row.accept_path)) throw Error('invalid_invitation');
  return { id: row.id, email, expires_at: invitationDate(row.expires_at), url: API_BASE + row.accept_path };
}
function invitationFailure(status: number, body: Record<string, unknown>): FleetInvitationFailure | null {
  if (status === 401) return { status: authCache ? 'expired' : 'signed_out' };
  if (status === 403 && body.error === 'fleet_not_found') return { status: 'not_owner' };
  if (status === 403 && body.error === 'email_not_verified') return { status: 'email_unverified' };
  if (status === 400 && body.error === 'invalid_email') return { status: 'invalid_email' };
  if (status === 400 && (body.error === 'invalid_invitation_id' || body.error === 'invalid_invitation')) return { status: 'invalid_invitation' };
  if (status === 400 && body.error === 'cannot_invite_self') return { status: 'cannot_invite_self' };
  if (status === 409 && body.error === 'active_invitation_exists') return { status: 'active_invitation_exists' };
  if (status === 404 && body.error === 'invitation_not_found') return { status: 'invitation_not_found' };
  if (status === 429 && body.error === 'resend_too_soon') return { status: 'too_soon' };
  if (status === 429 && (body.error === 'too_many_pending_invitations' || body.error === 'invitation_rate_limited')) return { status: 'rate_limited' };
  return null;
}

/** Listing is owner scoped and held only by the current view; raw tokens never appear here. */
export async function getFleetInvitations(): Promise<FleetInvitationResult<FleetInvitationList>> {
  if (SIMULATOR_TRACE) return { status: 'unavailable' };
  const accountVersion = fleetAccountVersion;
  try {
    const auth = await loadAuth();
    if (accountVersion !== fleetAccountVersion) return { status: 'account_changed' };
    if (authCache === undefined) return { status: 'unavailable' };
    if (!auth) return { status: 'signed_out' };
    const result = await backendApi<Record<string, unknown>>('GET', INVITATION_PATH);
    if (accountVersion !== fleetAccountVersion) return { status: 'account_changed' };
    if (!result.ok) return invitationFailure(result.status, record(result.body)) ?? { status: 'unavailable' };
    const body = record(result.body);
    if (body.ok !== true || !Array.isArray(body.invitations) || body.invitations.length > 100) return { status: 'unavailable' };
    const invitations = body.invitations.map(invitationFrom);
    if (new Set(invitations.map(invitation => invitation.id.toLowerCase())).size !== invitations.length) return { status: 'unavailable' };
    return { status: 'owner', data: { fleet: fleetFrom(body.fleet), invitations } };
  } catch {
    return { status: accountVersion !== fleetAccountVersion ? 'account_changed' : 'unavailable' };
  }
}

/**
 * A write sends at most one request. A lost response might hide a committed
 * creation/replacement/revocation; never replay it or persist the one-time URL.
 * The caller captures the account epoch before showing the form/confirmation.
 */
type FleetWriteCommonFailure = { status: 'signed_out' | 'expired' | 'unavailable' | 'uncertain' | 'account_changed' };
async function mutateFleet<T, S extends 'owner' | 'ready', E extends { status: string }>(
  path: '/api/fleet-invitations' | '/api/fleet-operations' | '/api/fleet-dispatch-push', method: 'POST' | 'DELETE', body: Record<string, unknown>,
  expectedAccountVersion: number, select: (body: Record<string, unknown>) => T,
  failure: (status: number, body: Record<string, unknown>) => E | null, success: S,
  stillCurrent?: () => boolean,
): Promise<{ status: S; data: T } | E | FleetWriteCommonFailure> {
  if (SIMULATOR_TRACE) return { status: 'unavailable' };
  if (!Number.isSafeInteger(expectedAccountVersion) || expectedAccountVersion !== fleetAccountVersion) return { status: 'account_changed' };
  let dispatched = false;
  try {
    const initialAuth = await loadAuth();
    if (expectedAccountVersion !== fleetAccountVersion) return { status: 'account_changed' };
    if (authCache === undefined) return { status: 'unavailable' };
    if (!initialAuth) return { status: 'signed_out' };
    // Read-only refresh avoids changing the driver's sharing or saved login.
    const auth = await refreshIfNeeded(false, true);
    if (expectedAccountVersion !== fleetAccountVersion) return { status: 'account_changed' };
    if (!auth) return { status: authCache ? 'expired' : 'signed_out' };
    if (auth.user.id !== initialAuth.user.id || !authIsCurrent(auth, authMutationVersion)) return { status: 'account_changed' };
    if (stillCurrent && !stillCurrent()) return { status: 'account_changed' };
    dispatched = true;
    const { response, body: resultBody } = await fetchJsonWithTimeout<Record<string, unknown>>(`${API_BASE}${path}`, {
      method, headers: { Accept: 'application/json', Authorization: `Bearer ${auth.access_token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (expectedAccountVersion !== fleetAccountVersion) return { status: 'account_changed' };
    const result = record(resultBody);
    if (!response.ok) return failure(response.status, result) ?? { status: 'uncertain' };
    if (result.ok !== true) return { status: 'uncertain' };
    return { status: success, data: select(result) };
  } catch {
    if (expectedAccountVersion !== fleetAccountVersion) return { status: 'account_changed' };
    return { status: dispatched ? 'uncertain' : 'unavailable' };
  }
}

export function createFleetInvitation(email: string, expectedAccountVersion: number): Promise<FleetInvitationResult<CreatedFleetInvitation>> {
  const normalized = invitationEmail(email);
  if (!normalized) return Promise.resolve({ status: 'invalid_email' });
  return mutateFleet(INVITATION_PATH, 'POST', { email: normalized }, expectedAccountVersion, body => {
    const invitation = createdInvitationFrom(body);
    if (invitation.email !== normalized) throw Error('invitation_recipient_changed');
    return invitation;
  }, invitationFailure, 'owner');
}
export function replaceFleetInvitation(invitationId: string, expectedAccountVersion: number): Promise<FleetInvitationResult<CreatedFleetInvitation>> {
  if (!fleetUuidIsValid(invitationId)) return Promise.resolve({ status: 'invalid_invitation' });
  return mutateFleet(INVITATION_PATH, 'POST', { replace_invitation_id: invitationId }, expectedAccountVersion, body => {
    const invitation = createdInvitationFrom(body);
    if (invitation.id.toLowerCase() === invitationId.toLowerCase()) throw Error('invitation_not_replaced');
    return invitation;
  }, invitationFailure, 'owner');
}
export function revokeFleetInvitation(invitationId: string, expectedAccountVersion: number): Promise<FleetInvitationResult<FleetInvitation>> {
  if (!fleetUuidIsValid(invitationId)) return Promise.resolve({ status: 'invalid_invitation' });
  return mutateFleet(INVITATION_PATH, 'DELETE', { invitation_id: invitationId }, expectedAccountVersion, body => {
    const invitation = invitationFrom(body.invitation);
    if (invitation.id.toLowerCase() !== invitationId.toLowerCase() || !invitation.revoked_at || invitation.accepted_at) throw Error('invitation_not_revoked');
    return invitation;
  }, invitationFailure, 'owner');
}

type FleetOperationsFailure = Exclude<FleetOperationsResult<never>, { status: 'ready' }>;
const OPERATIONS_PATH = '/api/fleet-operations';
function operationsFailure(status: number, body: Record<string, unknown>): FleetOperationsFailure | null {
  if (status === 401) return { status: authCache ? 'expired' : 'signed_out' };
  if (status === 501 && body.error === 'operations_disabled') return { status: 'disabled' };
  if (status === 501 && body.error === 'backend_not_configured') return { status: 'unavailable' };
  if (status === 403 && body.error === 'email_not_verified') return { status: 'email_unverified' };
  if (status === 403 && body.error === 'fleet_not_found') return { status: 'not_owner' };
  if (status === 403 && body.error === 'driver_not_in_active_fleet') return { status: 'not_in_fleet' };
  const groups: Readonly<Record<number, readonly string[]>> = {
    400: ['invalid_request', 'invalid_mode', 'invalid_query', 'invalid_location', 'invalid_odometer'],
    403: ['manager_required', 'driver_required', 'location_sharing_off'],
    404: ['truck_not_found', 'trip_not_found'],
    409: ['already_checked_in', 'not_checked_in', 'driver_unavailable', 'truck_unavailable', 'trip_active', 'trip_not_active',
      'pickup_changed', 'pickup_pending',
      'relief_changed', 'relief_pending',
      'handoff_changed', 'replacement_unavailable',
      'request_conflict', 'request_scope_changed', 'membership_changed', 'fleet_changed', 'checkin_changed', 'location_changed', 'odometer_reversed', 'truck_limit', 'truck_exists', 'stale_location'],
    429: ['operations_rate_limited'],
    503: ['operations_not_ready', 'fleet_too_large'],
  };
  if (typeof body.error === 'string' && groups[status]?.includes(body.error)) {
    const reason = FLEET_OPERATION_REJECTIONS.find(value => value === body.error);
    if (reason) return { status: 'rejected', reason };
  }
  return null;
}
export function createFleetOperationRequestId(): string { return uuid.v4(); }

/** The explicit mode chooses the verified server context; it grants no fleet authority. */
export async function getFleetOperations(mode: FleetOperationsMode): Promise<FleetOperationsResult<FleetOperationsSnapshot>> {
  if (SIMULATOR_TRACE) return { status: 'unavailable' };
  if (mode !== 'manager' && mode !== 'driver') return { status: 'rejected', reason: 'invalid_mode' };
  const accountVersion = fleetAccountVersion;
  try {
    const auth = await loadAuth();
    if (accountVersion !== fleetAccountVersion) return { status: 'account_changed' };
    if (authCache === undefined) return { status: 'unavailable' };
    if (!auth) return { status: 'signed_out' };
    const result = await backendApi<Record<string, unknown>>('GET', OPERATIONS_PATH + '?mode=' + mode);
    if (accountVersion !== fleetAccountVersion) return { status: 'account_changed' };
    if (!result.ok) return operationsFailure(result.status, record(result.body)) ?? { status: 'unavailable' };
    const body = record(result.body);
    if (body.ok !== true) return { status: 'unavailable' };
    return { status: 'ready', data: fleetOperationsFrom(body.operations, mode) };
  } catch {
    return { status: accountVersion !== fleetAccountVersion ? 'account_changed' : 'unavailable' };
  }
}
/** Retain one request UUID for the deliberate action; a lost response never triggers an automatic resend. */
export function writeFleetOperation(command: FleetOperationCommand, expectedAccountVersion: number): Promise<FleetOperationsResult<FleetOperationReceipt>> {
  let checked: FleetOperationCommand;
  try { checked = fleetOperationCommandFrom(command); }
  catch { return Promise.resolve({ status: 'rejected', reason: 'invalid_request' }); }
  return mutateFleet(OPERATIONS_PATH, 'POST', checked, expectedAccountVersion,
    body => fleetOperationReceiptFrom(body.result, checked), operationsFailure, 'ready');
}

async function ensureDriverProfile(syncContext?: { ownerId: string; consentVersion: number }): Promise<boolean> {
  // Create if missing; omit display fields so onboarding preserves an existing profile.
  const result = await backendApi<{ driver?: { id?: string } }>('POST', '/api/profile', {}, true, syncContext);
  return result.ok && Boolean(result.body.driver?.id);
}

async function consentEnabled(): Promise<boolean> {
  if (consentRuntimeOverride !== null) return consentRuntimeOverride;
  try {
    return await cloudSyncPreference.get();
  } catch {
    return false;
  }
}

async function currentSyncContext(): Promise<{ ownerId: string; consentVersion: number } | null> {
  const consentVersion = consentMutationVersion;
  const readVersion = authMutationVersion;
  const auth = await loadAuth();
  if (!auth || !authIsCurrent(auth, readVersion) || !await consentEnabled()) return null;
  if (consentVersion !== consentMutationVersion || !authIsCurrent(auth, readVersion)) return null;
  return { ownerId: auth.user.id, consentVersion };
}

export async function getCloudState(): Promise<CloudState> {
  if (SIMULATOR_TRACE) return { readStatus: 'confirmed', available: false, signedIn: false, email: null, syncEnabled: false };
  const unavailable = (): CloudState => ({
    readStatus: 'unavailable', available: false, signedIn: false, email: null, syncEnabled: false,
  });
  const stateVersion = authMutationVersion;
  const consentVersion = consentMutationVersion;
  let active = true;
  const current = () => active
    && stateVersion === authMutationVersion
    && consentVersion === consentMutationVersion;
  try {
    return await withCloudReadDeadline(async () => {
      const available = await secureStoreAvailable();
      if (!current() || !available) return unavailable();
      const auth = await loadAuth();
      // Undefined means the keychain read failed, rather than confirmed no
      // saved sign-in. Leave it retryable and never present it as signed out.
      if (!current() || authCache === undefined || (auth && !authIsCurrent(auth, stateVersion))) return unavailable();
      let syncEnabled = false;
      if (auth) {
        // The operational preference cache intentionally falls back to off.
        // A status check must distinguish a failed read from a confirmed off.
        syncEnabled = consentRuntimeOverride !== null
          ? consentRuntimeOverride
          : await withCloudReadDeadline(() => AsyncStorage.getItem(CONSENT_KEY)).then(value => value === 'true');
      }
      if (!current() || (auth && !authIsCurrent(auth, stateVersion))) return unavailable();
      return {
        readStatus: 'confirmed',
        available: true,
        signedIn: Boolean(auth),
        email: auth?.user.email || null,
        syncEnabled: Boolean(auth) && syncEnabled,
        ...(signOutIncomplete ? { signOutIncomplete: true as const } : {}),
      };
    });
  } catch {
    return unavailable();
  } finally {
    active = false;
  }
}

export async function signInToCloud(email: string, password: string): Promise<CloudSignInResult> {
  const signInVersion = authMutationVersion;
  const pendingAlertRemoval = invalidateNativeEventRetry();
  void pendingAlertRemoval.catch(() => {});
  const normalizedEmail = email.trim().toLowerCase();
  if (!await secureStoreAvailable()) {
    return { ok: false, message: strings.settings.cloud.auth.secureStorageUnavailable };
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail) || password.length < 6) {
    return { ok: false, message: strings.settings.cloud.auth.invalidInput };
  }
  const result = await authFetch('/token?grant_type=password', {
    email: normalizedEmail,
    password,
  });
  const changedMessage = strings.settings.cloud.auth.accountChanged;
  if (signInVersion !== authMutationVersion) return { ok: false, message: changedMessage };
  if (result.ok) {
    // A new password login must not inherit another account's sharing choice.
    // Persist the opt-out before saving new tokens so it also holds on restart.
    consentRuntimeOverride = false;
    consentMutationVersion += 1;
    try {
      await cloudSyncPreference.set(false);
      await sessionOutbox.clear();
      await pendingAlertRemoval;
    } catch {
      return { ok: false, message: strings.settings.cloud.auth.disableSharingFailed };
    }
    if (signInVersion !== authMutationVersion) return { ok: false, message: changedMessage };
  }
  const signedInAuth = result.ok ? await saveAuth(result.body, null, signInVersion) : null;
  if (!result.ok || !signedInAuth) {
    return { ok: false, message: authMessage(result) };
  }
  const signedInVersion = authMutationVersion;
  const profileReady = await ensureDriverProfile();
  if (!authIsCurrent(signedInAuth, signedInVersion)) return { ok: false, message: changedMessage };
  return {
    ok: true,
    message: profileReady
      ? strings.settings.cloud.auth.signedIn
      : strings.settings.cloud.auth.profileRetry,
  };
}

export async function signOutOfCloud(): Promise<void> {
  // Invalidate pending login/refresh work before any native storage wait.
  const capturedAuth = captureSignOutAuth();
  const localClearing = clearAuth();
  void capturedAuth.then(revokeCapturedSignOutAuth).catch(() => {
    // Runtime auth/consent are already cleared even if revocation is offline.
  });
  let complete = false;
  try {
    // Bound the caller's wait, not the native mutation itself. A timed-out
    // delete still owns its real queue slot so it cannot erase a newer login.
    complete = await withCloudReadDeadline(() => localClearing);
  } catch {
    // Keep the incomplete marker until actual cleanup or a new login succeeds.
  }
  if (!complete) {
    throw new Error(strings.settings.cloud.auth.signOutIncomplete);
  }
}

function headerSafeAccessToken(value: unknown): value is string {
  return typeof value === 'string' && !/\s/.test(value) && /^[A-Za-z0-9._~+/-]+=*$/.test(value);
}

async function revokeCapturedSignOutAuth(auth: StoredAuth | null): Promise<void> {
  if (!auth?.user.id) return;
  const config = await loadConfig();
  if (!config) return;
  let accessToken = auth.access_token;
  if (!(auth.expires_at > Math.floor(Date.now() / 1000))) {
    if (!auth.refresh_token) return;
    // Refresh only the captured session. Normal refresh helpers persist auth and
    // consult the current account, so they must never run on this revocation path.
    const result = await authFetch('/token?grant_type=refresh_token', { refresh_token: auth.refresh_token });
    if (!result.ok || result.body.user?.id !== auth.user.id || !headerSafeAccessToken(result.body.access_token)
      || typeof result.body.expires_in !== 'number' || !Number.isFinite(result.body.expires_in) || result.body.expires_in <= 0) return;
    accessToken = result.body.access_token;
  }
  if (!headerSafeAccessToken(accessToken)) return;
  await fetchJsonWithTimeout(`${config.url}/auth/v1/logout?scope=local`, {
    method: 'POST',
    headers: {
      apikey: config.anonKey,
      Authorization: `Bearer ${accessToken}`,
    },
  });
}

export async function setCloudSyncEnabled(enabled: boolean): Promise<boolean> {
  const consentRevision = ++consentMutationVersion;
  if (!enabled) consentRuntimeOverride = false;
  const pendingAlertRemoval = invalidateNativeEventRetry();
  void pendingAlertRemoval.catch(() => {});
  const auth = enabled ? await refreshIfNeeded() : null;
  if (consentRevision !== consentMutationVersion) return false;
  if (enabled && !auth) return false;
  const consentVersion = authMutationVersion;
  const current = () => consentRevision === consentMutationVersion
    && (!enabled || Boolean(auth && authIsCurrent(auth, consentVersion)));
  try {
    // Persist opt-out before either queue is removed, including the default
    // path without alert retries. Failed or stalled cleanup must not restore
    // sharing after the app restarts.
    if (!enabled) await cloudSyncPreference.set(false);
    if (!current()) return false;
    const wasEnabled = enabled ? await consentEnabled() : false;
    if (!current()) return false;
    if (!enabled || !wasEnabled) await sessionOutbox.clear();
    if (!current()) return false;
    await pendingAlertRemoval;
    // Every asynchronous prerequisite can outlive a newer opt-out or login.
    // Check before writing so a stale action cannot persist a new opt-in.
    if (!current()) return false;
    if (enabled) await cloudSyncPreference.set(true);
    if (!current()) return false;
    consentRuntimeOverride = enabled;
    if (enabled) void retryPendingCloudSessions();
    return true;
  } catch {
    if (enabled && consentRevision === consentMutationVersion) consentRuntimeOverride = false;
    return false;
  }
}

export async function beginCloudSession(): Promise<string | null> {
  const eventAuthVersion = nativeEventAuthVersion;
  void retryPendingCloudSessions();
  const syncContext = await currentSyncContext();
  const eventLogin = NATIVE_EVENT_RETRY_ENABLED ? nativeEventLogin() : null;
  if (!syncContext || !await ensureDriverProfile(syncContext)) return null;
  const platform = Platform.OS;
  const detectorPipeline = platform === 'ios'
    ? 'ios_mlkit_eye_probability'
    : platform === 'android' ? 'android_mlkit_eye_probability' : null;
  const result = await backendApi<{ session?: { id?: string } }>('POST', '/api/sessions', {
    device: `${platform} ${String(Platform.Version)}`.slice(0, 120),
    browser: `Occulert native app (${platform})`,
    detector_pipeline: detectorPipeline,
    detector_version: 'mlkit-probability-perclos-1',
    app_version: formatAppBuildLabel(currentAppBuildInfo()),
  }, true, syncContext);
  const sessionId = result.ok ? result.body.session?.id || null : null;
  if (sessionId) {
    cloudSessionScopes.set(sessionId, syncContext);
    const currentLogin = NATIVE_EVENT_RETRY_ENABLED ? nativeEventLogin() : null;
    if (NATIVE_EVENT_RETRY_ENABLED && eventLogin && currentLogin?.ownerId === eventLogin.ownerId && currentLogin.loginId === eventLogin.loginId
      && eventAuthVersion === nativeEventAuthVersion && syncContext.consentVersion === consentMutationVersion) {
      nativeEventSessionScopes.set(sessionId, { ...eventLogin, lifecycle: { authVersion: eventAuthVersion, consentVersion: syncContext.consentVersion } });
    }
  }
  return sessionId;
}

export async function logCloudAlert(sessionId: string, fatigueScore: number, occurredAt?: string): Promise<boolean> {
  // A delayed alert belongs to the sharing choice and owner that started its
  // session. Re-enabling sharing must not authorize an old queued alert.
  const sessionScope = cloudSessionScopes.get(sessionId);
  if (!sessionScope) return false;
  const syncContext = await currentSyncContext();
  if (!syncContext) return false;
  if (sessionScope.ownerId !== syncContext.ownerId
    || sessionScope.consentVersion !== syncContext.consentVersion) return false;
  const event = {
    session_id: sessionId,
    type: 'drowsy',
    fatigue_score: Math.max(0, Math.min(100, Math.round(fatigueScore))),
  };
  const timed = typeof occurredAt === 'string' && Number.isFinite(Date.parse(occurredAt))
    ? { ...event, occurred_at: occurredAt } : event;
  let result = await backendApi('POST', '/api/events', timed, true, syncContext);
  // Only a rejected occurrence time permits this one fallback. Keep the same
  // captured context so revoked sharing or a new login cannot authorize it.
  if (timed !== event && result.status === 400 && result.body?.error === 'invalid_occurred_at'
    && cloudSessionScopes.get(sessionId) === sessionScope) {
    result = await backendApi('POST', '/api/events', event, false, syncContext);
  }
  return result.ok;
}

async function sendPendingSummary(scope: SummaryScope, entry: PendingSessionSummary) {
  const result = await backendApi<{ ok?: boolean; session?: { id?: unknown; ended_at?: unknown } }>('PATCH', '/api/sessions', {
    session_id: entry.session_id, ended_at: entry.ended_at,
    average_fatigue: entry.average_fatigue, max_fatigue: entry.max_fatigue,
    safety_score: entry.safety_score, alert_count: entry.alert_count,
    head_nod_count: entry.head_nod_count,
  }, true, scope);
  const stored = result.body?.session;
  const end = stored?.ended_at;
  // PostgREST may return Z or a numeric offset and microsecond precision.
  const ended = typeof end === 'string'
    && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/.test(end)
    && Number.isFinite(Date.parse(end))
    && new Date(end.slice(0, 10) + 'T00:00:00.000Z').toISOString().slice(0, 10) === end.slice(0, 10);
  // An HTTP success alone does not acknowledge an immutable stored completion.
  return { status: result.status, ok: result.ok && result.body?.ok === true
    && stored?.id === entry.session_id && ended };
}

export interface PendingCloudSummaryState {
  scope: SummaryScope | null;
  count: number;
  localIds: string[];
}

export function pendingCloudSummaryStateIsCurrent(state: PendingCloudSummaryState): boolean {
  return Boolean(state.scope && authCache?.user.id === state.scope.ownerId
    && consentRuntimeOverride !== false && consentMutationVersion === state.scope.consentVersion);
}

export async function getPendingCloudSummaryState(): Promise<PendingCloudSummaryState> {
  const unavailable = (): PendingCloudSummaryState => ({scope:null,count:0,localIds:[]});
  try {
    return await withCloudReadDeadline(async () => {
      const scope = await currentSyncContext();
      if (!scope) return unavailable();
      const entries = await sessionOutbox.pendingEntries(scope);
      const result = {scope,count:entries.length,localIds:entries.flatMap(entry=>entry.local_session_id?[entry.local_session_id]:[])};
      return pendingCloudSummaryStateIsCurrent(result) ? result : unavailable();
    });
  } catch { return unavailable(); }
}

export async function retryPendingCloudSessions(expectedScope?: SummaryScope): Promise<void> {
  try {
    const scope = await currentSyncContext();
    if (!scope || expectedScope && (scope.ownerId !== expectedScope.ownerId || scope.consentVersion !== expectedScope.consentVersion)) return;
    await sessionOutbox.flush(scope, entry => sendPendingSummary(scope, entry));
  }
  catch { /* Preserve unreadable or unavailable storage for local recovery. */ }
}

export async function finishCloudSession(
  sessionId: string,
  stats: CloudSessionStats,
  endedAt = new Date().toISOString(),
  localSessionId?: string,
): Promise<boolean> {
  stopNativeCloudEvents(sessionId);
  const sessionScope = cloudSessionScopes.get(sessionId);
  if (!sessionScope) return false;
  const syncContext = await currentSyncContext();
  if (!syncContext || sessionScope.ownerId !== syncContext.ownerId
    || sessionScope.consentVersion !== syncContext.consentVersion) {
    cloudSessionScopes.delete(sessionId);
    return false;
  }
  const metric = (value: number | null, max = 100) => typeof value === 'number' && Number.isFinite(value) ? Math.max(0, Math.min(max, value)) : null;
  const entry: PendingSessionSummary = {
    session_id: sessionId, ended_at: endedAt, local_session_id: localSessionId,
    average_fatigue: metric(stats.averageFatigue), max_fatigue: metric(stats.maxFatigue),
    safety_score: metric(stats.safetyScore), alert_count: metric(stats.alertCount, 10000),
    // Candidate head-nod observations remain local until device validation.
    head_nod_count: null,
  };
  try {
    if (!await sessionOutbox.enqueue(syncContext, entry)) return false;
    return (await sessionOutbox.flush(syncContext, item => sendPendingSummary(syncContext, item))).has(sessionId);
  } catch { return false; }
  finally { cloudSessionScopes.delete(sessionId); nativeEventSessionScopes.delete(sessionId); }
}

export type DispatchPreference = { enabled: boolean; available: boolean; revision: number; expires_at: string | null };
type DispatchCommand = { action: 'status' } | { action: 'disable'; revision: number }
  | { action: 'enable'; revision: number; token: string };
export type DispatchResult = { status: 'ready'; data: DispatchPreference } | FleetWriteCommonFailure
  | { status: 'changed' | 'conflict' | 'disabled' };

/** A token is passed directly to the authenticated request, never to a cache or retry queue. */
export async function dispatchPreference(fleetId: string, environment: DispatchEnvironment, command: DispatchCommand,
  account: number, stillCurrent: () => boolean): Promise<DispatchResult> {
  if (!stillCurrent() || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(fleetId)
    || !['production', 'sandbox'].includes(environment) || !['status', 'disable', 'enable'].includes(command.action)
    || command.action !== 'status' && (!Number.isSafeInteger(command.revision) || command.revision < 0 || command.revision >= 2147483647)
    || command.action === 'enable' && (typeof command.token !== 'string' || !/^(?:[0-9a-f]{2}){16,256}$/.test(command.token))) {
    return { status: 'unavailable' };
  }
  const payload = { action: command.action, environment, expected_fleet_id: fleetId,
    ...(command.action !== 'status' ? { revision: command.revision } : {}),
    ...(command.action === 'enable' ? { token: command.token } : {}) };
  return mutateFleet('/api/fleet-dispatch-push', 'POST', payload, account, response => {
    const { enabled, revision, expires_at, available } = record(response.preference);
    if (typeof enabled !== 'boolean' || typeof available !== 'boolean'
      || typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 0 || revision > 2147483647
      || !(expires_at === null || typeof expires_at === 'string' && Number.isFinite(Date.parse(expires_at)))
      || enabled !== (expires_at !== null)
      || command.action !== 'status' && (enabled !== (command.action === 'enable') || revision !== command.revision + 1)) {
      throw Error('invalid_dispatch_preference');
    }
    return { enabled, available, revision, expires_at };
  }, (status, body): { status: 'changed' | 'conflict' | 'disabled' } | null => {
    if (status === 409 && body.error === 'push_conflict') return { status: 'conflict' };
    if (status === 409 && (body.error === 'push_changed' || body.error === 'fleet_changed')) return { status: 'changed' };
    if (status === 501 && body.error === 'dispatch_disabled') return { status: 'disabled' };
    return null;
  }, 'ready', stillCurrent);
}
