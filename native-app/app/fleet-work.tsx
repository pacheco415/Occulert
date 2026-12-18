import React from 'react';
import { ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { useRouter } from 'expo-router';
import { FleetOperationsPanel } from '../components/FleetOperationsPanel';
import { colors } from '../constants/theme';
import { strings } from '../lib/strings';

export default function FleetWorkScreen() {
  const router = useRouter();
  return <ScrollView style={styles.screen} contentContainerStyle={styles.content}
    keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets>
    <FleetOperationsPanel mode="driver" />
    <View style={styles.safety}>
      <Text accessibilityRole="header" style={styles.title}>{strings.operations.safety}</Text>
      <Text style={styles.detail}>{strings.operations.safetyDetail}</Text>
      <TouchableOpacity accessibilityRole="button" accessibilityLabel={strings.operations.safetyAction}
        onPress={() => router.push('/')} style={styles.button}>
        <Text style={styles.buttonText}>{strings.operations.safetyAction}</Text>
      </TouchableOpacity>
    </View>
  </ScrollView>;
}
const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.background },
  content: { padding: 20, gap: 20, paddingBottom: 52 },
  safety: { padding: 18, borderRadius: 16, gap: 12, backgroundColor: colors.material },
  title: { color: colors.text, fontSize: 20, fontWeight: '700' },
  detail: { color: colors.textSecondary, fontSize: 16, lineHeight: 23 },
  button: { minHeight: 48, alignSelf: 'flex-start', justifyContent: 'center' },
  buttonText: { color: colors.cyan, fontSize: 16, fontWeight: '600' },
});
