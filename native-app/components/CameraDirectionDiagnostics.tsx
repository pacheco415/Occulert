import React, { useEffect, useState } from 'react';
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { colors } from '../constants/theme';
import { cameraDirectionStrings as copy, formatString } from '../lib/strings.ts';
import type { MultiCamConfigurationProbe } from '../lib/deviceCondition';
import type { CameraDescriptor, CameraDirection } from '../lib/cameraDirection';
import { supportedCameraSets } from '../lib/parkedCameraDirection';

function list(items?: CameraDescriptor[]) {
  if (!items) return copy.unknown;
  return items.map(item => item.deviceType + ' · ' + item.uniqueID).join('\n') || copy.empty;
}

export function CameraDirectionDiagnostics({ map, probe }: {
  map: CameraDirection | null;
  probe?: MultiCamConfigurationProbe;
}) {
  const [open, setOpen] = useState(false);
  const [sets, setSets] = useState<CameraDescriptor[][] | null>(null);
  useEffect(() => {
    let active = true;
    setSets(null);
    if (open) void supportedCameraSets().then(value => { if (active) setSets(value); });
    return () => { active = false; };
  }, [open, map]);
  const available = map?.state === 'available' ? map : null;
  return (
    <View style={styles.section}>
      <TouchableOpacity accessibilityRole="button" accessibilityState={{ expanded: open }}
        style={styles.control} onPress={() => setOpen(value => !value)}>
        <Text style={styles.title}>{copy.title}</Text>
        <Text style={styles.action}>{open ? copy.hide : copy.show}</Text>
      </TouchableOpacity>
      {open && <View>
        <Text style={styles.detail}>{copy.detail}</Text>
        <Text style={styles.title}>{copy.forward}</Text>
        <Text style={styles.detail}>{list(available?.forward)}</Text>
        <Text style={styles.title}>{copy.backward}</Text>
        <Text style={styles.detail}>{list(available?.backward)}</Text>
        {probe?.frontDeviceType && probe.backDeviceType && <>
          <Text style={styles.title}>{copy.pair}</Text>
          <Text style={styles.detail}>{formatString(copy.pairTypes, { front: probe.frontDeviceType, back: probe.backDeviceType })}</Text>
        </>}
        <Text style={styles.title}>{copy.sets}</Text>
        {!sets?.length && <Text style={styles.detail}>{sets ? copy.empty : copy.unknown}</Text>}
        {sets?.map((group, index) => <View key={index}>
          <Text style={styles.action}>{formatString(copy.set, { number: index + 1 })}</Text>
          <Text style={styles.detail}>{list(group)}</Text>
        </View>)}
      </View>}
    </View>
  );
}

const styles = StyleSheet.create({
  section: { borderTopWidth: 1, borderTopColor: colors.glassBorder, marginTop: 14, paddingTop: 6 },
  control: { minHeight: 48, justifyContent: 'center' },
  title: { color: colors.text, fontSize: 14, fontWeight: '700', marginTop: 10 },
  action: { color: colors.cyan, fontSize: 13, fontWeight: '600', marginTop: 5 },
  detail: { color: colors.textSecondary, fontSize: 12, lineHeight: 18, marginTop: 4 },
});
