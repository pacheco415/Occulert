import React, { useEffect, useState } from 'react';
import { ActivityIndicator, Alert, Linking, StyleSheet, Text, TextInput, TouchableOpacity, View } from 'react-native';
import { fleetActivity, managerRoster, recentFleetStops, rosterGroups, type ActivityPeriod } from '../lib/fleetActivity';
import { useRouter } from 'expo-router';
import { colors } from '../constants/theme';
import { formatString, strings } from '../lib/strings';
import { requestFleetLocation } from '../lib/fleetLocation';
import { compareFleetTimes, managerPickupStops, pickupWaitMinutes } from '../lib/fleetPickupStops';
import type { FleetCheckIn, FleetPickup, FleetPickupRide, FleetOperationTrip, FleetOperationsMode, FleetOperationsSnapshot, FleetOperationsTruck } from '../lib/fleetOperationsModel';
import { fleetOperationMessage, useFleetOperations, type FleetOperationDraft } from '../hooks/useFleetOperations';

const copy = strings.operations;
type Tab = 'overview' | 'people' | 'trucks' | 'activity';
type Form = { kind: 'truck' | 'trip' | 'arrival' | 'fuel'; proof: FleetOperationsSnapshot;
  draft: { initialTruck: string };
  truckId: string; tripId: string; unit: 'gallons' | 'liters'; fields: Record<string, string> };

type RideDraft = { proof: FleetOperationsSnapshot; id: string; minutes: string; seats: string; invalid: boolean };

function Button({ label, accessibilityLabel = label, onPress, disabled = false, primary = false, selected = false }: {
  label: string; accessibilityLabel?: string; onPress: () => void; disabled?: boolean; primary?: boolean; selected?: boolean;
}) {
  return <TouchableOpacity accessibilityRole="button" accessibilityLabel={accessibilityLabel}
    accessibilityState={{ disabled, selected }} disabled={disabled} onPress={onPress}
    style={[styles.button, primary && styles.primaryButton, selected && styles.selectedButton, disabled && styles.disabled]}>
    <Text style={[styles.buttonText, primary && styles.primaryButtonText]}>{label}</Text>
  </TouchableOpacity>;
}
function Field({ label, value, onChange, numeric = false, multiline = false, maxLength = 160, disabled = false }: {
  label: string; value: string; onChange: (value: string) => void; numeric?: boolean; multiline?: boolean; maxLength?: number; disabled?: boolean;
}) {
  return <View style={styles.field}>
    <Text style={styles.label}>{label}</Text>
    <TextInput accessibilityLabel={label} value={value} onChangeText={onChange} editable={!disabled}
      keyboardType={numeric ? 'decimal-pad' : 'default'} autoCorrect={!numeric} multiline={multiline}
      maxLength={maxLength} style={[styles.input, multiline && styles.notes]} />
  </View>;
}
function Stat({ label, value }: { label: string; value: number }) {
  return <View accessible style={styles.stat}><Text style={styles.statValue}>{value}</Text><Text style={styles.statLabel}>{label}</Text></View>;
}
function Badge({ label, highlighted = false }: { label: string; highlighted?: boolean }) {
  return <View style={[styles.badge, highlighted && styles.badgeHighlighted]}><Text style={styles.badgeText}>{label}</Text></View>;
}
const time = (value: string) => new Date(value).toLocaleString();
const availability = (checkin?: FleetCheckIn) => !checkin ? copy.offShift
  : checkin.relief ? copy.reliefTitle
  : checkin.pickup ? copy.waitingPickup
  : checkin.availability === 'on_trip' ? copy.onTrip : checkin.availability === 'break' ? copy.onBreak : copy.available;
const tripStatus = (trip: FleetOperationTrip) => ({ active: copy.onTrip, completed: copy.completed,
  checked_out: copy.checkedOutTrip, membership_changed: copy.membershipChangedTrip })[trip.status];
function confirmParked(onPress: () => void, notice = '') {
  Alert.alert(copy.requestRelief, copy.reliefConsent + '\n\n' + copy.reliefHint + notice, [
    { text: copy.cancel, style: 'cancel' }, { text: copy.parkedRelief, onPress },
  ]);
}

function confirmHandoff(label: string, detail: string, onPress: () => void) {
  Alert.alert(label, detail, [{ text: copy.cancel, style: 'cancel' }, { text: label, onPress }]);
}

// An estimate is relative to the acceptance timestamp, never to the phone clock or refresh time.
function RideSummary({ data, ride }: { data: FleetOperationsSnapshot; ride: FleetPickupRide }) {
  const trip = data.active_trips.find(row => row.id === ride.ride_trip_id && row.driver_id === ride.driver_id);
  if (!trip) return null;
  const unit = data.trucks.find(row => row.id === trip.truck_id)?.unit_number || copy.unknownTruck;
  const eta = ride.accepted_at && ride.eta_minutes !== null
    ? Date.parse(ride.accepted_at) + ride.eta_minutes * 60_000 : null;
  return <View style={styles.match} accessibilityLiveRegion="polite">
    <Text style={styles.route}>{formatString(copy.pickupMatchUnit, { unit, driver: trip.driver_name || copy.unknownDriver })}</Text>
    {ride.accepted_at && eta !== null && ride.seats !== null ? <>
      <Text style={styles.detail}>{formatString(copy.rideAccepted, { time: time(ride.accepted_at), seats: ride.seats })}</Text>
      <Text style={styles.route}>{formatString(copy.rideEta, { time: new Date(eta).toLocaleString() })}</Text>
      <Text style={styles.small}>{formatString(copy.updated, { time: time(data.as_of) })}</Text>
      {eta <= Date.parse(data.as_of) && <Text style={styles.notice}>{copy.rideOverdue}</Text>}
    </> : <Text style={styles.detail}>{formatString(copy.ridePending, { time: time(ride.offered_at) })}</Text>}
    <Text style={styles.small}>{copy.rideContact}</Text>
  </View>;
}

type Roster = ReturnType<typeof managerRoster>;

function ReplacementPicker({ roster, disabled, assign, cancel }: {
  roster: Roster; disabled: boolean; cancel: () => void;
  assign: (replacementCheckinId: string, name: string) => void;
}) {
  const [search, setSearch] = useState('');
  const query = search.trim().toLocaleLowerCase();
  const candidates = roster.flatMap(({ driver, checkin: shift, available }) => {
    const name = driver.name?.trim() || copy.unknownDriver;
    if (!available || !shift || !name.toLocaleLowerCase().includes(query)) return [];
    return [{ id: shift.id, name, label: formatString(copy.replacementShift, { driver: name, time: time(shift.checked_in_at) }) }];
  });
  return <View style={styles.picker}>
    <Field label={copy.findReplacement} value={search} onChange={setSearch} disabled={disabled} />
    {!candidates.length && <Text style={styles.detail}>{copy.noReplacement}</Text>}
    {candidates.map(item => <Button key={item.id} label={item.label} disabled={disabled}
      onPress={() => assign(item.id, item.name)} />)}
    <Button label={copy.cancel} onPress={cancel} />
  </View>;
}

// Dispatch refreshes replace rows, never the local search. Leaving People
// unmounts this component, discarding both the text and the selected filter.
function ManagerPeople({ roster, shiftStatus, sharedLocation }: {
  roster: Roster; shiftStatus: (row?: FleetCheckIn) => string;
  sharedLocation: (row: FleetCheckIn) => React.ReactNode;
}) {
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<keyof ReturnType<typeof rosterGroups>>('allDrivers');
  if (!roster.length) return <Text style={styles.detail}>{copy.noPeople}</Text>;
  const groups = rosterGroups(roster, search);
  return <>
    <View style={styles.field}>
      <Text style={styles.label}>{copy.searchPeople}</Text>
      <TextInput accessibilityLabel={copy.searchPeople} value={search} onChangeText={setSearch} autoCorrect={false}
        autoCapitalize="none" maxLength={160} returnKeyType="search" style={styles.input} />
      {!!search && <Button label={copy.clearUnit} onPress={() => setSearch('')} />}
    </View>
    <View style={styles.tabs}>
      {(['allDrivers', 'checkedIn', 'available'] as const).map(key =>
        <Button key={key} label={formatString(copy.rosterCount, { label: copy[key], count: groups[key].length })}
          selected={filter === key} onPress={() => setFilter(key)} />)}
    </View>
    <Text style={styles.small}>{copy.statusNote}</Text>
    {!groups[filter].length && <Text accessibilityLiveRegion="polite" style={styles.detail}>{copy.noPeopleMatch}</Text>}
    {groups[filter].map(({ driver, checkin, trip, unit }) => <View key={driver.id} style={styles.card}>
      <View style={styles.row}><Text style={styles.cardTitle}>{driver.name || copy.unknownDriver}</Text>
        <Badge label={driver.active ? shiftStatus(checkin) : copy.rosterInactive} highlighted={!!checkin} /></View>
      {checkin && <Text style={styles.small}>{time(checkin.checked_in_at)}</Text>}
      {trip && <><Text style={styles.detail}>{unit || copy.unknownTruck}</Text>
        <Text style={styles.route}>{formatString(copy.tripRoute, { origin: trip.origin, destination: trip.destination })}</Text></>}
      {checkin && sharedLocation(checkin)}
    </View>)}
  </>;
}

// Keep the query local to the visible board. Dispatch can replace the data
// without interrupting a search, while leaving Activity drops the query.
function TruckActivity({ data, renderTrip }: {
  data: FleetOperationsSnapshot; renderTrip: (trip: FleetOperationTrip) => React.ReactElement;
}) {
  const [search, setSearch] = useState('');
  const [period, setPeriod] = useState<ActivityPeriod>('rangeAll');
  const { query, units, history, trips, fuel, totals } = fleetActivity(data, search, period);
  const filtered = !!query || period !== 'rangeAll';
  const tripsById = new Map(trips.map(row => [row.id, row]));
  const names = new Map(data.drivers.map(row => [row.id, row.name]));
  return <>
    <View style={styles.field}>
      <Text style={styles.label}>{copy.searchUnit}</Text>
      <TextInput accessibilityLabel={copy.searchUnit} value={search} onChangeText={setSearch} autoCorrect={false}
        autoCapitalize="none" maxLength={40} returnKeyType="search" style={styles.input} />
      {!!search && <Button label={copy.clearUnit} onPress={() => setSearch('')} />}
    </View>
    <View style={styles.tabs}>
      {(['rangeAll', 'rangeDay', 'rangeWeek', 'rangeMonth'] as const).map(range =>
        <Button key={range} label={copy[range]} selected={period === range} onPress={() => setPeriod(range)} />)}
    </View>
    <Text style={styles.small}>{copy.historyLimit}</Text>
    {period !== 'rangeAll' && <Text style={styles.small}>{copy.periodNote}</Text>}
    {filtered && !history.length && !trips.length && !fuel.length &&
      <Text accessibilityLiveRegion="polite" style={styles.detail}>{query ? copy.noUnitActivity : copy.noPeriodActivity}</Text>}
    {totals && <View style={styles.handoffBox}>
      <Text accessibilityRole="header" style={styles.route}>{formatString(copy.activityTotals,
        { arrivals: totals.arrivals, stops: fuel.length })}</Text>
      {!!fuel.length && <>
        <Text style={styles.small}>{formatString(copy.amountCoverage, { count: totals.withAmount, total: fuel.length })}</Text>
        {(['gallons', 'liters'] as const).map(unit => totals[unit] > 0 && <Text key={unit} style={styles.route}>
          {formatString(copy.fuelAmount, { amount: Number(totals[unit].toPrecision(12)), unit: copy[unit] })}
        </Text>)}
        <Text style={styles.small}>{formatString(copy.costCoverage, { count: totals.withCost, total: fuel.length })}</Text>
        {totals.withCost > 0 && <Text style={styles.route}>{formatString(copy.fuelCost, { amount: totals.cost.toFixed(2) })}</Text>}
      </>}
    </View>}
    {history.length > 0 && <>
      <Text accessibilityRole="header" style={styles.heading}>{copy.handoffHistory}</Text>
      {history.map(row => <View key={row.id} style={styles.handoffBox}>
        <Text style={styles.route}>{formatString(copy.handoffRecord, {
          from: row.from_name || copy.unknownDriver, unit: units.get(row.truck_id) || copy.unknownTruck, to: row.to_name || copy.unknownDriver,
        })}</Text>
        <Text style={styles.small}>{formatString(copy.handoffTime, { time: time(row.completed_at!) })}</Text>
      </View>)}
    </>}
    {trips.map(renderTrip)}
    {!filtered && !trips.length && <Text style={styles.detail}>{copy.noTrips}</Text>}
    {(!filtered || fuel.length > 0) && <Text accessibilityRole="header" style={styles.heading}>{copy.fuel}</Text>}
    {!filtered && !fuel.length && <Text style={styles.detail}>{copy.noFuel}</Text>}
    {fuel.map(entry => {
      // A handoff changes the trip operator. Only the fuel record identifies its author.
      const driver = data.viewer.role === 'manager' && names.get(entry.driver_id)?.trim();
      const trip = entry.trip_id ? tripsById.get(entry.trip_id) : undefined;
      return <View key={entry.id} style={styles.card}>
        <Text style={styles.cardTitle}>{units.get(entry.truck_id) || copy.unknownTruck}</Text>
        <Text style={styles.detail}>{formatString(copy.fuelRecorded, { time: time(entry.recorded_at) })}</Text>
        {!!driver && <Text style={styles.detail}>{formatString(copy.fuelBy, { driver })}</Text>}
        {trip && trip.truck_id === entry.truck_id &&
          <Text style={styles.route}>{formatString(copy.tripRoute, { origin: trip.origin, destination: trip.destination })}</Text>}
        <Text style={styles.detail}>{entry.quantity === null ? copy.notRecorded : formatString(copy.fuelAmount,
          { amount: entry.quantity, unit: entry.unit === 'liters' ? copy.liters : copy.gallons })}</Text>
        {entry.total_cost !== null && <Text style={styles.detail}>{formatString(copy.fuelCost, { amount: entry.total_cost.toFixed(2) })}</Text>}
        {entry.odometer !== null && <Text style={styles.detail}>{formatString(copy.fuelReading, { reading: entry.odometer })}</Text>}
        {!!entry.notes && <Text style={styles.detail}>{entry.notes}</Text>}
      </View>;
    })}
  </>;
}

function TripStops({ form, disabled, edit, choose }: {
  form: Form; disabled: boolean; edit: (key: string, value: string) => void;
  choose: (field: 'origin' | 'destination', value: string) => void;
}) {
  const [choice, setChoice] = useState<'origin' | 'destination' | null>(null);
  const stops = recentFleetStops(form.proof);
  return <>{(['origin', 'destination'] as const).map(field => <View key={field} style={styles.field}>
    <Field label={copy[field]} value={form.fields[field] || ''} onChange={value => edit(field, value)} disabled={disabled} />
    {!!stops.length && <Button label={field === 'origin' ? copy.recentOrigins : copy.recentDestinations}
      disabled={disabled} selected={choice === field} onPress={() => setChoice(choice === field ? null : field)} />}
    {choice === field && <View style={styles.actions}>
      {stops.map(stop => <Button key={stop} label={stop} accessibilityLabel={formatString(copy.useStop, { field: copy[field], stop })}
        disabled={disabled} onPress={() => { choose(field, stop); setChoice(null); }} />)}
    </View>}
  </View>)}</>;
}

class FieldLimitError extends Error {}

function optionalNumber(value: string | undefined, label: string, maximum: number): number | null {
  if (!value?.trim()) return null;
  if (!/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(value.trim())) throw Error('invalid_number');
  const result = Number(value);
  if (!Number.isFinite(result) || result < 0) throw Error('invalid_number');
  if (result > maximum) throw new FieldLimitError(label + ' ≤ ' + maximum.toLocaleString());
  return result;
}

// Only count requests the current board has already validated and projected.
// Older boards without relief support supply pickup requests alone.
type DispatchShift = Pick<FleetCheckIn, 'pickup'> & { relief?: { acknowledged_at: string | null } | null };
function dispatchCounts(shifts: readonly DispatchShift[]) {
  let pickups = 0, acknowledged = 0, relief = 0;
  for (const row of shifts) {
    if (row.pickup?.acknowledged_at === null) pickups++;
    else if (row.pickup?.acknowledged_at) acknowledged++;
    if (row.relief?.acknowledged_at === null) relief++;
  }
  return { pickups, acknowledged, relief };
}

type PanelProps = {
  mode: FleetOperationsMode;
  expectedFleetId?: string;
  // Keep the notice visible above the dashboard's scroll area. No second
  // subscription or copy of the current user's work data leaves the panel.
  managerLayout?: (board: React.ReactElement, notice: React.ReactNode) => React.ReactElement;
  onReviewDispatch?: (offset: number) => void;
};
export function FleetOperationsPanel({ mode, expectedFleetId, managerLayout, onReviewDispatch }: PanelProps) {
  const router = useRouter();
  const overviewTop = React.useRef(0);
  const [tab, setTab] = useState<Tab>('overview');
  const [form, setForm] = useState<Form | null>(null);
  const [rideDraft, setRideDraft] = useState<RideDraft | null>(null);
  const [pickerTrip, setPickerTrip] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const prompt = React.useRef<object | null>(null);
  const editing = !!form || !!rideDraft || !!pickerTrip || confirming;
  const work = useFleetOperations(mode, expectedFleetId, editing, tab === 'overview');
  const data = work.snapshot;
  const [formError, setFormError] = useState<string | null>(null);
  const [now, setNow] = useState(Date.now());
  const currentForm = React.useRef(form);
  const discardPrompt = React.useRef<object | null>(null);
  React.useLayoutEffect(() => {
    currentForm.current = form;
    return () => { currentForm.current = null; discardPrompt.current = null; };
  }, [form]);
  const disabled = work.busy || work.blocked;
  const privacyDisabled = work.busy || work.privacyExitBlocked;
  useEffect(() => {
    setForm(null); setFormError(null);
    setRideDraft(null); setPickerTrip(null); setConfirming(false); prompt.current = null;
  }, [data, tab]);
  useEffect(() => {
    if (!data) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 30000);
    return () => clearInterval(timer);
  }, [data]);

  // Drafts belong to one foreground board. Never revive a draft on a fresh
  // read or block the refresh needed to resolve an uncertain submission.
  const dirty = form && !work.blocked && (form.unit !== 'gallons' || form.truckId !== form.draft.initialTruck
    || Object.values(form.fields).some(Boolean));
  const draftNotice = dirty ? '\n\n' + copy.discardDraftDetail : '';
  const beforeDiscard = (proceed: () => void, action?: string) => {
    if (currentForm.current !== form || discardPrompt.current || (data && !work.isCurrent(data))) return;
    if (!form || !dirty) { proceed(); return; }
    if (work.busy) return;
    const token = {};
    discardPrompt.current = token;
    const finish = (discard: boolean) => {
      if (discardPrompt.current !== token) return;
      discardPrompt.current = null;
      if (discard && currentForm.current === form && work.isCurrent(form.proof)) proceed();
    };
    // A decision that can change availability, open Maps or request GPS
    // must identify that action explicitly on the confirmation button.
    Alert.alert(copy.discardDraftTitle, copy.discardDraftDetail, [
      { text: copy.keepEditing, style: 'cancel', onPress: () => finish(false) },
      { text: action ?? copy.discardDraft, style: 'destructive', onPress: () => finish(true) },
    ], { onDismiss: () => finish(false) });
  };
  const send = (proof: FleetOperationsSnapshot, command: FleetOperationDraft) => {
    const privacyExit = command.action === 'cancel_pickup' ? !!proof.rides : command.mode === 'driver'
      && (command.action === 'check_out' || command.action === 'set_location_sharing' && !command.enabled);
    // A dismissed form must not block checkout or stopping location sharing.
    if (!privacyExit && currentForm.current !== form) return;
    void work.perform(proof, () => ({ command }), { privacyExit });
  };
  // The dialog confirms the exact board the user reviewed. Pause automatic
  // reads until it closes, but never carry a decision over to a new board.
  const confirmBoardAction = (label: string, detail: string, command: FleetOperationDraft, title = label) => {
    const exit = command.action === 'check_out' || command.action === 'cancel_pickup' && !!data?.rides;
    if (!data || (exit ? privacyDisabled : disabled) || prompt.current || !work.isCurrent(data)) return;
    const token = {};
    prompt.current = token; setConfirming(true);
    const finish = (confirmed: boolean) => {
      if (prompt.current !== token) return;
      prompt.current = null; setConfirming(false);
      if (confirmed) { setPickerTrip(null); send(data, command); }
    };
    Alert.alert(title, detail + draftNotice, [
      { text: copy.cancel, style: 'cancel', onPress: () => finish(false) },
      { text: label, onPress: () => finish(true) },
    ], { onDismiss: () => finish(false) });
  };
  const myCheckin = data?.checkins.find(row => row.driver_id === data.viewer.driver_id);
  // Fuel can be recorded for any active unit. A trip on hold still occupies its truck.
  const fuelTrucks = data && myCheckin ? data.trucks.filter(truck => truck.active) : [];
  const tripsByTruck = new Map(data?.active_trips.map(trip => [trip.truck_id, trip] as const));
  const tripTrucks = fuelTrucks.filter(truck => !tripsByTruck.has(truck.id));
  const canStartTrip = myCheckin?.availability === 'available' && tripTrucks.length > 0;
  const beginForm = (kind: Form['kind'], truckId = '', tripId = '') => {
    if (!data || disabled || rideDraft || !work.isCurrent(data)) return;
    if (kind === 'trip' && !canStartTrip) return;
    if (kind === 'fuel' && !fuelTrucks.length) return;
    // Reopening from Overview must preserve a subsequently selected unit.
    if (form?.kind === kind && form.tripId === tripId && (tab !== 'trucks' || form.truckId === truckId)) return;
    beforeDiscard(() => {
      setFormError(null);
      setForm({ kind, proof: data, draft: { initialTruck: truckId }, truckId, tripId, unit: 'gallons', fields: {} });
    });
  };
  // Multiple keystrokes may share a render. Match the draft's identity,
  // not the previous field values or just the board that opened it.
  const updateField = (key: string, value: string) => setForm(previous => previous && previous.draft === form?.draft
    ? { ...previous, fields: { ...previous.fields, [key]: value } } : previous);
  const odometerLabel = form?.kind === 'trip' ? copy.odometerStart : form?.kind === 'arrival' ? copy.odometerEnd : copy.odometer;
  const saveForm = (needsPickup = false) => {
    if (!form || currentForm.current !== form || form.proof !== data || !work.isCurrent(data) || disabled) return;
    const fields = form.fields, checkin = data.checkins.find(row => row.driver_id === data.viewer.driver_id);
    try {
      let command: FleetOperationDraft;
      if (form.kind === 'truck') {
        if (!fields.unit?.trim()) throw Error('required');
        command = { mode: 'manager', action: 'register_truck', unit_number: fields.unit.trim(), description: fields.description?.trim() || '' };
      } else {
        if (!checkin) throw Error('checkin_required');
        const base = { mode: 'driver' as const, checkin_id: checkin.id };
        // Match the command limits before a rejected write can refresh the board and clear the draft.
        const odometer = optionalNumber(fields.odometer, odometerLabel, 10_000_000);
        if (form.kind === 'trip') {
          if (!form.truckId || !fields.origin?.trim() || !fields.destination?.trim()) throw Error('required');
          command = { ...base, action: 'start_trip', truck_id: form.truckId, origin: fields.origin.trim(), destination: fields.destination.trim(),
            odometer_start: odometer, notes: fields.notes?.trim() || '' };
        } else if (form.kind === 'arrival') {
          if (arrival && arrival.odometer_start !== null && odometer !== null && odometer < arrival.odometer_start) {
            setFormError(copy.errors.odometerReversed);
            return;
          }
          command = { ...base, action: 'end_trip', trip_id: form.tripId, odometer_end: odometer,
            ...(data.handoffs && checkin.relief_revision !== undefined ? { relief_revision: checkin.relief_revision } : {}),
            notes: fields.notes?.trim() || '', ...(needsPickup ? { needs_pickup: true } : {}) };
        } else {
          if (!form.truckId) throw Error('required');
          const quantity = optionalNumber(fields.quantity, copy.quantity, 10_000);
          if (quantity !== null && quantity <= 0) throw Error('quantity');
          const activeTrip = data.active_trips.find(row => row.driver_id === data.viewer.driver_id && row.truck_id === form.truckId);
          command = { ...base, action: 'add_fuel', truck_id: form.truckId, trip_id: activeTrip?.id ?? null,
            quantity, unit: form.unit, total_cost: optionalNumber(fields.cost, copy.totalCost, 100_000), odometer, notes: fields.notes?.trim() || '' };
        }
      }
      setFormError(null); void work.perform(form.proof, () => ({ command }));
    } catch (error) { setFormError(error instanceof FieldLimitError ? error.message : copy.validation); }
  };

  const arrival = data && form?.kind === 'arrival' && form.proof === data
    ? data.active_trips.find(row => row.id === form.tripId && row.driver_id === data.viewer.driver_id) : null;
  const stops = data && mode === 'manager' && tab === 'overview' ? managerPickupStops(data) : [];
  const waitingCount = stops.reduce((count, stop) => count + stop.requests.length, 0);
  const pickupStatus = (acknowledged: string | null) => acknowledged
    ? formatString(copy.pickupSeen, { time: time(acknowledged) }) : copy.pickupUnseen;
  const driverPickupCard = (checkin: FleetCheckIn) => {
    const pickup = checkin.pickup;
    if (!data || !pickup) return null;
    const ride = data.rides?.find(row => row.trip_id === pickup.trip_id && row.rider_driver_id === checkin.driver_id);
    const minutes = pickupWaitMinutes(data.as_of, pickup.requested_at);
    const target = { checkin_id: checkin.id, trip_id: pickup.trip_id };
    const close = (action: 'confirm_pickup' | 'cancel_pickup', label: string) =>
      confirmBoardAction(label, copy.closePickupDetail, { mode: 'driver', action, ...target });
    return <View style={styles.card} key={pickup.trip_id}>
      <View style={styles.row}>
        <Text style={styles.route}>{formatString(copy.pickupPlace, { destination: pickup.destination })}</Text>
        {minutes !== null && <Text style={styles.waitTime}>{formatString(copy.pickupWait, { minutes })}</Text>}
      </View>
      <Text style={styles.small}>{formatString(copy.pickupTime, { time: time(pickup.requested_at) })}</Text>
      <Text accessibilityLiveRegion="polite" style={styles.detail}>{pickupStatus(pickup.acknowledged_at)}</Text>
      {data.rides && pickup.offers_allowed === false && <>
        <Text style={styles.small}>{copy.pickupPrivate}</Text>
        <Button label={copy.allowPickupOffer} disabled={disabled} onPress={() =>
          confirmBoardAction(copy.allowPickupOffer, copy.pickupSharingDetail,
            { ...target, mode: 'driver', action: 'allow_pickup_offer', sharing_confirmed: true })} />
      </>}
      {data.rides && pickup.offers_allowed === true && <Text style={styles.small}>{copy.pickupSharingOn}</Text>}
      {ride && pickup.offers_allowed === true ? <RideSummary data={data} ride={ride} /> : <Text style={styles.small}>{copy.pickupHint}</Text>}
      {work.pickupUpdating && <Text style={styles.small}>{copy.pickupUpdating}</Text>}
      <View style={styles.actions}>
        <Button label={copy.confirmPickup} primary disabled={disabled} onPress={() => close('confirm_pickup', copy.confirmPickup)} />
        <Button label={copy.cancelPickup} disabled={data.rides ? privacyDisabled : disabled} onPress={() => close('cancel_pickup', copy.cancelPickup)} />
      </View>
    </View>;
  };

  const reservedTrips = new Set(data?.rides?.map(ride => ride.ride_trip_id));
  // A truck can return to the same operator on the same shift after two key exchanges.
  const drivingShifts = new Map(data?.checkins.filter(row => row.availability === 'on_trip' && !row.relief && !row.pickup)
    .map(row => [row.driver_id, row]));
  const rideShifts = new Map(data?.active_trips.map(row => [row.id, drivingShifts.get(row.driver_id)]));
  const managerRide = (request: { checkinId: string; name: string | null; pickup: FleetPickup },
    candidates: typeof stops[number]['trips']) => {
    if (!data?.rides || mode !== 'manager' || data.viewer.role !== 'manager') return null;
    const { checkinId, name, pickup } = request;
    if (pickup.offers_allowed !== true) return <Text style={styles.small}>{copy.pickupPrivate}</Text>;
    const rider = name || copy.unknownDriver;
    const details = { rider, destination: pickup.destination };
    const target = { mode: 'manager' as const, checkin_id: checkinId, trip_id: pickup.trip_id };
    const ride = data.rides.find(row => row.trip_id === pickup.trip_id);
    if (ride) return <View style={styles.handoffBox}>
      <RideSummary data={data} ride={ride} />
      <Button label={copy.withdrawPickup} disabled={disabled} accessibilityLabel={formatString(copy.withdrawPickupLabel, details)}
        onPress={() => confirmBoardAction(copy.withdrawPickup, copy.rideEndsDetail,
          { ...target, action: 'withdraw_pickup', ride_id: ride.id })} />
    </View>;
    const available = candidates.flatMap(trip => {
      const shift = rideShifts.get(trip.id);
      return shift && shift.relief_revision !== undefined && shift.id !== checkinId && !reservedTrips.has(trip.id)
        ? [{ trip, checkin: shift.id, revision: shift.relief_revision }] : [];
    });
    if (!available.length) return null;
    if (pickerTrip !== pickup.trip_id) return <Button label={copy.offerPickup} disabled={disabled}
      accessibilityLabel={formatString(copy.offerLabel, details)}
      onPress={() => { if (work.isCurrent(data)) setPickerTrip(pickup.trip_id); }} />;
    return <View style={styles.picker}>
      {available.map(({ trip, checkin, revision }) => {
        const unit = trip.unit, driver = trip.driver || copy.unknownDriver;
        return <Button key={trip.id} label={formatString(copy.pickupMatchUnit, { unit, driver })} disabled={disabled}
          onPress={() => confirmBoardAction(copy.offerPickup, formatString(copy.offerDetail, { ...details, driver, unit }),
            { ...target, action: 'offer_pickup', ride_trip_id: trip.id, ride_checkin_id: checkin, ride_relief_revision: revision })} />;
      })}
      <Button label={copy.cancel} onPress={() => setPickerTrip(null)} />
    </View>;
  };
  const driverRide = (checkin: FleetCheckIn, trip: FleetOperationTrip) => {
    if (!data?.rides || mode !== 'driver' || data.viewer.driver_id !== checkin.driver_id
      || trip.driver_id !== checkin.driver_id || checkin.availability !== 'on_trip') return null;
    const ride = data.rides.find(row => row.ride_trip_id === trip.id && row.driver_id === checkin.driver_id);
    if (!ride) return <Text style={styles.small}>{copy.rideRefresh}</Text>;
    const target = { mode: 'driver' as const, checkin_id: checkin.id, trip_id: ride.trip_id, ride_id: ride.id };
    const rider = data.recent_trips.find(row => row.id === ride.trip_id && row.driver_id === ride.rider_driver_id
      && row.status === 'completed')?.driver_name;
    const draft = rideDraft?.proof === data && rideDraft.id === ride.id ? rideDraft : null;
    const change = (key: 'minutes' | 'seats', value: string) => setRideDraft(previous =>
      previous?.proof === data && previous.id === ride.id ? { ...previous, [key]: value, invalid: false } : previous);
    const accept = () => {
      if (!draft || disabled || !work.isCurrent(data)) return;
      const minutes = Number(draft.minutes), seats = Number(draft.seats);
      if (!/^[0-9]+$/.test(draft.minutes) || !/^[0-9]+$/.test(draft.seats)
        || minutes < 1 || minutes > 180 || seats < 1 || seats > 12) {
        setRideDraft({ ...draft, invalid: true }); return;
      }
      confirmBoardAction(copy.parkedAccept, formatString(copy.rideConsent, { minutes, seats }),
        { ...target, action: 'accept_pickup_ride', parked_confirmed: true, eta_minutes: minutes, seats });
    };
    const decline = ride.accepted_at ? copy.cancelRide : copy.declineRide;
    return <View style={styles.handoffBox}>
      <Text style={styles.cardTitle}>{formatString(copy.pickupPlace, { destination: trip.destination })}</Text>
      <Text style={styles.route}>{rider?.trim() || copy.riderUnavailable}</Text>
      <RideSummary data={data} ride={ride} />
      <Text style={styles.small}>{copy.rideEndHint}</Text>
      {work.pickupUpdating && <Text style={styles.small}>{copy.pickupUpdating}</Text>}
      {!ride.accepted_at && (draft ? <>
        <Field label={copy.rideEtaLabel} value={draft.minutes} onChange={value => change('minutes', value)} numeric disabled={disabled} />
        <Field label={copy.rideSeats} value={draft.seats} onChange={value => change('seats', value)} numeric disabled={disabled} />
        {draft.invalid && <Text accessibilityRole="alert" style={styles.notice}>{copy.rideInvalid}</Text>}
        <Button label={copy.parkedAccept} primary disabled={disabled} onPress={accept} />
        <Button label={copy.cancel} onPress={() => setRideDraft(null)} />
      </> : <Button label={copy.acceptRide} primary disabled={disabled || !!form} onPress={() => {
        if (work.isCurrent(data)) setRideDraft({ proof: data, id: ride.id, minutes: '', seats: '', invalid: false });
      }} />)}
      {!draft && <Button label={decline} disabled={disabled || !!form} onPress={() => confirmBoardAction(decline, copy.rideEndsDetail,
        { ...target, action: 'decline_pickup_ride' })} />}
    </View>;
  };

  const handoffs = data?.handoffs ?? [];
  const roster = data && mode === 'manager' ? managerRoster(data) : [];
  const offers = handoffs.filter(row => !row.completed_at);
  const incoming = (driverId: string) => offers.find(row => row.to_driver_id === driverId);
  const shiftStatus = (row?: FleetCheckIn) => row && incoming(row.driver_id) ? copy.incomingHandoff : availability(row);
  const truckLabel = (truckId: string) => data?.trucks.find(row => row.id === truckId)?.unit_number || copy.unknownTruck;
  const incomingPanel = (checkin: FleetCheckIn) => {
    if (!data || mode !== 'driver' || data.viewer.driver_id !== checkin.driver_id) return null;
    const offer = incoming(checkin.driver_id);
    if (!offer) return null;
    const target = { mode: 'driver' as const, checkin_id: checkin.id, trip_id: offer.trip_id, handoff_id: offer.id };
    return <View style={styles.handoffBox}>
      <Text style={styles.route}>{formatString(copy.meetDriver, {
        driver: offer.from_name || copy.unknownDriver, unit: truckLabel(offer.truck_id),
      })}</Text>
      {offer.accepted_at ? <Text style={styles.detail}>{copy.handoffNext}</Text>
        : <Button label={copy.acceptHandoff} primary disabled={disabled} onPress={() =>
          confirmHandoff(copy.acceptHandoff, copy.acceptDetail + draftNotice, () => send(data, {
            ...target, action: 'accept_handoff', parked_confirmed: true,
          }))} />}
      <Button label={copy.declineHandoff} disabled={disabled} onPress={() =>
        confirmHandoff(copy.declineHandoff, copy.declineDetail + draftNotice, () => send(data, { ...target, action: 'decline_handoff' }))} />
      <Text style={styles.small}>{copy.assignmentEnds}</Text>
    </View>;
  };

  const reliefQueue = (data?.checkins ?? []).filter(row => row.relief).sort((a, b) =>
    compareFleetTimes(a.relief!.requested_at, b.relief!.requested_at));
  const reliefPanel = (checkin: FleetCheckIn) => {
    if (!data || data.viewer.role !== mode || checkin.relief_revision === undefined) return null;
    if (mode === 'driver' && checkin.driver_id !== data.viewer.driver_id) return null;
    const trip = data.active_trips.find(row => row.driver_id === checkin.driver_id);
    if (!trip) return null;
    const target = { checkin_id: checkin.id, trip_id: trip.id, relief_revision: checkin.relief_revision };
    const relief = checkin.relief;
    if (!relief) {
      if (mode !== 'driver' || checkin.availability !== 'on_trip') return null;
      return <View style={styles.reliefBox}>
        <Button label={copy.requestRelief} disabled={disabled}
          onPress={() => confirmParked(() => send(data, { mode: 'driver', action: 'request_relief', ...target, parked_confirmed: true }), draftNotice)} />
        <Text style={styles.small}>{copy.reliefHint}</Text>
      </View>;
    }
    if (relief.trip_id !== trip.id) return null;
    const unit = truckLabel(trip.truck_id);
    const driver = data.drivers.find(row => row.id === checkin.driver_id)?.name || trip.driver_name || copy.unknownDriver;
    const offer = offers.find(row => row.trip_id === trip.id && row.from_driver_id === checkin.driver_id);
    return <View key={checkin.id} style={styles.reliefBox}>
      {mode === 'manager' && <Text style={styles.cardTitle}>{driver}</Text>}
      <Text style={styles.route}>{unit}</Text>
      <Text style={styles.notice}>{copy.reliefTrip}</Text>
      <Text style={styles.small}>{formatString(copy.reliefRequested, { time: time(relief.requested_at) })}</Text>
      {offer ? <View style={styles.handoffBox}>
        <Text style={styles.route}>{formatString(copy.handoffAssigned, { driver: offer.to_name || copy.unknownDriver })}</Text>
        <Text style={styles.detail}>{offer.accepted_at
          ? formatString(copy.handoffAtTruck, { time: time(offer.accepted_at) }) : copy.handoffWaiting}</Text>
        {mode === 'manager' ? <Button label={copy.withdrawHandoff} disabled={disabled}
          accessibilityLabel={formatString(copy.withdrawLabel, { unit })}
          onPress={() => confirmBoardAction(copy.withdrawHandoff, copy.withdrawDetail, {
            mode: 'manager', action: 'withdraw_handoff', checkin_id: checkin.id, trip_id: trip.id, handoff_id: offer.id,
          })} />
          : offer.accepted_at && <Button label={copy.completeHandoff} primary disabled={disabled}
            onPress={() => confirmHandoff(copy.completeHandoff, copy.completeDetail + draftNotice, () => send(data, {
              mode: 'driver', action: 'complete_handoff', checkin_id: checkin.id, trip_id: trip.id,
              handoff_id: offer.id, parked_confirmed: true,
            }))} />}
      </View> : <>
        <Text style={styles.detail}>{relief.acknowledged_at
          ? formatString(copy.reliefSeen, { time: time(relief.acknowledged_at) }) : copy.reliefWaiting}</Text>
        {mode === 'manager' && data.handoffs && relief.acknowledged_at && (pickerTrip === trip.id
          ? <ReplacementPicker roster={roster} disabled={disabled} cancel={() => setPickerTrip(null)}
            assign={(replacement_checkin_id, name) => confirmBoardAction(copy.assignRelief,
              formatString(copy.assignDetail, { driver: name, unit }),
              { mode: 'manager', action: 'assign_relief', ...target, replacement_checkin_id })} />
          : <Button label={copy.chooseReplacement} primary disabled={disabled}
            accessibilityLabel={formatString(copy.chooseReplacementLabel, { driver, unit })}
            onPress={() => { if (!disabled && work.isCurrent(data)) setPickerTrip(trip.id); }} />)}
      </>}
      {mode === 'manager' ? !relief.acknowledged_at && <Button label={copy.acknowledgeRelief} primary disabled={disabled}
        accessibilityLabel={formatString(copy.reliefAckLabel, { driver, unit })}
        onPress={() => send(data, { mode: 'manager', action: 'acknowledge_relief', ...target })} />
        : <>
          <Text style={styles.small}>{copy.reliefHint}</Text>
          <Button label={copy.closeRelief} disabled={disabled}
            onPress={() => Alert.alert(copy.closeRelief, copy.reliefCloseDetail + draftNotice, [
              { text: copy.cancel, style: 'cancel' },
              { text: copy.closeRelief, onPress: () => send(data, { mode: 'driver', action: 'close_relief', ...target }) },
            ])} />
        </>}
    </View>;
  };

  const sharedLocation = (checkin: FleetCheckIn) => {
    const position = checkin.location;
    const age = position ? now - Date.parse(position.observed_at) : Infinity;
    const recent = position && age >= 0 && age <= 15 * 60 * 1000;
    return <View style={styles.locationBox}>
      <Text style={styles.label}>{copy.location}</Text>
      {!recent ? <Text style={styles.detail}>{checkin.location_sharing ? copy.noLocation : copy.locationOff}</Text> : <>
        <Text style={styles.detail}>{formatString(copy.locationTime, { time: time(position.observed_at) })}</Text>
        <Text style={styles.detail}>{formatString(copy.locationAccuracy, { meters: Math.round(position.accuracy_m) })}</Text>
        <Button label={copy.openMap} disabled={disabled} onPress={() => beforeDiscard(async () => {
          const tappedAge = Date.now() - Date.parse(position.observed_at);
          if (!data || !work.isCurrent(data) || tappedAge < 0 || tappedAge > 15 * 60 * 1000) return;
          const updated = await work.revalidate(data);
          if (!updated || !work.isCurrent(updated)) return;
          const currentCheckin = updated.checkins.find(row => row.id === checkin.id && row.driver_id === checkin.driver_id);
          const currentPosition = currentCheckin?.location;
          if (!currentCheckin?.location_sharing || currentCheckin.location_revision !== checkin.location_revision || !currentPosition) return;
          const currentAge = Date.now() - Date.parse(currentPosition.observed_at);
          if (currentAge < 0 || currentAge > 15 * 60 * 1000) return;
          // A last-shared point is sent to Maps only after this explicit action.
          const url = 'https://maps.apple.com/?ll=' + encodeURIComponent(currentPosition.latitude + ',' + currentPosition.longitude);
          void Linking.openURL(url).catch(() => Alert.alert(copy.location, copy.locationUnavailable));
        }, copy.openMap)} />
      </>}
    </View>;
  };
  const tripCard = (trip: FleetOperationTrip) => <View key={trip.id} style={styles.card}>
    <View style={styles.row}><Text style={styles.cardTitle}>{data?.trucks.find(row => row.id === trip.truck_id)?.unit_number || copy.unknownTruck}</Text>
      <Badge label={reliefQueue.some(row => row.relief?.trip_id === trip.id) ? copy.onBreak : tripStatus(trip)}
        highlighted={trip.status === 'active'} /></View>
    <Text style={styles.route}>{formatString(copy.tripRoute, { origin: trip.origin, destination: trip.destination })}</Text>
    <Text style={styles.detail}>{trip.driver_name || copy.unknownDriver}</Text>
    <Text style={styles.small}>{formatString(copy.tripTime, { time: time(trip.started_at) })}</Text>
    {trip.ended_at && <Text style={styles.small}>{formatString(copy.arrivedTime, { time: time(trip.ended_at) })}</Text>}
    {trip.odometer_start !== null && <Text style={styles.detail}>{formatString(copy.startReading, { reading: trip.odometer_start })}</Text>}
    {trip.odometer_end !== null && <Text style={styles.detail}>{formatString(copy.endReading, { reading: trip.odometer_end })}</Text>}
    {!!trip.start_notes && <><Text style={styles.label}>{copy.startNotes}</Text><Text style={styles.detail}>{trip.start_notes}</Text></>}
    {!!trip.end_notes && <><Text style={styles.label}>{copy.endNotes}</Text><Text style={styles.detail}>{trip.end_notes}</Text></>}
  </View>;
  const truckCard = (truck: FleetOperationsTruck) => {
    const trip = tripsByTruck.get(truck.id);
    const previous = data?.recent_trips.find(row => row.truck_id === truck.id);
    return <View key={truck.id} style={styles.card}>
      <View style={styles.row}><Text style={styles.cardTitle}>{truck.unit_number}</Text>
        <Badge label={!truck.active ? copy.truckInactive : trip ? copy.truckInUse : copy.truckReady} highlighted={!!trip} /></View>
      {!!truck.description && <Text style={styles.detail}>{truck.description}</Text>}
      {trip ? <><Text style={styles.route}>{formatString(copy.tripRoute, { origin: trip.origin, destination: trip.destination })}</Text>
        <Text style={styles.detail}>{trip.driver_name || copy.unknownDriver}</Text></> : previous && <>
        <Text style={styles.small}>{tripStatus(previous)}</Text>
        <Text style={styles.detail}>{formatString(copy.tripRoute, { origin: previous.origin, destination: previous.destination })}</Text>
        {previous.ended_at && <Text style={styles.small}>{time(previous.ended_at)}</Text>}
      </>}
      {mode === 'driver' && truck.active && !trip && <Button label={copy.startTrip} disabled={disabled || !canStartTrip}
        onPress={() => beginForm('trip', truck.id)} />}
    </View>;
  };

  const dispatchEnabled = mode === 'manager' && data?.viewer.role === 'manager' && work.dispatchOn;
  const { pickups, acknowledged, relief } = dispatchCounts(dispatchEnabled ? data.checkins : []);
  const notice = mode === 'manager' && work.dispatchInterrupted && work.result?.status === 'unavailable' ?
    <View style={styles.dispatchNotice}>
      <Text accessibilityRole="alert" style={styles.dispatchTitle}>{copy.dispatchStopped}</Text>
      <Button label={strings.home.recoveryError.retry} onPress={work.refresh} />
    </View> : pickups + acknowledged + relief > 0 ? <View style={styles.dispatchNotice}>
    <View accessible accessibilityLiveRegion="polite" style={styles.dispatchCounts}>
      {pickups + relief > 0 && <Text style={styles.dispatchTitle}>{copy.dispatchTitle}</Text>}
      {relief > 0 && <Text style={styles.detail}>{formatString(copy.dispatchRelief, { count: relief })}</Text>}
      {pickups > 0 && <Text style={styles.detail}>{formatString(copy.dispatchPickups, { count: pickups })}</Text>}
      {acknowledged > 0 && <Text style={styles.dispatchTitle}>{formatString(copy.dispatchWaiting, { count: acknowledged })}</Text>}
    </View>
    <Button primary label={copy.reviewDispatch} disabled={editing} onPress={() => {
      if (editing || !data || !work.isCurrent(data)) return;
      setTab('overview');
      onReviewDispatch?.(overviewTop.current);
    }} />
  </View> : null;
  const board = <View style={styles.section}>
    <View style={styles.row}><Text accessibilityRole="header" style={styles.title}>{mode === 'manager' ? copy.managerTitle : copy.driverTitle}</Text>
      {work.busy && <ActivityIndicator accessibilityLabel={work.checking ? copy.dispatchChecking : data ? copy.saving : copy.loading} color={colors.cyan} />}</View>
    <Text style={styles.detail}>{mode === 'manager' ? copy.managerIntro : copy.driverIntro}</Text>
    {work.message && <Text accessibilityRole="alert" style={styles.notice}>{work.message}</Text>}
    {!data && work.result && work.result.status !== 'ready' && <View style={styles.card}>
      <Text style={styles.detail}>{fleetOperationMessage(work.result)}</Text>
      {['signed_out', 'expired'].includes(work.result.status) && <Button label={strings.home.settingsLink.label} onPress={() => router.push('/settings')} />}
    </View>}
    {data && <>
      <Text style={styles.company}>{data.fleet.company_name}</Text>
      <Text style={styles.small}>{formatString(copy.updated, { time: time(data.as_of) })}</Text>
      {mode === 'manager' && data.viewer.role === 'manager' && <View style={styles.dispatchControls}>
        <Text style={styles.small}>{work.dispatchOn && (editing || work.blocked) ? copy.dispatchPaused : copy.dispatchHint}</Text>
        {work.dispatchOn ? <Button label={copy.stopDispatch} selected onPress={work.stopDispatch} />
          : <Button label={copy.startDispatch} disabled={disabled || editing} onPress={() => work.startDispatch(data)} />}
      </View>}
      <View style={styles.tabs} onLayout={({ nativeEvent: { layout } }) => { overviewTop.current = layout.y + layout.height; }}>
        {(['overview', ...(mode === 'manager' ? ['people'] : []), 'trucks', 'activity'] as Tab[]).map(key =>
          <Button key={key} label={copy[key]} selected={tab === key} onPress={() => {
            if (key !== tab) beforeDiscard(() => setTab(key));
          }} />)}
      </View>
      {tab === 'overview' && mode === 'manager' && <>
        {reliefQueue.length > 0 && <>
          <Text accessibilityRole="header" style={styles.heading}>{copy.reliefTitle}</Text>
          {reliefQueue.map(reliefPanel)}
        </>}
        <View style={styles.stats}><Stat label={copy.checkedIn} value={roster.filter(row => row.checkin).length} />
          <Stat label={copy.available} value={roster.filter(row => row.available).length} />
          {offers.length > 0 && <Stat label={copy.incomingHandoff} value={offers.length} />}
          <Stat label={copy.onBreak} value={data.checkins.filter(row => row.availability === 'break' && !row.pickup && !row.relief).length} />
          <Stat label={copy.waitingPickup} value={waitingCount} />
          <Stat label={copy.activeTrucks} value={data.active_trips.length} /></View>
        <Text style={styles.small}>{copy.statusNote}</Text>
        {waitingCount > 0 && <View style={styles.row}>
          <Text accessibilityRole="header" style={styles.heading}>{copy.waitingPickup}</Text>
          <Button label={copy.refresh} disabled={work.busy} onPress={work.refresh} />
        </View>}
        {stops.map(stop => <View key={stop.requests[0].checkinId} style={styles.card}>
          <View style={styles.row}>
            <Text accessibilityRole="header" style={styles.cardTitle}>{formatString(copy.pickupPlace, { destination: stop.destination })}</Text>
            <Badge highlighted label={formatString(copy.pickupGroupCount, { count: stop.requests.length })} />
          </View>
          {stop.requests.map(({ checkinId, name, pickup, minutes }) => <View key={checkinId} style={styles.request}>
            <View style={styles.row}>
              <Text style={styles.route}>{name || copy.unknownDriver}</Text>
              {minutes !== null && <Text style={styles.waitTime}>{formatString(copy.pickupWait, { minutes })}</Text>}
            </View>
            <Text style={styles.small}>{formatString(copy.pickupTime, { time: time(pickup.requested_at) })}</Text>
            <Text style={styles.detail}>{pickupStatus(pickup.acknowledged_at)}</Text>
            {!pickup.acknowledged_at && <Button label={copy.acknowledgePickup} primary disabled={disabled}
              accessibilityLabel={formatString(copy.pickupAckLabel, { driver: name || copy.unknownDriver, destination: stop.destination })}
              onPress={() => send(data, { mode: 'manager', action: 'acknowledge_pickup', checkin_id: checkinId, trip_id: pickup.trip_id })} />}
            {managerRide({ checkinId, name, pickup }, stop.trips)}
          </View>)}
          {stop.trips.length ? <View style={styles.matches}>
            <Text style={styles.label}>{copy.pickupMatches}</Text>
            {stop.trips.map(trip => <View key={trip.id} style={styles.match}>
              <Text style={styles.route}>{formatString(copy.pickupMatchUnit, { unit: trip.unit, driver: trip.driver || copy.unknownDriver })}</Text>
              <Text style={styles.detail}>{formatString(copy.tripRoute, { origin: trip.origin, destination: trip.destination })}</Text>
              <Text style={styles.small}>{formatString(copy.tripTime, { time: time(trip.startedAt) })}</Text>
            </View>)}
            <Text style={styles.small}>{copy.pickupMatchHint}</Text>
          </View> : <Text style={styles.small}>{copy.pickupNoMatch}</Text>}
        </View>)}
        {waitingCount > 0 && data.active_trips.length > 0 && <Text accessibilityRole="header" style={styles.heading}>{copy.activeTrucks}</Text>}
        {!data.active_trips.length && <Text style={styles.detail}>{copy.noTrips}</Text>}
        {data.active_trips.map(tripCard)}
      </>}
      {tab === 'overview' && mode === 'driver' && (() => {
        const checkin = myCheckin;
        const trip = data.active_trips.find(row => row.driver_id === data.viewer.driver_id);
        const fuelTruck = trip && fuelTrucks.find(truck => truck.id === trip.truck_id);
        return <>
          <View style={styles.shiftCard}><Badge label={shiftStatus(checkin)} highlighted={!!checkin} />
            <Text style={styles.small}>{copy.statusNote}</Text>
            {!checkin ? <Button label={copy.checkIn} primary disabled={disabled} onPress={() => send(data, { mode: 'driver', action: 'check_in', location_sharing: false })} /> : <>
              {trip && driverRide(checkin, trip)}
              {incomingPanel(checkin)}
              {reliefPanel(checkin)}
              <View style={styles.actions}>
                <Button label={copy.markAvailable} disabled={disabled || !!checkin.pickup || !!checkin.relief || checkin.availability !== 'break'}
                  onPress={() => beforeDiscard(() => send(data, { mode: 'driver', action: 'set_availability', checkin_id: checkin.id, availability: 'available' }), copy.markAvailable)} />
                <Button label={copy.takeBreak} disabled={disabled || checkin.availability !== 'available'}
                  onPress={() => beforeDiscard(() => send(data, { mode: 'driver', action: 'set_availability', checkin_id: checkin.id, availability: 'break' }), copy.takeBreak)} />
                <Button label={copy.checkOut} disabled={privacyDisabled} onPress={() => confirmBoardAction(copy.checkOut,
                  checkin.relief ? copy.checkoutRelief : checkin.pickup ? copy.checkoutPickup : copy.checkOutDetail,
                  { mode: 'driver', action: 'check_out', checkin_id: checkin.id }, copy.checkOutTitle)} />
              </View>
              {driverPickupCard(checkin)}
              <View style={styles.actions}>
                {trip ? <Button label={copy.endTrip} primary disabled={disabled || !!rideDraft || !!checkin.relief} onPress={() => beginForm('arrival', trip.truck_id, trip.id)} />
                  : <Button label={copy.startTrip} primary disabled={disabled || !canStartTrip} onPress={() => beginForm('trip')} />}
                <Button label={copy.addFuel} disabled={disabled || !!rideDraft || !fuelTrucks.length} onPress={() => beginForm('fuel', fuelTruck?.id)} />
              </View>
              {!data.trucks.length ? <Text style={styles.detail}>{copy.noTrucks}</Text>
                : !fuelTrucks.length ? <View style={styles.stats}><Stat label={copy.truckInactive} value={data.trucks.length} /></View>
                : checkin.availability === 'available' && !tripTrucks.length &&
                  <View style={styles.stats}><Stat label={copy.truckReady} value={0} /></View>}
              {sharedLocation(checkin)}
              <Text style={styles.small}>{copy.locationIntro}</Text>
              {!checkin.location_sharing ? <Button label={copy.allowLocation} disabled={disabled} onPress={() => confirmBoardAction(copy.allow, copy.locationConsentDetail,
                { mode: 'driver', action: 'set_location_sharing', checkin_id: checkin.id,
                  location_revision: checkin.location_revision, enabled: true }, copy.locationConsentTitle)} /> : <View style={styles.actions}>
                <Button label={copy.updateLocation} disabled={disabled} onPress={() => beforeDiscard(() => { void work.perform(data, async isCurrent => {
                  const position = await requestFleetLocation(isCurrent);
                  if (position.status === 'cancelled') return null;
                  if (position.status !== 'ready') return { notice: position.status === 'denied' ? copy.locationDenied : copy.locationUnavailable };
                  return { command: { mode: 'driver', action: 'update_location', checkin_id: checkin.id,
                    location_revision: checkin.location_revision, ...position.location } };
                }, { allowPermissionPause: true }); }, copy.updateLocation)} />
                <Button label={copy.stopLocation} disabled={privacyDisabled} onPress={() => send(data, { mode: 'driver', action: 'set_location_sharing', checkin_id: checkin.id,
                  location_revision: checkin.location_revision, enabled: false })} />
              </View>}
            </>}
          </View>
          {trip && tripCard(trip)}
        </>;
      })()}
      {tab === 'people' && mode === 'manager' && data.viewer.role === 'manager' &&
        <ManagerPeople key={data.fleet.id} roster={roster} shiftStatus={shiftStatus} sharedLocation={sharedLocation} />}
      {tab === 'trucks' && <>
        {mode === 'manager' && <Button label={copy.addTruck} primary disabled={disabled} onPress={() => beginForm('truck')} />}
        {!data.trucks.length && <Text style={styles.detail}>{copy.noTrucks}</Text>}
        {data.trucks.map(truckCard)}
      </>}
      {tab === 'activity' && <TruckActivity key={[data.fleet.id, mode, data.viewer.driver_id].join('/')}
        data={data} renderTrip={tripCard} />}
      {form && form.proof === data && <View style={styles.form}>
        <Text accessibilityRole="header" style={styles.heading}>{({ truck: copy.addTruck, trip: copy.startTrip, arrival: copy.endTrip, fuel: copy.addFuel })[form.kind]}</Text>
        {form.kind === 'truck' ? <>
          <Field label={copy.unitNumber} value={form.fields.unit || ''} onChange={value => updateField('unit', value)} maxLength={40} disabled={disabled} />
          <Field label={copy.description} value={form.fields.description || ''} onChange={value => updateField('description', value)} disabled={disabled} />
        </> : <>
          {form.kind !== 'arrival' && <>
            <Text style={styles.label}>{copy.selectTruck}</Text>
            <View style={styles.actions}>{(form.kind === 'fuel' ? fuelTrucks : tripTrucks).map(truck =>
              <Button key={truck.id} label={truck.unit_number} selected={form.truckId === truck.id} disabled={disabled}
                onPress={() => setForm(previous => previous === form ? { ...previous, truckId: truck.id } : previous)} />)}</View>
          </>}
          {form.kind === 'trip' && <TripStops form={form} disabled={disabled} edit={updateField}
            choose={(key, value) => setForm(previous => previous === form
              ? { ...previous, fields: { ...previous.fields, [key]: value } } : previous)} />}
          {form.kind === 'fuel' && <>
            <Field label={copy.quantity} value={form.fields.quantity || ''} onChange={value => updateField('quantity', value)} numeric disabled={disabled} />
            <View style={styles.actions}>{(['gallons', 'liters'] as const).map(unit => <Button key={unit} label={copy[unit]} selected={form.unit === unit}
              disabled={disabled} onPress={() => setForm(previous => previous === form ? { ...previous, unit } : previous)} />)}</View>
            <Field label={copy.totalCost} value={form.fields.cost || ''} onChange={value => updateField('cost', value)} numeric disabled={disabled} />
          </>}
          <Field label={odometerLabel}
            value={form.fields.odometer || ''} onChange={value => updateField('odometer', value)} numeric disabled={disabled} />
          <Field label={copy.notes} value={form.fields.notes || ''} onChange={value => updateField('notes', value)} multiline maxLength={500} disabled={disabled} />
        </>}
        {formError && <Text accessibilityRole="alert" style={styles.notice}>{formError}</Text>}
        {arrival && <>
          <Text style={styles.detail}>{formatString(copy.requestDetail, { destination: arrival.destination })}</Text>
          <Button label={copy.requestPickup} disabled={disabled} onPress={() => saveForm(true)} />
        </>}
        <View style={styles.actions}><Button label={copy.save} primary disabled={disabled} onPress={() => saveForm()} />
          <Button label={copy.cancel} disabled={work.busy} onPress={() => beforeDiscard(() => { setForm(null); setFormError(null); })} /></View>
      </View>}
    </>}
    {!waitingCount && <Button label={copy.refresh} disabled={work.busy} onPress={() => beforeDiscard(work.refresh)} />}
    {work.pendingRetries.length > 0 && <><Text style={styles.small}>{copy.retryDetail}</Text>
      {work.pendingRetries.map(pending => <Button key={pending.requestId} label={pending.label} disabled={work.busy || pending.disabled}
        onPress={() => {
          const retry = () => { if (data && work.isCurrent(data)) void work.retryUncertain(pending.requestId); };
          if (pending.action === 'allow_pickup_offer') confirmHandoff(copy.allowPickupOffer, copy.pickupSharingDetail, retry);
          else if (pending.action === 'accept_pickup_ride') {
            if (pending.rideConsent) confirmHandoff(copy.parkedAccept, pending.rideConsent, retry);
          } else if (pending.action === 'request_relief') confirmParked(retry);
          else if (pending.action === 'accept_handoff') confirmHandoff(copy.acceptHandoff, copy.acceptDetail, retry);
          else if (pending.action === 'complete_handoff') confirmHandoff(copy.completeHandoff, copy.completeDetail, retry);
          else retry();
        }} />)}</>}
  </View>;
  if (mode === 'manager' && managerLayout) return managerLayout(board, notice);
  return <>{notice}{board}</>;
}

const styles = StyleSheet.create({
  dispatchControls: { gap: 8 },
  dispatchNotice: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between',
    gap: 10, paddingHorizontal: 18, paddingVertical: 12, backgroundColor: colors.materialStrong,
    borderBottomColor: colors.amber, borderBottomWidth: 2 },
  dispatchCounts: { flexShrink: 1, gap: 2 },
  dispatchTitle: { color: colors.amber, fontSize: 16, fontWeight: '700' },
  section: { gap: 14, paddingVertical: 12 },
  row: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 10 },
  title: { color: colors.text, fontSize: 24, fontWeight: '700' },
  company: { color: colors.cyan, fontSize: 18, fontWeight: '600' },
  heading: { color: colors.text, fontSize: 21, fontWeight: '700' },
  cardTitle: { color: colors.text, fontSize: 19, fontWeight: '700', flexShrink: 1 },
  detail: { color: colors.textSecondary, fontSize: 16, lineHeight: 23, flexShrink: 1 },
  small: { color: colors.textSecondary, fontSize: 14, lineHeight: 21 },
  label: { color: colors.text, fontSize: 15, fontWeight: '600' },
  route: { color: colors.text, fontSize: 17, lineHeight: 24, fontWeight: '600' },
  card: { backgroundColor: colors.material, borderRadius: 16, padding: 16, gap: 10 },
  request: { gap: 6, paddingTop: 12, borderTopWidth: 1, borderColor: 'rgba(180,200,215,0.22)' },
  waitTime: { color: colors.amber, fontSize: 14, fontWeight: '600', flexShrink: 1 },
  matches: { gap: 10, padding: 12, borderRadius: 12, backgroundColor: 'rgba(99,210,229,0.09)' },
  match: { gap: 3 },
  shiftCard: { backgroundColor: colors.materialStrong, borderRadius: 18, padding: 18, gap: 14, borderWidth: 1, borderColor: 'rgba(99,210,229,0.28)' },
  tabs: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  button: { minHeight: 48, justifyContent: 'center', paddingHorizontal: 14, paddingVertical: 12, borderRadius: 12, backgroundColor: colors.materialStrong, alignSelf: 'flex-start', flexShrink: 1 },
  buttonText: { color: colors.cyan, fontSize: 15, fontWeight: '600' },
  primaryButton: { backgroundColor: colors.cyan },
  primaryButtonText: { color: colors.background },
  selectedButton: { borderWidth: 1, borderColor: colors.cyan },
  disabled: { opacity: 0.45 },
  badge: { borderRadius: 20, paddingHorizontal: 10, paddingVertical: 6, backgroundColor: colors.materialStrong, alignSelf: 'flex-start' },
  badgeHighlighted: { backgroundColor: 'rgba(99,210,229,0.15)' },
  badgeText: { color: colors.text, fontSize: 13, fontWeight: '600' },
  stats: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  stat: { flexBasis: '45%', flexGrow: 1, padding: 16, borderRadius: 15, backgroundColor: colors.material },
  statValue: { color: colors.cyan, fontSize: 30, fontWeight: '700' },
  statLabel: { color: colors.textSecondary, fontSize: 14, marginTop: 6 },
  notice: { color: colors.amber, fontSize: 15, lineHeight: 22 },
  reliefBox: { gap: 9, padding: 14, borderRadius: 14, borderWidth: 1,
    borderColor: 'rgba(255,214,10,0.42)', backgroundColor: colors.material },
  picker: { gap: 9, paddingTop: 6 },
  handoffBox: { gap: 10, padding: 14, borderRadius: 12, borderLeftWidth: 3,
    borderLeftColor: colors.cyan, backgroundColor: colors.materialStrong },
  locationBox: { gap: 7, paddingTop: 8 },
  form: { gap: 14, padding: 18, borderRadius: 18, backgroundColor: colors.material, borderWidth: 1, borderColor: colors.cyan },
  field: { gap: 7 },
  input: { color: colors.text, fontSize: 16, minHeight: 48, padding: 12, borderRadius: 10, borderWidth: 1, borderColor: 'rgba(180,200,215,0.35)', backgroundColor: colors.background },
  notes: { minHeight: 88, textAlignVertical: 'top' },
});
