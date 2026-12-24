import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { AppState } from 'react-native';
import { useFocusEffect } from 'expo-router';
import {
  createFleetOperationRequestId, getFleetAccountVersion, getFleetOperations,
  subscribeFleetAccount, writeFleetOperation,
} from '../lib/cloudSync';
import type {
  FleetOperationCommand, FleetOperationsMode, FleetOperationsResult, FleetOperationsSnapshot,
} from '../lib/fleetOperationsModel';
import { formatString, strings } from '../lib/strings';

const copy = strings.operations;
type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;
export type FleetOperationDraft = DistributiveOmit<FleetOperationCommand, 'request_id' | 'expected_fleet_id'>;
type Scope = { account: number; mode: FleetOperationsMode; generation: number };
type View = { scope: Scope; result: FleetOperationsResult<FleetOperationsSnapshot> };
type Prepared = { command: FleetOperationDraft } | { notice: string } | null;
type Pending = { scope: Scope; command: FleetOperationCommand };

const isPrivacyExit = (command: FleetOperationDraft) => command.mode === 'driver'
  && (command.action === 'check_out' || command.action === 'cancel_pickup' || command.action === 'set_location_sharing' && !command.enabled);
function actionLabel(command: FleetOperationCommand): string {
  switch (command.action) {
    case 'register_truck': return copy.addTruck;
    case 'check_in': return copy.checkIn;
    case 'check_out': return copy.checkOut;
    case 'request_relief': return copy.requestRelief;
    case 'close_relief': return copy.closeRelief;
    case 'acknowledge_relief': return copy.acknowledgeRelief;
    case 'assign_relief': return copy.assignRelief;
    case 'withdraw_handoff': return copy.withdrawHandoff;
    case 'accept_handoff': return copy.acceptHandoff;
    case 'decline_handoff': return copy.declineHandoff;
    case 'complete_handoff': return copy.completeHandoff;
    case 'set_availability': return command.availability === 'break' ? copy.takeBreak : copy.markAvailable;
    case 'set_location_sharing': return command.enabled ? copy.allowLocation : copy.stopLocation;
    case 'update_location': return copy.updateLocation;
    case 'start_trip': return copy.startTrip;
    case 'end_trip': return command.needs_pickup ? copy.requestPickup : copy.endTrip;
    case 'allow_pickup_offer': return copy.allowPickupOffer;
    case 'offer_pickup': return copy.offerPickup;
    case 'withdraw_pickup': return copy.withdrawPickup;
    case 'accept_pickup_ride': return copy.acceptRide;
    case 'decline_pickup_ride': return copy.declineRide;
    case 'acknowledge_pickup': return copy.acknowledgePickup;
    case 'confirm_pickup': return copy.confirmPickup;
    case 'cancel_pickup': return copy.cancelPickup;
    case 'add_fuel': return copy.addFuel;
  }
}
function obsoleteLocationRequest(command: FleetOperationCommand, snapshot: FleetOperationsSnapshot): boolean {
  if (command.action !== 'update_location'
    && !(command.action === 'set_location_sharing' && command.enabled)) return false;
  const checkin = snapshot.checkins.find(row => row.id === command.checkin_id && row.driver_id === snapshot.viewer.driver_id);
  return !checkin || checkin.location_revision !== command.location_revision
    || command.action === 'update_location' && !checkin.location_sharing;
}
function obsoletePrivacyExit(command: FleetOperationCommand, snapshot: FleetOperationsSnapshot): boolean {
  if (command.action !== 'check_out'
    && !(command.action === 'set_location_sharing' && !command.enabled)) return false;
  const checkin = snapshot.checkins.find(row => row.id === command.checkin_id && row.driver_id === snapshot.viewer.driver_id);
  return !checkin || command.action === 'set_location_sharing' && checkin.location_revision !== command.location_revision;
}
// Retire stale pickup actions without claiming the missing response was a success.
function obsoletePickupRequest(command: FleetOperationCommand, snapshot: FleetOperationsSnapshot): boolean {
  if (command.action === 'accept_pickup_ride' || command.action === 'decline_pickup_ride' || command.action === 'withdraw_pickup') {
    const ride = snapshot.rides?.find(row => row.id === command.ride_id && row.trip_id === command.trip_id);
    if (!ride) return true; // Removed, replaced or no longer supported by the server.
    const shift = snapshot.checkins.find(row => row.id === command.checkin_id);
    if (command.action === 'withdraw_pickup') {
      return shift?.driver_id !== ride.rider_driver_id || shift.pickup?.trip_id !== ride.trip_id;
    }
    return shift?.driver_id !== ride.driver_id || snapshot.viewer.driver_id !== ride.driver_id
      || command.action === 'accept_pickup_ride' && ride.accepted_at !== null;
  }
  if (command.action !== 'allow_pickup_offer' && command.action !== 'offer_pickup' && command.action !== 'cancel_pickup') return false;
  const pickup = snapshot.checkins.find(row => row.id === command.checkin_id
    && (command.mode === 'manager' || row.driver_id === snapshot.viewer.driver_id))?.pickup;
  if (pickup?.trip_id !== command.trip_id) return true;
  if (command.action === 'cancel_pickup') return false;
  if (!snapshot.rides) return true;
  if (command.action === 'allow_pickup_offer') return pickup.offers_allowed !== false;
  // A handoff can return the exact same truck trip to the same driver's shift.
  const operator = snapshot.checkins.find(row => row.id === command.ride_checkin_id);
  return pickup.offers_allowed !== true || operator?.availability !== 'on_trip'
    || operator.relief_revision !== command.ride_relief_revision
    || !snapshot.active_trips.some(row => row.id === command.ride_trip_id && row.driver_id === operator.driver_id)
    || snapshot.rides.some(row => row.trip_id === command.trip_id || row.ride_trip_id === command.ride_trip_id);
}
function samePrivacyExit(pending: FleetOperationCommand, next: FleetOperationDraft): boolean {
  if (pending.action === 'cancel_pickup' && next.action === 'cancel_pickup') {
    return pending.checkin_id === next.checkin_id && pending.trip_id === next.trip_id;
  }
  if (pending.action === 'check_out' && next.action === 'check_out') return pending.checkin_id === next.checkin_id;
  return pending.action === 'set_location_sharing' && !pending.enabled
    && next.action === 'set_location_sharing' && !next.enabled
    && pending.checkin_id === next.checkin_id && pending.location_revision === next.location_revision;
}
function sharingRetryBlocked(command: FleetOperationCommand, pending: Pending[]): boolean {
  if (command.action === 'allow_pickup_offer' || command.action === 'accept_pickup_ride') {
    return pending.some(({ command: exit }) => (exit.action === 'check_out'
      || command.action === 'allow_pickup_offer' && exit.action === 'cancel_pickup' && exit.trip_id === command.trip_id)
      && exit.checkin_id === command.checkin_id);
  }
  if (command.action !== 'update_location'
    && !(command.action === 'set_location_sharing' && command.enabled)) return false;
  return pending.some(entry => entry.command.action !== 'cancel_pickup' && isPrivacyExit(entry.command)
    && 'checkin_id' in entry.command && entry.command.checkin_id === command.checkin_id);
}

export function fleetOperationMessage(result: Exclude<FleetOperationsResult<unknown>, { status: 'ready' }>): string {
  if (result.status === 'rejected') {
    switch (result.reason) {
      case 'checkin_changed': return copy.errors.shiftChanged;
      case 'relief_changed': return copy.reliefChanged;
      case 'relief_pending': return copy.reliefPending;
      case 'handoff_changed': return copy.handoffChanged;
      case 'replacement_unavailable': return copy.replacementUnavailable;
      case 'pickup_pending': return copy.pickupPending;
      case 'pickup_changed': return copy.pickupChanged;
      case 'location_changed': return copy.errors.locationChanged;
      case 'fleet_changed': case 'membership_changed': case 'request_scope_changed': return copy.errors.fleetChanged;
      case 'not_checked_in': return copy.errors.notCheckedIn;
      case 'already_checked_in': return copy.errors.alreadyCheckedIn;
      case 'driver_unavailable': return copy.errors.unavailableDriver;
      case 'truck_unavailable': return copy.errors.truckUnavailable;
      case 'trip_active': return copy.errors.tripActive;
      case 'trip_not_active': case 'trip_not_found': return copy.errors.tripNotActive;
      case 'location_sharing_off': return copy.errors.locationOff;
      case 'odometer_reversed': return copy.errors.odometerReversed;
      case 'operations_rate_limited': return copy.errors.rateLimited;
      case 'invalid_request': case 'invalid_location': case 'invalid_odometer': return copy.validation;
      default: return copy.rejected;
    }
  }
  return ({ disabled: copy.disabled, signed_out: copy.signedOut, expired: copy.expired,
    email_unverified: copy.emailUnverified, not_owner: copy.notOwner, not_in_fleet: copy.notInFleet,
    unavailable: copy.unavailable, uncertain: copy.uncertain, account_changed: copy.accountChanged })[result.status];
}

/** Work data and unresolved requests stay in foreground, account-scoped memory. Mutations are never retried automatically. */
export function useFleetOperations(mode: FleetOperationsMode, expectedFleetId?: string, editing = false, overview = false) {
  const account = useSyncExternalStore(subscribeFleetAccount, getFleetAccountVersion, getFleetAccountVersion);
  const context = useRef({ account, mode, expectedFleetId, editing });
  context.current = { account, mode, expectedFleetId, editing };
  const generation = useRef(0), focused = useRef(false), active = useRef(AppState.currentState === 'active');
  const request = useRef<object | null>(null), needsRefresh = useRef(false);
  // One unresolved update plus at most one location removal, pickup cancellation and checkout.
  // Repeating either privacy exit retries its exact UUID rather than adding work.
  const uncertain = useRef<Pending[]>([]);
  const permissionPause = useRef<object | null>(null);
  const viewRef = useRef<View | null>(null);
  const [view, setView] = useState<View | null>(null);
  const [busy, setBusy] = useState(false), [blocked, setBlocked] = useState(false), [message, setMessage] = useState<string | null>(null);
  // The foreground session doubles as the read token. Stopping detaches a
  // late response without cancelling a manual operation or resending a write.
  const dispatch = useRef<{ scope: Scope; fleet: string } | null>(null);
  const [dispatchOn, setDispatchOn] = useState(false), [checking, setChecking] = useState(false);
  const [dispatchInterrupted, setDispatchInterrupted] = useState(false);
  const stopDispatch = useCallback(() => {
    if (request.current === dispatch.current) request.current = null;
    dispatch.current = null;
    setChecking(false); setDispatchOn(false);
  }, []);

  const capture = useCallback((): Scope => ({ account: context.current.account, mode: context.current.mode, generation: generation.current }), []);
  const current = useCallback((scope: Scope) => focused.current && active.current
    && scope.account === getFleetAccountVersion() && scope.account === context.current.account
    && scope.mode === context.current.mode && scope.generation === generation.current, []);
  const adopt = useCallback((scope: Scope, result: FleetOperationsResult<FleetOperationsSnapshot>) => {
    if (!current(scope)) return;
    const expected = context.current.expectedFleetId ?? dispatch.current?.fleet;
    const checked: FleetOperationsResult<FleetOperationsSnapshot> = result.status === 'ready'
      && expected && result.data.fleet.id !== expected
      ? { status: 'rejected', reason: 'fleet_changed' } : result;
    if (dispatch.current && checked.status !== 'ready') {
      stopDispatch();
      setDispatchInterrupted(checked.status === 'unavailable');
    }
    const next = { scope, result: checked };
    viewRef.current = next; setView(next);
    if (checked.status === 'ready') {
      if (uncertain.current.some(pending => pending.command.expected_fleet_id !== checked.data.fleet.id)) {
        uncertain.current = []; setMessage(copy.errors.fleetChanged);
      } else {
        const retiredLocation = uncertain.current.some(pending => obsoleteLocationRequest(pending.command, checked.data));
        const retiredExit = uncertain.current.some(pending => obsoletePrivacyExit(pending.command, checked.data));
        const retiredPickup = uncertain.current.some(pending => obsoletePickupRequest(pending.command, checked.data));
        if (retiredLocation || retiredExit || retiredPickup) {
          // The changed shift/revision fences the old mutation out. Retire its
          // payload without resending it or claiming its earlier result.
          uncertain.current = uncertain.current.filter(pending => !obsoleteLocationRequest(pending.command, checked.data)
            && !obsoletePrivacyExit(pending.command, checked.data) && !obsoletePickupRequest(pending.command, checked.data));
          setMessage([retiredLocation ? copy.locationRequestRetired : '', retiredExit ? copy.privacyExitRetired : '',
            retiredPickup ? copy.pickupRetryRetired : ''].filter(Boolean).join(' '));
        }
      }
      needsRefresh.current = false; setBlocked(uncertain.current.length > 0);
    } else if (['signed_out', 'expired', 'not_owner', 'not_in_fleet', 'email_unverified', 'account_changed'].includes(checked.status)
      || checked.status === 'rejected' && checked.reason === 'fleet_changed') {
      uncertain.current = []; needsRefresh.current = false; setBlocked(false);
    }
  }, [current, stopDispatch]);
  const clear = useCallback(() => {
    stopDispatch();
    setDispatchInterrupted(false);
    generation.current++; request.current = null; viewRef.current = null; needsRefresh.current = false;
    uncertain.current = []; permissionPause.current = null;
    setView(null); setBusy(false); setBlocked(false); setMessage(null);
  }, [stopDispatch]);
  const read = useCallback(async (scope: Scope) => {
    try { return await getFleetOperations(scope.mode); }
    catch { return { status: 'unavailable' } as const; }
  }, []);
  const checkDispatch = useCallback((session: NonNullable<typeof dispatch.current>) => {
    const latest = viewRef.current;
    if (session !== dispatch.current || request.current || context.current.editing
      || !current(session.scope) || session.scope.mode !== 'manager' || needsRefresh.current || uncertain.current.length
      || latest?.result.status !== 'ready' || latest.result.data.fleet.id !== session.fleet) return;
    request.current = session;
    setChecking(true);
    void read(session.scope).then(result => {
      if (request.current !== session || dispatch.current !== session || !current(session.scope)) return;
      request.current = null;
      setChecking(false);
      adopt(session.scope, result);
    });
  }, [adopt, current, read]);
  const startDispatch = useCallback((snapshot: FleetOperationsSnapshot) => {
    const latest = viewRef.current;
    if (dispatch.current || request.current || context.current.editing || needsRefresh.current || uncertain.current.length
      || latest?.result.status !== 'ready' || latest.result.data !== snapshot || snapshot.viewer.role !== 'manager'
      || latest.scope.mode !== 'manager' || !current(latest.scope)) return;
    const session = { scope: latest.scope, fleet: snapshot.fleet.id };
    dispatch.current = session;
    setDispatchOn(true);
    checkDispatch(session);
  }, [checkDispatch, current]);
  useEffect(() => {
    const session = dispatch.current;
    if (!session || !dispatchOn || editing || busy || blocked || checking || view?.result.status !== 'ready') return;
    // Schedule from completion, never on a repeating interval. An unresolved
    // write must still be reviewed and retried by the user.
    const timer = setTimeout(() => checkDispatch(session), 30_000);
    return () => clearTimeout(timer);
  }, [dispatchOn, editing, busy, blocked, checking, view, checkDispatch]);
  const refresh = useCallback(() => {
    const scope = capture();
    if (!current(scope) || request.current) return;
    setDispatchInterrupted(false);
    const token = {}; request.current = token;
    viewRef.current = null; setView(null); setBusy(true); setMessage(null);
    void read(scope).then(result => {
      if (request.current === token) adopt(scope, result);
    }).finally(() => {
      if (request.current !== token) return;
      request.current = null;
      if (current(scope)) setBusy(false);
    });
  }, [adopt, capture, current, read]);

  useFocusEffect(useCallback(() => {
    focused.current = true; active.current = AppState.currentState === 'active';
    const subscription = AppState.addEventListener('change', state => {
      active.current = state === 'active';
      if (state === 'inactive' && request.current && permissionPause.current === request.current) {
        // Hide the view during the native permission sheet. Backgrounding or an
        // account/mode change still destroys this bounded, explicitly requested operation.
        setView(null);
      } else if (active.current) {
        if (request.current && permissionPause.current === request.current && viewRef.current && current(viewRef.current.scope)) {
          setView(viewRef.current);
        } else refresh();
      } else clear();
    });
    refresh();
    return () => { focused.current = false; subscription.remove(); clear(); };
  }, [account, mode, expectedFleetId, clear, current, refresh]));

  const remember = useCallback((scope: Scope, command: FleetOperationCommand) => {
    if (!uncertain.current.some(pending => pending.command.request_id === command.request_id)) {
      uncertain.current = [...uncertain.current, { scope, command }];
    }
    needsRefresh.current = true; setBlocked(true);
  }, []);

  const retryUncertain = useCallback(async (requestId: string) => {
    const pending = uncertain.current.find(entry => entry.command.request_id === requestId);
    const latest = viewRef.current;
    if (!pending || request.current || needsRefresh.current || !current(pending.scope)
      || sharingRetryBlocked(pending.command, uncertain.current)
      || latest?.result.status !== 'ready' || latest.result.data.fleet.id !== pending.command.expected_fleet_id) return;
    const token = {}; request.current = token; setBusy(true); setMessage(null);
    try {
      // Only an explicit retry sends this original command and UUID. A receipt
      // can resolve it after a privacy exit without applying the operation again.
      const result = await writeFleetOperation(pending.command, pending.scope.account);
      if (request.current !== token || !current(pending.scope)) return;
      setMessage(result.status === 'ready' ? copy.saved : fleetOperationMessage(result));
      if (result.status !== 'ready' && result.status !== 'rejected') {
        needsRefresh.current = true; setBlocked(true);
        if (['signed_out', 'expired', 'not_owner', 'not_in_fleet', 'email_unverified', 'account_changed', 'disabled'].includes(result.status)) {
          adopt(pending.scope, result as FleetOperationsResult<FleetOperationsSnapshot>);
        }
        return;
      }
      uncertain.current = uncertain.current.filter(entry => entry.command.request_id !== requestId);
      setBlocked(uncertain.current.length > 0);
      const updated = await read(pending.scope);
      if (request.current === token) adopt(pending.scope, updated);
    } catch {
      if (request.current === token && current(pending.scope)) {
        needsRefresh.current = true; setBlocked(true); setMessage(copy.uncertain);
      }
    } finally {
      if (request.current === token) { request.current = null; if (current(pending.scope)) setBusy(false); }
    }
  }, [adopt, current, read]);

  const perform = useCallback(async (snapshot: FleetOperationsSnapshot,
    prepare: (isCurrent: () => boolean) => Prepared | Promise<Prepared>,
    options: { allowPermissionPause?: boolean; privacyExit?: boolean } = {}): Promise<boolean> => {
    const scope = capture();
    const sameView = () => current(scope) && viewRef.current?.result.status === 'ready'
      && viewRef.current.result.data === snapshot;
    if (!sameView() || request.current || needsRefresh.current || uncertain.current.length > 0 && !options.privacyExit) return false;
    const token = {}; request.current = token; setBusy(true); setMessage(null);
    if (options.allowPermissionPause) permissionPause.current = token;
    let dispatched = false;
    let sentCommand: FleetOperationCommand | null = null;
    try {
      const prepared = await prepare(sameView);
      if (permissionPause.current === token) permissionPause.current = null;
      if (!sameView() || request.current !== token || !prepared) return false;
      if ('notice' in prepared) { setMessage(prepared.notice); return false; }
      if (prepared.command.mode !== scope.mode) return false;
      if (options.privacyExit && !isPrivacyExit(prepared.command)) return false;
      if (uncertain.current.length > 0) {
        if (!isPrivacyExit(prepared.command)) return false;
        const pendingExit = uncertain.current.find(entry => samePrivacyExit(entry.command, prepared.command));
        if (pendingExit) {
          request.current = null; setBusy(false);
          await retryUncertain(pendingExit.command.request_id);
          return false;
        }
        if (uncertain.current.length >= 4) return false;
      }
      // The displayed fleet and shift are preconditions, never authority. The server resolves both independently.
      const command = { ...prepared.command, expected_fleet_id: snapshot.fleet.id,
        request_id: createFleetOperationRequestId() } as FleetOperationCommand;
      if (!sameView()) return false;
      sentCommand = command;
      dispatched = true;
      const result = await writeFleetOperation(command, scope.account);
      if (!sameView() || request.current !== token) return false;
      if (result.status === 'ready') {
        setMessage(copy.saved);
        const updated = await read(scope);
        if (request.current === token) adopt(scope, updated);
        return current(scope);
      }
      setMessage(fleetOperationMessage(result));
      if (result.status === 'uncertain') {
        remember(scope, command);
      } else if (['signed_out', 'expired', 'not_owner', 'not_in_fleet', 'email_unverified', 'account_changed', 'disabled'].includes(result.status)) {
        adopt(scope, result as FleetOperationsResult<FleetOperationsSnapshot>);
      } else if (result.status === 'rejected') {
        // A known rejection can refresh state, but never retries the mutation.
        const updated = await read(scope);
        if (request.current === token) adopt(scope, updated);
      }
      return false;
    } catch {
      if (current(scope) && request.current === token) {
        setMessage(dispatched ? copy.uncertain : copy.unavailable);
        if (dispatched && sentCommand) remember(scope, sentCommand);
      }
      return false;
    } finally {
      if (permissionPause.current === token) permissionPause.current = null;
      if (request.current === token) { request.current = null; if (current(scope)) setBusy(false); }
    }
  }, [adopt, capture, current, read, remember, retryUncertain]);

  const isCurrent = useCallback((snapshot: FleetOperationsSnapshot) => !!viewRef.current
    && current(viewRef.current.scope) && viewRef.current.result.status === 'ready'
    && viewRef.current.result.data === snapshot, [current]);

  const revalidate = useCallback(async (snapshot: FleetOperationsSnapshot): Promise<FleetOperationsSnapshot | null> => {
    const scope = capture();
    if (!isCurrent(snapshot) || request.current) return null;
    const token = {}; request.current = token; setBusy(true);
    try {
      const result = await read(scope);
      if (request.current !== token || !current(scope)) return null;
      const checked: FleetOperationsResult<FleetOperationsSnapshot> = result.status === 'ready'
        && result.data.fleet.id !== snapshot.fleet.id ? { status: 'rejected', reason: 'fleet_changed' } : result;
      adopt(scope, checked);
      const updated = viewRef.current?.result;
      return updated?.status === 'ready' && isCurrent(updated.data) ? updated.data : null;
    } finally {
      if (request.current === token) { request.current = null; if (current(scope)) setBusy(false); }
    }
  }, [adopt, capture, current, isCurrent, read]);

  const result = view && current(view.scope) ? view.result : null;
  const pickupUpdating = mode === 'driver' && overview && !editing && !blocked && !busy
    && result?.status === 'ready' && result.data.viewer.role === 'driver'
    && (result.data.checkins.some(row => row.driver_id === result.data.viewer.driver_id && row.pickup)
      || !!result.data.rides?.some(ride => ride.driver_id === result.data.viewer.driver_id));
  useEffect(() => {
    if (!pickupUpdating || view?.result.status !== 'ready') return;
    // An automatic driver read never holds the write lock. Checkout, location
    // removal, manual refresh and confirmations take priority over a slow read.
    const { scope, result: { data } } = view;
    let retired = false;
    const stillWaiting = () => !retired && viewRef.current === view && current(scope)
      && !context.current.editing && !request.current && !needsRefresh.current && !uncertain.current.length;
    const timer = setTimeout(async () => {
      if (!stillWaiting()) return;
      const next = await read(scope);
      if (!stillWaiting()) return;
      if (next.status === 'ready') {
        if (next.data.fleet.id !== data.fleet.id || next.data.viewer.role !== 'driver'
          || next.data.viewer.driver_id !== data.viewer.driver_id) {
          adopt(scope, { status: 'rejected', reason: 'fleet_changed' });
          return;
        }
        if (Date.parse(next.data.as_of) < Date.parse(data.as_of)) {
          adopt(scope, { status: 'unavailable' });
          return;
        }
      }
      // Another check requires an open pickup or an offer for this driver.
      adopt(scope, next);
    }, 30_000);
    return () => { retired = true; clearTimeout(timer); };
  }, [adopt, current, pickupUpdating, read, view]);
  const pendingRetries = !needsRefresh.current && result?.status === 'ready' ? uncertain.current.map(pending => ({
    requestId: pending.command.request_id, label: copy.retrySame + ' · ' + actionLabel(pending.command),
    action: pending.command.action,
    rideConsent: pending.command.action === 'accept_pickup_ride'
      ? formatString(copy.rideConsent, { seats: pending.command.seats, minutes: pending.command.eta_minutes }) : null,
    disabled: sharingRetryBlocked(pending.command, uncertain.current),
  })) : [];
  return { result, snapshot: result?.status === 'ready' ? result.data : null, refresh, perform, isCurrent, revalidate, retryUncertain,
    pendingRetries, privacyExitBlocked: needsRefresh.current, busy: busy || checking, blocked, message,
    dispatchOn, checking, dispatchInterrupted, startDispatch, stopDispatch, pickupUpdating };
}
