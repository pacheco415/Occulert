// The forecast reads the start hour in the phone's local time, so pin a zone
// whose local hour differs from UTC before any Date is read.
process.env.TZ = 'America/Los_Angeles';
delete process.env.EXPO_PUBLIC_FATIGUE_FORECAST;

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import React, { act } from 'react';
import { createRoot } from 'test-renderer';
import ts from 'typescript';
import * as forecastModule from '../lib/fatigueForecast.ts';
import { fatigueForecastStrings } from '../lib/strings/fatigueForecast.ts';
import { formatString } from '../lib/strings/format.ts';

const { forecastFatigue, FATIGUE_FORECAST_ENABLED } = forecastModule;
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const at = (hour, minute = 0) => new Date(2026, 11, 11, hour, minute);
const forecast = (sleepHours, startAt, tripMinutes) => forecastFatigue({
  sleepMinutes24h: sleepHours === null ? null : Math.round(sleepHours * 60),
  startAt,
  plannedDriveMinutes: tripMinutes,
});
const noon = at(10);

test('the forecast is switched off unless the flag is exactly 1', async () => {
  assert.equal(FATIGUE_FORECAST_ENABLED, false);
  process.env.EXPO_PUBLIC_FATIGUE_FORECAST = 'true';
  assert.equal((await import('../lib/fatigueForecast.ts?flag=true')).FATIGUE_FORECAST_ENABLED, false);
  process.env.EXPO_PUBLIC_FATIGUE_FORECAST = '1';
  assert.equal((await import('../lib/fatigueForecast.ts?flag=1')).FATIGUE_FORECAST_ENABLED, true);
  delete process.env.EXPO_PUBLIC_FATIGUE_FORECAST;
});

test('the pre-drive screen renders the card only behind the flag and leaves Continue alone', () => {
  const screen = readFileSync(new URL('../app/pre-drive.tsx', import.meta.url), 'utf8');
  const uses = screen.match(/<FatigueForecastCard\b/g) ?? [];
  assert.equal(uses.length, 1);
  assert.match(screen, /\{FATIGUE_FORECAST_ENABLED && \(\s*<FatigueForecastCard\b/);
  assert.ok(screen.indexOf('<FatigueForecastCard') > screen.indexOf('strings.preDrive.health.limits'),
    'the card sits below the Apple Health card');
  const gate = readFileSync(new URL('../lib/preDriveGate.ts', import.meta.url), 'utf8');
  assert.doesNotMatch(gate, /forecast/i);
  const card = readFileSync(new URL('../components/FatigueForecastCard.tsx', import.meta.url), 'utf8');
  assert.doesNotMatch(card, /preDriveGate|confirmPreDriveSafety|fetch\(|cloudSync|history|SecureStore|HealthKit/i);
  const lib = readFileSync(new URL('../lib/fatigueForecast.ts', import.meta.url), 'utf8');
  assert.doesNotMatch(lib, /import |fetch\(|require\(/);
});

test('sleep boundaries: under 5 hours is High, 5 to under 7 is Elevated, 7 or more adds nothing', () => {
  assert.equal(forecast(4 + 59 / 60, noon, 30).level, 'high');
  assert.deepEqual(forecast(4 + 59 / 60, noon, 30).reasons, ['short_sleep']);
  assert.equal(forecast(5, noon, 30).level, 'elevated');
  assert.deepEqual(forecast(5, noon, 30).reasons, ['reduced_sleep']);
  assert.equal(forecast(6 + 59 / 60, noon, 30).level, 'elevated');
  assert.equal(forecast(7, noon, 30).level, 'low');
  assert.deepEqual(forecast(7, noon, 30).reasons, []);
});

test('night boundaries: 00:00 to 05:59 counts as night, 06:00 does not', () => {
  assert.equal(forecast(8, at(0, 0), 30).level, 'elevated');
  assert.deepEqual(forecast(8, at(5, 59), 30).reasons, ['night_start']);
  assert.equal(forecast(8, at(6, 0), 30).level, 'low');
  assert.equal(forecast(8, at(23, 59), 30).level, 'low');
  assert.equal(forecast(6.5, at(5, 59), 30).level, 'high', 'night with under 7 hours is High');
  assert.equal(forecast(6.5, at(6, 0), 30).level, 'elevated');
  assert.equal(forecast(8, at(3), 120).level, 'high', 'night with a 2-hour drive is High');
});

test('afternoon boundaries: 14:00 to 17:59 is Elevated, 13:59 and 18:00 are not', () => {
  assert.equal(forecast(8, at(13, 59), 30).level, 'low');
  assert.equal(forecast(8, at(14, 0), 30).level, 'elevated');
  assert.deepEqual(forecast(8, at(17, 59), 30).reasons, ['afternoon_start']);
  assert.equal(forecast(8, at(18, 0), 30).level, 'low');
});

test('the 2-hour line: 120 minutes is long and gets a break plan, 119 is not', () => {
  const long = forecast(8, noon, 120), short = forecast(8, noon, 119);
  assert.equal(long.level, 'elevated');
  assert.deepEqual(long.reasons, ['long_trip']);
  assert.equal(long.breakEveryMinutes, 120);
  assert.equal(short.level, 'low');
  assert.equal(short.breakEveryMinutes, null);
});

test('unknown sleep never counts as enough sleep and uses only time and trip length', () => {
  const unknownDay = forecast(null, noon, 30);
  assert.equal(unknownDay.level, 'low');
  assert.equal(unknownDay.sleepKnown, false);
  assert.equal(forecast(null, at(2), 30).level, 'elevated');
  assert.equal(forecast(null, at(2), 180).level, 'high');
  for (const bad of [Number.NaN, -1, Number.POSITIVE_INFINITY]) {
    assert.equal(forecastFatigue({ sleepMinutes24h: bad, startAt: noon, plannedDriveMinutes: 30 }).sleepKnown, false);
  }
  assert.equal(forecastFatigue({ sleepMinutes24h: 480, startAt: noon, plannedDriveMinutes: null }).level, 'low');
});

test('reasons come strongest first', () => {
  assert.deepEqual(forecast(4, at(3), 180).reasons, ['short_sleep', 'night_start', 'long_trip']);
  assert.deepEqual(forecast(6, at(15), 180).reasons, ['reduced_sleep', 'long_trip', 'afternoon_start']);
});

test('the start hour is read in local time, not UTC', () => {
  // 13:30 UTC is 05:30 in Los Angeles: night locally, daytime in UTC.
  const startAt = new Date(Date.UTC(2026, 11, 11, 13, 30));
  assert.equal(startAt.getUTCHours(), 13);
  assert.deepEqual(forecastFatigue({ sleepMinutes24h: 480, startAt, plannedDriveMinutes: 30 }).reasons, ['night_start']);
});

const BANNED = ['safe to drive', 'fit to drive', 'ok to drive', 'okay to drive', "you're fine", 'you’re fine', 'guarantee'];
const leaves = value => typeof value === 'string' ? [value] : Object.values(value).flatMap(leaves);

test('forecast copy never says the driver is fine or safe and every risk points to rest', () => {
  const copy = leaves(fatigueForecastStrings);
  assert.ok(copy.length > 10);
  for (const line of copy) for (const phrase of BANNED) {
    assert.ok(!line.toLowerCase().includes(phrase), `"${line}" contains "${phrase}"`);
  }
  assert.match(fatigueForecastStrings.riskHeadline, /rest/i);
  assert.match(fatigueForecastStrings.lowHeadline, /pull over/i);
});

const filename = new URL('../components/FatigueForecastCard.tsx', import.meta.url);
const code = ts.transpileModule(readFileSync(filename, 'utf8'), { fileName: filename.pathname,
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.React, esModuleInterop: true } }).outputText;

async function mount(props) {
  const bridges = {
    react: React,
    'react-native': { View: 'View', Text: 'Text', TouchableOpacity: 'TouchableOpacity', StyleSheet: { create: value => value } },
    '@expo/vector-icons': { Ionicons: 'Ionicons' },
    '../constants/theme': { colors: {}, radii: {} },
    '../lib/strings/format.ts': { formatString },
    '../lib/strings/fatigueForecast.ts': { fatigueForecastStrings },
    '../lib/fatigueForecast.ts': forecastModule,
  };
  const module = { exports: {} };
  vm.runInNewContext(code, { module, exports: module.exports, require: name => {
    assert.ok(Object.hasOwn(bridges, name), 'Unexpected forecast card dependency: ' + name);
    return bridges[name];
  } }, { filename: filename.pathname, timeout: 1_000 });
  const renderer = createRoot();
  await act(async () => { renderer.render(React.createElement(module.exports.FatigueForecastCard, props)); });
  const root = () => renderer.container;
  return {
    text: () => root().queryAll(node => node.type === 'Text').map(node => node.children.join('')).join('\n'),
    press: async label => {
      const [button] = root().queryAll(node => node.type === 'TouchableOpacity'
        && node.props.accessibilityLabel?.startsWith(label + ','));
      assert.ok(button, 'missing option ' + label);
      await act(async () => { button.props.onPress(); });
    },
  };
}

test('the card asks for a drive length before showing an estimate, and Health sleep hides the sleep picker', async () => {
  const card = await mount({ healthSleepMinutes: 270, now: () => at(10) });
  assert.match(card.text(), /Pick how long you plan to drive/);
  assert.doesNotMatch(card.text(), /HOURS SLEPT/);
  await card.press('Under 1 hour');
  assert.match(card.text(), /High drowsiness risk: under 5 hours of sleep\. Consider resting before you drive\./);
  assert.doesNotMatch(card.text(), /Plan a break/);
});

test('without Health sleep the driver may pick hours slept, and a long drive gets a break plan', async () => {
  const card = await mount({ healthSleepMinutes: null, now: () => at(10) });
  assert.match(card.text(), /HOURS SLEPT/);
  await card.press('2–4 hours');
  assert.match(card.text(), /Elevated drowsiness risk: a planned drive of 2 hours or more/);
  assert.match(card.text(), /Sleep is unknown/);
  assert.match(card.text(), /Plan a break at least every 2 hours\./);
  await card.press('7 or more');
  assert.doesNotMatch(card.text(), /Sleep is unknown/);
  await card.press('2–4 hours');
  await card.press('Under 1 hour');
  assert.match(card.text(), /Lower risk based on what Occulert knows\. Pull over if you feel tired\./);
});
