import type { FrontCameraIdentity } from './frontCameraIdentity';

export type CameraDescriptor = { uniqueID: string; deviceType: string };
type DirectionDevice = CameraDescriptor & { role: 'outer' | 'inner' | 'wide' | 'ultraWide' | 'dualWide' };
export type DirectionVersion = { observationId: string; revision: number; sequence: number };
export type CameraDirection = DirectionVersion & {
  state: 'available' | 'unknown';
  forward: DirectionDevice[];
  backward: DirectionDevice[];
};

export interface DirectionBridge {
  startObservingCameraDirection?(owner: string): Promise<void>;
  stopObservingCameraDirection?(owner: string): Promise<void>;
  getSupportedMultiCamDeviceSets?(): Promise<unknown>;
  addListener?(event: 'cameraDirectionChanged', listener: (event: unknown) => void): { remove(): void };
}

const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const valid = (v: unknown): v is string => typeof v === 'string' && !!v.trim() && v.length <= 2048 && !v.includes('\0');
const counter = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;
const descriptor = (v: unknown): v is CameraDescriptor => object(v) && valid(v.uniqueID) && valid(v.deviceType);
const rearTypes = ['wide', 'ultraWide', 'dualWide'];
const deviceList = (v: unknown): v is DirectionDevice[] => Array.isArray(v) && v.length <= 64
  && Array.from(v).every(d => descriptor(d) && 'role' in d && typeof d.role === 'string'
    && ['outer', 'inner', ...rearTypes].includes(d.role));

export function normalizeDeviceSets(value: unknown): CameraDescriptor[][] | null {
  if (!Array.isArray(value) || value.length > 256) return null;
  const result: CameraDescriptor[][] = [];
  for (const group of value) {
    if (!Array.isArray(group) || group.length < 2 || group.length > 64 || !Array.from(group).every(descriptor)) return null;
    if (new Set(group.map(d => d.uniqueID)).size !== group.length) return null;
    result.push(group.map(({ uniqueID, deviceType }) => ({ uniqueID, deviceType })));
  }
  return result;
}

function normalize(event: Record<string, unknown>, version: DirectionVersion): CameraDirection {
  const { forward, backward } = event;
  if (event.state === 'available' && deviceList(forward) && deviceList(backward)) {
    const all = [...forward, ...backward];
    if (all.length && new Set(all.map(item => item.uniqueID)).size === all.length) {
      return { ...version, state: 'available', forward, backward };
    }
  }
  return { ...version, state: 'unknown', forward: [], backward: [] };
}

// A direction gate only. The future capture owner must also prove that its
// exact inputs can run together and pass its independent pressure/load gates.
export function roadEligible(
  map: CameraDirection | null, driver: FrontCameraIdentity, current: DirectionVersion | null, chosenRearId?: string,
): boolean {
  if (!map || !current || map.state !== 'available' || !valid(map.observationId)
    || !counter(map.revision) || !counter(map.sequence)
    || current.observationId !== map.observationId || current.revision !== map.revision || current.sequence !== map.sequence
    || driver.state !== 'available' || !valid(driver.deviceId) || !valid(driver.streamingUniqueId)
    || !valid(driver.streamingDeviceType) || typeof driver.isVirtual !== 'boolean'
    || (!driver.isVirtual && driver.deviceId !== driver.streamingUniqueId)
    || !deviceList(map.forward) || !deviceList(map.backward)) return false;
  const all = [...map.forward, ...map.backward];
  if (new Set(all.map(d => d.uniqueID)).size !== all.length || all.some(d => d.role === 'inner')) return false;
  const facing = map.forward.find(d => d.uniqueID === driver.streamingUniqueId && d.deviceType === driver.streamingDeviceType);
  if (!facing) return false;
  if (all.some(d => d.role === 'outer')) {
    if (driver.streamingType !== 'outer' || facing.role !== 'outer') return false;
  } else if (driver.streamingType !== 'standard') return false;
  return map.backward.some(d => rearTypes.includes(d.role) && (chosenRearId === undefined || chosenRearId === d.uniqueID));
}

let serial = 0;
const owners = new WeakMap<DirectionBridge, string>();

export function createDirectionObservation(bridge: DirectionBridge | null, notify: (value: CameraDirection | null) => void) {
  const owner = 'direction-' + Date.now().toString(36) + '-' + (++serial) + '-' + Math.random().toString(36).slice(2);
  let active = true;
  let latest: CameraDirection | null = null;
  let subscription: { remove(): void } | undefined;
  if (bridge) owners.set(bridge, owner);
  const current = () => active && !!bridge && owners.get(bridge) === owner;
  const stop = () => {
    if (bridge?.stopObservingCameraDirection) void Promise.resolve().then(() => bridge.stopObservingCameraDirection!(owner)).catch(() => {});
  };
  const remove = () => {
    if (!active) return;
    active = false;
    if (bridge && owners.get(bridge) === owner) owners.delete(bridge);
    try { subscription?.remove(); } finally { stop(); }
  };
  const failed = () => {
    if (!current()) return;
    remove();
    notify(null);
  };
  try {
    if (bridge?.addListener && bridge.startObservingCameraDirection && bridge.stopObservingCameraDirection) {
      subscription = bridge.addListener('cameraDirectionChanged', event => {
        if (!current() || !object(event) || event.observationId !== owner) return;
        const { sequence, revision } = event;
        if (!counter(sequence) || !counter(revision)) { failed(); return; }
        if (latest && (sequence <= latest.sequence || revision < latest.revision)) return;
        latest = normalize(event, { observationId: owner, revision, sequence });
        notify(latest);
      });
      void bridge.startObservingCameraDirection(owner).then(() => { if (!current()) stop(); }, failed);
    } else notify(null);
  } catch { failed(); }
  return { remove, current: () => current() ? latest : null };
}
