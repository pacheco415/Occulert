import React, { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { ActivityIndicator, Alert, AppState, Keyboard, Share, StyleSheet, Text, TextInput, TouchableOpacity, View } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { colors } from '../constants/theme';
import {
  createFleetInvitation, getFleetAccountVersion, getFleetInvitations, replaceFleetInvitation,
  revokeFleetInvitation, subscribeFleetAccount, type CreatedFleetInvitation, type FleetInvitation,
  type FleetInvitationList, type FleetInvitationResult, type ManagedFleet,
} from '../lib/cloudSync';
import { formatString, strings } from '../lib/strings';

const copy = strings.fleet.invitations;
type Scope = { account: number; fleetId: string; generation: number };
type Scoped<T> = { scope: Scope; data: T };
type Failure = Exclude<FleetInvitationResult<never>['status'], 'owner'>;

function invitationState(invitation: FleetInvitation, now = Date.now()) {
  if (invitation.accepted_at) return 'accepted';
  if (invitation.revoked_at) return 'revoked';
  if (Date.parse(invitation.expires_at) <= now) return 'expired';
  return 'pending';
}

function Button({ label, accessibilityLabel = label, disabled = false, onPress }: {
  label: string; accessibilityLabel?: string; disabled?: boolean; onPress: () => void;
}) {
  return <TouchableOpacity accessibilityRole="button" accessibilityLabel={accessibilityLabel}
    accessibilityState={{ disabled }} disabled={disabled} onPress={onPress}
    style={[styles.button, disabled && styles.disabled]}>
    <Text style={styles.buttonText}>{label}</Text>
  </TouchableOpacity>;
}

/** Invitation links exist only in this focused, foreground owner's view. */
export function FleetInvitations({ fleet }: { fleet: ManagedFleet }) {
  const account = useSyncExternalStore(subscribeFleetAccount, getFleetAccountVersion, getFleetAccountVersion);
  const context = useRef({ account, fleetId: fleet.id });
  context.current = { account, fleetId: fleet.id };
  const mounted = useRef(true), focused = useRef(false), active = useRef(AppState.currentState === 'active');
  const generation = useRef(0), readRequest = useRef(0), writeRequest = useRef(0);
  const reading = useRef(false), writing = useRef(false), sharing = useRef(false), refreshRequired = useRef(false);
  const [view, setView] = useState<Scoped<FleetInvitationResult<FleetInvitationList>> | null>(null);
  const viewRef = useRef<Scoped<FleetInvitationResult<FleetInvitationList>> | null>(null);
  const [form, setForm] = useState<Scoped<string> | null>(null);
  const formRef = useRef<Scoped<string> | null>(null);
  const [created, setCreated] = useState<Scoped<CreatedFleetInvitation> | null>(null);
  const createdRef = useRef<Scoped<CreatedFleetInvitation> | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [readBusy, setReadBusy] = useState(false), [writeBusy, setWriteBusy] = useState(false), [shareBusy, setShareBusy] = useState(false);
  const [needsRefresh, setNeedsRefresh] = useState(false);
  const [expiryTick, setExpiryTick] = useState(0);
  const loadRef = useRef<() => void>(() => {});

  const capture = useCallback((): Scope => ({ ...context.current, generation: generation.current }), []);
  const current = useCallback((scope: Scope) => mounted.current && focused.current && active.current
    && scope.account === getFleetAccountVersion() && scope.account === context.current.account
    && scope.fleetId === context.current.fleetId && scope.generation === generation.current, []);
  const clearCreated = useCallback(() => { createdRef.current = null; setCreated(null); }, []);
  const invalidate = useCallback(() => {
    generation.current++; readRequest.current++; reading.current = false;
    viewRef.current = null; formRef.current = null; createdRef.current = null; refreshRequired.current = false;
    if (!mounted.current) return;
    setView(null); setCreated(null); setForm(null); setMessage(null); setReadBusy(false); setNeedsRefresh(false);
  }, []);

  const load = useCallback(() => {
    const scope = capture();
    if (!current(scope) || reading.current || writing.current) return;
    const request = ++readRequest.current;
    reading.current = true; viewRef.current = null;
    setReadBusy(true); setView(null);
    void getFleetInvitations().catch((): FleetInvitationResult<FleetInvitationList> => ({ status: 'unavailable' })).then(result => {
      if (!current(scope) || request !== readRequest.current) return;
      const fleetChanged = result.status === 'owner' && result.data.fleet.id !== scope.fleetId;
      const checked: FleetInvitationResult<FleetInvitationList> = fleetChanged
        ? { status: 'unavailable' } : result;
      const next = { scope, data: checked };
      viewRef.current = next; setView(next);
      if (checked.status === 'owner') {
        refreshRequired.current = false; setNeedsRefresh(false);
        // The list cannot recreate a one-time URL. Only keep ours when the
        // same pending invitation and recipient are still in the owner's list.
        const fresh = createdRef.current;
        if (fresh) {
          const row = checked.data.invitations.find(item => item.id.toLowerCase() === fresh.data.id.toLowerCase());
          if (!row || row.email !== fresh.data.email || Date.parse(row.expires_at) !== Date.parse(fresh.data.expires_at)
            || invitationState(row) !== 'pending') {
            clearCreated(); setMessage(copy.linkUnavailable);
          }
        }
        setMessage(previous => previous === copy.errors.uncertain ? null : previous);
      } else if (fleetChanged || ['signed_out', 'expired', 'not_owner', 'email_unverified', 'account_changed'].includes(checked.status)) {
        clearCreated();
      }
    }).finally(() => {
      if (request !== readRequest.current) return;
      reading.current = false;
      if (current(scope)) setReadBusy(false);
    });
  }, [capture, clearCreated, current]);
  loadRef.current = load;

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; generation.current++; viewRef.current = null; createdRef.current = null; };
  }, []);
  useFocusEffect(useCallback(() => {
    focused.current = true; active.current = AppState.currentState === 'active';
    const subscription = AppState.addEventListener('change', state => {
      active.current = state === 'active';
      if (active.current) loadRef.current();
      else invalidate();
    });
    loadRef.current();
    return () => { focused.current = false; subscription.remove(); invalidate(); };
  }, [account, fleet.id, invalidate]));

  const allowed = useCallback((scope: Scope) => current(scope) && !reading.current && !writing.current && !sharing.current
    && !refreshRequired.current && viewRef.current?.data.status === 'owner' && current(viewRef.current.scope), [current]);

  const write = useCallback(async <T,>(scope: Scope, action: () => Promise<FleetInvitationResult<T>>, success: (data: T) => void) => {
    if (!allowed(scope)) return;
    const request = ++writeRequest.current;
    writing.current = true; setWriteBusy(true); setMessage(null); clearCreated(); Keyboard.dismiss();
    let refreshAfter = false;
    try {
      const result = await Promise.resolve().then(action).catch((): FleetInvitationResult<T> => ({ status: 'uncertain' }));
      if (!current(scope)) return;
      if (result.status === 'owner') { success(result.data); refreshAfter = true; }
      else {
        setMessage(copy.errors[result.status]);
        if (result.status === 'uncertain') { refreshRequired.current = true; setNeedsRefresh(true); }
        if (['signed_out', 'expired', 'not_owner', 'email_unverified', 'account_changed'].includes(result.status)) {
          const next = { scope, data: result };
          viewRef.current = next; setView(next);
        }
      }
    } finally {
      if (request !== writeRequest.current) return;
      writing.current = false;
      if (mounted.current) setWriteBusy(false);
      if (refreshAfter || !current(scope)) loadRef.current();
    }
  }, [allowed, clearCreated, current]);

  const saveCreated = (scope: Scope, value: CreatedFleetInvitation) => {
    const next = { scope, data: value };
    createdRef.current = next; setCreated(next); formRef.current = null; setForm(null);
  };
  const inputScope = capture();
  const editEmail = (value: string) => {
    if (!current(inputScope) || writing.current || sharing.current) return;
    const next = { scope: inputScope, data: value };
    formRef.current = next; setForm(next);
  };
  const create = () => {
    if (viewRef.current !== view || !form || formRef.current !== form || !form.data.trim()) return;
    const { scope, data } = form;
    void write(scope, () => createFleetInvitation(data, scope.account), value => saveCreated(scope, value));
  };
  const confirm = (row: FleetInvitation, operation: 'replace' | 'revoke') => {
    const scope = capture();
    if (viewRef.current !== view || !allowed(scope) || invitationState(row) !== 'pending') return;
    const replacing = operation === 'replace';
    Alert.alert(replacing ? copy.replaceTitle : copy.revokeTitle,
      formatString(replacing ? copy.replaceDetail : copy.revokeDetail, { email: row.email }), [
        { text: copy.cancel, style: 'cancel' },
        { text: replacing ? copy.replace : copy.revoke, style: replacing ? 'default' : 'destructive', onPress: () => {
          if (viewRef.current !== view || !allowed(scope)) return;
          if (invitationState(row) !== 'pending') {
            setMessage(copy.linkUnavailable);
            return;
          }
          if (replacing) void write(scope, () => replaceFleetInvitation(row.id, scope.account).then(result =>
            result.status === 'owner' && result.data.email.toLowerCase() !== row.email.toLowerCase()
              ? { status: 'uncertain' as const } : result), value => saveCreated(scope, value));
          else void write(scope, () => revokeFleetInvitation(row.id, scope.account), () => setMessage(copy.revokedNotice));
        } },
      ]);
  };
  const share = () => {
    const value = createdRef.current;
    if (!value || value !== created || viewRef.current !== view || !allowed(value.scope)) return;
    if (Date.parse(value.data.expires_at) <= Date.now()) { clearCreated(); setMessage(copy.linkUnavailable); return; }
    sharing.current = true; setShareBusy(true);
    void Share.share({ message: formatString(copy.shareMessage, { company: fleet.company_name, url: value.data.url }) })
      .catch(() => { if (current(value.scope)) setMessage(copy.shareError); })
      .finally(() => { sharing.current = false; if (mounted.current) setShareBusy(false); });
  };

  const displayed = view && current(view.scope) ? view.data : null;
  const ready = displayed?.status === 'owner' && !readBusy && !writeBusy && !shareBusy && !needsRefresh;
  const now = Date.now();
  const fresh = displayed?.status === 'owner' && created && current(created.scope) && Date.parse(created.data.expires_at) > now
    ? created.data : null;
  // Update an idle screen at the next expiry, without polling or fetching links.
  let expires = created ? Date.parse(created.data.expires_at) : Infinity;
  if (displayed?.status === 'owner') {
    for (const row of displayed.data.invitations) {
      if (invitationState(row, now) === 'pending') expires = Math.min(expires, Date.parse(row.expires_at));
    }
  }
  useEffect(() => {
    if (!Number.isFinite(expires)) return;
    const timer = setTimeout(() => {
      const link = createdRef.current;
      if (link && Date.parse(link.data.expires_at) <= Date.now()) clearCreated();
      setExpiryTick(tick => tick + 1);
    }, Math.max(0, Math.min(expires - Date.now(), 2_147_483_647)));
    return () => clearTimeout(timer);
  }, [expires, expiryTick, clearCreated]);
  const email = form && current(form.scope) ? form.data : '';
  const failure = displayed && displayed.status !== 'owner' ? displayed.status as Failure : null;
  return <View style={styles.section}>
    <Text accessibilityRole="header" style={styles.heading}>{copy.title}</Text>
    <Text style={styles.detail}>{copy.intro}</Text>
    <Text style={styles.label}>{copy.email}</Text>
    <TextInput accessibilityLabel={copy.email} placeholder={copy.emailPlaceholder} placeholderTextColor={colors.textMuted}
      value={email} onChangeText={editEmail}
      keyboardType="email-address" autoCapitalize="none" autoCorrect={false} autoComplete="email"
      editable={!writeBusy && !shareBusy} maxLength={240} style={styles.input} />
    <View style={styles.actions}>
      <Button label={copy.create} disabled={!ready || !email.trim()} onPress={create} />
      <Button label={copy.refresh} disabled={readBusy || writeBusy || shareBusy} onPress={load} />
    </View>
    {readBusy && <ActivityIndicator accessibilityLabel={copy.loading} color={colors.cyan} />}
    {writeBusy && <ActivityIndicator accessibilityLabel={copy.saving} color={colors.cyan} />}
    {failure && <Text accessibilityRole="alert" style={styles.detail}>{copy.errors[failure]}</Text>}
    {!!message && <Text accessibilityRole="alert" accessibilityLiveRegion="polite" style={styles.detail}>{message}</Text>}
    {fresh && <View style={styles.ready}>
      <Text style={styles.label}>{formatString(copy.created, { email: fresh.email })}</Text>
      <Text style={styles.detail}>{formatString(copy.expires, { date: new Date(fresh.expires_at).toLocaleString() })}</Text>
      <Button label={copy.share} disabled={!ready} onPress={share} />
    </View>}
    <Text style={styles.detail}>{copy.limit}</Text>
    {displayed?.status === 'owner' && !displayed.data.invitations.length && <Text style={styles.detail}>{copy.empty}</Text>}
    {displayed?.status === 'owner' && displayed.data.invitations.map(row => {
      const status = invitationState(row, now);
      return <View key={row.id} style={styles.card}>
        <Text accessibilityRole="header" style={styles.label}>{row.email}</Text>
        <Text style={styles.detail}>{copy[status]}</Text>
        <Text style={styles.detail}>{formatString(copy.expires, { date: new Date(row.expires_at).toLocaleString() })}</Text>
        {status === 'pending' && <View style={styles.actions}>
          <Button label={copy.replace} accessibilityLabel={formatString(copy.replaceLabel, { email: row.email })}
            disabled={!ready} onPress={() => confirm(row, 'replace')} />
          <Button label={copy.revoke} accessibilityLabel={formatString(copy.revokeLabel, { email: row.email })}
            disabled={!ready} onPress={() => confirm(row, 'revoke')} />
        </View>}
      </View>;
    })}
  </View>;
}

const styles = StyleSheet.create({
  section: { gap: 12, paddingTop: 12 },
  heading: { color: colors.text, fontSize: 21, fontWeight: '600' },
  label: { color: colors.text, fontSize: 17, fontWeight: '600', flexShrink: 1 },
  detail: { color: colors.textSecondary, fontSize: 16, flexShrink: 1 },
  input: { color: colors.text, fontSize: 17, backgroundColor: colors.material, borderWidth: 1,
    borderColor: colors.glassBorder, borderRadius: 10, minHeight: 48, paddingHorizontal: 12, paddingVertical: 10 },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  button: { alignSelf: 'flex-start', minHeight: 44, justifyContent: 'center', paddingHorizontal: 14,
    paddingVertical: 10, backgroundColor: colors.materialStrong, borderRadius: 10, flexShrink: 1 },
  buttonText: { color: colors.cyan, fontSize: 16, fontWeight: '600', flexShrink: 1 },
  disabled: { opacity: 0.5 },
  card: { backgroundColor: colors.material, borderRadius: 16, padding: 16, gap: 10 },
  ready: { borderColor: colors.glassBorder, borderWidth: 1, borderRadius: 12, padding: 14, gap: 10 },
});
