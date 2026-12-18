// Build a local, synthetic preview of the real native component. No server is started.
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = fileURLToPath(new URL('../../', import.meta.url));
const native = resolve(root, 'native-app');
const require = createRequire(resolve(native, 'package.json'));
const fixtures = resolve(native, 'scripts/fixtures');
const mocks = resolve(fixtures, 'fleet-preview-mocks.jsx');
const handoff = process.argv.includes('--handoff');
const relief = handoff || process.argv.includes('--relief');
const output = resolve(native, '.cache/fleet-preview', handoff ? 'handoff.html' : relief ? 'relief.html' : 'index.html');
const result = await build({
  absWorkingDir: native,
  entryPoints: [resolve(fixtures, relief ? 'fleet-relief-preview.jsx' : 'fleet-preview.jsx')],
  bundle: true, write: false, minify: true, metafile: true,
  platform: 'browser', format: 'iife', target: 'es2022', jsx: 'automatic',
  define: { 'process.env.NODE_ENV': '"production"', __DEV__: 'false', __HANDOFF_PREVIEW__: String(handoff), global: 'globalThis' },
  plugins: [{ name: 'synthetic-fleet-preview', setup(builder) {
    builder.onResolve({ filter: /(?:^expo-router$|\/hooks\/useFleetOperations$|\/lib\/fleetLocation$)/ }, () => ({ path: mocks }));
    builder.onResolve({ filter: /^react-native$/ }, () => ({ path: 'native-preview', namespace: 'fleet-preview' }));
    builder.onLoad({ filter: /.*/, namespace: 'fleet-preview' }, () => ({ loader: 'js', resolveDir: native, contents: `
      export * from 'react-native-web';
      export const Alert = { alert(title, detail, buttons = []) {
        const confirm = buttons.find(button => button.style !== 'cancel');
        if (confirm) {
          if (window.confirm(title + '\\n\\n' + detail + '\\n\\n' + confirm.text)) confirm.onPress?.();
          else buttons.find(button => button.style === 'cancel')?.onPress?.();
        }
        else window.dispatchEvent(new CustomEvent('fleet-preview-notice', { detail: title + ': ' + detail }));
      } };
      export const Linking = { async openURL() {
        window.dispatchEvent(new CustomEvent('fleet-preview-notice', { detail: 'Preview only: Maps was not opened and no location was sent.' }));
      } };
    ` }));
    builder.onResolve({ filter: /^(?:react|react-dom)(?:\/.*)?$/ }, args => ({ path: require.resolve(args.path) }));
    builder.onResolve({ filter: /(?:cloudSync|expo-location|expo-secure-store|expo-constants)/ }, args => {
      throw new Error('A live capability entered the preview build: ' + args.path);
    });
  } }],
});

const inputs = Object.keys(result.metafile.inputs);
if (!inputs.some(path => path.endsWith('components/FleetOperationsPanel.tsx'))
  || inputs.some(path => /(?:lib\/cloudSync\.ts|lib\/fleetLocation\.ts|hooks\/useFleetOperations\.ts)$/.test(path))) {
  throw new Error('Preview must use the real panel with only synthetic capability modules.');
}
const bundle = result.outputFiles[0].text.replaceAll('</script', '<\\/script');
const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:; connect-src 'none'; base-uri 'none'; form-action 'none'">
<title>Occulert fleet preview · sample data</title><style>
*{box-sizing:border-box}body{margin:0;background:#07090e;color:#f5f7fa;font-family:system-ui,-apple-system,sans-serif}
button{font:inherit;cursor:pointer}button:focus-visible{outline:3px solid #64d2ff;outline-offset:3px}
.preview-bar{padding:18px 20px;border-bottom:1px solid #293241;background:#10141c;position:sticky;top:0;z-index:2}
.preview-inner{max-width:740px;margin:auto}.preview-brand{font-size:14px;font-weight:700;letter-spacing:.06em;color:#64d2ff}
.preview-note{font-size:13px;line-height:1.5;color:#b3bccb;margin:8px 0 12px}.preview-controls{display:flex;gap:8px;flex-wrap:wrap}
.preview-controls button{padding:10px 16px;border:1px solid #354255;border-radius:10px;background:#151a23;color:#b3bccb}
.preview-controls button[aria-pressed=true]{background:#64d2ff;border-color:#64d2ff;color:#07090e;font-weight:700}
.preview-surface{width:100%;max-width:440px;margin:24px auto;padding:20px;border:1px solid #293241;border-radius:24px;background:#07090e}
.preview-notice{max-width:740px;margin:12px auto 0;color:#ffd60a;font-size:13px;line-height:1.5}
@media(max-width:480px){.preview-surface{margin:0 auto;border:0;border-radius:0}.preview-bar{padding:14px 20px}}
</style></head><body><div id="root"></div><script>${bundle}</script></body></html>\n`;
await mkdir(dirname(output), { recursive: true });
await writeFile(output, html);
console.log('Built actual FleetOperationsPanel with synthetic fixtures: ' + output);
console.log('No live API, authentication, GPS, network requests, or persistent records are included.');
